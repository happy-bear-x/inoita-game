import { equipmentLevel } from './chaos-equipment.ts';
import type { ItemNotice } from './item-application.ts';
import { equipmentModifierTotals } from './equipment-modifiers.ts';
import { boundedHealth } from './status-hud.ts';
import { Bag, type BagRules } from './bag.ts';
import type { Equipment, EquipmentSlot, ItemCatalog, ItemInstance } from './items.ts';
import {
  DEFAULT_EQUIPMENT_GRADE, PRIMARY_STATS, primaryAttributesFrom,
  type EnhancementRule, type EquipmentGradeSeed, type ItemNumbers, type Modifier, type ModifierRange, type PrimaryAttributes, type PrimaryStat,
} from './item-stats.ts';
import { calculateEffectiveDefense, physicalResistanceFor, calculateMagicResistance, eligibleShieldBlock, type PhysicalFighter } from './physical-hit.ts';
import { applyAttributeModifiers, type AttributeModifier } from './combat-operation.ts';
import { chaosThreshold, doubleThreshold, enhancementOdds, ENHANCEMENT_ROLL_MAX } from './enhancement.ts';

export { DEFAULT_EQUIPMENT_GRADE, PRIMARY_STATS, primaryAttributesFrom };
export type { EnhancementRule, EquipmentGradeSeed, ItemNumbers, Modifier, ModifierRange, PrimaryAttributes, PrimaryStat };
/** 原版比率按千分之一存：1000 表示 100.0%，显示百分比时除以 10。 */
export const THOUSANDTHS_PER_PERCENT = 10;
interface EquipmentGradeVariant {
  attack: number; defense: number; name: string; rarity: number; optionCount: number; socketLimit: number;
}
export interface EquipmentNumbers {
  attack: number; defense: number; gradeName: string; magicPercent: number[];
  defaultGrade?: number; defaultRarity?: number; gradeVariants?: EquipmentGradeVariant[];
  criticalRate: number; hitBonus: number; magicAttackRate: number; shieldBlock: number;
  fixedOptions: ModifierRange[]; randomOptions: ModifierRange[]; optionCount: number;
  socketLimit: number; enhancementUses: number[]; fixedEnhancementUses: number | null;
}
interface GradeDefinition { index: number; name: string; rarity: number; weight: number }
export interface CharacterStatsCatalog {
  maxLevel: number; statPointsPerLevel: number; skillPointsPerLevel: number;
  grades?: GradeDefinition[];
  experience: (number | null)[]; classes: Record<string, PrimaryAttributes>;
  modifiers: Record<string, { label: string; percent: boolean }>;
  equipment: Record<string, EquipmentNumbers>;
  gems: Record<string, ModifierRange[][]>;
  enchantments: Record<string, Record<string, EnhancementRule>>;
}

export function experienceAfterReward(catalog: Pick<CharacterStatsCatalog, 'maxLevel' | 'experience'>,
  level: number, experience: number, amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('经验奖励无效');
  if (amount === 0 || level >= catalog.maxLevel) return;
  const originalLevel = level;
  experience += amount;
  while (level < catalog.maxLevel) {
    const required = catalog.experience[level - 1] ?? Infinity;
    if (experience < required) break;
    experience -= required; level++;
  }
  return { level, experience: level === catalog.maxLevel ? 0 : experience, gained: level - originalLevel };
}
export interface CharacterPanel {
  attributes: PrimaryAttributes; maxHealth: number; maxMana: number;
  physicalAttack: number; magicAttack: number; criticalRate: number; hitRate: number;
  /** 装备与体力合计的原始防御；defense 保留面板上的有效防御。 */
  baseDefense: number;
  /** 装备魔抗的有符号合计，供战斗合并被动与Buff后再限制上界。 */
  baseMagicResistance: number;
  criticalDamage: number; defense: number; defenseRate: number; physicalResistance: number; magicResistance: number;
  evasionRate: number; weaponBlock: number; shieldBlock: number;
  /** 实际副手物品是盾；原版盾挡属性只在这种情况给出数值。 */
  offhandShield: boolean;
  hitBase: number; hitBonus: number; evasionBase: number; evasionBonus: number;
  criticalResistance: number; criticalDamageResistance: number;
}
const emptyAttributes = (): PrimaryAttributes => ({ strength: 0, dexterity: 0, vitality: 0, intelligence: 0, mentality: 0 });
const trunc = Math.trunc;

