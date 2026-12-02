import { equipmentPower, rollEquipmentNumbers, type CharacterStatsCatalog } from './character-stats.ts';
import { blockedNormalAcquisitionIds, type ItemCatalog, type ItemInstance } from './items.ts';
import { RARITY_UNIQUE } from './loot-pity.ts';

/** 商店交易与货架状态所需的最小会话端口；由 `Session` 结构兼容，保持零双向导入。 */
export interface ShopSessionHost {
  readonly shops: ShopVisits;
  readonly campaign: { readonly start: { readonly map: string } };
  readonly money: number;
  readonly player?: { readonly level: number };
  readonly party?: { groupModifiers(): Record<string, number | undefined> };
  readonly bag: {
    readonly catalog: ItemCatalog;
    readonly entries: readonly ItemInstance[];
    get(id: string): ItemInstance | undefined;
    prepareDrop(item: string): ItemInstance;
    receiveDrop(instance: ItemInstance): unknown;
    take(id: string, quantity: number, notify?: boolean): unknown;
  };
  spendMoney(amount: number): void;
  gainMoney(amount: number): void;
  atomic<T>(operation: () => T, touched: readonly ('bag' | 'coins')[]): T;
}

type StockRule =
  | { kind: 'level-range'; minimumLevel: number; maximumLevel: number; category: 'weapons' | 'armor' }
  | { kind: 'random-stock'; attempts: number; levelRadius: number; profile: 'black-market' | 'lamp' }
  | { kind: 'rare-equipment'; attempts: number };
interface ShopDefinition { name: string; priceRatePercent: number; fixedStock: string[]; categories: string[]; stockRules: StockRule[] }
export interface WeightedItem { weight: number; item?: string | null; tiers?: { item: string | null; level: number }[] }
type RandomCategory = 'generic' | 'equipment' | 'consumable' | 'upgrade' | 'crafting' | 'misc';
export interface ShopCatalog {
  shops: Record<string, ShopDefinition>; lampShop: string;
  categories: Record<string, { name: string; group: 'weapons' | 'armor' }>;
  assets: Record<string, string>; mapShopLevels: Record<string, number>;
  profiles: Record<string, { pools: Record<string, WeightedItem[]>; chances: Record<RandomCategory, number>; uniqueChanceByLevel: number[] }>;
  equipment: Record<string, {
    defaultGrade: number; randomGrade: boolean; dropLevel: number;
    randomGroup: 'weapon' | 'armor' | 'accessory' | 'none'; randomListed: boolean; uniqueListed: boolean;
    variants: { attack: number; defense: number; gradeName: string; optionCount: number; socketLimit: number }[]; concealedPrices: number[]
  }>;
  grades: { name: string; armorName?: string; rarity: number; weight: number }[];
  rarityWeights: { ordinary: number[]; rare: number[] };
}
export interface EquipmentCleanupSettings { maximumLevel: number; rarities: readonly number[] }
export interface EquipmentSaleQuote { entries: { entry: ItemInstance; price: number }[]; total: number }
interface ShopOffer { id: string; instance: ItemInstance; limited: boolean; concealed: boolean; sold: boolean }
export interface ShopVisitsState { mapId?: string; stock: [string, ShopOffer[]][]; serial: number }
const whole = (value: number) => Math.max(0, Math.trunc(value));
/** 原版货架最多 48 格，界面只显示前 16 格；售出的格子留在原位。 */
const SHELF_CAPACITY = 48;
const VISIBLE_SHELF_SLOTS = 16;
/** 等级索引表（隐藏价格、唯一商品概率）的上限。 */
const MAX_ITEM_LEVEL_INDEX = 127;
/** 商店概率表按万分数存放（10000 = 100%）。 */
const CHANCE_SCALE = 10000;
/** 百分比骰面：0..99 表示 0%..99%。 */
const PERCENT_SCALE = 100;
/** 随机装备分组权重：20% 武器，接下来 50% 防具，其余 30% 饰品。 */
const RANDOM_WEAPON_PERCENT = 20;
const RANDOM_ARMOR_PERCENT = 70;

