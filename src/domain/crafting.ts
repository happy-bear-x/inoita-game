import { rollChaos, type ChaosTier, type ChaosRule } from './chaos-equipment.ts';
import { DEFAULT_EQUIPMENT_GRADE, type CharacterStatsCatalog } from './character-stats.ts';
import { blockedNormalAcquisitionIds, type ItemCatalog, type ItemInstance, type ItemRecipe, type ItemReward } from './items.ts';
import type { Session } from './session.ts';

/** 混沌加工数值默认从 100% 起算。 */
const DEFAULT_CHAOS_VALUE_PERCENT = 100;
/** 普通混沌加工最高 150%，史诗混沌加工最高 200%。 */
const CHAOS_VALUE_CAP_PERCENT = 150;
const EPIC_CHAOS_VALUE_CAP_PERCENT = 200;
/** 单件装备最多 4 个宝石孔。 */
const MAX_SOCKET_COUNT = 4;

interface CraftingOperationBase { name: string; materials: ItemReward[] }
interface ChaosCraftingOperation extends CraftingOperationBase { costPerLevel: number; rule: ChaosRule }
/** 融合器「宝石孔」：对未满品质上限的装备逐个开孔，每次增加 1 孔。 */
interface SocketCraftingOperation extends CraftingOperationBase { cost: number; socketLimits: number[] }
export interface CraftingCatalog { operations: { chaos: ChaosCraftingOperation; 'epic-chaos': ChaosCraftingOperation; socket: SocketCraftingOperation } }
type CraftingNotice = 'craft-target' | 'craft-incompatible' | 'craft-equipment' | 'craft-socket' | 'craft-epic' | 'craft-needs-chaos' | 'craft-max' | 'craft-money' | 'craft-materials' | 'craft-recipe';
export class CraftingError extends Error {
  readonly notice: CraftingNotice;
  constructor(notice: CraftingNotice) { super('无法进行合成'); this.notice = notice; }
}
export interface CraftingQuote { readonly tier: ChaosTier; readonly target: string; readonly revision: number; readonly cost: number }
export interface RecipeQuote { readonly recipe: string; readonly revision: number; readonly cost: number }
export interface SocketQuote { readonly target: string; readonly revision: number; readonly cost: number }

export function parseCrafting(value: unknown): CraftingCatalog {
  const fail = () => { throw new Error('合成目录无效'); };
  if (!value || typeof value !== 'object') fail();
  const data = value as CraftingCatalog;
  if (!data.operations || Object.keys(data.operations).length !== 3) fail();
  const integer = (n: unknown): n is number => Number.isSafeInteger(n);
  for (const tier of ['chaos', 'epic-chaos'] as const) {
    const op = data.operations[tier];
    if (!op || typeof op.name !== 'string' || !op.name.trim() || !integer(op.costPerLevel) || op.costPerLevel <= 0 || !Array.isArray(op.materials) || op.materials.length !== 4) fail();
    if (op.materials.some(m => !m || typeof m.item !== 'string' || !m.item || !integer(m.quantity) || m.quantity <= 0) || new Set(op.materials.map(m => m.item)).size !== 4) fail();
    const rule = op.rule;
    if (!rule || !integer(rule.levelDiceDivisor) || rule.levelDiceDivisor <= 0 || !integer(rule.levelClampDivisor) || rule.levelClampDivisor <= 0) fail();
    for (const pair of [rule.valueDelta, rule.valueBounds]) if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(integer) || pair[0] > pair[1]) fail();
    if (rule.valueBounds[0] !== 0 || rule.valueBounds[1] !== (tier === 'chaos' ? CHAOS_VALUE_CAP_PERCENT : EPIC_CHAOS_VALUE_CAP_PERCENT)) fail();
  }
  const socket = data.operations.socket;
  if (!socket || typeof socket.name !== 'string' || !socket.name.trim() || !Array.isArray(socket.materials) || socket.materials.length !== 2) fail();
  if (socket.materials.some(m => !m || typeof m.item !== 'string' || !m.item || !integer(m.quantity) || m.quantity <= 0) || new Set(socket.materials.map(m => m.item)).size !== 2) fail();
  if (!integer(socket.cost) || socket.cost <= 0) fail();
  if (!Array.isArray(socket.socketLimits) || socket.socketLimits.length !== 5 || !socket.socketLimits.every(n => integer(n) && n >= 1 && n <= MAX_SOCKET_COUNT)) fail();
  return data;
}
export function validateCrafting(catalog: CraftingCatalog, items: ItemCatalog): void {
  for (const op of Object.values(catalog.operations)) for (const material of op.materials)
    if (!items.items[material.item] || items.items[material.item].equipment || items.items[material.item].pickup) throw new Error(`合成材料不存在：${material.item}`);
}