/** 千分比满额，同时是各加成式的分母。 */
const PER_MILLE = 1000;
/** 武器类型给力量的加成率（千分比）：双手 700、长枪 650、长剑／斧／锤 600、其余武器 500。 */
const STRENGTH_RATE_TWO_HANDED = 700, STRENGTH_RATE_SPEAR = 650, STRENGTH_RATE_MARTIAL = 600, STRENGTH_RATE_OTHER = 500;
/** 法杖与宝珠给智力的加成率（千分比）：法杖 600、宝珠 700，其余武器满额。 */
const INTELLIGENCE_RATE_STAFF = 600, INTELLIGENCE_RATE_ORB = 700;
/** 法杖与宝珠给精力的加成率（千分比），其余武器满额。 */
const MENTALITY_RATE_CASTING = 600;
/** 敏捷对物攻的贡献折半。 */
const DEXTERITY_ATTACK_DIVISOR = 2;
/** 最大生命 = 基础值 + 等级 × 每级 + 体力 × 每点。 */
const BASE_HEALTH = 640, HEALTH_PER_LEVEL = 72, HEALTH_PER_VITALITY = 80;
/** 最大魔法的基础值，其余来自加成。 */
const BASE_MAX_MANA = 200;
/** 命中基础 = 该系数 ×（敏捷 + 精力）。 */
const HIT_BASE_PER_POINT = 4;
/** 回避加成与回避显示的千分比上限。 */
const RATE_CAP = 750;
/** 默认暴击率、暴击伤害与武器格挡（千分比）。 */
const DEFAULT_CRITICAL_RATE = 30, DEFAULT_CRITICAL_DAMAGE = 1000, DEFAULT_WEAPON_BLOCK = 30;
/** 命中显示 =（1000 × 命中基础 + 分子）/（命中基础 + 等级 + 偏移）+ 加成 + 常数项，千分比。 */
const HIT_NUMERATOR = 20000, HIT_LEVEL_OFFSET = 35, HIT_DISPLAY_BONUS = 100;
/** 回避显示 = min(750, 1000 + 加成 −（等级系数 × 等级 + 常数）/（每级除数 × 等级 + 敏捷 + 偏移））。 */
const EVASION_LEVEL_FACTOR = 5000, EVASION_CONSTANT = 1000000, EVASION_LEVEL_DIVISOR = 5, EVASION_DEXTERITY_OFFSET = 1200;

const MAX_ENHANCEMENT_LEVEL = 30;
/** 开槽先过 80% 判断，再按权重依次累加决定孔数。 */
const SOCKET_CHANCE_PERCENT = 80, SOCKET_WEIGHTS = [35, 30, 20, 15];

function hitRateFor(hitBase: number, hitBonus: number, level: number): number {
  return trunc((hitBase * PER_MILLE + HIT_NUMERATOR) / (hitBase + level + HIT_LEVEL_OFFSET)) + Math.max(0, hitBonus) + HIT_DISPLAY_BONUS;
}

function evasionRateFor(evasionBonus: number, dexterity: number, level: number): number {
  return Math.min(RATE_CAP, PER_MILLE + Math.max(0, Math.min(RATE_CAP, evasionBonus))
    - trunc((EVASION_LEVEL_FACTOR * level + EVASION_CONSTANT) / (EVASION_LEVEL_DIVISOR * level + dexterity + EVASION_DEXTERITY_OFFSET)));
}

/**
 * 把常驻被动叠到人物状态页上。只改显示用的派生字段；`baseDefense` 和
 * `baseMagicResistance` 保持原始值，战斗仍从基础值重新叠加，避免同一份被动算两次。
 * `resolve` 可选：由战斗侧提供时，它已经负责叠加常驻被动和 Buff，本函数不再单独套 `modifiers`，
 * 避免同一份被动算两次。菜单打开时战斗已暂停，调用方每次重绘读一次即可，不需要逐帧刷新。
 */
