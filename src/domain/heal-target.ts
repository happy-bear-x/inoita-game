import type { PlacedRect } from './rect-distance.ts';
import { withinRectRange } from './rect-distance.ts';

export interface HealCandidate extends PlacedRect { id: string; team: string }

export interface HealSlot<T extends HealCandidate> {
  actor: T;
  active: boolean;
  hasDisplay: boolean;
  score?: number;
}

const HEALTH_PERCENT_SCALE = 100;
const DAMAGED_TARGET_WEIGHT = 13;
const UNDAMAGED_TARGET_WEIGHT = 10;
const TARGET_SCORE_DIVISOR = 10;
const NO_CANDIDATE_SCORE = Number.POSITIVE_INFINITY;

export function healTargetScore(health: number, maxHealth: number, hasDealtDamage: boolean): number {
  if (maxHealth === 0) return 0;
  return Math.trunc(Math.trunc(health * HEALTH_PERCENT_SCALE / maxHealth) * (hasDealtDamage ? DAMAGED_TARGET_WEIGHT : UNDAMAGED_TARGET_WEIGHT) / TARGET_SCORE_DIVISOR);
}

/**
 * 原版 CHAR_SelectHealTarget：枚举角色池里同阵营、在场上、有显示形态、矩形格距 +2 ≤ 范围的角色，
 * 取评分最低者，相等保留先遇到的；一个都没有时回到施法者自己。候选池由调用方按原版顺序给出。
 */
export function selectHealTarget<T extends HealCandidate>(caster: T,
  slots: readonly (HealSlot<T> | undefined)[], rangeUnits: number): T {
  let best: T | undefined, bestScore = NO_CANDIDATE_SCORE;
  for (const slot of slots) {
    if (!slot?.active || !slot.hasDisplay || slot.actor.team !== caster.team) continue;
    if (slot.score === undefined) continue;
    if (!withinRectRange(caster, slot.actor, rangeUnits)) continue;
    if (slot.score < bestScore) { best = slot.actor; bestScore = slot.score; }
  }
  return best ?? caster;
}
