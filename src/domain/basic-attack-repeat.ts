/**
 * 普攻连打的输入门控。
 *
 * 原版 `GAMESTATE_PressKeyPlay @0x12f6f8` 的攻击键分支只在角色站立时
 * （`CHAR_IsCurrentActionStand`）发起 `CHAR_StartActionEx(ch, CHAR_GetDefaultAttack(ch), 1)`，
 * 触摸层按住会持续重复按键事件，所以出手一结束、人还站着就接下一击。复刻版按同一门控
 * 做成「开始攻击之后站定自动连打」：摇杆一动会清当前目标（`CHAR_SetTarget(ch,0)`），
 * 连打随之停止；玩家完成一次对敌技能后，也会尝试接一次普攻。
 */
interface BasicAttackRepeatState {
  targetId: string | undefined;
  attackState: 'idle' | 'approaching' | 'attacking';
}

export class BasicAttackRepeat {
  private engaged = false;
  private firstAfterSkill = false;
  engage(): void { this.engaged = true; this.firstAfterSkill = false; }
  engageAfterSkill(): void { this.engaged = true; this.firstAfterSkill = true; }
  release(): void { this.engaged = false; this.firstAfterSkill = false; }
  get active(): boolean { return this.engaged; }
  next(state: BasicAttackRepeatState): boolean {
    if (!this.engaged) return false;
    if (!state.targetId && !this.firstAfterSkill) { this.release(); return false; }
    if (state.attackState !== 'idle') return false;
    this.firstAfterSkill = false;
    return true;
  }
}