export function effectiveCharacterPanel(panel: CharacterPanel, level: number, modifiers: readonly AttributeModifier[],
  resolve?: (key: string, base: number) => number, baseZealotRate = 0): CharacterPanel {
  const value = resolve ?? ((key: string, base: number) => applyAttributeModifiers(key, base, modifiers));
  const defense = Math.max(0, value('defense', panel.baseDefense));
  const defenseRate = Math.max(0, value('defenseRate', panel.defenseRate));
  const effectiveDefense = calculateEffectiveDefense(defense, defenseRate);
  const rawPhysicalResistance = physicalResistanceFor(effectiveDefense, level) + value('physicalResistanceBonus', 0);
  const zealotRate = Math.max(0, value('zealotRate', baseZealotRate));
  const physicalResistance = rawPhysicalResistance - trunc(Math.max(0, rawPhysicalResistance) * zealotRate / PER_MILLE);
  const hitBase = value('hitBase', panel.hitBase), hitBonus = Math.max(0, value('hitBonus', panel.hitBonus));
  const evasionBase = value('evasionBase', panel.evasionBase);
  const evasionBonus = Math.max(0, Math.min(RATE_CAP, value('evasionBonus', panel.evasionBonus)));
  return {
    ...panel,
    physicalAttack: Math.max(0, value('physicalAttack', panel.physicalAttack)),
    magicAttack: Math.max(0, value('magicAttack', panel.magicAttack)),
    maxHealth: value('maxHealth', panel.maxHealth), maxMana: value('maxMana', panel.maxMana),
    criticalRate: Math.max(0, value('criticalRate', panel.criticalRate)),
    criticalDamage: Math.max(0, value('criticalDamage', panel.criticalDamage)),
    criticalResistance: Math.max(0, value('criticalResistance', panel.criticalResistance)),
    criticalDamageResistance: Math.max(0, value('criticalDamageResistance', panel.criticalDamageResistance)),
    hitBase, hitBonus, hitRate: hitRateFor(hitBase, hitBonus, level),
    defense: effectiveDefense, defenseRate,
    physicalResistance,
    magicResistance: calculateMagicResistance(value('magicResistance', panel.baseMagicResistance)),
    evasionBase, evasionBonus, evasionRate: evasionRateFor(evasionBonus, evasionBase, level),
    weaponBlock: Math.max(0, value('weaponBlock', panel.weaponBlock)),
    shieldBlock: eligibleShieldBlock(value('shieldBlock', panel.shieldBlock), panel.offhandShield)
  };
}

/** 固定种子只决定物品实例的初次掷骰；重算面板不会重新生成词条。 */
function itemRandom(identity: string): (min: number, max: number) => number {
  let seed = 2166136261;
  for (const char of identity) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  return (min, max) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return min + Math.floor(seed / 4294967296 * (max - min + 1)); };
}
export function enhancementBonus(entry: ItemInstance): number {
  const rule = entry.numbers?.enhancementRule;
  return rule ? entry.enhancement * rule.step + Math.max(0, entry.enhancement - rule.threshold + 1) * rule.extra : 0;
}
export function equipmentPower(definition: EquipmentNumbers, entry: ItemInstance) {
  const bonus = enhancementBonus(entry);
  const baseAttack = entry.numbers?.baseAttack ?? definition.attack, baseDefense = entry.numbers?.baseDefense ?? definition.defense;
  const rate = entry.numbers?.chaos?.valuePercent ?? 100;
  const attack = baseAttack ? (entry.numbers?.chaos ? Math.max(1, trunc((baseAttack + bonus) * rate / 100)) : baseAttack + bonus) : 0;
  return { attack, magicAttack: trunc(attack * (entry.numbers?.magicPercent ?? 0) / 100), defense: baseDefense ? trunc((baseDefense + bonus) * rate / 100) : 0 };
}

