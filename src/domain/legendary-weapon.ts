import type { CharacterStatsCatalog, PrimaryAttributes, PrimaryStat } from './character-stats.ts';
import { rollLegendaryWeapon } from './drops.ts';
import type { DropCatalog } from './drops.ts';
import type { GroundLootSessionHost } from './ground-loot.ts';
import type { EquipmentGradeSeed } from './item-stats.ts';
import type { ItemInstance } from './items.ts';

export interface LegendaryWeaponSessionHost extends GroundLootSessionHost {
  readonly legendaryWeapons: LegendaryWeapons;
  readonly hero?: { readonly panel: { readonly attributes: PrimaryAttributes } };
  readonly bag: GroundLootSessionHost['bag'] & {
    prepareDrop(item: string, options?: { grade?: EquipmentGradeSeed; sockets?: boolean }): ItemInstance;
    receiveDrop(instance: ItemInstance): unknown;
  };
}

export interface LegendaryWeaponsState { used: string[] }

export class LegendaryWeapons {
  private readonly used = new Set<string>();
  private revisionValue = 0;
  get revision(): number { return this.revisionValue; }
  private key(mapId: string, entityId: string): string { return `${mapId}:${entityId}`; }
  captureState(): LegendaryWeaponsState { return { used: [...this.used].sort() }; }
  restoreState(state?: LegendaryWeaponsState): void { if (!state) return; this.used.clear(); for (const key of state.used) this.used.add(key); this.revisionValue++; }
  isPulled(mapId: string, entityId: string): boolean { return this.used.has(this.key(mapId, entityId)); }
  markPulled(mapId: string, entityId: string): void { this.used.add(this.key(mapId, entityId)); this.revisionValue++; }
}

interface LegendaryPullResult { success: boolean; message: string; unique?: boolean; }

const LEGENDARY_STATS = ['strength', 'dexterity', 'intelligence'] as const;

function draw(random: () => number, max: number): number {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('拔剑随机值无效');
  return Math.floor(value * max);
}

/**
 * 原版 `CAL_Calculate(EXPRESSBASE[20], {stat, level})` 的整数判定：
 * `threshold = 100 * sdiv(stat, 2*level)`，1..99 的掷点只在 threshold >=100 时成功。
 * 等价于 `mapLevel > 0 && stat >= 2*mapLevel`；地图等级 0 时原版除以 0，判失败。
 */
export function legendaryStatGate(attributes: PrimaryAttributes, mapLevel: number, random: () => number): { stat: PrimaryStat; value: number; success: boolean } {
  const stat: PrimaryStat = LEGENDARY_STATS[draw(random, LEGENDARY_STATS.length)]!;
  const value = attributes[stat] ?? 0;
  return { stat, value, success: mapLevel > 0 && value >= 2 * mapLevel };
}

export function pullLegendaryWeapon(session: LegendaryWeaponSessionHost, stats: CharacterStatsCatalog, catalog: DropCatalog, mapId: string, entityId: string, mapLevel: number, random: () => number, _position: { x: number; y: number }, uniqueBonus = 0): LegendaryPullResult {
  session.legendaryWeapons.markPulled(mapId, entityId);
  const hero = session.hero;
  if (!hero) return { success: false, message: '能力不足，无法获得武器。' };
  const gate = legendaryStatGate(hero.panel.attributes, mapLevel, random);
  if (!gate.success) return { success: false, message: '能力不足，无法获得武器。' };
  const reward = rollLegendaryWeapon(catalog, stats, mapLevel, random, uniqueBonus);
  if (!reward) return { success: false, message: '能力不足，无法获得武器。' };
  try {
    const prepared = session.bag.prepareDrop(reward.item, { grade: reward.grade, sockets: reward.sockets });
    session.bag.receiveDrop(prepared);
  } catch {
    return { success: false, message: '能力不足，无法获得武器。' };
  }
  return { success: true, message: reward.unique ? '获得了传说中的武器。' : '成功获得武器。', unique: reward.unique };
}
