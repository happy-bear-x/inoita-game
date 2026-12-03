export type ChaosTier = 'chaos' | 'epic-chaos';
export interface EquipmentChaos { tier: ChaosTier; valuePercent: number; levelOffset: number }
export interface ChaosRule { valueDelta: [number, number]; valueBounds: [number, number]; levelDiceDivisor: number; levelClampDivisor: number }

interface ChaosItemLevelSource { readonly level: number }
interface ChaosEntrySource { readonly numbers?: { readonly chaos?: Partial<EquipmentChaos> } }

const NORMAL_EQUIPMENT_LEVEL_CEILING = 100;
const CHAOS_EQUIPMENT_LEVEL_CEILING = 105;

export function equipmentLevel(item: ChaosItemLevelSource, entry: ChaosEntrySource): number {
  const ceiling = item.level <= NORMAL_EQUIPMENT_LEVEL_CEILING ? NORMAL_EQUIPMENT_LEVEL_CEILING : CHAOS_EQUIPMENT_LEVEL_CEILING;
  return Math.max(0, Math.min(ceiling, item.level + (entry.numbers?.chaos?.levelOffset ?? 0)));
}

export function rollChaos(item: ChaosItemLevelSource, entry: ChaosEntrySource, tier: ChaosTier, rule: ChaosRule, random: () => number): EquipmentChaos {
  const die = (min: number, max: number) => {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('随机结果无效');
    return min + Math.floor(value * (max - min + 1));
  };
  const average = (min: number, max: number) => Math.trunc((die(min, max) + die(min, max)) / 2) || 0;
  const delta = average(...rule.valueDelta), radius = Math.trunc(item.level / rule.levelDiceDivisor), limit = Math.trunc(item.level / rule.levelClampDivisor);
  return {
    tier,
    valuePercent: Math.max(rule.valueBounds[0], Math.min(rule.valueBounds[1], (entry.numbers?.chaos?.valuePercent ?? 100) + delta)),
    levelOffset: Math.max(-limit, Math.min(limit, average(-radius, radius))),
  };
}