export function calculateCharacter(catalog: CharacterStatsCatalog, items: ItemCatalog, classId: string, level: number,
  allocated: PrimaryAttributes, equipped: Partial<Record<string, ItemInstance>>): CharacterPanel {
  const base = catalog.classes[classId]; if (!base) throw new Error('职业数值不存在');
  const modifiers = equipmentModifierTotals(Object.values(equipped));
  const attributes = emptyAttributes();
  for (const key of PRIMARY_STATS) attributes[key] = base[key] + allocated[key] + (modifiers.get(key) ?? 0);
  const bonuses: Record<string, number> = {}; let attack = 0, magic = 0, defense = 0;
  const add = (key: string, value: number) => { bonuses[key] = (bonuses[key] ?? 0) + value; };
  for (const [slot, entry] of Object.entries(equipped)) {
    if (!entry) continue; const definition = catalog.equipment[entry.item];
    if (!definition) throw new Error('装备数值不存在');
    const power = equipmentPower(definition, entry);
    if (slot === 'main-hand') { attack += power.attack; magic += power.magicAttack; }
    defense += power.defense;
    for (const key of ['criticalRate', 'hitBonus', 'magicAttackRate', 'shieldBlock'] as const) add(key, definition[key]);
  }
  const main = equipped['main-hand'], weapon = main ? items.items[main.item].kind : 'unarmed';
  const strengthRate = weapon === 'two-handed' ? STRENGTH_RATE_TWO_HANDED : weapon === 'spear' ? STRENGTH_RATE_SPEAR : ['longsword', 'axe', 'mace'].includes(weapon) ? STRENGTH_RATE_MARTIAL : STRENGTH_RATE_OTHER;
  const intelligenceRate = weapon === 'unarmed' ? 0 : weapon === 'staff' ? INTELLIGENCE_RATE_STAFF : weapon === 'orb' ? INTELLIGENCE_RATE_ORB : PER_MILLE;
  const mentalityRate = weapon === 'unarmed' ? 0 : ['staff', 'orb'].includes(weapon) ? MENTALITY_RATE_CASTING : PER_MILLE;
  const bonusOf = (key: string) => (bonuses[key] ?? 0) + (modifiers.get(key) ?? 0);
  const physicalAttack = Math.max(0, trunc((attack + trunc(attributes.strength * strengthRate / PER_MILLE) + trunc(attributes.dexterity / DEXTERITY_ATTACK_DIVISOR)) * (PER_MILLE + bonusOf('physicalAttackRate')) / PER_MILLE));
  const magicAttack = Math.max(0, trunc((magic + trunc(attributes.intelligence * intelligenceRate / PER_MILLE) + trunc(attributes.mentality * mentalityRate / PER_MILLE)) * (PER_MILLE + bonusOf('magicAttackRate')) / PER_MILLE));
  const baseDefense = defense + attributes.vitality, defenseRate = bonusOf('defenseRate');
  defense = calculateEffectiveDefense(baseDefense, defenseRate);
  const hitBase = HIT_BASE_PER_POINT * (attributes.dexterity + attributes.mentality);
  const offhandShield = equipped['off-hand'] !== undefined && items.items[equipped['off-hand']!.item]?.kind === 'shield';
  return {
    attributes, maxHealth: BASE_HEALTH + HEALTH_PER_LEVEL * level + HEALTH_PER_VITALITY * attributes.vitality, maxMana: BASE_MAX_MANA + bonusOf('maxMana'),
    physicalAttack, magicAttack, hitBase, hitBonus: Math.max(0, bonusOf('hitBonus')), evasionBase: attributes.dexterity,
    evasionBonus: Math.max(0, Math.min(RATE_CAP, bonusOf('evasionBonus'))),
    criticalResistance: Math.max(0, bonusOf('criticalResistance')), criticalDamageResistance: Math.max(0, bonusOf('criticalDamageResistance')),
    criticalRate: Math.max(0, DEFAULT_CRITICAL_RATE + bonusOf('criticalRate')),
    hitRate: hitRateFor(hitBase, Math.max(0, bonusOf('hitBonus')), level),
    criticalDamage: Math.max(0, DEFAULT_CRITICAL_DAMAGE + bonusOf('criticalDamage')), baseDefense, defense, defenseRate,
    physicalResistance: physicalResistanceFor(defense, level), baseMagicResistance: bonusOf('magicResistance'),
    magicResistance: calculateMagicResistance(bonusOf('magicResistance')),
    evasionRate: evasionRateFor(bonusOf('evasionBonus'), attributes.dexterity, level),
    weaponBlock: Math.max(0, DEFAULT_WEAPON_BLOCK + bonusOf('weaponBlock')), shieldBlock: eligibleShieldBlock(bonusOf('shieldBlock'), offhandShield),
    offhandShield
  };
}

/** 角色面板转成战斗取值的基础形态；被动、增益和副手资格由战斗条件继续叠加。 */
export function fighterBaseFromPanel(panel: CharacterPanel, level: number, zealotRate = 0): PhysicalFighter {
  return {
    level, physicalAttack: panel.physicalAttack, defense: panel.baseDefense, defenseRate: panel.defenseRate,
    magicAttack: panel.magicAttack, maxHealth: panel.maxHealth, hitBase: panel.hitBase, hitBonus: panel.hitBonus,
    evasionBase: panel.evasionBase, evasionBonus: panel.evasionBonus, criticalRate: panel.criticalRate,
    criticalResistance: panel.criticalResistance, criticalDamage: panel.criticalDamage,
    criticalDamageResistance: panel.criticalDamageResistance, weaponBlock: panel.weaponBlock,
    shieldBlock: panel.shieldBlock, physicalResistance: panel.physicalResistance,
    magicResistance: panel.baseMagicResistance, zealotRate
  };
}

/**
 * 只读预览：把目标装备的宝石词条换成 `gemModifiers` 后重算面板。
 * 目标已穿戴时替换原槽位；目标在背包里且给了空槽时按「装备后」放进该槽。
 */
