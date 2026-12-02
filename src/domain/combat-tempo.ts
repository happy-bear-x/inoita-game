import type { BasicAttackSelection, ResolvedBasicAttack } from './battle.ts';

/** 攻速按千分比记录；1000 表示不加速也不减速。 */
export const FULL_ATTACK_SPEED_RATE = 1000;

/** 攻速只调整普攻结束帧；出手帧和每帧时长不变。属性负数按原版读值夹到零。 */
export function attackCycleFrames(baseFrames: number, attackSpeedRate: number, strikeFrame: number): number {
  const adjusted = baseFrames + Math.trunc(baseFrames * (FULL_ATTACK_SPEED_RATE - Math.max(0, attackSpeedRate)) / FULL_ATTACK_SPEED_RATE);
  return Math.max(adjusted, strikeFrame + 1);
}

/** 一次已解析普攻在逻辑帧上的完整长度；固定动画不随攻速变化。 */
export function basicAttackFrames(attack: ResolvedBasicAttack, attackSpeedRate: number): number {
  return attack.timing === 'fixed-animation'
    ? attack.effectiveCycleFrames
    : attackCycleFrames(attack.cycleFrames, attackSpeedRate, attack.strikeFrame);
}

/** 选中的普攻或“缺少动画时的等待”各占多少逻辑帧；动作推进和节奏锁共用。 */
export function basicSelectionFrames(selection: BasicAttackSelection, attackSpeedRate: number): number {
  return 'kind' in selection ? selection.durationFrames : basicAttackFrames(selection, attackSpeedRate);
}

/** 计算包含 GM 倍速、移速属性、涉水与飞行豁免的最终移动速度。 */
export function combatMovementSpeed(
  baseSpeed: number,
  moveSpeedRate: number,
  options: { gmSpeedMultiplier?: number; onWater?: boolean; waterImmune?: boolean } = {},
): number {
  const mult = options.gmSpeedMultiplier ?? 1;
  const water = !!options.onWater && !options.waterImmune;
  return Math.max(0, Math.trunc((baseSpeed * mult * moveSpeedRate) / (FULL_ATTACK_SPEED_RATE * (water ? 2 : 1))));
}
