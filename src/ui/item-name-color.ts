import type { ChaosTier } from '../domain/chaos-equipment.ts';
import { DEFAULT_EQUIPMENT_GRADE, type EquipmentNumbers, type ItemNumbers } from '../domain/character-stats.ts';
interface QualityStyle {
  rarity?: number;
  chaosTier?: ChaosTier;
  color: string;
  frame: string;
}

const QUALITY_STYLES: readonly QualityStyle[] = [
  { rarity: 1, color: '#4eff00', frame: 'inventory-slot-rarity-1' },
  { rarity: 2, color: '#00b4ff', frame: 'inventory-slot-rarity-2' },
  { rarity: 3, color: '#ffe600', frame: 'inventory-slot-rarity-3' },
  { rarity: 4, color: '#9c00ff', frame: 'inventory-slot-rarity-4' },
  { chaosTier: 'chaos', color: '#0000ff', frame: 'inventory-slot-chaos' },
  { chaosTier: 'epic-chaos', color: '#ff6c00', frame: 'inventory-slot-epic-chaos' }
];
export function qualityFrameSpecs(): readonly { frame: string; color: string }[] {
  return QUALITY_STYLES.map(style => ({ frame: style.frame, color: style.color }));
}

export function itemNameColor(rarity: number | undefined, chaosTier?: ChaosTier): string | undefined {
  if (chaosTier) return QUALITY_STYLES.find(style => style.chaosTier === chaosTier)?.color;
  return rarity === undefined ? undefined : QUALITY_STYLES.find(style => style.rarity === rarity)?.color;
}

export function equipmentGrade(numbers: ItemNumbers | undefined, definition: EquipmentNumbers | undefined): number {
  return numbers?.grade ?? definition?.defaultGrade ?? DEFAULT_EQUIPMENT_GRADE;
}

export function equipmentColor(numbers: ItemNumbers | undefined, definition: EquipmentNumbers | undefined,
  grades: readonly { rarity: number }[] | undefined, chaosTier?: ChaosTier): string | undefined {
  return itemNameColor(grades?.[equipmentGrade(numbers, definition)]?.rarity, chaosTier ?? numbers?.chaos?.tier);
}

export function equipmentSlotFrame(item: { equipment?: unknown } | undefined, numbers: ItemNumbers | undefined,
  definition: EquipmentNumbers | undefined, grades: readonly { rarity: number }[] | undefined,
  chaosTier?: ChaosTier): string | undefined {
  if (!item?.equipment) return undefined;
  const color = equipmentColor(numbers, definition, grades, chaosTier);
  return color === undefined ? undefined : QUALITY_STYLES.find(style => style.color === color)?.frame;
}