export function previewGemPanel(options: {
  catalog: CharacterStatsCatalog; items: ItemCatalog; classId: string; level: number;
  allocated: PrimaryAttributes; equipped: Equipment; bag: Bag;
  targetId: string; gemModifiers: Modifier[]; emptySlot?: EquipmentSlot;
}): CharacterPanel | undefined {
  const slot = Object.entries(options.equipped).find(([, id]) => id === options.targetId)?.[0] as EquipmentSlot | undefined;
  if (!slot && !options.emptySlot) return undefined;
  const target = options.bag.get(options.targetId);
  if (!target?.numbers) return undefined;
  const clone = structuredClone(target); clone.numbers!.gemModifiers = options.gemModifiers.map(modifier => ({ ...modifier }));
  const equipped: Partial<Record<EquipmentSlot, ItemInstance>> = {};
  for (const [key, id] of Object.entries(options.equipped)) if (id) equipped[key as EquipmentSlot] = options.bag.get(id);
  const targetSlot = slot ?? options.emptySlot!, rule = options.items.items[target.item]?.equipment;
  // 预览也要执行换手规则：装双手武器会卸下副手，把盾/副手武器放进空副手会卸下双手主手。
  if (targetSlot === 'main-hand' && rule?.twoHanded) delete equipped['off-hand'];
  if (targetSlot === 'off-hand') {
    const main = equipped['main-hand'];
    if (main && options.items.items[main.item]?.equipment?.twoHanded) delete equipped['main-hand'];
  }
  equipped[targetSlot] = clone;
  return calculateCharacter(options.catalog, options.items, options.classId, options.level, options.allocated, equipped);
}

/** 主角的等级、已分配属性与物品实例，共同属于当前游戏会话。 */
export interface BattleCharacterState {
  level: number;
  allocation: PrimaryAttributes;
  health: number;
  mana: number;
  resourceLimits: { maxHealth: number; maxMana: number } | null;
  experience: number;
  bonusSkillPoints: number;
  spentSkillPoints: number;
}

