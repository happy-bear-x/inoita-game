import { LOGIC_FRAME_MS, type BattleCatalog } from '../domain/battle.ts';
import { PRIMARY_STATS, type CharacterStatsCatalog, type EnhancementRule, type ModifierRange } from '../domain/character-stats.ts';
import type { WorldIndex } from '../domain/content.ts';
import { effectProblems } from '../domain/effect-colors.ts';
import { EQUIPMENT_SLOTS, ITEM_USES, blockedNormalAcquisitionIds, type ItemCatalog } from '../domain/items.ts';
import type { ShopCatalog, WeightedItem } from '../domain/shop.ts';
import { ITEM_CATEGORIES } from '../domain/story-interface.ts';
import type { WardrobeCatalog } from '../domain/wardrobe.ts';
import { basicAttack, boundBasicAttack, skillAction } from './battle-schema-validation.ts';
import { parseBattle } from './battle-validation.ts';
import {
  CONCEALED_PRICE_LEVEL_COUNT,
  EQUIPMENT_GRADE_COUNT,
  SHOP_WEIGHT_TOTAL,
  array,
  boolean,
  count,
  descriptionParts,
  effectClip,
  file,
  integer,
  nullable,
  number,
  object,
  oneOf,
  optional,
  positive,
  record,
  requireValue,
  shape,
  strings,
  text,
  variant,
  type Check,
} from './validation-primitives.ts';

const modifierRange = shape<ModifierRange>({ stat: text, min: integer, max: integer });
const enhancementRule = shape<EnhancementRule>({ step: count, threshold: count, extra: integer, bonusChance: optional(count) });
const characterStats = shape<CharacterStatsCatalog>({
  maxLevel: count,
  statPointsPerLevel: count,
  skillPointsPerLevel: count,
  grades: optional(array(object({ index: integer, name: text, rarity: integer, weight: integer }))),
  experience: array(nullable(count)),
  classes: record(object(Object.fromEntries(PRIMARY_STATS.map(key => [key, integer])))),
  modifiers: record(object({ label: text, percent: boolean })),
  equipment: record(object({
    attack: integer,
    defense: integer,
    gradeName: text,
    defaultGrade: optional(integer),
    defaultRarity: optional(integer),
    gradeVariants: optional(array(object({ attack: integer, defense: integer, name: text, rarity: integer, optionCount: integer, socketLimit: integer }))),
    magicPercent: array(integer),
    criticalRate: integer,
    hitBonus: number,
    magicAttackRate: integer,
    shieldBlock: integer,
    fixedOptions: array(modifierRange),
    randomOptions: array(modifierRange),
    optionCount: integer,
    socketLimit: integer,
    enhancementUses: array(count),
    fixedEnhancementUses: nullable(count),
  })),
  gems: record(array(array(modifierRange))),
  enchantments: record(record(enhancementRule)),
});

export function parseCharacterStats(value: unknown): CharacterStatsCatalog {
  characterStats(value, 'characterStats');
  const result = value as CharacterStatsCatalog;
  requireValue(result.experience.length === result.maxLevel, 'characterStats.experience', '经验表必须覆盖全部等级');
  requireValue(result.experience.at(-1) === null && result.experience.slice(0, -1).every(x => x !== null), 'characterStats.experience', '仅满级可以没有下一级经验');
  const ranges = (values: { stat: string; min: number; max: number }[]) => {
    for (const range of values) requireValue(result.modifiers[range.stat] && range.min <= range.max, 'characterStats', '词条类型或数值范围无效');
  };
  for (const equipment of Object.values(result.equipment)) {
    requireValue(equipment.defaultGrade === undefined || (equipment.defaultGrade >= 0 && equipment.defaultGrade < EQUIPMENT_GRADE_COUNT), 'characterStats.equipment', '装备品级超出范围');
    if (equipment.gradeVariants) {
      requireValue(equipment.gradeVariants.length === EQUIPMENT_GRADE_COUNT, 'characterStats.equipment', '装备品级档位不完整');
      for (const variantEntry of equipment.gradeVariants) {
        requireValue(variantEntry.rarity >= 0 && variantEntry.rarity <= 4 && variantEntry.optionCount >= 0 && variantEntry.socketLimit <= 4, 'characterStats.equipment', '装备品级档位数值无效');
      }
    }
    requireValue(equipment.defaultRarity === undefined || (equipment.defaultRarity >= 0 && equipment.defaultRarity <= 4), 'characterStats.equipment', '装备稀有度超出范围');
    requireValue(equipment.magicPercent.length === 2 && equipment.magicPercent[0] <= equipment.magicPercent[1] && equipment.enhancementUses.length === 2 && equipment.enhancementUses[0] <= equipment.enhancementUses[1] && equipment.socketLimit <= 4, 'characterStats.equipment', '装备生成范围无效');
    ranges(equipment.fixedOptions);
    ranges(equipment.randomOptions);
  }
  for (const levels of Object.values(result.gems)) {
    requireValue(levels.length > 0, 'characterStats.gems', '宝石需要能力等级');
    for (const options of levels) {
      requireValue(options.length > 0, 'characterStats.gems', '宝石需要候选词条');
      ranges(options);
    }
  }
  return result;
}

