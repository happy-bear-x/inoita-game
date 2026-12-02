import type { EquipmentGradeSeed } from './item-stats.ts';
import { equipmentLevel, type EquipmentChaos } from './chaos-equipment.ts';
import { ItemApplicationError, ITEM_NOTICE_TEXT, type ItemNotice } from './item-application.ts';
import { SHORTCUT_ENTRY_COUNT, dedupeSkillShortcuts, type ShortcutRow } from './shortcut-bar.ts';
import { INVENTORY_POUCHES, INVENTORY_SIDE_FILTERS, organizedCells, organizedInventory, pouchFor, type InventoryPouch, type InventoryView } from './inventory.ts';
import type { StoryItem } from './story-interface.ts';
import type { EnhancementOdds } from './enhancement.ts';
import { EQUIPMENT_SLOTS, USE_HANDLING, USE_INTERFACE_ONLY, USE_NOT_IMPLEMENTED, unimplementedItemUse, type Equipment, type EquipmentSlot, type ItemCatalog, type ItemInstance, type ItemResult } from './items.ts';

const emptyCatalog: ItemCatalog = { items: {}, startingEquipment: {}, startingInventory: [], startingShortcut: '', dualWieldClasses: [], merchantItems: [], classSkills: {}, recipes: {} };
const CHAOS_VALUE_PERCENT_MAX = 200;
const CHAOS_LEVEL_OFFSET_LIMIT = 127;
const copy = (entry: ItemInstance): ItemInstance => structuredClone(entry);
export interface BagRules {
  initialize(entry: ItemInstance, drop?: { grade?: EquipmentGradeSeed; sockets?: boolean }): void;
  equipProblem(entry: ItemInstance): string | undefined;
  targetProblem(source: ItemInstance, target: ItemInstance): ItemNotice | undefined;
  applyUse(source: ItemInstance, target: ItemInstance | undefined, skill?: string, memberId?: string): string | void;
  enchant?: (source: ItemInstance, target: ItemInstance, random: () => number) => { level: number; message: string; notice?: ItemNotice };
  odds?: (source: ItemInstance, target: ItemInstance) => EnhancementOdds | undefined;
}

export interface SkillUnlockRules {
  has(skill: string): boolean;
  unlock(skill: string): string;
  atomic<T>(operation: () => T): T;
}

export interface BagState {
  instances: ItemInstance[];
  pouches: Record<InventoryPouch, (string | undefined)[]>;
  allCells: (string | undefined)[];
  pinnedItems: Record<InventoryView, string[]>;
  worn: Equipment;
  companionEquipment: [string, Equipment][];
  retiredEquipment?: [string, Equipment][];
  serial: number;
  shortcuts: [string, ShortcutRow][];
  recipes: string[];
}

function emptyPinnedItems(): Record<InventoryView, Set<string>> {
  return Object.fromEntries(INVENTORY_SIDE_FILTERS.map(view => [view, new Set<string>()])) as Record<InventoryView, Set<string>>;
}

/** 校验全部页、分类袋与固定表的双写一致性（进出边界自动调用）。 */
export function verifyBagState(state: BagState, catalog: ItemCatalog): void {
  const knownItems = Object.keys(catalog.items).length > 0;
  if (!Number.isSafeInteger(state.serial) || state.serial < 0) throw new Error('背包物品序号无效');
  const ids = new Set<string>();
  const storyIds = new Set<string>();
  for (const entry of state.instances) {
    if (!entry.id || ids.has(entry.id) || !entry.item || knownItems && !catalog.items[entry.item] || !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) throw new Error('背包物品引用或数量无效');
    if (entry.locked !== undefined && typeof entry.locked !== 'boolean') throw new Error('装备锁定状态无效');
    if (entry.lootLevel !== undefined && (!Number.isSafeInteger(entry.lootLevel) || entry.lootLevel < 1 || entry.lootLevel > 105 || catalog.items[entry.item]?.use?.kind !== 'box' || entry.quantity !== 1)) throw new Error('封印盒掉落等级无效');
    if (entry.locked && knownItems && !catalog.items[entry.item]?.equipment) throw new Error('只有装备可以上锁');
    ids.add(entry.id);
    if (catalog.items[entry.item]?.equipment?.locked) storyIds.add(entry.id);
    for (const gem of entry.gems) if (knownItems && !catalog.items[gem]) throw new Error('背包宝石引用无效');
  }
  const loose = new Set<string>();
  for (const row of Object.values(state.pouches)) for (const id of row) if (id != null) {
    if (!ids.has(id) || loose.has(id)) throw new Error('背包格位引用无效');
    if (storyIds.has(id)) throw new Error('剧情专属装备不能放入背包');
    loose.add(id);
  }
  const all = state.allCells.filter((id): id is string => id != null);
  if (new Set(all).size !== all.length || all.some(id => !loose.has(id)) || all.length !== loose.size) throw new Error('全部页与分类袋的物品不一致');
  const pinned = state.pinnedItems;
  if (!pinned || typeof pinned !== 'object' || Array.isArray(pinned)) throw new Error('背包固定格位引用无效');
  for (const key of Object.keys(pinned)) if (!(INVENTORY_SIDE_FILTERS as readonly string[]).includes(key)) throw new Error('背包固定格位引用无效');
  for (const view of INVENTORY_SIDE_FILTERS) {
    const row = (pinned as Record<string, unknown>)[view];
    if (!Array.isArray(row)) throw new Error('背包固定格位引用无效');
    const present = new Set((view === 'all' ? state.allCells : state.pouches[view]).filter((id): id is string => id != null));
    const seen = new Set<string>();
    for (const id of row) {
      if (typeof id !== 'string' || !present.has(id) || seen.has(id)) throw new Error('背包固定格位引用无效');
      seen.add(id);
    }
  }
  const equipped = new Set<string>();
  for (const equipment of [state.worn, ...state.companionEquipment.map(([, equipment]) => equipment)]) {
    for (const [slot, id] of Object.entries(equipment)) {
      if (id === undefined) continue;
      if (!ids.has(id) || loose.has(id) || equipped.has(id)) throw new Error('背包装备引用无效');
      equipped.add(id);
      if (!knownItems) continue;
      const entry = state.instances.find(value => value.id === id)!, rule = catalog.items[entry.item]?.equipment;
      // 存档里的槽位必须与物品定义匹配；双持武器可以放副手，戒指可以放饰品槽。
      const fits = !!rule && (rule.slot === slot || (slot === 'off-hand' && rule.dualWield) || (slot === 'accessory' && rule.slot === 'ring'));
      if (!fits) throw new Error('装备槽位与物品不匹配');
      // 双手主手时副手必须为空，否则换装外观会找不到对应姿态。
      if (slot === 'main-hand' && rule.twoHanded && equipment['off-hand'] !== undefined) throw new Error('双手武器不能同时占用副手');
    }
  }
  if (ids.size !== loose.size + equipped.size) throw new Error('背包存在无归属的物品');
  for (const recipe of state.recipes) if (knownItems && !catalog.recipes[recipe]) throw new Error('背包配方引用不存在');
}