export function itemValue(items: ItemCatalog, stats: CharacterStatsCatalog, id: string, instance?: ItemInstance): number {
  const item = items.items[id];
  if (!item) throw new Error('物品不存在');
  if (!item.equipment) return item.basePrice;
  const source = stats.equipment[id];
  if (!source) throw new Error('装备数值不存在');
  const power = equipmentPower(source, instance ?? { id: 'quote', item: id, quantity: 1, enhancement: 0, gems: [] });
  const level = item.level;
  const kind = item.priceKind ?? (source.attack ? 'weapon' : source.defense ? 'armor' : 'accessory');
  const options = instance?.numbers?.modifiers.length ?? source.optionCount + source.fixedOptions.length;
  const value = kind === 'weapon' ? whole(power.attack * (level + 140) / 10) : kind === 'armor' ? whole(power.defense * (level + 140) / 50) :
    whole((level + 5) * (level + 140 + options * 50) / 40);
  return item.pricePremium ? value * 8 + 30000 : value;
}
export function saleValue(value: number): number { return value ? Math.floor(value * 2 / 11) + 1 : 0; }

/** Limited stock occupies up to sixteen slots across merchants until the map changes. */
export class ShopVisits {
  mapId?: string;
  private stock = new Map<string, ShopOffer[]>();
  private serial = 0;
  captureState(): ShopVisitsState { return structuredClone({ mapId: this.mapId, stock: [...this.stock], serial: this.serial }); }
  restoreState(state: ShopVisitsState): void {
    const restored = structuredClone(state); this.mapId = restored.mapId; this.stock = new Map(restored.stock); this.serial = restored.serial;
  }
  enterMap(map: string): void { if (map !== this.mapId) { this.stock.clear(); this.mapId = map; } }
  identity(): string { return `merchandise-${++this.serial}`; }
  open(id: string, create: (capacity: number) => ShopOffer[]): ShopOffer[] {
    let offers = this.stock.get(id);
    if (!offers) {
      const occupied = [...this.stock.values()].reduce((total, entries) => total + entries.length, 0);
      offers = create(Math.max(0, 16 - occupied)); this.stock.set(id, offers);
    }
    return offers;
  }
}