export function validateCharacterStats(stats: CharacterStatsCatalog, items: ItemCatalog, battle: BattleCatalog): void {
  for (const character of battle.classes) requireValue(stats.classes[character.id], 'characterStats', `职业缺失 ${character.id}`);
  for (const [id, item] of Object.entries(items.items)) {
    if (item.equipment) requireValue(stats.equipment[id], 'characterStats', `装备缺失 ${id}`);
    if (item.use?.kind === 'socket') requireValue(stats.gems[id], 'characterStats', `宝石缺失 ${id}`);
  }
  for (const id of Object.keys(stats.equipment)) requireValue(items.items[id]?.equipment, 'characterStats', `装备引用无效 ${id}`);
  for (const id of Object.keys(stats.gems)) requireValue(items.items[id]?.use?.kind === 'socket', 'characterStats', `宝石引用无效 ${id}`);
  for (const [id, kinds] of Object.entries(stats.enchantments)) {
    requireValue(items.items[id]?.use?.kind === 'enchant', 'characterStats', `卷轴引用无效 ${id}`);
    for (const kind of Object.keys(kinds)) requireValue(Object.values(items.items).some(item => item.equipment && item.kind === kind), 'characterStats', `装备类型无效 ${kind}`);
  }
}

const itemCatalog = shape<ItemCatalog>({
  items: record(object({
    name: text,
    description: text,
    descriptionParts: optional(descriptionParts),
    category: oneOf(...ITEM_CATEGORIES),
    icon: file,
    groundSprite: object({ file, width: count, height: count, anchorX: integer, anchorY: integer }),
    pickup: optional(object({
      kind: oneOf('party-mana'),
      percentOfCollectorMaxMana: positive,
      hitDrop: object({
        rollMaximum: count,
        skillThreshold: count,
        weaponThresholds: record(integer),
        jitterPx: integer,
        directions: array(object({ name: text, x: number, y: number, clip: effectClip })),
      }),
    })),
    kind: text,
    typeName: text,
    stackable: boolean,
    discardable: boolean,
    sellable: boolean,
    priceKind: oneOf('weapon', 'armor', 'accessory', 'fixed'),
    pricePremium: boolean,
    shortcut: boolean,
    level: integer,
    basePrice: integer,
    storeListed: boolean,
    equipment: optional(object({
      slot: oneOf(...EQUIPMENT_SLOTS),
      classes: strings,
      twoHanded: boolean,
      dualWield: boolean,
      locked: boolean,
      socketCapacity: integer,
      enchantable: boolean,
      description: optional(object({ showEnhancementUses: boolean, attackSpeed: optional(text), classAttributes: descriptionParts })),
    })),
    use: optional(object({
      kind: oneOf(...ITEM_USES),
      recovery: optional(variant('mode', {
        amount: object({ mode: oneOf('amount'), minHealth: count, maxHealth: count, restoresMana: boolean, cooldownMs: count }),
        rate: object({ mode: oneOf('rate'), ratePercent: count, restoresMana: boolean, cooldownMs: count }),
      })),
      regenerate: optional(object({ durationMs: count, healthRecoveryPerPulse: count, manaRecoveryPerPulse: count })),
      rewards: optional(array(object({ item: text, quantity: count }))),
      classId: optional(text),
      elite: optional(boolean),
      recipes: optional(strings),
      target: optional(oneOf('weapon', 'armor')),
      maxLevel: optional(integer),
      requiresEnhanced: optional(boolean),
    })),
  })),
  startingEquipment: record(record(text)),
  startingInventory: array(object({ item: text, quantity: count })),
  startingShortcut: text,
  dualWieldClasses: strings,
  merchantItems: strings,
  reservedItems: optional(strings),
  storyEquipment: optional(strings),
  classSkills: record(strings),
  skillDescriptions: optional(record(object({ name: text, className: text }))),
  recipes: record(object({
    name: text,
    result: text,
    materials: array(object({ item: text, quantity: count })),
    cost: count,
    book: boolean,
    allowReservedResult: optional(boolean),
  })),
});