/** 同 id、同绑定技能的书仍可叠成一格；其余单件状态会阻止合并。 */
function instanceStackKey(entry: ItemInstance): string | undefined {
  if (entry.locked || entry.lootLevel !== undefined || entry.numbers !== undefined || entry.enhancement > 0 || entry.gems.length > 0) return undefined;
  return `${entry.item}\u0000${entry.skill ?? ''}`;
}
function stackKey(item: string, skill?: string): string {
  return `${item}\u0000${skill ?? ''}`;
}
/** Inventory operations own both loose items and equipped instances. */
export class Bag {
  readonly catalog: ItemCatalog;
  readonly classId: string;
  private readonly instances = new Map<string, ItemInstance>();
  private pouches: Record<InventoryPouch, (string | undefined)[]> = { weapon: [], armor: [], consumable: [], material: [], quest: [] };
  private all: (string | undefined)[] = [];
  private pinned = emptyPinnedItems();
  private worn: Equipment = {};
  private readonly companionEquipment = new Map<string, Equipment>();
  private readonly retiredEquipment = new Map<string, Equipment>();
  private serial = 0;
  private changed: () => void;
  private readonly shortcuts = new Map<string, ShortcutRow>();
  revision = 0;
  private recipeBook = new Set<string>();
  get learnedRecipes(): string[] { return [...this.recipeBook]; }
  lastResult?: Readonly<ItemResult>;
  private rules?: BagRules;
  private skillUnlocks?: SkillUnlockRules;
  private countsCache?: { revision: number; value: Map<string, number> };
  private countsRebuilds = 0;

  constructor(changed: () => void, catalog: ItemCatalog = emptyCatalog, classId = '', seed: 'none' | 'game' = 'none', rules?: BagRules) {
    this.catalog = catalog; this.classId = classId; this.changed = changed; this.rules = rules;
    if (seed !== 'none') {
      for (const entry of catalog.startingInventory) this.add(entry.item, entry.quantity);
      this.all = this.orderedIds();
      for (const [slot, item] of Object.entries(catalog.startingEquipment[classId] ?? {})) {
        const entry = this.create(item!), step = this.equipStep(entry, slot as EquipmentSlot, 'player', classId, undefined, true);
        // 初始装备也走同一套槽位与主副手判定，避免内容写出双手加副手的非法组合。
        if (step.problem) { this.instances.delete(entry.id); throw new Error(`初始装备无效：${step.problem}`); }
        this.worn = step.next!;
      }
    }
  }

  setSkillUnlockRules(rules: SkillUnlockRules): void { this.skillUnlocks = rules; }
  private unsealSkill(source: ItemInstance, random: () => number): ItemResult {
    const unlocks = this.skillUnlocks;
    if (!unlocks) throw new Error('佣兵技能解锁尚未就绪');
    const classId = this.catalog.items[source.item].use!.classId!;
    const skills = (this.catalog.classSkills[classId] ?? []).filter(id => !unlocks.has(id));
    if (!skills.length) throw new Error('本职业技能已全部解锁');
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('随机结果无效');
    const skill = skills[Math.floor(value * skills.length)]!;
    return unlocks.atomic(() => {
      const message = unlocks.unlock(skill);
      this.consume(source.id);
      const result: ItemResult = { kind: 'unseal', message, rewards: [], classId, skill };
      this.lastResult = result; this.notify(); return result;
    });
  }
  verifyConsistency(): void { verifyBagState(this.snapshot(), this.catalog); }
  captureState(): BagState {
    const state = this.snapshot();
    verifyBagState(state, this.catalog);
    return state;
  }
  /** 内部回滚路径专用：跳过校验以免掩盖外层异常。 */
  restoreUnchecked(state: BagState): void { this.writeState(structuredClone(state)); }
  restoreState(state: BagState): void {
    const restored = structuredClone(state);
    verifyBagState(restored, this.catalog);
    this.writeState(restored);
  }