export class Storefront {
  readonly shop: ShopDefinition;
  category?: string;
  private stock: ShopOffer[] = [];
  private readonly catalog: ShopCatalog;
  private readonly session: ShopSessionHost;
  private readonly items: ItemCatalog;
  private readonly stats: CharacterStatsCatalog;
  private readonly random: () => number;
  private readonly blocked: ReadonlySet<string>;
  constructor(catalog: ShopCatalog, items: ItemCatalog, stats: CharacterStatsCatalog, session: ShopSessionHost,
    shopId: string, mapId: string, random: () => number = Math.random) {
    const shop = catalog.shops[shopId];
    if (!shop) throw new Error('商店不存在');
    this.shop = shop; this.catalog = catalog; this.items = items; this.stats = stats; this.session = session; this.random = random;
    this.blocked = blockedNormalAcquisitionIds(items);
    session.shops.enterMap(mapId || session.shops.mapId || session.campaign.start.map);
    if (shop.categories.length) this.selectCategory(shop.categories[0]);
    else {
      this.stock = shop.fixedStock.filter(id => items.items[id] && !items.items[id].pickup && !this.blocked.has(id)).map(id => this.createOffer(id, false));
      const rules = shop.stockRules.filter(rule => rule.kind !== 'level-range');
      if (rules.length) this.stock.push(...session.shops.open(shopId, capacity => {
        const offers: ShopOffer[] = [];
        for (const rule of rules) {
          const range = rule.kind === 'rare-equipment' ? this.rareRange() : undefined;
          for (let attempt = 0; attempt < rule.attempts && offers.length < capacity; attempt++) {
            const offer = rule.kind === 'rare-equipment' ? this.rareOffer(range!) : this.randomOffer(rule);
            if (offer) offers.push(offer);
          }
        }
        return offers;
      }));
      this.stock = this.stock.slice(0, SHELF_CAPACITY);
    }
  }
  /** Sold slots stay in place; the native shelf displays its first sixteen positions. */
  get offers(): readonly ShopOffer[] { return this.stock.slice(0, VISIBLE_SHELF_SLOTS); }
  /** 说明面板要按同一份装备数值算出攻击／防御，报价与详情因此不会各算一套。 */
  get characterStats(): CharacterStatsCatalog { return this.stats; }
  selectCategory(category: string): void {
    if (!this.shop.categories.includes(category)) throw new Error('商品分类不存在');
    if (this.category === category) return;
    this.category = category; this.stock = [];
    for (const rule of this.shop.stockRules) if (rule.kind === 'level-range') {
      for (const [id, item] of Object.entries(this.items.items)) {
        if (!this.blocked.has(id) && item.kind === category && item.storeListed && item.level >= rule.minimumLevel && item.level <= rule.maximumLevel)
          this.stock.push(this.createOffer(id, false));
        if (this.stock.length >= SHELF_CAPACITY) break;
      }
    }
  }
  private roll(min: number, max: number): number {
    const value = this.random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('随机结果无效');
    return min + Math.floor(value * (max - min + 1));
  }
  private weighted(weights: number[], total = weights.reduce((sum, weight) => sum + weight, 0)): number {
    if (!total) return -1;
    let draw = this.roll(0, total - 1);
    return weights.findIndex(weight => { draw -= weight; return draw < 0; });
  }
  private grade(mode: 'ordinary' | 'rare'): number {
    const rarity = this.weighted(this.catalog.rarityWeights[mode]);
    return this.weighted(this.catalog.grades.map(grade => grade.rarity === rarity ? grade.weight : 0));
  }
  private createOffer(item: string, limited: boolean, grade?: number, concealed = false, withSockets = true): ShopOffer {
    if (this.blocked.has(item)) throw new Error(`不可正常获取的物品不进入商店：${item}`);
    const id = this.session.shops.identity();
    const instance: ItemInstance = { id, item, quantity: 1, enhancement: 0, gems: [] };
    const template = this.catalog.equipment[item];
    if (template) {
      const selectedGrade = grade ?? (limited && template.randomGrade ? this.grade('ordinary') : template.defaultGrade);
      const variant = template.variants[selectedGrade],
        // 选中的品级要写进 definition 本身：商店模板的变体只带 `gradeName`，不带 `defaultGrade`，
        // 而 `rollEquipmentNumbers` 是按 `defaultGrade` 写实例品级的。不写的话它会用主模板的原生
        // 品级，然后这里再覆盖一次——品级因此有两个写入点，改一处不影响另一处，也没有报错。
        definition = { ...this.stats.equipment[item], ...variant, defaultGrade: selectedGrade, optionCount: limited ? variant.optionCount : 0 };
      instance.numbers = {
        ...rollEquipmentNumbers(definition, (min, max) => this.roll(min, max), limited && withSockets),
        baseAttack: variant.attack, baseDefense: variant.defense
      };
    } else {
      // Gems and other instance-specific goods use the same initializer as ground items.
      const prepared = this.session.bag.prepareDrop(item);
      if (prepared.numbers) instance.numbers = prepared.numbers;
    }
    return { id, instance, limited, concealed, sold: false };
  }
  private equipmentOffer(minimum: number, maximum: number, grade?: number, concealed = false): ShopOffer | undefined {
    const draw = this.roll(0, PERCENT_SCALE - 1), group = draw < RANDOM_WEAPON_PERCENT ? 'weapon' : draw < RANDOM_ARMOR_PERCENT ? 'armor' : 'accessory';
    const candidates = Object.keys(this.catalog.equipment).filter(id => {
      const item = this.catalog.equipment[id];
      return !this.blocked.has(id) && item.randomListed && item.randomGroup === group && item.dropLevel >= minimum && item.dropLevel <= maximum;
    }).slice(0, 64);
    if (!candidates.length) return;
    return this.createOffer(candidates[this.roll(0, candidates.length - 1)], true, grade, concealed);
  }
  /** 唯一商店货固定使用品级表里「唯一」稀有度那一档的名字。 */
  private uniqueGrade(): number {
    return this.catalog.grades.findIndex(grade => grade.rarity === RARITY_UNIQUE);
  }
  private uniqueOffer(level: number, concealed = false): ShopOffer | undefined {
    const grade = this.uniqueGrade();
    if (grade < 0) return;
    const candidates = Object.keys(this.catalog.equipment).filter(id => !this.blocked.has(id) && this.catalog.equipment[id].uniqueListed && this.items.items[id].level <= level);
    if (!candidates.length) return;
    return this.createOffer(candidates[this.roll(0, candidates.length - 1)], true, grade, concealed, false);
  }
  private rareRange(): [number, number] {
    const level = this.session.player?.level ?? 1, lower = Math.max(level, 6) - 5;
    const average = Math.floor((this.roll(lower, level + 5) + this.roll(lower, level + 5)) / 2);
    const minimum = Math.max(average, 6) - 5;
    return [minimum, Math.max(average + 2, minimum)];
  }
  private rareOffer([minimum, maximum]: [number, number]): ShopOffer | undefined {
    const grade = this.grade('rare');
    return grade === this.uniqueGrade() ? this.uniqueOffer(maximum, true) : this.equipmentOffer(minimum, maximum, grade, true);
  }
  private randomOffer(rule: Extract<StockRule, { kind: 'random-stock' }>): ShopOffer | undefined {
    const profile = this.catalog.profiles[rule.profile];
    const level = rule.profile === 'lamp' ? this.session.player?.level ?? 1 : this.catalog.mapShopLevels[this.session.shops.mapId!] ?? 0;
    const minimum = Math.max(1, level - rule.levelRadius), maximum = level + rule.levelRadius;
    for (const category of ['generic', 'equipment', 'consumable', 'upgrade', 'crafting', 'misc'] as const) {
      if (this.roll(0, CHANCE_SCALE - 1) >= profile.chances[category]) continue;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (category === 'equipment') { const offer = this.equipmentOffer(minimum, maximum); if (offer) return offer; }
        else {
          const pool = profile.pools[category], choice = pool[this.weighted(pool.map(entry => entry.weight), CHANCE_SCALE)];
          const id = choice?.tiers ? choice.tiers.find(tier => tier.level <= level)?.item : choice?.item;
          if (id && this.items.items[id] && !this.items.items[id].pickup && !this.blocked.has(id)) return this.createOffer(id, true);
        }
      }
    }
    if (this.roll(0, CHANCE_SCALE - 1) < profile.uniqueChanceByLevel[Math.min(MAX_ITEM_LEVEL_INDEX, level)]) return this.uniqueOffer(level);
  }
  private offer(id: string): ShopOffer {
    const offer = this.offers.find(offer => offer.id === id);
    if (!offer || offer.sold) throw new Error('这件商品已不在货架上');
    return offer;
  }
  buyPrice(id: string): number {
    const offer = this.offer(id);
    const price = offer.concealed ? this.catalog.equipment[offer.instance.item].concealedPrices[Math.min(MAX_ITEM_LEVEL_INDEX, this.session.player?.level ?? 1)] :
      whole(itemValue(this.items, this.stats, offer.instance.item, offer.instance) * this.shop.priceRatePercent / 100);
    const discount = this.session.party?.groupModifiers()['buy-discount'] ?? 0;
    return price - whole(price * discount / 1000);
  }

  /** 当前金币和库存共同决定一次最多能买几件。 */
  buyLimit(id: string): number {
    const offer = this.offer(id), item = this.items.items[offer.instance.item];
    const stock = !offer.limited && item.stackable ? 99 : 1;
    const price = this.buyPrice(id);
    return Math.min(stock, price > 0 ? Math.floor(this.session.money / price) : stock);
  }
  sellPrice(entry: ItemInstance): number {
    const item = this.items.items[entry.item];
    if (!item || item.category === 'quest' || item.sellable === false) return 0;
    const price = saleValue(itemValue(this.items, this.stats, entry.item, entry));
    return price + whole(price * (this.session.party?.groupModifiers()['sell-price'] ?? 0) / 1000);
  }
  buy(id: string, quantity: number): number {
    const offer = this.offer(id), item = this.items.items[offer.instance.item];
    const maximum = !offer.limited && item.stackable ? 99 : 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum) throw new Error('购买数量无效');
    const total = this.buyPrice(id) * quantity;
    if (!Number.isSafeInteger(total) || total < 1) throw new Error('商品价格无效');
    if (this.session.money < total) throw new Error('金币不足');
    this.session.atomic(() => {
      for (let i = 0; i < quantity; i++) this.session.bag.receiveDrop(offer.instance);
      this.session.spendMoney(total);
      // 卖出标记放在最后：前面任何一步失败都不该把商品留在已售状态。
      if (offer.limited) offer.sold = true;
    }, ['bag', 'coins']);
    return total;
  }
  previewCleanup(settings: EquipmentCleanupSettings): EquipmentSaleQuote {
    const entries = this.session.bag.entries.filter(entry => {
      const item = this.session.bag.catalog.items[entry.item];
      const grade = entry.numbers?.grade ?? this.characterStats.equipment[entry.item]?.defaultGrade ?? 2;
      const rarity = this.catalog.grades[grade]?.rarity;
      return item.equipment && !entry.locked && entry.enhancement === 0 && !entry.gems.length && !entry.numbers?.chaos
        && item.level <= settings.maximumLevel && rarity !== undefined && settings.rarities.includes(rarity) && this.sellPrice(entry) > 0;
    }).map(entry => ({ entry: structuredClone(entry), price: this.sellPrice(entry) }));
    return { entries, total: entries.reduce((sum, { entry, price }) => sum + entry.quantity * price, 0) };
  }
  sellCleanup(quote: EquipmentSaleQuote, settings: EquipmentCleanupSettings): number {
    const current = this.previewCleanup(settings);
    if (JSON.stringify(current) !== JSON.stringify(quote)) throw new Error('装备或价格已变化，请重新检查清单');
    return this.sellMany(quote.entries.map(({ entry }) => ({ id: entry.id, quantity: entry.quantity })));
  }
  sell(entryId: string, quantity: number): number {
    const entry = this.session.bag.get(entryId);
    if (!entry || !this.session.bag.entries.some(item => item.id === entryId)) throw new Error('请先卸下装备，或重新选择物品');
    if (entry.locked) throw new Error('装备已锁定，不能出售');
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > entry.quantity) throw new Error('出售数量无效');
    const total = this.sellPrice(entry) * quantity;
    if (!Number.isSafeInteger(total) || total < 1 || this.session.money + total > Number.MAX_SAFE_INTEGER) throw new Error('此物品无法出售');
    this.session.atomic(() => {
      this.session.bag.take(entryId, quantity, false);
      this.session.gainMoney(total);
    }, ['bag', 'coins']);
    return total;
  }
  /** 批量出售：先整批校验，再一次性扣物品、只通知一次；任意一件无效则整批不落地。 */
  sellMany(entries: readonly { id: string; quantity: number }[]): number {
    if (!entries.length) throw new Error('请选择要出售的物品');
    const ids = new Set<string>();
    let total = 0;
    for (const { id, quantity } of entries) {
      if (ids.has(id)) throw new Error('出售数量无效');
      ids.add(id);
      const entry = this.session.bag.get(id);
      if (!entry || !this.session.bag.entries.some(item => item.id === id)) throw new Error('请先卸下装备，或重新选择物品');
      if (entry.locked) throw new Error('装备已锁定，不能出售');
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > entry.quantity) throw new Error('出售数量无效');
      const price = this.sellPrice(entry) * quantity;
      if (!Number.isSafeInteger(price) || price < 1) throw new Error('此物品无法出售');
      total += price;
      if (!Number.isSafeInteger(total) || this.session.money + total > Number.MAX_SAFE_INTEGER) throw new Error('此物品无法出售');
    }
    this.session.atomic(() => {
      for (const { id, quantity } of entries) this.session.bag.take(id, quantity, false);
      this.session.gainMoney(total);
    }, ['bag', 'coins']);
    return total;
  }
}