function validateCatalogItems(result: ItemCatalog, classes: string[]): void {
  for (const [id, item] of Object.entries(result.items)) {
    requireValue(!!item.equipment === (item.category === 'equipment'), id, '装备分类与穿戴规则不一致');
    if (item.equipment) {
      requireValue(!item.stackable, id, '装备按实例存放');
      for (const key of item.equipment.classes) requireValue(classes.includes(key), id, '职业引用不存在');
    }
    if (item.pickup) {
      requireValue(!item.use && !item.equipment && !item.shortcut && !item.discardable && !item.storeListed, id, '拾取恢复物不进入背包或货架');
      requireValue(item.pickup.hitDrop.directions.length === 4, id, '掉落动画需要四个方向');
      for (const direction of item.pickup.hitDrop.directions) {
        requireValue(!effectProblems({ drop: { clips: { [direction.name]: direction.clip } } }).length, id, '掉落动画格式无效');
      }
    }
    const use = item.use;
    requireValue((use?.kind === 'recover-health') === !!use?.recovery, id, '恢复药水需要回复量与冷却定义');
    requireValue((use?.kind === 'regenerate') === !!use?.regenerate, id, '持续回复需要时长与每脉冲回复量定义');
    if (use?.recovery) {
      requireValue(use.recovery.cooldownMs % LOGIC_FRAME_MS === 0, id, '药水冷却不是逻辑帧的整数倍');
      if (use.recovery.mode === 'amount') requireValue(use.recovery.maxHealth >= use.recovery.minHealth, id, '药水回复范围无效');
      else requireValue(use.recovery.ratePercent > 0 && use.recovery.ratePercent <= 100, id, '药水回复比例无效');
    }
    if (use?.classId) requireValue(classes.includes(use.classId), id, '使用职业不存在');
    if (use && ['pack', 'box'].includes(use.kind)) requireValue(use.rewards?.length, id, '缺少物品产物');
    if (use?.kind === 'unseal') requireValue(use.classId && result.classSkills[use.classId]?.length, id, '缺少可解锁的职业技能');
    for (const recipe of use?.recipes ?? []) requireValue(result.recipes[recipe], id, '配方不存在');
    if (use?.kind === 'recipe') requireValue(use.recipes?.length, id, '缺少配方候选');
    if (use?.kind === 'enchant') requireValue(use.target, id, '缺少强化目标类型');
    for (const reward of use?.rewards ?? []) requireValue(result.items[reward.item], id, '产物物品不存在');
  }
}

