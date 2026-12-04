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

/** 回滚闭包：由背包在捕获时生成，调用方只能原样回放，不能传入任意状态。 */
export type BagRollback = () => void;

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
      const fits = !!rule && (rule.slot === slot || (slot === 'off-hand' && rule.dualWield) || (slot === 'accessory' && rule.slot === 'ring'));
      if (!fits) throw new Error('装备槽位与物品不匹配');
      if (slot === 'main-hand' && rule.twoHanded && equipment['off-hand'] !== undefined) throw new Error('双手武器不能同时占用副手');
    }
  }
  if (ids.size !== loose.size + equipped.size) throw new Error('背包存在无归属的物品');
  for (const recipe of state.recipes) if (knownItems && !catalog.recipes[recipe]) throw new Error('背包配方引用不存在');
}

function instanceStackKey(entry: ItemInstance): string | undefined {
  if (entry.locked || entry.lootLevel !== undefined || entry.numbers !== undefined || entry.enhancement > 0 || entry.gems.length > 0) return undefined;
  return `${entry.item}\u0000${entry.skill ?? ''}`;
}
function stackKey(item: string, skill?: string): string {
  return `${item}\u0000${skill ?? ''}`;
}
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
  private equipmentChanged?: (owner: string) => void;
  private equipmentOwnerLevel?: (owner: string) => number | undefined;
  private countsCache?: { revision: number; value: Map<string, number> };
  private countsRebuilds = 0;

  constructor(changed: () => void, catalog: ItemCatalog = emptyCatalog, classId = '', seed: 'none' | 'game' = 'none', rules?: BagRules) {
    this.catalog = catalog; this.classId = classId; this.changed = changed; this.rules = rules;
    if (seed !== 'none') {
      for (const entry of catalog.startingInventory) this.add(entry.item, entry.quantity);
      this.all = this.orderedIds();
      for (const [slot, item] of Object.entries(catalog.startingEquipment[classId] ?? {})) {
        const entry = this.create(item!), step = this.equipStep(entry, slot as EquipmentSlot, 'player', classId, undefined, true);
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
  /** 捕获当前已校验的背包状态并返回回滚闭包；回写只接受这份闭包。 */
  captureRollback(): BagRollback {
    const state = this.captureState();
    return () => this.writeState(structuredClone(state));
  }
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
    this.revision++;
  }
  private cellsOf(id: string): (string | undefined)[] | undefined {
    const entry = this.instances.get(id);
    return entry ? this.pouches[pouchFor(this.catalog.items[entry.item])] : undefined;
  }
  private cellOf(id: string): number { return this.cellsOf(id)?.indexOf(id) ?? -1; }
  private trim(cells: (string | undefined)[]): void {
    while (cells.length && cells[cells.length - 1] === undefined) cells.pop();
  }
  private put(id: string): void {
    const entry = this.instances.get(id);
    if (entry && this.catalog.items[entry.item]?.equipment?.locked) { this.instances.delete(id); return; }
    for (const cells of [this.all, this.cellsOf(id)!]) {
      const free = cells.indexOf(undefined);
      if (free < 0) cells.push(id); else cells[free] = id;
    }
  }
  private clearCells(id: string): void {
    for (const cells of [this.all, this.cellsOf(id)]) {
      const cell = cells?.indexOf(id) ?? -1;
      if (cells && cell >= 0) { cells[cell] = undefined; this.trim(cells); }
    }
    for (const view of INVENTORY_SIDE_FILTERS) this.pinned[view].delete(id);
  }
  private orderedIds(): string[] {
    return INVENTORY_POUCHES.flatMap(pouch => this.pouches[pouch].filter((id): id is string => id !== undefined));
  }
  get entries(): ItemInstance[] { return this.orderedIds().map(id => copy(this.instances.get(id)!)); }
  get allCells(): (ItemInstance | undefined)[] {
    return this.all.map(id => id === undefined ? undefined : copy(this.instances.get(id)!));
  }
  get pouchCells(): Record<InventoryPouch, (ItemInstance | undefined)[]> {
    const view = (cells: (string | undefined)[]) => cells.map(id => { const entry = id ? this.instances.get(id) : undefined; return entry ? copy(entry) : undefined; });
    return {
      weapon: view(this.pouches.weapon), armor: view(this.pouches.armor), consumable: view(this.pouches.consumable),
      material: view(this.pouches.material), quest: view(this.pouches.quest)
    };
  }
  get equipment(): Equipment { return { ...this.worn }; }
  equipmentFor(owner = 'player'): Equipment { return { ...(owner === 'player' ? this.worn : this.companionEquipment.get(owner) ?? {}) }; }
  /** 返回正在穿戴该实例的角色 id；实例不在装备栏时返回 undefined。 */
  equipmentOwnerOf(id: string): string | undefined {
    if (Object.values(this.worn).includes(id)) return 'player';
    for (const [owner, equipment] of this.companionEquipment) if (Object.values(equipment).includes(id)) return owner;
    return undefined;
  }
  /** 装备上的宝石或数值变化后通知穿戴者重新裁剪当前血蓝。 */
  setEquipmentChangedHook(hook: (owner: string) => void): void { this.equipmentChanged = hook; }
  /** 注入穿戴者等级查询，用于拦截已装备物品净化后的越级穿戴。 */
  setEquipmentOwnerLevel(resolver: (owner: string) => number | undefined): void { this.equipmentOwnerLevel = resolver; }
  addEquipped(item: string, slot: EquipmentSlot, owner: string, classId: string, level?: number): string {
    if (!this.catalog.items[item]?.equipment) throw new Error('初始装备不存在');
    const entry = this.create(item), step = this.equipStep(entry, slot, owner, classId, level, true);
    if (step.problem) { this.instances.delete(entry.id); throw new Error(step.problem); }
    this.commitEquipment(step.next!, owner);
    return entry.id;
  }
  removeOwner(owner: string, returnEquipment: boolean, retireEquipment = false): void {
    if (owner === 'player') throw new Error('主角不能移出队伍');
    const equipment = this.companionEquipment.get(owner);
    this.shortcuts.delete(owner);
    if (!equipment) { this.notify(); return; }
    this.companionEquipment.delete(owner);
    if (retireEquipment) this.retiredEquipment.set(owner, Object.fromEntries(Object.entries(equipment).filter(([, id]) =>
      id && !this.catalog.items[this.instances.get(id)!.item]?.equipment?.locked)));
    for (const id of Object.values(equipment)) {
      if (!id) continue;
      if (returnEquipment) this.put(id); else this.instances.delete(id);
    }
    this.notify();
  }
  takeRetiredEquipment(owner: string): Equipment | undefined {
    const equipment = this.retiredEquipment.get(owner);
    if (!equipment) return undefined;
    this.retiredEquipment.delete(owner);
    return { ...equipment };
  }
  ensureShortcuts(owner: string, defaults: ShortcutRow): ShortcutRow {
    const existing = this.shortcuts.get(owner);
    if (existing) return structuredClone(existing);
    const row = structuredClone(defaults); this.shortcuts.set(owner, row); return structuredClone(row);
  }
  setShortcuts(owner: string, row: ShortcutRow): void {
    if (row.length !== SHORTCUT_ENTRY_COUNT) throw new Error('快捷栏格数无效');
    this.shortcuts.set(owner, dedupeSkillShortcuts(row)); this.notify();
  }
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
    if (wasCurrent) {
      const value = new Map(cached.value), remaining = (value.get(entry.item) ?? 0) - quantity;
      if (remaining > 0) value.set(entry.item, remaining); else value.delete(entry.item);
      this.countsCache = { revision: this.revision, value };
    }
    if (emptied && !this.orderedIds().some(other => this.instances.get(other)?.item === entry.item))
      for (const row of this.shortcuts.values())
        row.forEach((slot, index) => { if (slot?.kind === 'item' && slot.id === entry.item) row[index] = null; });
  }
  private notify(): void { this.revision++; this.changed(); }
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
    if (occupant !== undefined) this.pinned[view].delete(occupant);
    this.pinned[view].add(id);
    this.notify(); return true;
  }
  private slotCandidates(entry: ItemInstance, classId: string, allowLocked: boolean): EquipmentSlot[] {
    const rule = this.catalog.items[entry.item]?.equipment;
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
  emptyEquipSlot(id: string, owner = 'player', classId = this.classId, level?: number): EquipmentSlot | undefined {
    const equipment = this.equipmentFor(owner);
    return this.equippableSlots(id, owner, classId, level).find(slot => !equipment[slot]);
  }

  equippableSlots(id: string, owner = 'player', classId = this.classId, level?: number): EquipmentSlot[] {
    return this.slotsFor(id, classId).filter(slot => this.planEquipStep(id, slot, owner, classId, level).problem === undefined);
  }

  equipProblem(id: string, slot: EquipmentSlot, owner = 'player', classId = this.classId, level?: number): string | undefined {
    return this.planEquipStep(id, slot, owner, classId, level).problem;
  }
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
    if (use.kind === 'purify') {
      const problem = this.purifyEquippedLevelProblem(target);
      if (problem) return problem;
    }
    return this.rules?.targetProblem(source, target);
  }
  /** 净化会抹掉混沌降级词条，已穿的装备恢复原始等级后可能超过穿戴者等级。 */
  private purifyEquippedLevelProblem(target: ItemInstance): ItemNotice | undefined {
    const owner = this.equipmentOwnerOf(target.id);
    if (!owner) return undefined;
    const level = this.equipmentOwnerLevel?.(owner);
    if (level === undefined) return undefined;
    return equipmentLevel(this.catalog.items[target.item], { numbers: undefined }) > level ? 'purify-equipped-level' : undefined;
  }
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
  applyChaos(id: string, chaos: EquipmentChaos, expectedRevision: number): void {
    const entry = this.instances.get(id), item = entry ? this.catalog.items[entry.item] : undefined;
    if (this.revision !== expectedRevision || !entry?.numbers || this.cellOf(id) < 0 || !item?.equipment || !['weapon', 'armor'].includes(item.priceKind ?? '')) throw new Error('合成装备已变化');
    if (!['chaos', 'epic-chaos'].includes(chaos.tier) || !Number.isInteger(chaos.valuePercent) || chaos.valuePercent < 0 || chaos.valuePercent > CHAOS_VALUE_PERCENT_MAX || !Number.isInteger(chaos.levelOffset) || Math.abs(chaos.levelOffset) > CHAOS_LEVEL_OFFSET_LIMIT) throw new Error('混沌数值无效');
    entry.numbers.chaos = { ...chaos }; this.notify();
  }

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
    switch (use.kind) {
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
      case 'recover-health': case 'regenerate': case 'recruit': case 'revive': throw new Error(USE_INTERFACE_ONLY);
      case 'dungeon': throw new Error(USE_NOT_IMPLEMENTED);
      default: { const missing: never = use.kind; throw new Error(`未处理的物品用途：${missing}`); }
    }
    this.consume(id);
    for (const reward of result.rewards) this.add(reward.item, reward.quantity);
    if (result.recipe) this.recipeBook.add(result.recipe);
    this.lastResult = result; this.notify(); return result;
  }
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
    this.notify(); this.notifyEquipmentChanged(targetId);
    return { gemId: restored.id, name: this.catalog.items[gemItem].name };
  }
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
    this.notify(); this.notifyEquipmentChanged(targetId);
    return { removedId: restored.id, name: this.catalog.items[oldGem].name };
  }
  private notifyEquipmentChanged(id: string): void {
    const owner = this.equipmentOwnerOf(id);
    if (owner) this.equipmentChanged?.(owner);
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
