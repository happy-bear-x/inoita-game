export const ENHANCEMENT_ROLL_MAX = 998;
const CHAOS_CHANCE_NUMERATOR = 50000, CHAOS_CHANCE_BASE = 10;
const SECOND_CHANCE_NUMERATOR = 1500, SECOND_CHANCE_OFFSET = 5;

export interface EnhancementOdds {
  success: number;
  double: number;
  failure: number;
  losesLevel: boolean;
}

export function enhancementChance(threshold: number): number {
  if (!Number.isFinite(threshold)) return 0;
  const value = Math.trunc(threshold);
  return Math.min(ENHANCEMENT_ROLL_MAX, Math.max(0, value - 1)) / ENHANCEMENT_ROLL_MAX;
}

export function chaosThreshold(level: number): number {
  return CHAOS_CHANCE_NUMERATOR / (CHAOS_CHANCE_BASE + level * level);
}

export function doubleThreshold(raised: number, bonusChance = 0): number {
  return SECOND_CHANCE_NUMERATOR / (raised + SECOND_CHANCE_OFFSET) + bonusChance;
}

export function enhancementOdds(level: number, requiresEnhanced: boolean, bonusChance = 0): EnhancementOdds {
  const double = enhancementChance(doubleThreshold(level + 1, bonusChance));
  if (!requiresEnhanced) return { success: 1, double, failure: 0, losesLevel: false };
  const success = enhancementChance(chaosThreshold(level));
  return { success, double: success * double, failure: 1 - success, losesLevel: true };
}