export function parseItemCatalog(value: unknown): ItemCatalog {
  itemCatalog(value, 'items');
  const result = value as ItemCatalog;
  const classes = Object.keys(result.startingEquipment);
  requireValue(classes.length >= 6 && classes.length === Object.keys(result.classSkills).length, 'items.startingEquipment', '需要至少六个职业且与职业技能表一致');
  validateCatalogItems(result, classes);
  for (const [id, slots] of Object.entries(result.startingEquipment)) {
    for (const [slot, item] of Object.entries(slots)) {
      requireValue(EQUIPMENT_SLOTS.includes(slot as typeof EQUIPMENT_SLOTS[number]), id, '装备槽不存在');
      const definition = result.items[item!];
      requireValue(definition?.equipment?.slot === slot && definition.equipment.classes.includes(id), id, '初始装备不符合职业或位置');
    }
    const main = slots['main-hand'] ? result.items[slots['main-hand']] : undefined;
    requireValue(!main?.equipment?.twoHanded || !slots['off-hand'], id, '初始装备不能同时有双手武器和副手');
  }
  requireValue(result.startingInventory.length > 0, 'items.startingInventory', '需要初始背包物品');
  const starterIds = new Set<string>();
  for (const entry of result.startingInventory) {
    requireValue(result.items[entry.item] && !result.items[entry.item].pickup, 'items.startingInventory', `初始物品不存在 ${entry.item}`);
    requireValue(!starterIds.has(entry.item), 'items.startingInventory', `初始物品重复 ${entry.item}`);
    starterIds.add(entry.item);
  }
  requireValue(starterIds.has(result.startingShortcut) && result.items[result.startingShortcut].shortcut, 'items.startingShortcut', '初始快捷物品必须在背包且可用');
  for (const id of classes) requireValue(result.classSkills[id]?.length, id, '缺少职业技能');
  for (const [id, recipe] of Object.entries(result.recipes)) {
    requireValue(recipe.cost > 0, id, '配方费用必须大于零');
    for (const item of [recipe.result, ...recipe.materials.map(m => m.item)]) requireValue(result.items[item], 'items.recipes', '配方物品不存在');
  }
  const reserved = result.reservedItems ?? [];
  requireValue(new Set(reserved).size === reserved.length, 'items.reservedItems', '保留道具重复');
  for (const id of reserved) requireValue(result.items[id], 'items.reservedItems', `保留道具不存在 ${id}`);
  for (const [id, recipe] of Object.entries(result.recipes)) {
    if (recipe.allowReservedResult) requireValue(!recipe.book && reserved.includes(recipe.result), id, '允许合成保留产物的标记只用于原版常备配方');
  }
  const storyEquipment = result.storyEquipment ?? [];
  requireValue(new Set(storyEquipment).size === storyEquipment.length, 'items.storyEquipment', '剧情装备重复');
  for (const id of storyEquipment) {
    const item = result.items[id];
    requireValue(item, 'items.storyEquipment', `剧情装备不存在 ${id}`);
    requireValue(item.equipment?.locked === true, 'items.storyEquipment', `剧情装备必须是锁定装备 ${id}`);
    requireValue(item.priceKind === 'weapon' || item.priceKind === 'armor' || item.priceKind === 'accessory', 'items.storyEquipment', `剧情装备类型无效 ${id}`);
  }
  const lockedEquipment = Object.entries(result.items).filter(([, item]) => item.equipment?.locked === true).map(([id]) => id);
  requireValue(storyEquipment.length === lockedEquipment.length && lockedEquipment.every(id => storyEquipment.includes(id)), 'items.storyEquipment', '剧情装备清单必须覆盖全部锁定装备');
  requireValue(!storyEquipment.some(id => reserved.includes(id)), 'items.storyEquipment', '剧情装备不能同时是保留道具');
  const blocked = blockedNormalAcquisitionIds(result);
  for (const entry of result.startingInventory) requireValue(!blocked.has(entry.item), 'items.startingInventory', `初始物品不能是不可正常获取的物品 ${entry.item}`);
  for (const slots of Object.values(result.startingEquipment)) {
    for (const id of Object.values(slots)) requireValue(!blocked.has(id!), 'items.startingEquipment', `初始装备不能是不可正常获取的物品 ${id}`);
  }
  for (const id of result.merchantItems) requireValue(!blocked.has(id), 'items.merchantItems', `商人物品不能是不可正常获取的物品 ${id}`);
  for (const id of result.dualWieldClasses) requireValue(classes.includes(id), id, '双持职业不存在');
  for (const id of result.merchantItems) requireValue(result.items[id], id, '商人物品不存在');
  return result;
}

