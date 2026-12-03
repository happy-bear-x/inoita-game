import type { BasicAttackSelection, ResolvedBasicAttack } from './battle.ts';

export const FULL_ATTACK_SPEED_RATE = 1000;

export function attackCycleFrames(baseFrames: number, attackSpeedRate: number, strikeFrame: number): number {
  const adjusted = baseFrames + Math.trunc(baseFrames * (FULL_ATTACK_SPEED_RATE - Math.max(0, attackSpeedRate)) / FULL_ATTACK_SPEED_RATE);
  return Math.max(adjusted, strikeFrame + 1);
}

export function basicAttackFrames(attack: ResolvedBasicAttack, attackSpeedRate: number): number {
  return attack.timing === 'fixed-animation'
    ? attack.effectiveCycleFrames
    : attackCycleFrames(attack.cycleFrames, attackSpeedRate, attack.strikeFrame);
}

export function basicSelectionFrames(selection: BasicAttackSelection, attackSpeedRate: number): number {
  return 'kind' in selection ? selection.durationFrames : basicAttackFrames(selection, attackSpeedRate);
}

export function combatMovementSpeed(
  baseSpeed: number,
  moveSpeedRate: number,
  options: { gmSpeedMultiplier?: number; onWater?: boolean; waterImmune?: boolean } = {},
): number {
  const mult = options.gmSpeedMultiplier ?? 1;
  const water = !!options.onWater && !options.waterImmune;
  return Math.max(0, Math.trunc((baseSpeed * mult * moveSpeedRate) / (FULL_ATTACK_SPEED_RATE * (water ? 2 : 1))));
}
