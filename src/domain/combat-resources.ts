import { LOGIC_FRAME_MS } from './battle.ts';

export const RESOURCE_RECOVERY_INTERVAL_MS = 31 * LOGIC_FRAME_MS;
const RESOURCE_RECOVERY_INTERVAL_TICKS = RESOURCE_RECOVERY_INTERVAL_MS / LOGIC_FRAME_MS;
const HEALTH_RECOVERY_TENTHS_BASE = 960;
const HEALTH_RECOVERY_TENTHS_PER_LEVEL = 36;
const TENTHS_PER_POINT = 10;
const BASE_MANA_RECOVERY_PER_PULSE = 8;
const FULL_MANA_COST_RATE_PER_THOUSAND = 1000;

interface ResourceAttributes {
  healthRecoveryPerPulse: number;
  manaRecoveryPerPulse: number;
  manaCostRate: number;
  manaCostReductionRate: number;
}

export function defaultResourceAttributes(kind: 'member' | 'monster', level: number): ResourceAttributes {
  return {
    healthRecoveryPerPulse: kind === 'member'
      ? Math.trunc((HEALTH_RECOVERY_TENTHS_BASE + HEALTH_RECOVERY_TENTHS_PER_LEVEL * level) / TENTHS_PER_POINT) : 0,
    manaRecoveryPerPulse: BASE_MANA_RECOVERY_PER_PULSE,
    manaCostRate: kind === 'member' ? FULL_MANA_COST_RATE_PER_THOUSAND : 0,
    manaCostReductionRate: 0,
  };
}

export function calculateManaCost(baseManaCost: number, manaCostRate: number, manaCostReductionRate: number): number {
  const cost = Math.trunc(baseManaCost * (manaCostRate - manaCostReductionRate) / FULL_MANA_COST_RATE_PER_THOUSAND);
  return cost === 0 ? 0 : cost;
}

export interface ResourceRecoveryActor {
  actorId: string;
  alive: boolean;
  level: number;
  healthRecoveryPerPulse: number;
  manaRecoveryPerPulse: number;
  emergencyRecovery?: boolean;
}

interface ResourceRecoveryAmount {
  actorId: string;
  healthAmount: number;
  manaAmount: number;
}

export interface ResourceRecoveryPulse {
  atMs: number;
  amounts: ResourceRecoveryAmount[];
}

export interface CombatResourceRecoveryState {
  elapsedMs: number;
  deadlineTick: number;
}

export class CombatResourceRecovery {
  private elapsedMs = 0;
  private deadlineTick = RESOURCE_RECOVERY_INTERVAL_TICKS - 1;

  get currentTick(): number { return Math.floor(this.elapsedMs / LOGIC_FRAME_MS); }

  get millisecondsUntilNextPulse(): number {
    return (this.deadlineTick + 1) * LOGIC_FRAME_MS - this.elapsedMs;
  }

  captureState(): CombatResourceRecoveryState {
    return { elapsedMs: this.elapsedMs, deadlineTick: this.deadlineTick };
  }

  restoreState(state: CombatResourceRecoveryState): void {
    this.elapsedMs = state.elapsedMs;
    this.deadlineTick = state.deadlineTick;
  }

  advanceToFrame(frame: number, actors: readonly ResourceRecoveryActor[]): ResourceRecoveryPulse[] {
    if (!Number.isSafeInteger(frame) || frame < this.currentTick) throw new Error('资源恢复帧无效');
    return this.advance(frame * LOGIC_FRAME_MS - this.elapsedMs, actors);
  }

  pulseDueAtFrame(frame: number): boolean {
    if (!Number.isSafeInteger(frame) || frame < 0) throw new Error('资源恢复帧无效');
    return this.deadlineTick < frame;
  }

  resetDeadline(frame: number): void {
    if (!Number.isSafeInteger(frame) || frame < 0) throw new Error('资源恢复帧无效');
    this.deadlineTick = frame + RESOURCE_RECOVERY_INTERVAL_TICKS - 1;
  }

  advance(deltaMs: number, actors: readonly ResourceRecoveryActor[]): ResourceRecoveryPulse[] {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return [];
    this.elapsedMs += deltaMs;
    const currentTick = Math.floor(this.elapsedMs / LOGIC_FRAME_MS);
    const pulses: ResourceRecoveryPulse[] = [];
    while (this.deadlineTick < currentTick) {
      pulses.push({
        atMs: (this.deadlineTick + 1) * LOGIC_FRAME_MS, amounts: actors.filter(actor => actor.alive).map(actor => ({
          actorId: actor.actorId,
          healthAmount: actor.healthRecoveryPerPulse + (actor.emergencyRecovery ? 3 * actor.level : 0),
          manaAmount: actor.manaRecoveryPerPulse,
        }))
      });
      this.deadlineTick += RESOURCE_RECOVERY_INTERVAL_TICKS;
    }
    return pulses;
  }
}
