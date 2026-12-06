import { ITEM_CATEGORIES, type ItemCategory, type StoryItem } from './story-interface.ts';

type FilterableItem = StoryItem & { equipment?: { slot: string } };

export type InventoryFilter = 'all' | ItemCategory | 'weapon' | 'armor';
export const INVENTORY_LABELS: Record<InventoryFilter, string> = {
  all: '全部', equipment: '装备', weapon: '武器', armor: '防具', consumable: '消耗', material: '材料', quest: '任务'
};
export const INVENTORY_POUCHES = ['weapon', 'armor', 'consumable', 'material', 'quest'] as const;
export type InventoryPouch = (typeof INVENTORY_POUCHES)[number];
export type InventoryView = 'all' | InventoryPouch;
export const INVENTORY_SIDE_FILTERS: readonly InventoryView[] = ['all', ...INVENTORY_POUCHES];
export const INVENTORY_COLUMNS = 4;
export const INVENTORY_MIN_ROWS = 5;
const INVENTORY_MIN_SLOTS = INVENTORY_COLUMNS * INVENTORY_MIN_ROWS;
const names = new Intl.Collator('zh-CN', { numeric: true });

const isHandSlot = (item: FilterableItem): boolean =>
  item.equipment?.slot === 'main-hand' || item.equipment?.slot === 'off-hand';

export function matchesFilter(item: FilterableItem, filter: InventoryFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'weapon' || filter === 'armor') {
    if (item.category !== 'equipment') return false;
    return filter === 'weapon' ? isHandSlot(item) : !isHandSlot(item);
  }
  return item.category === filter;
}

const POUCH_OF_CATEGORY: Record<ItemCategory, InventoryPouch | 'by-hand'> = {
  equipment: 'by-hand', consumable: 'consumable', material: 'material', quest: 'quest',
};

export function pouchFor(item: FilterableItem | undefined): InventoryPouch {
  if (!item) return 'quest';
  const pouch = POUCH_OF_CATEGORY[item.category];
  return pouch === 'by-hand' ? (isHandSlot(item) ? 'weapon' : 'armor') : pouch;
}

type InventorySlot<T> =
  | { kind: 'item'; entry: T; view: InventoryView; cell: number }
  | { kind: 'cell'; view: InventoryView; cell: number };

function usedCells(cells: readonly unknown[]): number {
  for (let index = cells.length - 1; index >= 0; index -= 1) if (cells[index] !== undefined) return index + 1;
  return 0;
}

export function inventoryView<T extends { item: string }>(
  layouts: Readonly<Record<InventoryView, readonly (T | undefined)[]>>,
  view: InventoryView,
): { slots: InventorySlot<T>[]; slotCount: number } {
  const slots: InventorySlot<T>[] = [];
  const cells = layouts[view];
  const slotCount = Math.max(INVENTORY_MIN_SLOTS, (Math.ceil(usedCells(cells) / INVENTORY_COLUMNS) + 1) * INVENTORY_COLUMNS);
  for (let cell = 0; cell < slotCount; cell += 1) {
    const entry = cells[cell];
    slots.push(entry ? { kind: 'item', entry, view, cell } : { kind: 'cell', view, cell });
  }
  return { slots, slotCount };
}

export function organizedInventory(inventory: ReadonlyMap<string, number>, items: Readonly<Record<string, StoryItem>>) {
  return [...inventory].sort(([left], [right]) => {
    const a = items[left], b = items[right];
    return ITEM_CATEGORIES.indexOf(a.category) - ITEM_CATEGORIES.indexOf(b.category) ||
      names.compare(a.name, b.name) || (left < right ? -1 : left > right ? 1 : 0);
  });
}

export function organizedCells(
  cells: readonly (string | undefined)[],
  pinned: ReadonlySet<string>,
  compare: (left: string, right: string) => number,
): (string | undefined)[] {
  const anchors = new Map<number, string>();
  const loose: string[] = [];
  cells.forEach((id, index) => {
    if (id === undefined) return;
    if (pinned.has(id)) anchors.set(index, id); else loose.push(id);
  });
  loose.sort(compare);
  const result: (string | undefined)[] = [];
  let next = 0;
  for (let index = 0; index < cells.length; index += 1) result.push(anchors.get(index) ?? loose[next++]);
  while (result.length && result[result.length - 1] === undefined) result.pop();
  return result;
}

type OrderableItem = StoryItem & { kind?: string; level?: number };

export function organizedDebugInventory(inventory: ReadonlyMap<string, number>,
  items: Readonly<Record<string, OrderableItem>>): [string, number][] {
  const kindOrder = new Map<string, number>();
  for (const item of Object.values(items))
    if (item.category === 'equipment' && item.kind && !kindOrder.has(item.kind)) kindOrder.set(item.kind, kindOrder.size);
  return organizedInventory(inventory, items).sort(([left], [right]) => {
    const a = items[left], b = items[right];
    const category = ITEM_CATEGORIES.indexOf(a.category) - ITEM_CATEGORIES.indexOf(b.category);
    if (category || a.category !== 'equipment') return category;
    return (kindOrder.get(a.kind ?? '') ?? kindOrder.size) - (kindOrder.get(b.kind ?? '') ?? kindOrder.size)
      || (a.level ?? 0) - (b.level ?? 0);
  });
}