/** 先核对装备、材料和费用，确认时重新核对，再一次性提交给会话。 */
export class EquipmentCrafting {
  readonly session: Session; readonly catalog: CraftingCatalog;
  private readonly blocked: ReadonlySet<string>;
  constructor(session: Session, catalog: CraftingCatalog) { this.session = session; this.catalog = catalog; this.blocked = blockedNormalAcquisitionIds(session.bag.catalog); }
  /**
   * 配方书配方只有学会后可见、可合成；常备配方默认排除结果是保留道具或剧情装备的条目，
   * 但原版常备配方可以显式标记 `allowReservedResult`，按原版允许用正常材料合成。
   * 配方书本身通过 `reservedDrops` 独立通道获得，学会后合成是它的正常用途。
   */
  private available(id: string, recipe: ItemRecipe, learned: readonly string[] = this.session.bag.learnedRecipes): boolean {
    return recipe.book ? learned.includes(id) : recipe.allowReservedResult === true || !this.blocked.has(recipe.result);
  }
  recipe(id: string): ItemRecipe | undefined {
    const recipe = this.session.bag.catalog.recipes[id];
    return recipe && this.available(id, recipe) ? recipe : undefined;
  }
  /** 配方书配方只有学会后才进入列表；常备配方若结果是保留道具则继续隐藏。 */
  availableRecipes(): { id: string; recipe: ItemRecipe }[] {
    const learned = this.session.bag.learnedRecipes;
    return Object.entries(this.session.bag.catalog.recipes)
      .filter(([id, recipe]) => this.available(id, recipe, learned))
      .map(([id, recipe]) => ({ id, recipe }));
  }
  recipeQuote(id: string): RecipeQuote {
    const bag = this.session.bag, recipe = bag.catalog.recipes[id];
    if (!recipe || !this.available(id, recipe)) throw new CraftingError('craft-recipe');
    if (recipe.materials.some(m => bag.count(m.item) < m.quantity)) throw new CraftingError('craft-materials');
    if (this.session.money < recipe.cost) throw new CraftingError('craft-money');
    return { recipe: id, revision: bag.revision, cost: recipe.cost };
  }
  recipeCommit(quote: RecipeQuote): void {
    const bag = this.session.bag;
    if (bag.revision !== quote.revision) throw new CraftingError('craft-target');
    const current = this.recipeQuote(quote.recipe), recipe = bag.catalog.recipes[current.recipe];
    if (bag.revision !== current.revision) throw new CraftingError('craft-target');
    this.session.atomic(() => {
      // 配方校验按材料条目逐条查数量；重复条目会共用同一份库存，第一次扣完第二次就失败。
      // 必须检查返回值，否则会在少扣材料的情况下照常扣钱并产出成品。
      for (const material of recipe.materials) if (!bag.remove(material.item, material.quantity)) throw new CraftingError('craft-materials');
      this.session.spendMoney(current.cost);
      bag.add(recipe.result, 1);
    }, ['bag', 'coins']);
  }
  targetProblem(tier: ChaosTier, target?: string): CraftingNotice | undefined {
    const bag = this.session.bag, entry = target ? bag.get(target) : undefined;
    if (!entry || !bag.entries.some(e => e.id === target)) return 'craft-target';
    const item = bag.catalog.items[entry.item];
    if (!entry.numbers || !item.equipment || !['weapon', 'armor'].includes(item.priceKind ?? '')) return 'craft-incompatible';
    const chaos = entry.numbers.chaos;
    if (tier === 'chaos') {
      if (chaos?.tier === 'epic-chaos') return 'craft-epic';
      if ((chaos?.valuePercent ?? DEFAULT_CHAOS_VALUE_PERCENT) >= this.catalog.operations.chaos.rule.valueBounds[1]) return 'craft-max';
    } else {
      if (!chaos) return 'craft-needs-chaos';
      if (chaos.tier === 'epic-chaos' && chaos.valuePercent >= this.catalog.operations['epic-chaos'].rule.valueBounds[1]) return 'craft-max';
    }
    return undefined;
  }
  quote(tier: ChaosTier, target?: string): CraftingQuote {
    const problem = this.targetProblem(tier, target); if (problem) throw new CraftingError(problem);
    const bag = this.session.bag, entry = bag.get(target!)!, op = this.catalog.operations[tier], cost = bag.catalog.items[entry.item].level * op.costPerLevel;
    if (op.materials.some(m => bag.count(m.item) < m.quantity)) throw new CraftingError('craft-materials');
    if (this.session.money < cost) throw new CraftingError('craft-money');
    return { tier, target: target!, revision: bag.revision, cost };
  }
  commit(quote: CraftingQuote, random: () => number = Math.random): void {
    const bag = this.session.bag;
    if (bag.revision !== quote.revision) throw new CraftingError('craft-target');
    const current = this.quote(quote.tier, quote.target), entry = bag.get(current.target)!, op = this.catalog.operations[current.tier];
    const chaos = rollChaos(bag.catalog.items[entry.item], entry, current.tier, op.rule, random);
    // Random callbacks and other callers may have changed inventory or money since the first query.
    if (bag.revision !== current.revision) throw new CraftingError('craft-target');
    this.quote(current.tier, current.target);
    this.session.atomic(() => {
      bag.applyChaos(current.target, chaos, current.revision);
      for (const material of op.materials) bag.remove(material.item, material.quantity);
      this.session.spendMoney(current.cost);
    }, ['bag', 'coins']);
  }