const shopRule: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要货架规则');
  const kind = (v as { kind?: string }).kind;
  if (kind === 'level-range') object({ kind: oneOf('level-range'), minimumLevel: integer, maximumLevel: integer, category: oneOf('weapons', 'armor') })(v, p);
  else if (kind === 'random-stock') object({ kind: oneOf('random-stock'), attempts: count, levelRadius: integer, profile: oneOf('black-market', 'lamp') })(v, p);
  else object({ kind: oneOf('rare-equipment'), attempts: count })(v, p);
};
const nullableItem: Check = (v, p) => {
  if (v !== null) text(v, p);
};
const shopPool = shape<WeightedItem>({
  weight: integer,
  item: optional(nullableItem),
  tiers: optional(array(object({ item: nullableItem, level: integer }))),
});
interface ShopEquipmentDraft {
  defaultGrade: number;
  randomGrade: boolean;
  dropLevel: number;
  randomGroup: 'weapon' | 'armor' | 'accessory' | 'none';
  randomListed: boolean;
  uniqueListed: boolean;
  variants?: { attack: number; defense: number; gradeName: string; optionCount: number; socketLimit: number }[];
  concealedPrices: number[];
}
const shopEquipmentEntry = shape<ShopEquipmentDraft>({
  defaultGrade: integer,
  randomGrade: boolean,
  dropLevel: number,
  randomGroup: oneOf('weapon', 'armor', 'accessory', 'none'),
  randomListed: boolean,
  uniqueListed: boolean,
  variants: optional(array(object({ attack: integer, defense: integer, gradeName: text, optionCount: integer, socketLimit: integer }))),
  concealedPrices: array(integer),
});
const shopEquipment = record(shopEquipmentEntry);
const shops = shape<ShopCatalog>({
  shops: record(object({ name: text, priceRatePercent: count, fixedStock: strings, categories: strings, stockRules: array(shopRule) })),
  lampShop: text,
  mapShopLevels: record(integer),
  categories: record(object({ name: text, group: oneOf('weapons', 'armor') })),
  assets: record(file),
  profiles: record(object({
    pools: record(array(shopPool)),
    chances: object({ generic: integer, equipment: integer, consumable: integer, upgrade: integer, crafting: integer, misc: integer }),
    uniqueChanceByLevel: array(integer),
  })),
  equipment: optional(shopEquipment),
  grades: array(object({ name: text, armorName: optional(text), rarity: integer, weight: integer })),
  rarityWeights: object({ ordinary: array(integer), rare: array(integer) }),
});

export function parseShops(value: unknown): ShopCatalog {
  shops(value, 'shops');
  const result = value as ShopCatalog;
  // Production splits large shop equipment tables into shops-equipment.json for lazy loading.
  result.equipment ??= {};
  requireValue(Object.keys(result.shops).length === 18, 'shops', '需要 18 个商店 NPC');
  requireValue(result.shops[result.lampShop], 'shops.lampShop', '缺少神灯商人');
  requireValue(result.grades.length === EQUIPMENT_GRADE_COUNT && result.rarityWeights.ordinary.length === 5 && result.rarityWeights.rare.length === 5, 'shops', '品质规则不完整');
  for (const [id, shop] of Object.entries(result.shops)) {
    requireValue(shop.priceRatePercent > 0 && shop.priceRatePercent <= 300, id, '商人价格倍率无效');
    for (const category of shop.categories) requireValue(result.categories[category] && result.assets[category] && result.assets[`${category}-selected`], id, '分类或分类图片不存在');
    for (const rule of shop.stockRules) {
      if (rule.kind === 'level-range') requireValue(rule.minimumLevel <= rule.maximumLevel, id, '等级范围无效');
      if (rule.kind === 'random-stock') requireValue(result.profiles[rule.profile], id, '随机商品规则不存在');
    }
  }
  for (const [id, equipment] of Object.entries(result.equipment)) {
    requireValue(equipment.variants.length === EQUIPMENT_GRADE_COUNT && equipment.defaultGrade < EQUIPMENT_GRADE_COUNT && equipment.concealedPrices.length === CONCEALED_PRICE_LEVEL_COUNT, id, '装备品质或报价不完整');
  }
  for (const profile of Object.values(result.profiles)) {
    requireValue(profile.uniqueChanceByLevel.length === CONCEALED_PRICE_LEVEL_COUNT, 'shops.profiles', '珍稀物品概率不完整');
    for (const category of ['generic', 'consumable', 'upgrade', 'crafting', 'misc']) requireValue(profile.pools[category], 'shops.profiles', '随机物品池缺失');
    for (const pool of Object.values(profile.pools)) requireValue(pool.reduce((total, entry) => total + entry.weight, 0) <= SHOP_WEIGHT_TOTAL, 'shops.profiles', '权重超过概率基数');
  }
  for (const key of ['slot', 'selection', 'gold', 'silver', 'copper', 'merchant-title']) requireValue(result.assets[key], 'shops.assets', `缺少素材 ${key}`);
  return result;
}

