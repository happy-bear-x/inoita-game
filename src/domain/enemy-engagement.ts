import type { EnemyBehavior } from './battle.ts';
import { PIXELS_PER_DISTANCE_UNIT } from './basic-attack.ts';
import type { GameRectangle } from './navigation.ts';

const MAP_WIDE_RANGE_MARGIN_UNITS = 2;

export function enemyAwarenessRangeUnits(behavior: EnemyBehavior, bounds: GameRectangle | undefined, sightBonusUnits = 0): number {
  const ordinary = Math.max(0, behavior.awarenessRangeUnits) + sightBonusUnits;
  if (behavior.engagement !== 'map-wide') return ordinary;
  if (!bounds) throw new Error('全图参战的敌人缺少地图边界');
  return Math.max(ordinary, Math.ceil((bounds.width + bounds.height) / PIXELS_PER_DISTANCE_UNIT) + MAP_WIDE_RANGE_MARGIN_UNITS);
}
