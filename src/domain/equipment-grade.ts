import { DEFAULT_EQUIPMENT_GRADE, type CharacterStatsCatalog, type EquipmentGradeSeed, type EquipmentNumbers } from './character-stats.ts';

/**
 * 稀有度档位与品级抽样。原版地面随机装备走 `GenerateGrade(0)`：先按稀有度权重选档，
 * 再在该档的品级里按 `ITEMGRADEBASE` 的档内权重抽；两层权重都来自原版表。
 */
const RARITY_WEIGHT_SCALE = 1000;
export const MAX_RANDOM_EQUIPMENT_GRADE = 9;
const MAX_LUCK = 50;
const LUCK_WEIGHT_PER_POINT = 2;

export interface GradeProfile {
  weights: readonly number[];
  rarityScale?: readonly number[];
  minRarity?: number;
  maxGrade?: number;
  luck?: number;
}

interface RolledGrade extends EquipmentGradeSeed {
  rarity: number;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function draw(random: () => number, max: number): number {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('品级随机值无效');
  return Math.floor(value * max);
}

function pickWeighted(weights: readonly number[], random: () => number): number {
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return -1;
  const roll = draw(random, total);
  let sum = 0;
  for (let index = 0; index < weights.length; index += 1) {
    sum += weights[index]!;
    if (roll < sum) return index;
  }
  return weights.length - 1;
}

function rarityWeights(profile: GradeProfile): number[] {
  const scale = profile.rarityScale ?? [];
  const weights = profile.weights.map((value, tier) => Math.floor(value * (scale[tier] ?? RARITY_WEIGHT_SCALE) / RARITY_WEIGHT_SCALE));
  if (profile.minRarity !== undefined) {
    for (let tier = 0; tier < weights.length; tier += 1)
      if (tier < profile.minRarity) weights[tier] = 0;
  }
  const luck = clamp(profile.luck ?? 0, 0, MAX_LUCK);
  if (luck > 0 && weights.length >= 3 && weights[0]! > 0) {
    const move = Math.min(Math.floor(weights[0]! / 2), luck * LUCK_WEIGHT_PER_POINT);
    weights[0] = weights[0]! - move;
    weights[2] = weights[2]! + move;
  }
  return weights;
}

export function rollGrade(
  stats: Pick<CharacterStatsCatalog, 'grades'>,
  equipment: Pick<EquipmentNumbers, 'gradeVariants'>,
  profile: GradeProfile,
  random: () => number,
): RolledGrade | undefined {
  const grades = stats.grades;
  const variants = equipment.gradeVariants;
  if (!grades?.length || !variants?.length) return undefined;
  const weights = rarityWeights(profile);
  let tier = pickWeighted(weights, random);
  if (tier < 0) {
    tier = weights.length - 1;
    while (tier > 0 && weights[tier] === 0) tier -= 1;
  }
  const maxGrade = profile.maxGrade ?? MAX_RANDOM_EQUIPMENT_GRADE;
  const candidates = grades.filter(grade => grade.rarity === tier && grade.index <= maxGrade && grade.index < variants.length);
  const pool = candidates.length ? candidates : grades.filter(grade => grade.index <= maxGrade && grade.index < variants.length);
  if (!pool.length) return undefined;
  const index = pickWeighted(pool.map(grade => grade.weight), random);
  if (index < 0) return undefined;
  const grade = pool[index]!;
  const variant = variants[grade.index]!;
  return {
    grade: grade.index,
    rarity: grade.rarity,
    gradeName: variant.name,
    attack: variant.attack,
    defense: variant.defense,
    optionCount: variant.optionCount,
    socketLimit: variant.socketLimit,
  };
}

export function staticGrade(
  stats: Pick<CharacterStatsCatalog, 'grades'>,
  equipment: Pick<EquipmentNumbers, 'gradeVariants' | 'defaultGrade'>,
): RolledGrade | undefined {
  const index = equipment.defaultGrade ?? DEFAULT_EQUIPMENT_GRADE;
  const variant = equipment.gradeVariants?.[index];
  if (!variant) return undefined;
  const rarity = stats.grades?.find(grade => grade.index === index)?.rarity ?? variant.rarity;
  return {
    grade: index,
    rarity,
    gradeName: variant.name,
    attack: variant.attack,
    defense: variant.defense,
    optionCount: variant.optionCount,
    socketLimit: variant.socketLimit,
  };
}