const shopEquipmentFile = shape<{ equipment: Record<string, ShopEquipmentDraft> }>({ equipment: shopEquipment });

export function parseShopEquipment(value: unknown, stats?: CharacterStatsCatalog): ShopCatalog['equipment'] {
  shopEquipmentFile(value, 'shops-equipment');
  const result = value as { equipment: Record<string, ShopEquipmentDraft> };
  for (const [id, equipment] of Object.entries(result.equipment)) {
    if (!equipment.variants) {
      const variants = stats?.equipment[id]?.gradeVariants;
      requireValue(variants?.length === EQUIPMENT_GRADE_COUNT, id, '装备品级需要 character-stats 派生');
      equipment.variants = variants.map(entry => ({
        attack: entry.attack,
        defense: entry.defense,
        gradeName: entry.name,
        optionCount: entry.optionCount,
        socketLimit: entry.socketLimit,
      }));
    }
    requireValue(equipment.variants.length === EQUIPMENT_GRADE_COUNT && equipment.defaultGrade < EQUIPMENT_GRADE_COUNT && equipment.concealedPrices.length === CONCEALED_PRICE_LEVEL_COUNT, id, '装备品质或报价不完整');
  }
  return result.equipment as ShopCatalog['equipment'];
}

export function validateShops(shopCatalog: ShopCatalog, items: ItemCatalog, world: WorldIndex): void {
  for (const [id, shop] of Object.entries(shopCatalog.shops)) {
    requireValue(world.actors[id], id, '商店人物不存在');
    for (const item of shop.fixedStock) requireValue(items.items[item] && !items.items[item].pickup, id, `固定商品不存在 ${item}`);
  }
  for (const profile of Object.values(shopCatalog.profiles)) {
    for (const pool of Object.values(profile.pools)) {
      for (const choice of pool) {
        for (const item of choice.tiers?.map(tier => tier.item) ?? [choice.item]) if (item) requireValue(items.items[item], 'shops.profiles', `随机商品不存在 ${item}`);
      }
    }
  }
  for (const id of Object.keys(shopCatalog.equipment)) requireValue(items.items[id]?.equipment, id, '随机装备不存在');
  for (const map of world.maps) requireValue(shopCatalog.mapShopLevels[map.id] !== undefined, map.id, '地图商品等级不存在');
}

export function validateItemSkills(items: ItemCatalog, battle: BattleCatalog): void {
  requireValue(Object.keys(items.classSkills).length === battle.classes.length, 'items.classSkills', '职业数量不匹配');
  for (const character of battle.classes) {
    requireValue(JSON.stringify(items.classSkills[character.id]) === JSON.stringify(character.skills), character.id, '物品技能候选与职业不匹配');
  }
}