  /** 开孔只接受装备类、且当前孔数未到品质上限的实例。 */
  targetSocketProblem(target?: string): CraftingNotice | undefined {
    const bag = this.session.bag, entry = target ? bag.get(target) : undefined;
    if (!entry || !bag.entries.some(e => e.id === target)) return 'craft-target';
    const item = bag.catalog.items[entry.item];
    if (!item.equipment) return 'craft-equipment';
    if (!entry.numbers) return 'craft-incompatible';
    if (entry.numbers.sockets >= this.socketLimit(entry)) return 'craft-socket';
    return undefined;
  }
  /** 当前孔数和该品质的开孔上限；没有生成数值的实例返回 undefined。 */
  socketStatus(target?: string): { current: number; limit: number } | undefined {
    const entry = target ? this.session.bag.get(target) : undefined;
    if (!entry?.numbers) return undefined;
    return { current: entry.numbers.sockets, limit: this.socketLimit(entry) };
  }
  /** 品质上限来自 crafting.json 的 socketLimits，下标是稀有度 0..4。 */
  private socketLimit(entry: ItemInstance): number {
    const rarity = socketRarity(entry, this.session.hero?.catalog);
    return this.catalog.operations.socket.socketLimits[rarity] ?? 1;
  }
  socketQuote(target?: string): SocketQuote {
    const problem = this.targetSocketProblem(target); if (problem) throw new CraftingError(problem);
    const bag = this.session.bag, op = this.catalog.operations.socket;
    if (op.materials.some(m => bag.count(m.item) < m.quantity)) throw new CraftingError('craft-materials');
    if (this.session.money < op.cost) throw new CraftingError('craft-money');
    return { target: target!, revision: bag.revision, cost: op.cost };
  }
  socketCommit(quote: SocketQuote): void {
    const bag = this.session.bag;
    if (bag.revision !== quote.revision) throw new CraftingError('craft-target');
    const current = this.socketQuote(quote.target), entry = bag.get(current.target)!, op = this.catalog.operations.socket;
    const sockets = (entry.numbers?.sockets ?? 0) + 1;
    if (sockets > this.socketLimit(entry)) throw new CraftingError('craft-socket');
    // 与混沌合成相同的二次核对口径：报价后目标、材料或金币可能已经变化。
    if (bag.revision !== current.revision) throw new CraftingError('craft-target');
    this.socketQuote(current.target);
    this.session.atomic(() => {
      bag.applySockets(current.target, sockets, current.revision);
      for (const material of op.materials) bag.remove(material.item, material.quantity);
      this.session.spendMoney(current.cost);
    }, ['bag', 'coins']);
  }
}


/** 品级对应的稀有度档；与原版 `ITEMGRADEBASE[grade].+4` 同一来源。 */
function socketRarity(entry: ItemInstance, stats: CharacterStatsCatalog | undefined): number {
  const grade = entry.numbers?.grade ?? DEFAULT_EQUIPMENT_GRADE;
  return stats?.equipment[entry.item]?.gradeVariants?.[grade]?.rarity
    ?? stats?.grades?.find(value => value.index === grade)?.rarity ?? 0;
}