export class BattleCharacter {
  readonly classId: string;
  readonly bag: Bag;
  readonly catalog: CharacterStatsCatalog;
  private currentLevel = 1;
  private allocation = emptyAttributes();
  private health = 0;
  private mana = 0;
  private combatResourceLimits: { maxHealth: number; maxMana: number } | null = null;
  private experience = 0;
  private bonusSkillPoints = 0;
  private spentSkillPoints = 0;
  private bonusSkillPointsPerLevel?: () => number;
  private skillUseHandler?: (item: string, skill?: string, memberId?: string) => string | undefined;
  private listeners = new Set<() => void>();
  /** 面板缓存：数值、装备或等级没变时，`hero.player` 不该每次都重算全套属性。 */
  private panelCache?: { bagRevision: number; level: number; panelRevision: number; panel: CharacterPanel };
  private panelRevision = 0;
  constructor(classId: string, catalog: CharacterStatsCatalog, items: ItemCatalog) {
    if (!catalog.classes[classId]) throw new Error('职业数值不存在');
    this.classId = classId; this.catalog = catalog;
    const rules: BagRules = {
      initialize: (entry, drop) => this.initializeItem(entry, drop),
      equipProblem: entry => equipmentLevel(items.items[entry.item], entry) > this.level ? `需要等级 ${equipmentLevel(items.items[entry.item], entry)}，当前等级 ${this.level}` : undefined,
      targetProblem: (source, target) => this.targetProblem(source, target, items),
      enchant: (source, target, random) => {
        const name = items.items[target.item].name, level = target.enhancement;
        // 混沌卷轴先判定成败，失败降一级且不再往下走（原版 0x1a7214–0x1a730c；阈值公式见 enchant-2026-10-12.md:52）。
        if (items.items[source.item].use?.requiresEnhanced && !enhancementSucceeds(random, chaosThreshold(level)))
          return { level: Math.max(0, level - 1), message: `${name} 强化失败，降为 +${Math.max(0, level - 1)}` };
        // 第二次判定对所有卷轴生效，通过再升一级（总 +2）；特级卷轴的阈值加 300。
        const raised = level + 1, rule = catalog.enchantments[source.item]?.[items.items[target.item].kind];
        // 二段判定可能再升一级；结果必须夹在 +30 内，避免 +29 大成功写成 +31。
        const next = enhancementSucceeds(random, doubleThreshold(raised, rule?.bonusChance ?? 0))
          ? Math.min(MAX_ENHANCEMENT_LEVEL, raised + 1) : raised;
        return next > raised
          ? { level: next, message: `${name} 强化大成功 +${next}`, notice: 'enchant-double' as const }
          : { level: next, message: `${name} 强化 +${next}` };
      },
      odds: (source, target) => {
        const use = items.items[source.item].use;
        if (use?.kind !== 'enchant') return undefined;
        const rule = catalog.enchantments[source.item]?.[items.items[target.item].kind];
        return enhancementOdds(target.enhancement, !!use.requiresEnhanced, rule?.bonusChance ?? 0);
      },
      applyUse: (source, target, skill, memberId) => {
        const use = items.items[source.item].use!;
        if (use.kind === 'enchant' && target?.numbers) {
          const rule = catalog.enchantments[source.item]?.[items.items[target.item].kind];
          target.numbers.enhancementRule ??= rule;
          if (!use.requiresEnhanced) { target.numbers.enhancementScroll ??= source.item; target.numbers.enhancementUses--; }
        }
        if (use.kind === 'socket') {
          if (!target?.numbers || !target.numbers.gemModifiers || target.numbers.gemModifiers.length !== target.gems.length
            || !source.numbers?.modifiers?.length) throw new Error('宝石数据不完整，无法镶嵌');
          target.numbers.gemModifiers.push(...source.numbers.modifiers.map(m => ({ ...m })));
        }
        return this.skillUseHandler?.(source.item, skill, memberId);
      }
    };
    this.bag = new Bag(() => this.changed(), items, classId, 'game', rules);
    this.refill();
  }
  captureState(): BattleCharacterState {
    return structuredClone({
      level: this.currentLevel, allocation: this.allocation, health: this.health, mana: this.mana,
      resourceLimits: this.combatResourceLimits, experience: this.experience, bonusSkillPoints: this.bonusSkillPoints, spentSkillPoints: this.spentSkillPoints
    });
  }
  restoreState(state: BattleCharacterState): void {
    const restored = structuredClone(state);
    this.currentLevel = restored.level; this.allocation = restored.allocation; this.health = restored.health; this.mana = restored.mana;
    this.combatResourceLimits = restored.resourceLimits; this.experience = restored.experience;
    this.bonusSkillPoints = restored.bonusSkillPoints; this.spentSkillPoints = restored.spentSkillPoints;
    this.panelRevision++;
  }
  get level() { return this.currentLevel; }
  get allocated(): PrimaryAttributes { return { ...this.allocation }; }
  get statPoints() { return (this.level - 1) * this.catalog.statPointsPerLevel - Object.values(this.allocation).reduce((a, b) => a + b, 0); }
  get skillPoints() { return (this.level - 1) * this.catalog.skillPointsPerLevel + this.bonusSkillPoints - this.spentSkillPoints; }
  setSkillUseHandler(handler: (item: string, skill?: string, memberId?: string) => string | undefined): void { this.skillUseHandler = handler; }
  setBonusSkillPointsPerLevel(read: () => number): void { this.bonusSkillPointsPerLevel = read; }
  spendSkillPoints(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > this.skillPoints) throw new Error('技能点不足');
    this.spentSkillPoints += amount; this.changed();
  }
  grantSkillPoint(): void { this.bonusSkillPoints++; this.changed(); }
  resetSkillPoints(): void { this.bonusSkillPoints = 0; this.spentSkillPoints = 0; this.changed(); }
  get panel(): CharacterPanel {
    const cached = this.panelCache;
    if (cached && cached.bagRevision === this.bag.revision && cached.level === this.currentLevel && cached.panelRevision === this.panelRevision) return cached.panel;
    const panel = calculateCharacter(this.catalog, this.bag.catalog, this.classId, this.level, this.allocation,
      Object.fromEntries(Object.entries(this.bag.equipment).map(([slot, id]) => [slot, this.bag.get(id!)])));
    this.panelCache = { bagRevision: this.bag.revision, level: this.currentLevel, panelRevision: this.panelRevision, panel };
    return panel;
  }
  /** 预览把目标的宝石词条换成 `gemModifiers` 后的面板；目标未穿戴且没有空槽时返回 undefined。 */
  previewGemChange(targetId: string, gemModifiers: Modifier[]): CharacterPanel | undefined {
    const equipped = this.bag.equipment, worn = Object.values(equipped).includes(targetId);
    const emptySlot = worn ? undefined : this.bag.emptyEquipSlot(targetId, 'player', this.classId, this.level);
    if (!worn && !emptySlot) return undefined;
    return previewGemPanel({
      catalog: this.catalog, items: this.bag.catalog, classId: this.classId, level: this.level,
      allocated: this.allocated, equipped, bag: this.bag, targetId, gemModifiers, emptySlot
    });
  }
  get player() { const p = this.panel, limits = this.combatResourceLimits ?? p; return { level: this.level, health: this.health, maxHealth: limits.maxHealth, mana: this.mana, maxMana: limits.maxMana, experience: this.experience, nextLevelExperience: this.catalog.experience[this.level - 1] ?? 0 }; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  setHealth(value: number): void { this.health = boundedHealth(value, this.player.maxHealth); for (const listener of this.listeners) listener(); }
  setMana(value: number): void { this.mana = boundedHealth(value, this.player.maxMana); for (const listener of this.listeners) listener(); }
  setCombatResourceLimits(maxHealth: number, maxMana: number): void {
    const health = Math.max(0, Math.trunc(maxHealth)), mana = Math.max(0, Math.trunc(maxMana));
    if (this.combatResourceLimits?.maxHealth === health && this.combatResourceLimits.maxMana === mana) return;
    this.combatResourceLimits = { maxHealth: health, maxMana: mana };
    for (const listener of this.listeners) listener();
  }
  setCombatResourceCapacity(key: 'maxHealth' | 'maxMana', value: number): void {
    const before = this.player, next = Math.max(0, Math.trunc(value));
    const current = key === 'maxHealth' ? this.health : this.mana, clamped = boundedHealth(current, next);
    if (before[key] === next && current === clamped) return;
    this.combatResourceLimits = { maxHealth: before.maxHealth, maxMana: before.maxMana, [key]: next };
    if (key === 'maxHealth') this.health = clamped; else this.mana = clamped;
    for (const listener of this.listeners) listener();
  }
  clearCombatResourceLimits(): void { if (this.combatResourceLimits) { this.combatResourceLimits = null; this.changed(); } }
  spendMana(cost: number): boolean {
    if (!Number.isSafeInteger(cost)) throw new Error('技能消耗无效');
    if (this.mana < cost) return false;
    this.mana -= cost; for (const listener of this.listeners) listener(); return true;
  }
  private changed() { this.panelRevision++; const p = this.player; this.health = Math.min(this.health, p.maxHealth); this.mana = Math.min(this.mana, p.maxMana); for (const listener of this.listeners) listener(); }
  private refill() { const p = this.player; this.health = p.maxHealth; this.mana = p.maxMana; }
  recover(): void { this.refill(); this.changed(); }
  addExperience(amount: number): number {
    const next = experienceAfterReward(this.catalog, this.level, this.experience, amount);
    if (!next) return 0;
    const prevPanel = next.gained && this.combatResourceLimits ? this.panel : undefined;
    this.currentLevel = next.level; this.experience = next.experience;
    if (next.gained) {
      const extra = this.bonusSkillPointsPerLevel?.() ?? 0;
      if (Number.isSafeInteger(extra) && extra > 0) this.bonusSkillPoints += next.gained * extra;
      if (prevPanel && this.combatResourceLimits) {
        const nextPanel = this.panel;
        const scale = (limit: number, prevBase: number, nextBase: number) =>
          prevBase > 0 ? Math.max(limit + Math.max(0, nextBase - prevBase), trunc(limit * nextBase / prevBase)) : nextBase;
        this.combatResourceLimits = {
          maxHealth: Math.max(0, scale(this.combatResourceLimits.maxHealth, prevPanel.maxHealth, nextPanel.maxHealth)),
          maxMana: Math.max(0, scale(this.combatResourceLimits.maxMana, prevPanel.maxMana, nextPanel.maxMana)),
        };
      }
      this.refill();
    }
    this.changed(); return next.gained;
  }
  commitAllocation(delta: PrimaryAttributes): void {
    if (!delta || Object.keys(delta).length !== PRIMARY_STATS.length ||
      PRIMARY_STATS.some(stat => !Number.isSafeInteger(delta[stat]) || delta[stat] < 0)) throw new Error('属性操作无效');
    const total = PRIMARY_STATS.reduce((sum, stat) => sum + delta[stat], 0);
    if (!Number.isSafeInteger(total) || total > this.statPoints) throw new Error('没有足够的能力点');
    if (total === 0) return;
    for (const stat of PRIMARY_STATS) this.allocation[stat] += delta[stat];
    this.changed();
  }
  allocate(stat: PrimaryStat, delta: 1 | -1): void {
    if (!PRIMARY_STATS.includes(stat) || (delta !== 1 && delta !== -1)) throw new Error('属性操作无效');
    if (delta === 1 && this.statPoints < 1) throw new Error('没有可分配的属性点');
    if (delta === -1 && this.allocation[stat] < 1) throw new Error('该属性没有已分配的点数');
    this.allocation[stat] += delta; this.changed();
  }
  resetAttributes(): void { this.allocation = emptyAttributes(); this.changed(); }
  private initializeItem(entry: ItemInstance, drop?: { grade?: EquipmentGradeSeed; sockets?: boolean }): void {
    const random = itemRandom(`battle:${this.classId}:${entry.item}:${entry.id}`);
    const roll = (range: ModifierRange): Modifier => ({ stat: range.stat, value: random(range.min, range.max) });
    const definition = this.catalog.equipment[entry.item], gem = this.catalog.gems[entry.item];
    if (!definition && !gem) return;
    const numbers: ItemNumbers = { modifiers: [], gemModifiers: [], magicPercent: 0, sockets: 0, enhancementUses: 0 }; entry.numbers = numbers;
    if (gem) { const choices = gem[random(0, gem.length - 1)]; numbers.modifiers = [roll(choices[random(0, choices.length - 1)])]; return; }
    entry.numbers = rollEquipmentNumbers(definition, random, drop?.sockets !== false, drop?.grade);
  }
  private targetProblem(source: ItemInstance, target: ItemInstance, items: ItemCatalog): ItemNotice | undefined {
    const use = items.items[source.item].use!, numbers = target.numbers;
    if (!numbers) return 'socket-incompatible';
    if (use.kind === 'socket' && target.gems.length >= numbers.sockets) return 'socket-full';
    if (use.kind === 'enchant') {
      if (use.requiresEnhanced && numbers.enhancementUses !== 0) return 'enchant-chaos-durability';
      if (!use.requiresEnhanced && numbers.enhancementUses < 1) return 'enchant-durability';
      if (target.enhancement >= MAX_ENHANCEMENT_LEVEL) return 'enchant-max';
      const next = this.catalog.enchantments[source.item]?.[items.items[target.item].kind];
      if (!next) return 'enchant-rule';
      if (!use.requiresEnhanced && numbers.enhancementScroll && numbers.enhancementScroll !== source.item) {
        // 原版只把顶级与特级配成一对可互换的同类卷轴（ITEMENCHANTBASE 19↔946 武器、24↔947 防具），其余必须沿用同一张。
        const original = items.items[numbers.enhancementScroll]?.use;
        const sameTierPair = !!original && !original.maxLevel && !original.requiresEnhanced && original.target === use.target && !use.maxLevel;
        if (!sameTierPair) return 'enchant-rule';
      }
      if (!use.requiresEnhanced && numbers.enhancementRule && ['step', 'threshold', 'extra'].some(key => numbers.enhancementRule![key as keyof EnhancementRule] !== next[key as keyof EnhancementRule])) return 'enchant-rule';
    }
    return undefined;
  }
}