const wardrobe = shape<WardrobeCatalog>({
  defaultShield: optional(boolean),
  companions: optional(record(object({ variants: record(text), fixedParts: array(text) }))),
  textures: array(object({ key: text, file })),
  sprites: record(object({ texture: text, x: integer, y: integer, width: count, height: count, anchorX: number, anchorY: number })),
  variants: record(array(nullable(text))),
  defaults: record(text),
  equipment: record(object({ main: record(text), offHand: record(text) })),
  poses: record(object({
    mirrorX: boolean,
    frameRate: positive,
    frames: array(array(object({ part: text, piece: integer, x: number, y: number, scaleX: number, scaleY: number, angle: number, alpha: number }))),
  })),
  stances: record(record(text)),
  sharedPoses: optional(record(text)),
  storyPoses: optional(record(text)),
  skills: record(record(text)),
  attacks: (value, path) => record(basicAttack)(value, path),
  dualWieldAttacks: optional((value, path) => record(boundBasicAttack)(value, path)),
  frenzyAttacks: optional((value, path) => record(boundBasicAttack)(value, path)),
  frenzyWaitFrames: optional(record(count)),
  skillStances: (value, path) => record(record(object({ poses: record(text), actions: record(nullable(skillAction)) })))(value, path),
});

export function parseWardrobe(value: unknown): WardrobeCatalog {
  wardrobe(value, 'wardrobe');
  const result = value as WardrobeCatalog;
  const textures = new Set(result.textures.map(texture => texture.key));
  for (const sprite of Object.values(result.sprites)) requireValue(textures.has(sprite.texture), 'wardrobe.sprites', '部件纹理不存在');
  for (const pieces of Object.values(result.variants)) {
    for (const piece of pieces) if (piece) requireValue(result.sprites[piece], 'wardrobe.variants', '部件不存在');
  }
  for (const variants of [result.defaults, ...Object.values(result.companions ?? {}).map(companion => companion.variants), ...Object.values(result.equipment).flatMap(entry => [entry.main, entry.offHand])]) {
    for (const variantKey of Object.values(variants)) requireValue(result.variants[variantKey], 'wardrobe.equipment', '服装样式不存在');
  }
  for (const stance of [...Object.values(result.stances), ...Object.values(result.skills), ...(result.sharedPoses ? [result.sharedPoses] : []), ...(result.storyPoses ? [result.storyPoses] : [])]) {
    for (const pose of Object.values(stance)) requireValue(result.poses[pose!], 'wardrobe.stances', '动作不存在');
  }
  for (const id of Object.keys(result.stances)) requireValue(result.attacks[id], 'wardrobe.attacks', '普攻规则缺失');
  for (const [id, attack] of Object.entries(result.attacks)) {
    requireValue(result.stances[id], 'wardrobe.attacks', '武器动作缺失');
    for (const step of attack.combo ?? []) {
      for (const dir of ['north', 'south', 'east', 'west'] as const) requireValue(result.stances[id][step.clips[dir]], 'wardrobe.attacks', `连击人物动作缺失 ${id}.${step.clips[dir]}`);
    }
  }
  for (const [id, attack] of Object.entries(result.dualWieldAttacks ?? {})) {
    requireValue(result.stances[id], 'wardrobe.dualWieldAttacks', '武器动作不存在');
    requireValue(attack.strikes?.length === 2 && attack.strikes[0].hand === 'main-hand' && attack.strikes[1].hand === 'offhand' && attack.strikes[0].frame === attack.strikeFrame && attack.strikes[1].frame > attack.strikeFrame, 'wardrobe.dualWieldAttacks', '双持出手顺序无效');
    for (const dir of ['north', 'south', 'east', 'west'] as const) requireValue(result.stances[id][attack.clips[dir]], 'wardrobe.dualWieldAttacks', '双持人物动作缺失');
  }
  for (const [id, attack] of Object.entries(result.frenzyAttacks ?? {})) {
    requireValue(result.stances[id], 'wardrobe.frenzyAttacks', '武器动作不存在');
    requireValue(attack.timing === 'fixed-animation' && attack.targeting?.target === 'area', 'wardrobe.frenzyAttacks', '范围普攻需要固定动画与范围目标');
    for (const dir of ['north', 'south', 'east', 'west'] as const) {
      const poseId = result.stances[id][attack.clips[dir]];
      const pose = poseId ? result.poses[poseId] : undefined;
      requireValue(pose?.frames.length === attack.cycleFrames, 'wardrobe.frenzyAttacks', '范围普攻人物动作缺失或帧数不匹配');
    }
  }
  for (const id of Object.keys(result.frenzyWaitFrames ?? {})) {
    requireValue(result.stances[id], 'wardrobe.frenzyWaitFrames', '武器动作不存在');
    requireValue(!result.frenzyAttacks?.[id], 'wardrobe.frenzyWaitFrames', '同一装备组合只能声明范围普攻或无动画等待');
  }
  for (const stances of Object.values(result.skillStances)) {
    for (const [id, stance] of Object.entries(stances)) {
      requireValue(result.stances[id], 'wardrobe.skillStances', '武器动作不存在');
      for (const pose of Object.values(stance.poses)) requireValue(result.poses[pose!], 'wardrobe.skillStances', '技能动作不存在');
    }
  }
  for (const pose of Object.values(result.poses)) {
    requireValue(pose.frames.length, 'wardrobe.poses', '动作不能为空');
    for (const frame of pose.frames) for (const part of frame) requireValue(part.scaleX !== 0 && part.scaleY !== 0 && part.alpha >= 0 && part.alpha <= 1, 'wardrobe.poses', '部件变换无效');
  }
  return result;
}

