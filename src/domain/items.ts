import type { EffectClip } from './content.ts';
import type { StoryItem } from './story-interface.ts';
import type { ItemNumbers } from './item-stats.ts';
import type { DescriptionTextPart } from './description-text.ts';

export const EQUIPMENT_SLOTS = ['head', 'hands', 'back', 'body', 'feet', 'main-hand', 'off-hand', 'neck', 'ring', 'accessory'] as const;
export type EquipmentSlot = typeof EQUIPMENT_SLOTS[number];
/** 界面展示与 content/menu-panels.json equipmentSlots 对齐的槽位顺序。 */
export const EQUIPMENT_SLOT_ORDER: readonly EquipmentSlot[] =
  ['head','neck','ring','accessory','body','back','main-hand','off-hand','hands','feet'];
export const ITEM_USES = ['recover-health', 'consume', 'enchant', 'socket', 'purify', 'pack', 'box', 'unseal', 'learn', 'regenerate',
  'recruit', 'merchant', 'revive', 'recipe', 'dungeon'] as const;
type ItemUseKind = typeof ITEM_USES[number];
export interface ItemReward { item: string; quantity: number }
export interface GroundItemSprite {
  file: string;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
}
type ItemRecovery =
  | { mode:'amount'; minHealth:number; maxHealth:number; restoresMana:boolean; cooldownMs:number }
  | { mode:'rate'; ratePercent:number; restoresMana:boolean; cooldownMs:number };

interface ItemRegeneration { durationMs:number; healthRecoveryPerPulse:number; manaRecoveryPerPulse:number }

interface ItemUse {
  kind: ItemUseKind;
  recovery?: ItemRecovery;
  regenerate?: ItemRegeneration;
  rewards?: ItemReward[];
  classId?: string;
  elite?: boolean;
  recipes?: string[];
  target?: 'weapon' | 'armor';
  maxLevel?: number;
  requiresEnhanced?: boolean;
}
export interface ManaPickup {
  kind: 'party-mana';
  percentOfCollectorMaxMana:number;
  hitDrop:{rollMaximum:number;skillThreshold:number;weaponThresholds:Record<string,number>;jitterPx:number;
    directions:{name:string;x:number;y:number;clip:EffectClip}[]};
}
export interface ItemDefinition extends StoryItem {
  descriptionParts?: DescriptionTextPart[];
  pickup?:ManaPickup;
  groundSprite: GroundItemSprite;
  kind: string;
  typeName: string;
  stackable: boolean;
  discardable: boolean;
  sellable?: boolean;
  priceKind?: 'weapon' | 'armor' | 'accessory' | 'fixed';
  pricePremium?: boolean;
  shortcut: boolean;
  level: number;
  basePrice: number;
  storeListed: boolean;
  equipment?: {
    slot: EquipmentSlot;
    classes: string[];
    twoHanded: boolean;
    dualWield: boolean;
    locked: boolean;
    socketCapacity: number;
    enchantable: boolean;
    description?: { showEnhancementUses: boolean; attackSpeed?: string; classAttributes: DescriptionTextPart[] };
  };
  use?: ItemUse;
}
export interface ItemRecipe {
  name: string;
  result: string;
  materials: ItemReward[];
  cost: number;
  book: boolean;
  allowReservedResult?: boolean;
}
export interface ItemCatalog {
  items: Record<string, ItemDefinition>;
  startingEquipment: Record<string, Partial<Record<EquipmentSlot, string>>>;
  startingInventory: ItemReward[];
  startingShortcut: string;
  dualWieldClasses: string[];
  merchantItems: string[];
  reservedItems?: readonly string[];
  storyEquipment?: readonly string[];
  classSkills: Record<string,string[]>;
  skillDescriptions?: Record<string,{name:string;className:string}>;
  recipes: Record<string,ItemRecipe>;
}

const reservedCache = new WeakMap<ItemCatalog, ReadonlySet<string>>();
const storyEquipmentCache = new WeakMap<ItemCatalog, ReadonlySet<string>>();
const blockedNormalCache = new WeakMap<ItemCatalog, ReadonlySet<string>>();