  private snapshot(): BagState {
    return structuredClone({
      instances: [...this.instances.values()], pouches: this.pouches, allCells: this.all,
      pinnedItems: Object.fromEntries(INVENTORY_SIDE_FILTERS.map(view => [view, [...this.pinned[view]]])) as Record<InventoryView, string[]>, worn: this.worn,
      companionEquipment: [...this.companionEquipment], retiredEquipment: [...this.retiredEquipment], serial: this.serial, shortcuts: [...this.shortcuts], recipes: [...this.recipeBook]
    });
  }
  private writeState(restored: BagState): void {
    this.instances.clear(); for (const entry of restored.instances) this.instances.set(entry.id, entry);
    this.pouches = Object.fromEntries(Object.entries(restored.pouches).map(([view, cells]) => [view, cells.map(id => id ?? undefined)])) as BagState['pouches'];
    this.all = restored.allCells.map(id => id ?? undefined); this.worn = restored.worn; this.serial = restored.serial;
    this.pinned = Object.fromEntries(INVENTORY_SIDE_FILTERS.map(view => [view, new Set(restored.pinnedItems[view])])) as Record<InventoryView, Set<string>>;
    this.companionEquipment.clear(); for (const [owner, equipment] of restored.companionEquipment) this.companionEquipment.set(owner, equipment);
    this.retiredEquipment.clear(); for (const [owner, equipment] of restored.retiredEquipment ?? []) this.retiredEquipment.set(owner, equipment);
    this.shortcuts.clear(); for (const [owner, row] of restored.shortcuts) this.shortcuts.set(owner, row);
    this.recipeBook = new Set(restored.recipes); this.lastResult = undefined;
    // Invalidate equipment operations prepared before the checkpoint was restored.
    this.revision++;
  }
  /** 实例所在袋的格位表。实例不存在时没有袋；穿在身上的实例有袋但不在格里，见 `cellOf`。 */
  private cellsOf(id: string): (string | undefined)[] | undefined {
    const entry = this.instances.get(id);
    return entry ? this.pouches[pouchFor(this.catalog.items[entry.item])] : undefined;
  }
  /** 实例在它自己袋里的格位号；不在背包里（未知实例或穿在身上）返回 -1。 */
  private cellOf(id: string): number { return this.cellsOf(id)?.indexOf(id) ?? -1; }
  /** 去掉袋尾多余的空格：格数只由最大已用格位决定，否则一次远距离落格会把滚动区永久撑长。 */
  private trim(cells: (string | undefined)[]): void {
    while (cells.length && cells[cells.length - 1] === undefined) cells.pop();
  }
  /** 剧情装备离身即销毁；普通物品在全部与所属分类分别填第一个空位。 */
  private put(id: string): void {
    const entry = this.instances.get(id);
    if (entry && this.catalog.items[entry.item]?.equipment?.locked) { this.instances.delete(id); return; }
    for (const cells of [this.all, this.cellsOf(id)!]) {
      const free = cells.indexOf(undefined);
      if (free < 0) cells.push(id); else cells[free] = id;
    }
  }
  /** 物品离开背包时，两套格位都留空，其他物品保持位置。 */
  private clearCells(id: string): void {
    for (const cells of [this.all, this.cellsOf(id)]) {
      const cell = cells?.indexOf(id) ?? -1;
      if (cells && cell >= 0) { cells[cell] = undefined; this.trim(cells); }
    }
    // 物品离开格位后不再固定：固定只属于还在背包里的实例。
    for (const view of INVENTORY_SIDE_FILTERS) this.pinned[view].delete(id);
  }
  /** 五个袋依次拼接的紧凑 id 列表，即背包里所有散装物品的次序。 */
  private orderedIds(): string[] {
    return INVENTORY_POUCHES.flatMap(pouch => this.pouches[pouch].filter((id): id is string => id !== undefined));
  }
  get entries(): ItemInstance[] { return this.orderedIds().map(id => copy(this.instances.get(id)!)); }
  get allCells(): (ItemInstance | undefined)[] {
    return this.all.map(id => id === undefined ? undefined : copy(this.instances.get(id)!));
  }
  /** 五个袋各自的格位视图：下标是该袋自己的格位号，空格是 undefined。界面逐格读它。 */
  get pouchCells(): Record<InventoryPouch, (ItemInstance | undefined)[]> {
    const view = (cells: (string | undefined)[]) => cells.map(id => { const entry = id ? this.instances.get(id) : undefined; return entry ? copy(entry) : undefined; });
    return {
      weapon: view(this.pouches.weapon), armor: view(this.pouches.armor), consumable: view(this.pouches.consumable),
      material: view(this.pouches.material), quest: view(this.pouches.quest)
    };
  }
  get equipment(): Equipment { return { ...this.worn }; }
  equipmentFor(owner = 'player'): Equipment { return { ...(owner === 'player' ? this.worn : this.companionEquipment.get(owner) ?? {}) }; }
  /** 直接创建并穿上一件装备；同样受槽位、职业、等级与主副手规则约束。 */
  addEquipped(item: string, slot: EquipmentSlot, owner: string, classId: string, level?: number): string {
    if (!this.catalog.items[item]?.equipment) throw new Error('初始装备不存在');
    const entry = this.create(item), step = this.equipStep(entry, slot, owner, classId, level, true);
    if (step.problem) { this.instances.delete(entry.id); throw new Error(step.problem); }
    // 统一由提交入口处理被挤下的旧装备，避免它既不在背包也不在装备表里。
    this.commitEquipment(step.next!, owner);
    return entry.id;
  }
  removeOwner(owner: string, returnEquipment: boolean, retireEquipment = false): void {
    if (owner === 'player') throw new Error('主角不能移出队伍');
    const equipment = this.companionEquipment.get(owner);
    this.shortcuts.delete(owner);
    if (!equipment) { this.notify(); return; }
    this.companionEquipment.delete(owner);
    // 剧情伙伴会随剧本反复离队、归队。记住离队时的装备表，归队时按实例穿回，
    // 既不复制新装备，也不会误穿玩家背包里的同名物品。
    if (retireEquipment) this.retiredEquipment.set(owner, Object.fromEntries(Object.entries(equipment).filter(([, id]) =>
      id && !this.catalog.items[this.instances.get(id)!.item]?.equipment?.locked)));
    for (const id of Object.values(equipment)) {
      if (!id) continue;
      if (returnEquipment) this.put(id); else this.instances.delete(id);
    }
    this.notify();
  }
  /** 取出剧情伙伴上次离队时的装备表；没有记录时返回 undefined。 */
  takeRetiredEquipment(owner: string): Equipment | undefined {
    const equipment = this.retiredEquipment.get(owner);
    if (!equipment) return undefined;
    this.retiredEquipment.delete(owner);
    return { ...equipment };
  }
  /**
   * 该角色的十二格快捷栏。这一行还不存在时用 `defaults` 铺开并记下来——铺开前后的可见内容
   * 完全一样，所以这里不通知订阅者；默认值只在第一次读到时算一次，之后这一行就是权威数据。
   * 读取与落格都由 `shortcut-bar.ts` 的 `ShortcutBar` 经手，界面不直接拿它。
   */
  ensureShortcuts(owner: string, defaults: ShortcutRow): ShortcutRow {
    const existing = this.shortcuts.get(owner);
    if (existing) return structuredClone(existing);
    const row = structuredClone(defaults); this.shortcuts.set(owner, row); return structuredClone(row);
  }
  /** 写入整行快捷栏并通知订阅者。 */
  setShortcuts(owner: string, row: ShortcutRow): void {
    if (row.length !== SHORTCUT_ENTRY_COUNT) throw new Error('快捷栏格数无效');
    this.shortcuts.set(owner, dedupeSkillShortcuts(row)); this.notify();
  }
  /**
   * 分类计数按 revision 缓存：背包没变时同一份 Map 直接复用。
   * `count()` 和 `observeChanges` 会在一次通知里按物品反复读它，重建整张 Map 是 O(n²) 的根。
   */
  get counts(): ReadonlyMap<string, number> {
    const cached = this.countsCache;
    if (cached && cached.revision === this.revision) return cached.value;
    const value = new Map<string, number>();
    for (const id of this.orderedIds()) { const entry = this.instances.get(id)!; value.set(entry.item, (value.get(entry.item) ?? 0) + entry.quantity); }
    this.countsCache = { revision: this.revision, value };
    this.countsRebuilds++;
    return value;
  }
  count(item: string): number { return this.counts.get(item) ?? 0; }
  get(id: string): ItemInstance | undefined { const entry = this.instances.get(id); return entry && copy(entry); }
  private create(item: string, skill?: string): ItemInstance {
    if (this.catalog.items[item]?.pickup) throw new Error('该物品在地面拾取时生效');
    const entry: ItemInstance = { id: `owned-${++this.serial}`, item, quantity: 1, enhancement: 0, gems: [], ...(skill ? { skill } : {}) };
    this.rules?.initialize(entry);
    this.instances.set(entry.id, entry); return entry;
  }
  /** Called by the session's pickup/quest notification batch; notification belongs to its caller. */
  add(item: string, quantity = 1, skill?: string): void {
    if (this.catalog.items[item]?.equipment?.locked) throw new Error('剧情专属装备不能放入背包');
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('物品数量必须为正整数');
    if (Object.keys(this.catalog.items).length && !this.catalog.items[item]) throw new Error('物品定义不存在');
    if (this.catalog.items[item]?.pickup) throw new Error('该物品在地面拾取时生效');
    this.revision++;
    const stackable = this.catalog.items[item]?.stackable ?? true;
    if (stackable) {
      const key = stackKey(item, skill), existing = this.orderedIds().map(id => this.instances.get(id)!).find(entry => instanceStackKey(entry) === key);
      if (existing) { existing.quantity += quantity; return; }
      const entry = this.create(item, skill); entry.quantity = quantity; this.put(entry.id);
    } else for (let index = 0; index < quantity; index++)this.put(this.create(item, skill).id);
  }
  /** Resolve a ground item's modifiers when it drops; collecting it keeps this result. */
  prepareDrop(item: string, drop?: { grade?: EquipmentGradeSeed; sockets?: boolean; lootLevel?: number }): ItemInstance {
    if (!this.catalog.items[item]) throw new Error('物品定义不存在');
    const entry: ItemInstance = { id: `ground-${++this.serial}`, item, quantity: 1, enhancement: 0, gems: [] };
    if (drop?.lootLevel !== undefined) entry.lootLevel = drop.lootLevel;
    this.rules?.initialize(entry, drop);
    return copy(entry);
  }
  receiveDrop(prepared: ItemInstance): void {
    if (!this.catalog.items[prepared.item] || this.catalog.items[prepared.item].pickup || prepared.quantity !== 1) throw new Error('地面物品无效');
    if (this.catalog.items[prepared.item].equipment?.locked) throw new Error('剧情专属装备不能放入背包');
    if (this.catalog.items[prepared.item].stackable && instanceStackKey(prepared) !== undefined) { this.add(prepared.item, prepared.quantity, prepared.skill); return; }
    const entry = { ...copy(prepared), id: `owned-${++this.serial}` };
    this.instances.set(entry.id, entry); this.put(entry.id); this.revision++;
  }
  remove(item: string, quantity: number): boolean {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || this.count(item) < quantity) return false;
    // 按五个袋的顺序直接读实例引用，顺序语义不变；不再为拿 id/数量深拷贝整包散装实例。
    for (const id of this.orderedIds()) {
      const entry = this.instances.get(id);
      if (!entry || entry.item !== item) continue;
      const used = Math.min(quantity, entry.quantity); this.consume(id, used); quantity -= used; if (!quantity) break;
    }
    return true;
  }
  private consume(id: string, quantity = 1): void {
    const entry = this.instances.get(id)!;
    const emptied = entry.quantity <= quantity;
    entry.quantity -= quantity;
    if (!entry.quantity) {
      this.clearCells(id);
      this.instances.delete(id);
    }
    const cached = this.countsCache, wasCurrent = cached !== undefined && cached.revision === this.revision;
    this.revision++;
    // counts 缓存按条目增量更新：只搬这一条，避免每次喝药/出售都重建整张 Map。
    if (wasCurrent) {
      const value = new Map(cached.value), remaining = (value.get(entry.item) ?? 0) - quantity;
      if (remaining > 0) value.set(entry.item, remaining); else value.delete(entry.item);
      this.countsCache = { revision: this.revision, value };
    }
    // 库存见底就把快捷栏里的这瓶药水一起撤掉，只清物品格，技能格不动。
    if (emptied && !this.orderedIds().some(other => this.instances.get(other)?.item === entry.item))
      for (const row of this.shortcuts.values())
        row.forEach((slot, index) => { if (slot?.kind === 'item' && slot.id === entry.item) row[index] = null; });
  }
  private notify(): void { this.revision++; this.changed(); }
  /**
   * 同时整理六个页面：按分类及中文自然名称排序。玩家手动摆过的物品留在原格号，
   * 其余物品排序后填进剩下的格号；没有固定物品的页面仍收拢空位。
   * 顺序与空位都没变就不通知更新。
   */
  organize(items: Readonly<Record<string, StoryItem>> = this.catalog.items): void {
    const ranks = new Map(organizedInventory(this.counts, items).map(([item], index) => [item, index]));
    const compare = (left: string, right: string) => {
      const a = this.instances.get(left)!.item, b = this.instances.get(right)!.item;
      return INVENTORY_POUCHES.indexOf(pouchFor(this.catalog.items[a])) - INVENTORY_POUCHES.indexOf(pouchFor(this.catalog.items[b])) ||
        ranks.get(a)! - ranks.get(b)!;
    };
    let changed = false;
    for (const target of INVENTORY_SIDE_FILTERS) {
      const cells = target === 'all' ? this.all : this.pouches[target];
      const sorted = organizedCells(cells, this.pinned[target], compare);
      if (sorted.length === cells.length && sorted.every((id, index) => id === cells[index])) continue;
      if (target === 'all') this.all = sorted; else this.pouches[target] = sorted;
      changed = true;
    }
    if (changed) this.notify();
  }
  /** 目标格为空则移入、非空则互换，仅修改对应视图格位。 */
  placeInCell(id: string, view: InventoryView, cell: number): boolean {
    const entry = this.instances.get(id);
    if (!entry) return false;
    const own = pouchFor(this.catalog.items[entry.item]);
    if (view !== 'all' && own !== view) return false;
    const cells = view === 'all' ? this.all : this.pouches[view], from = cells.indexOf(id);
    if (from < 0 || !Number.isInteger(cell) || cell < 0) return false;
    if (from === cell) return false;
    while (cells.length <= cell) cells.push(undefined);
    const occupant = cells[cell];
    cells[cell] = id; cells[from] = occupant;
    this.trim(cells);
    // 只固定玩家直接拖动的这件；被换走的对方解除固定，重新参与整理。
    if (occupant !== undefined) this.pinned[view].delete(occupant);
    this.pinned[view].add(id);
    this.notify(); return true;
  }
  private slotCandidates(entry: ItemInstance, classId: string, allowLocked: boolean): EquipmentSlot[] {
    const rule = this.catalog.items[entry.item]?.equipment;
    // 剧情装备只由内容入口创建；创建时不按玩家职业卡，普通装备仍要求职业匹配。
    if (!rule || (rule.locked && !allowLocked) || (!rule.locked && !rule.classes.includes(classId))) return [];
    const slots = [rule.slot];
    if (rule.dualWield && this.catalog.dualWieldClasses.includes(classId)) slots.push('off-hand');
    if (rule.slot === 'ring') slots.push('accessory');
    return slots;
  }
  slotsFor(id: string, classId = this.classId): EquipmentSlot[] {
    const entry = this.instances.get(id);
    return entry ? this.slotCandidates(entry, classId, false) : [];
  }
  /** 这件物品能装备且当前为空的槽位；没有空位时返回 undefined。 */
  emptyEquipSlot(id: string, owner = 'player', classId = this.classId, level?: number): EquipmentSlot | undefined {
    const equipment = this.equipmentFor(owner);
    return this.equippableSlots(id, owner, classId, level).find(slot => !equipment[slot]);
  }

  /** 这件物品实际可装备的槽位；职业、等级或槽位规则不满足的会被过滤掉。 */
  equippableSlots(id: string, owner = 'player', classId = this.classId, level?: number): EquipmentSlot[] {
    return this.slotsFor(id, classId).filter(slot => this.planEquipStep(id, slot, owner, classId, level).problem === undefined);
  }

  /**
   * 只读的装备判定：可以装备时返回 undefined，否则返回不能装备的原因。
   * 与 `planEquip` 共用同一次计算，界面用它禁用按钮并显示原因，不复制规则。
   * 人物等级限制由 `rules.equipProblem` 给出；伙伴没有规则对象，改用 `level` 参数。
   */
  equipProblem(id: string, slot: EquipmentSlot, owner = 'player', classId = this.classId, level?: number): string | undefined {
    return this.planEquipStep(id, slot, owner, classId, level).problem;
  }
  /**
   * 槽位、职业、等级与主副手关系的唯一判定入口。
   * 背包里的装备和直接创建的初始/剧情装备共用它，不再各写一份规则。
   */
  private equipStep(entry: ItemInstance, slot: EquipmentSlot, owner: string, classId: string, level?: number, allowLocked = false): { next?: Equipment; problem?: string } {
    if (!this.slotCandidates(entry, classId, allowLocked).includes(slot)) return { problem: '该物品不能装备在此位置' };
    const problem = owner === 'player' ? this.rules?.equipProblem(entry) :
      level !== undefined && equipmentLevel(this.catalog.items[entry.item], entry) > level ? `需要等级 ${equipmentLevel(this.catalog.items[entry.item], entry)}` : undefined;
    if (problem) return { problem };
    const rule = this.catalog.items[entry.item].equipment!;
    const next = { ...this.equipmentFor(owner), [slot]: entry.id };
    if (slot === 'main-hand' && rule.twoHanded) delete next['off-hand'];
    if (slot === 'off-hand') {
      const mainId = next['main-hand'];
      if (mainId && this.catalog.items[this.instances.get(mainId)!.item].equipment?.twoHanded) delete next['main-hand'];
      // 双手主手被清掉后，副手武器同样失去「单手主武器」前提。
      if (rule.dualWield && !next['main-hand']) return { problem: '请先装备一件单手主武器' };
    }
    if (!allowLocked) { const problem = this.equipmentChangeProblem(next, owner); if (problem) return { problem }; }
    return { next };
  }

  private equipmentChangeProblem(next: Equipment, owner: string): string | undefined {
    for (const [slot, id] of Object.entries(this.equipmentFor(owner))) {
      if (id && next[slot as EquipmentSlot] !== id && this.catalog.items[this.instances.get(id)!.item]?.equipment?.locked)
        return '剧情专属装备只能由剧情移除';
    }
  }
  private planEquipStep(id: string, slot: EquipmentSlot, owner: string, classId: string, level?: number, forStory = false): { next?: Equipment; problem?: string } {
    const entry = this.instances.get(id);
    if (!entry || this.cellOf(id) < 0) return { problem: '该物品不能装备在此位置' };
    return this.equipStep(entry, slot, owner, classId, level, forStory);
  }
  planEquip(id: string, slot: EquipmentSlot, owner = 'player', classId = this.classId, level?: number): Equipment {
    const step = this.planEquipStep(id, slot, owner, classId, level);
    if (step.problem) throw new Error(step.problem);
    return step.next!;
  }
  planUnequip(slot: EquipmentSlot, owner = 'player'): Equipment {
    const step = this.planUnequipStep(slot, owner);
    if (step.problem) throw new Error(step.problem);
    return step.next!;
  }

  unequipProblem(slot: EquipmentSlot, owner = 'player'): string | undefined { return this.planUnequipStep(slot, owner).problem; }
  /** 剧情命令可以移除剧情装备；玩家操作使用 planUnequip / unequip。 */
  unequipForStory(slot: EquipmentSlot, owner = 'player'): void {
    const step = this.planUnequipStep(slot, owner, true);
    if (step.problem) throw new Error(step.problem);
    this.commitEquipment(step.next!, owner);
  }
  private planUnequipStep(slot: EquipmentSlot, owner: string, forStory = false): { next?: Equipment; problem?: string } {
    const current = this.equipmentFor(owner);
    if (!current[slot]) return { problem: '此装备槽为空' };
    const next = { ...current }; delete next[slot];
    if (slot === 'main-hand' && next['off-hand']) {
      const off = this.catalog.items[this.instances.get(next['off-hand']!)!.item];
      if (off.equipment?.dualWield) delete next['off-hand'];
    }
    const problem = forStory ? undefined : this.equipmentChangeProblem(next, owner);
    return problem ? { problem } : { next };
  }
  equip(id: string, slot: EquipmentSlot, owner = 'player', classId = this.classId, level?: number): void { this.commitEquipment(this.planEquip(id, slot, owner, classId, level), owner); }

  equipForStory(id: string, slot: EquipmentSlot, owner = 'player', classId = this.classId, level?: number): void {
    const step = this.planEquipStep(id, slot, owner, classId, level, true);
    if (step.problem) throw new Error(step.problem);
    this.commitEquipment(step.next!, owner);
  }
  unequip(slot: EquipmentSlot, owner = 'player'): void { this.commitEquipment(this.planUnequip(slot, owner), owner); }
  private commitEquipment(next: Equipment, owner = 'player'): void {
    const oldIds = new Set(Object.values(this.equipmentFor(owner))), newIds = new Set(Object.values(next));
    // 先让新穿上的离开格位、再让换下的回包，换下来的装备就落进新装备腾出的那一格。
    for (const id of newIds) {
      if (!id) continue;
      this.clearCells(id);
    }
    for (const id of oldIds) if (id && !newIds.has(id)) this.put(id);
    if (owner === 'player') this.worn = next; else this.companionEquipment.set(owner, next); this.notify();
  }
  canApply(sourceId: string, targetId: string): boolean {
    const source = this.instances.get(sourceId), target = this.instances.get(targetId);
    if (!source || this.cellOf(sourceId) < 0 || !target || sourceId === targetId) return false;
    const use = this.catalog.items[source.item].use, definition = this.catalog.items[target.item], equipment = definition.equipment;
    if (!use || !equipment) return false;
    if (use.kind === 'enchant') return equipment.enchantable && ((use.target === 'weapon') === (definition.priceKind === 'weapon' || equipment.slot === 'main-hand'));
    if (use.kind === 'socket') return !equipment.locked;
    if (use.kind === 'purify') return !!target.numbers?.chaos;
    return false;
  }
  applicationProblem(sourceId: string, targetId: string): ItemNotice | undefined {
    const source = this.instances.get(sourceId)!, target = this.instances.get(targetId)!, use = this.catalog.items[source.item].use!, definition = this.catalog.items[target.item];
    if (use.kind === 'enchant') {
      if (use.maxLevel && definition.level > use.maxLevel) return 'enchant-level';
      if (use.requiresEnhanced && !target.enhancement) return 'enchant-first';
    }
    if (use.kind === 'socket') {
      if (target.gems.length >= (target.numbers?.sockets ?? definition.equipment!.socketCapacity)) return 'socket-full';
    }
    return this.rules?.targetProblem(source, target);
  }
  /** 界面用：只有当前确实能应用时才返回概率，避免给灰掉的行展示误导数字。 */
  applicationOdds(sourceId: string, targetId: string): EnhancementOdds | undefined {
    const source = this.instances.get(sourceId), target = this.instances.get(targetId);
    if (!source || !target || !this.canApply(sourceId, targetId) || this.applicationProblem(sourceId, targetId)) return undefined;
    return this.rules?.odds?.(source, target);
  }
  targetProblem(sourceId: string, targetId: string): string | undefined {
    if (!this.canApply(sourceId, targetId)) return '请选择可应用的装备';
    const problem = this.applicationProblem(sourceId, targetId);
    return problem ? ITEM_NOTICE_TEXT[problem] : undefined;
  }
  /** 合成在原装备实例上写入混沌属性，保留格位、强化、词条和宝石。 */
  applyChaos(id: string, chaos: EquipmentChaos, expectedRevision: number): void {
    const entry = this.instances.get(id), item = entry ? this.catalog.items[entry.item] : undefined;
    if (this.revision !== expectedRevision || !entry?.numbers || this.cellOf(id) < 0 || !item?.equipment || !['weapon', 'armor'].includes(item.priceKind ?? '')) throw new Error('合成装备已变化');
    if (!['chaos', 'epic-chaos'].includes(chaos.tier) || !Number.isInteger(chaos.valuePercent) || chaos.valuePercent < 0 || chaos.valuePercent > CHAOS_VALUE_PERCENT_MAX || !Number.isInteger(chaos.levelOffset) || Math.abs(chaos.levelOffset) > CHAOS_LEVEL_OFFSET_LIMIT) throw new Error('混沌数值无效');
    entry.numbers.chaos = { ...chaos }; this.notify();
  }

  /** 开孔：写入更高的总孔数；强化、词条和已镶宝石不动。 */
  applySockets(id: string, sockets: number, expectedRevision: number): void {
    const entry = this.instances.get(id), item = entry ? this.catalog.items[entry.item] : undefined;
    if (this.revision !== expectedRevision || !entry?.numbers || this.cellOf(id) < 0 || !item?.equipment) throw new Error('合成装备已变化');
    if (!Number.isSafeInteger(sockets) || sockets < 1 || sockets > 4 || sockets <= entry.numbers.sockets) throw new Error('宝石孔数量无效');
    entry.numbers.sockets = sockets; this.notify();
  }
  use(id: string, target?: string, skill?: string, random: () => number = Math.random, memberId?: string): ItemResult {
    const source = this.instances.get(id);
    if (!source || this.cellOf(id) < 0) throw new Error('物品已不在背包中');
    const definition = this.catalog.items[source.item], use = definition.use;
    if (!use) throw new Error('此物品不能直接使用');
    // 回复、招募和复活由界面入口结算；用途尚未实现的物品保留并说明原因。
    if (USE_HANDLING[use.kind] === 'ui') throw new Error(USE_INTERFACE_ONLY);
    const unimplemented = unimplementedItemUse(source.item, definition);
    if (unimplemented) throw new Error(unimplemented);
    if (use.kind === 'unseal') return this.unsealSkill(source, random);
    if (['enchant', 'socket', 'purify'].includes(use.kind)) {
      if (!target || !this.canApply(id, target)) throw new Error('请选择可应用的装备');
      const problem = this.applicationProblem(id, target);
      if (problem) throw new ItemApplicationError(problem);
    }
    const pick = <T>(choices: T[]): T => {
      const value = random();
      if (!choices.length || !Number.isFinite(value) || value < 0 || value >= 1) throw new Error('随机结果无效');
      return choices[Math.floor(value * choices.length)];
    };
    const learnedSkill = source.skill || skill;
    if (use.kind === 'learn' && (!learnedSkill || (!memberId && !this.catalog.classSkills[this.classId]?.includes(learnedSkill)))) throw new Error('请选择本职业的技能');
    const result: ItemResult = { kind: use.kind, message: `已使用${definition.name}`, rewards: [] };
    const enchantOutcome = use.kind === 'enchant' ? this.rules?.enchant?.(source, this.instances.get(target!)!, random) : undefined;
    const useMessage = this.rules?.applyUse(source, target ? this.instances.get(target) : undefined, learnedSkill, memberId);
    if (useMessage) result.message = useMessage;
    // 每种用途都要有一个 case；新增用途时，default 的 never 兜底会在编译时提示。
    switch (use.kind) {
      // consume 与技能点类由 applyUse 结算；神灯在地图召唤事务中扣除。
      case 'consume': case 'merchant': break;
      case 'enchant': {
        const entry = this.instances.get(target!)!, outcome = enchantOutcome;
        if (outcome) { entry.enhancement = outcome.level; result.message = outcome.message; }
        else { entry.enhancement++; result.message = `${this.catalog.items[entry.item].name} 强化 +${entry.enhancement}`; }
        break;
      }
      case 'socket': { const entry = this.instances.get(target!)!; entry.gems.push(source.item); result.message = `${this.catalog.items[entry.item].name}已镶嵌${definition.name}`; break; }
      case 'purify': { const entry = this.instances.get(target!)!; delete entry.numbers!.chaos; result.message = `${this.catalog.items[entry.item].name}的混沌属性已净化`; break; }
      case 'pack': result.rewards = use.rewards!.map(reward => ({ ...reward })); break;
      case 'box': {
        const rewards = source.lootLevel === undefined ? use.rewards! : use.rewards!.filter(reward => {
          const level = this.catalog.items[reward.item]?.level;
          return level !== undefined && level >= Math.max(1, source.lootLevel! - 15) && level <= source.lootLevel!;
        });
        result.rewards = [{ ...pick(rewards) }]; break;
      }
      case 'recipe': result.recipe = pick(use.recipes!); break;
      case 'learn': result.skill = learnedSkill; break;
      // 界面专用入口已在上方拒绝，这些 case 保持用途检查完整。
      case 'recover-health': case 'regenerate': case 'recruit': case 'revive': throw new Error(USE_INTERFACE_ONLY);
      case 'dungeon': throw new Error(USE_NOT_IMPLEMENTED);
      default: { const missing: never = use.kind; throw new Error(`未处理的物品用途：${missing}`); }
    }
    this.consume(id);
    for (const reward of result.rewards) this.add(reward.item, reward.quantity);
    if (result.recipe) this.recipeBook.add(result.recipe);
    this.lastResult = result; this.notify(); return result;
  }
  /**
   * 把一件装备上的一颗宝石放回背包。
   *
   * 每颗宝石生成时恰好一条词条，`numbers.gemModifiers[i]` 与 `gems[i]` 一一对应；
   * 旧档/损坏档长度不一致时拒绝，避免把错位的数据继续写下去。
   */
  unsocket(targetId: string, index: number): { gemId: string; name: string } {
    const target = this.instances.get(targetId), item = target ? this.catalog.items[target.item] : undefined;
    if (!target || !item?.equipment) throw new Error('装备已不存在');
    if (item.equipment.locked) throw new Error('这件装备已锁定，不能取出宝石');
    if (!Number.isInteger(index) || index < 0 || index >= target.gems.length) throw new Error('宝石孔位无效');
    const modifiers = target.numbers?.gemModifiers;
    if (!target.numbers || !modifiers || modifiers.length !== target.gems.length) throw new Error('宝石数据不完整，无法取出');
    const gemItem = target.gems[index]!, modifier = modifiers[index];
    if (!this.catalog.items[gemItem] || !modifier) throw new Error('宝石数据不完整，无法取出');
    const restored = this.create(gemItem), oldGems = [...target.gems], oldModifiers = modifiers.map(value => ({ ...value }));
    try {
      if (!restored.numbers) restored.numbers = { modifiers: [], gemModifiers: [], magicPercent: 0, sockets: 0, enhancementUses: 0 };
      restored.numbers.modifiers = [{ ...modifier }];
      target.gems.splice(index, 1); modifiers.splice(index, 1); this.put(restored.id);
    } catch (error) {
      target.gems.splice(0, target.gems.length, ...oldGems);
      modifiers.splice(0, modifiers.length, ...oldModifiers);
      this.rollbackRestored(restored.id);
      throw error;
    }
    this.notify();
    return { gemId: restored.id, name: this.catalog.items[gemItem].name };
  }
  /** 用背包里的一颗宝石替换已镶孔；旧宝石按原词条回到背包。 */
  swapGem(targetId: string, index: number, sourceId: string): { removedId: string; name: string } {
    const target = this.instances.get(targetId), targetItem = target ? this.catalog.items[target.item] : undefined;
    const source = this.instances.get(sourceId), sourceItem = source ? this.catalog.items[source.item] : undefined;
    if (!target || !targetItem?.equipment) throw new Error('装备已不存在');
    if (targetItem.equipment.locked) throw new Error('这件装备已锁定，不能替换宝石');
    if (!source || this.cellOf(sourceId) < 0 || sourceItem?.use?.kind !== 'socket') throw new Error('请选择背包中的宝石');
    if (sourceId === targetId) throw new Error('不能把装备当作宝石');
    if (!Number.isInteger(index) || index < 0 || index >= target.gems.length) throw new Error('宝石孔位无效');
    const modifiers = target.numbers?.gemModifiers;
    if (!target.numbers || !modifiers || modifiers.length !== target.gems.length) throw new Error('宝石数据不完整，无法替换');
    const sourceModifiers = source.numbers?.modifiers;
    if (!sourceModifiers || sourceModifiers.length !== 1) throw new Error('宝石数据不完整，无法替换');
    const oldGem = target.gems[index]!, oldModifier = modifiers[index];
    if (!this.catalog.items[oldGem] || !oldModifier) throw new Error('宝石数据不完整，无法替换');
    const restored = this.create(oldGem), oldGems = [...target.gems], oldModifiers = modifiers.map(value => ({ ...value }));
    try {
      if (!restored.numbers) restored.numbers = { modifiers: [], gemModifiers: [], magicPercent: 0, sockets: 0, enhancementUses: 0 };
      restored.numbers.modifiers = [{ ...oldModifier }];
      this.put(restored.id);
      target.gems[index] = source.item; modifiers[index] = { ...sourceModifiers[0]! };
      this.consume(sourceId);
    } catch (error) {
      target.gems.splice(0, target.gems.length, ...oldGems);
      modifiers.splice(0, modifiers.length, ...oldModifiers);
      this.rollbackRestored(restored.id);
      throw error;
    }
    this.notify();
    return { removedId: restored.id, name: this.catalog.items[oldGem].name };
  }
  private rollbackRestored(id: string): void { this.clearCells(id); this.instances.delete(id); }
  setLocked(id: string, locked: boolean): void {
    const entry = this.instances.get(id);
    if (!entry || !this.catalog.items[entry.item]?.equipment) throw new Error('请选择装备');
    if (!!entry.locked === locked) return;
    entry.locked = locked; this.notify();
  }
  discard(id: string, quantity: number): void {
    const entry = this.instances.get(id);
    if (!entry || this.cellOf(id) < 0 || !this.catalog.items[entry.item].discardable) throw new Error('此物品不能丢弃');
    if (entry.locked) throw new Error('装备已锁定，不能丢弃');
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > entry.quantity) throw new Error('丢弃数量无效');
    this.consume(id, quantity); this.notify();
  }
  /** Remove a selected loose instance after a shop operation has validated it. */
  take(id: string, quantity: number, notify = true): void {
    const entry = this.instances.get(id);
    if (!entry || this.cellOf(id) < 0 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > entry.quantity)
      throw new Error('物品数量已变化');
    this.consume(id, quantity); if (notify) this.notify();
  }
  equipmentItems(equipment: Equipment = this.worn): Partial<Record<EquipmentSlot, string>> {
    return Object.fromEntries(EQUIPMENT_SLOTS.flatMap(slot => equipment[slot] ? [[slot, this.instances.get(equipment[slot]!)!.item]] : []));
  }
}