export function validateWardrobe(wardrobeCatalog: WardrobeCatalog, items: ItemCatalog, battle?: BattleCatalog): void {
  for (const [id, item] of Object.entries(items.items)) if (item.equipment) requireValue(wardrobeCatalog.equipment[id], id, '缺少装备外观');
  const required = new Map<string, number>();
  for (const pose of Object.values(wardrobeCatalog.poses)) {
    for (const frame of pose.frames) for (const part of frame) required.set(part.part, Math.max(required.get(part.part) ?? 0, part.piece + 1));
  }
  for (const [id, appearance] of Object.entries(wardrobeCatalog.equipment)) {
    requireValue(items.items[id]?.equipment, id, '外观引用的装备不存在');
    for (const [part, variantKey] of Object.entries({ ...appearance.main, ...appearance.offHand })) {
      requireValue(wardrobeCatalog.variants[variantKey].length >= (required.get(part) ?? 0), id, '动作部件超出服装样式');
    }
  }
  if (!battle) return;
  for (const id of Object.keys(wardrobeCatalog.skillStances)) requireValue(battle.classes.some(c => c.id === id), 'wardrobe.skillStances', '职业不存在');
  for (const character of battle.classes) {
    for (const id of character.skills) {
      if (!battle.skills[id].action) continue;
      for (const dir of ['north', 'south', 'east', 'west'] as const) {
        const key = `skill-${id}-${dir}` as const;
        const pose = wardrobeCatalog.skills[character.id]?.[key];
        requireValue(pose && wardrobeCatalog.poses[pose]?.frames.length === character.actor.clips[key]?.frames, 'wardrobe.skills', `技能动画缺失或时长不匹配 ${key}`);
      }
    }
  }
  for (const attack of [...Object.values(wardrobeCatalog.attacks), ...Object.values(wardrobeCatalog.dualWieldAttacks ?? {}), ...Object.values(wardrobeCatalog.frenzyAttacks ?? {})]) {
    for (const effect of [...attack.swings, ...attack.impacts, ...(attack.projectile ? [attack.projectile.effect] : [])]) requireValue(battle.attackEffects[effect], 'wardrobe.attacks', `普攻特效缺失 ${effect}`);
    for (const step of attack.combo ?? []) {
      for (const effect of [...(step.swings ?? []), ...(step.impacts ?? []), ...(step.projectile ? [step.projectile.effect] : [])]) requireValue(battle.attackEffects[effect], 'wardrobe.attacks', `普攻特效缺失 ${effect}`);
    }
  }
  parseBattle(battle, wardrobeCatalog);
}