function acquisitionClosure(catalog: ItemCatalog, seeds: readonly string[]): ReadonlySet<string> {
  const blocked = new Set(seeds);
  if (!blocked.size) return blocked;
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, definition] of Object.entries(catalog.items)) {
      if (blocked.has(id)) continue;
      const rewards = definition.use?.rewards ?? [];
      const recipes = definition.use?.recipes ?? [];
      if (rewards.some(reward => blocked.has(reward.item)) ||
        recipes.some(recipe => blocked.has(catalog.recipes[recipe]?.result ?? ''))) {
        blocked.add(id);
        changed = true;
      }
    }
  }
  return blocked;
}

export function reservedAcquisitionIds(catalog: ItemCatalog): ReadonlySet<string> {
  const cached = reservedCache.get(catalog);
  if (cached) return cached;
  const reserved = acquisitionClosure(catalog, catalog.reservedItems ?? []);
  reservedCache.set(catalog, reserved);
  return reserved;
}

export function storyEquipmentAcquisitionIds(catalog: ItemCatalog): ReadonlySet<string> {
  const cached = storyEquipmentCache.get(catalog);
  if (cached) return cached;
  const blocked = acquisitionClosure(catalog, catalog.storyEquipment ?? []);
  storyEquipmentCache.set(catalog, blocked);
  return blocked;
}

export function blockedNormalAcquisitionIds(catalog: ItemCatalog): ReadonlySet<string> {
  const cached = blockedNormalCache.get(catalog);
  if (cached) return cached;
  const blocked = new Set([...reservedAcquisitionIds(catalog), ...storyEquipmentAcquisitionIds(catalog)]);
  // 被封印技能书允许同时进入普通掉落与商店。
  for (const id of catalog.reservedItems ?? [])
    if (catalog.items[id]?.use?.kind === 'unseal') blocked.delete(id);
  blockedNormalCache.set(catalog, blocked);
  return blocked;
}

export interface ItemInstance {
  lootLevel?: number;
  locked?: boolean;
  numbers?: ItemNumbers;
  id: string;
  item: string;
  quantity: number;
  enhancement: number;
  gems: string[];
  skill?: string;
}
export type Equipment = Partial<Record<EquipmentSlot, string>>;
export interface ItemResult {
  kind: ItemUseKind | 'discard';
  message: string;
  rewards: ItemReward[];
  classId?: string;
  skill?: string;
  recipe?: string;
}

export const USE_LABELS: Record<ItemUseKind, string> = {
  'recover-health': '使用',
  consume: '使用', enchant: '强化', socket: '镶嵌', purify: '净化', pack: '打开礼盒', box: '打开宝箱', unseal: '解除封印',
  learn: '使用技能书', regenerate: '使用',
  recruit: '使用徽章', merchant: '召唤神灯商人', revive: '复活', recipe: '打开合成套装', dungeon: '使用符文'
};

export const SKILL_POINT_ITEM = 'supreme-elixir';
export const IMPLEMENTED_CONSUMABLES: readonly string[] = [SKILL_POINT_ITEM];

export const USE_NOT_IMPLEMENTED = '此物品的用途尚未实现，暂不能使用';
export const USE_INTERFACE_ONLY = '此物品要在队伍或商店界面中使用';

/** 编译期穷尽分发表：确保新增 ItemUseKind 不会静默落空。 */
export const USE_HANDLING: Record<ItemUseKind, 'bag' | 'ui' | 'pending'> = {
  'recover-health': 'ui',
  regenerate: 'ui',
  recruit: 'ui', revive: 'ui',
  merchant: 'bag',
  consume: 'bag',
  dungeon: 'pending',
  enchant: 'bag', socket: 'bag', purify: 'bag', pack: 'bag', box: 'bag', unseal: 'bag',
  recipe: 'bag', learn: 'bag',
};

export function unimplementedItemUse(itemId: string, definition: ItemDefinition): string | undefined {
  const use = definition.use;
  if (!use) return undefined;
  if (USE_HANDLING[use.kind] === 'pending') return USE_NOT_IMPLEMENTED;
  if (use.kind === 'consume' && !IMPLEMENTED_CONSUMABLES.includes(itemId)) return USE_NOT_IMPLEMENTED;
  return undefined;
}