/** Roll once; shop previews and owned copies share these resolved attributes. */
/** 原版的一次强化判定：`MATH_GetRandom(1, 998)` 小于阈值即成功（`0x1a7244`–`0x1a7258`）。 */
const enhancementSucceeds = (random: () => number, threshold: number): boolean => {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('随机结果无效');
  return 1 + Math.floor(value * ENHANCEMENT_ROLL_MAX) < Math.trunc(threshold);
};

export function rollEquipmentNumbers(definition: EquipmentNumbers, random: (min: number, max: number) => number, withSockets = true, grade?: EquipmentGradeSeed): ItemNumbers {
  const roll = (range: ModifierRange): Modifier => ({ stat: range.stat, value: random(range.min, range.max) });
  const numbers: ItemNumbers = { modifiers: [], gemModifiers: [], magicPercent: 0, sockets: 0, enhancementUses: 0 };
  numbers.grade = grade?.grade ?? definition.defaultGrade ?? DEFAULT_EQUIPMENT_GRADE; numbers.gradeName = grade?.gradeName ?? definition.gradeName;
  if (grade) { numbers.baseAttack = grade.attack; numbers.baseDefense = grade.defense; }
  numbers.magicPercent = trunc((random(definition.magicPercent[0], definition.magicPercent[1]) + random(definition.magicPercent[0], definition.magicPercent[1])) / 2);
  numbers.enhancementUses = definition.fixedEnhancementUses ?? random(...definition.enhancementUses as [number, number]) + random(...definition.enhancementUses as [number, number]) + 1;
  numbers.modifiers = definition.fixedOptions.map(roll);
  const choices = [...definition.randomOptions];
  const optionCount = grade?.optionCount ?? definition.optionCount;
  for (let i = 0; i < optionCount && choices.length; i++)numbers.modifiers.push(roll(choices.splice(random(0, choices.length - 1), 1)[0]));
  if (withSockets && random(0, 99) < SOCKET_CHANCE_PERCENT) {
    const roll = random(0, 99); let threshold = 0;
    const socketLimit = grade?.socketLimit ?? definition.socketLimit;
    for (let i = 0; i < socketLimit; i++) { threshold += SOCKET_WEIGHTS[i]; if (roll < threshold) { numbers.sockets = i + 1; break; } }
  }
  return numbers;
}
