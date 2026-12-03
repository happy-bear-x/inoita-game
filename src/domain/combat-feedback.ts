import type { PhysicalHit } from './physical-hit.ts';
import type { Point } from './navigation.ts';

export type HitEffectStyle = 'weapon' | 'skill';
export interface CombatFeedbackDefinition {
  digits: Record<'enemy' | 'enemyCritical' | 'party' | 'partyCritical' | 'miss', string[]>;
  normalImpacts: string[]; skillImpact: string; criticalImpact: string; criticalRing: string;
  criticalBursts: string[]; missEffect: string; shakeOffsets: Point[];
}
export interface CombatHitFeedback {
  hit: PhysicalHit; style: HitEffectStyle; periodic: boolean;
  casterControlled: boolean; targetFriendly: boolean; targetParty: boolean;
  involvesControlled: boolean;
}
export function feedbackEffects(definition: CombatFeedbackDefinition): string[] {
  return [...Object.values(definition.digits).flat(), ...definition.normalImpacts, definition.skillImpact,
  definition.criticalImpact, definition.criticalRing, ...definition.criticalBursts, definition.missEffect];
}

export function feedbackImpactEffects(definition: CombatFeedbackDefinition): string[] {
  return [...new Set([...definition.normalImpacts, definition.skillImpact, definition.criticalImpact,
  definition.criticalRing, ...definition.criticalBursts, definition.missEffect])];
}
export interface CombatFeedbackPlan {
  digits: boolean;
  digitStyle: 'enemy' | 'enemyCritical' | 'party' | 'partyCritical' | 'miss';
  impact: 'miss' | 'normal' | 'critical' | null;
  flash: boolean;
  shake: boolean;
}
export function feedbackPlan(event: CombatHitFeedback): CombatFeedbackPlan {
  const { hit } = event;
  const visible = event.involvesControlled || event.targetParty;
  const critical = hit.kind === 'critical';
  return {
    digits: visible && (hit.kind === 'miss' || hit.damage > 0),
    digitStyle: hit.kind === 'miss' ? 'miss' : event.targetFriendly ? (critical ? 'partyCritical' : 'party') : (critical ? 'enemyCritical' : 'enemy'),
    impact: hit.kind === 'miss' ? (visible ? 'miss' : null) : hit.damage <= 0 || event.periodic ? null :
      critical ? (event.involvesControlled ? 'critical' : null) : hit.kind === 'hit' ? 'normal' : null,
    flash: hit.damage > 0,
    shake: hit.damage > 0 && critical && event.casterControlled && !event.periodic
  };
}
export interface CombatFeedbackSelection {
  impacts: { name: string; attached: boolean }[];
  digitEffect?: string;
}
export function selectFeedbackAssets(event: CombatHitFeedback, definition: CombatFeedbackDefinition,
  random: () => number = Math.random, criticalDecorations = true, plan: CombatFeedbackPlan = feedbackPlan(event)): CombatFeedbackSelection {
  const selection: CombatFeedbackSelection = { impacts: [] };
  const choose = (values: readonly string[]) => values.length === 1 ? values[0]! : values[Math.floor(random() * values.length)]!;
  if (plan.impact === 'miss') selection.impacts.push({ name: definition.missEffect, attached: true });
  if (plan.impact === 'normal') selection.impacts.push({ name: event.style === 'skill' ? definition.skillImpact : choose(definition.normalImpacts), attached: true });
  if (plan.impact === 'critical') {
    const burst = choose(definition.criticalBursts);
    selection.impacts.push({ name: event.style === 'skill' ? definition.skillImpact : definition.criticalImpact, attached: true });
    if (criticalDecorations) selection.impacts.push(
      { name: definition.criticalRing, attached: true }, { name: burst, attached: false });
  }
  if (plan.digits) selection.digitEffect = choose(definition.digits[plan.digitStyle]);
  return selection;
}
export const DIGIT_FRAME_COUNT = 10;
const MISS_DIGIT_FRAME = DIGIT_FRAME_COUNT;
const DIGIT_ADVANCE_PX = 8;
const DIGIT_ALTERNATE_Y_PX = 2;
const DIGIT_STAGGER_MS = 60;

export function damageDigits(damage: number, miss = false) {
  const digits = miss ? [MISS_DIGIT_FRAME] : String(Math.max(0, Math.trunc(damage))).split('').map(Number);
  return digits.map((digit, index) => ({
    digit, x: miss ? 0 : -digits.length * DIGIT_ADVANCE_PX / 2 + index * DIGIT_ADVANCE_PX,
    y: miss ? 0 : (index % 2) * DIGIT_ALTERNATE_Y_PX,
    delayMs: index * DIGIT_STAGGER_MS, holdFrames: digits.length - 1 - index
  }));
}
const DIGIT_HOLD_FRAME = 4;
const digitSequences = new Map<string, readonly number[]>();
export function digitSequence(frames: number, holdFrames: number): readonly number[] {
  const key = `${frames}:${holdFrames}`;
  let sequence = digitSequences.get(key);
  if (!sequence) {
    sequence = Array.from({ length: frames }, (_, frame) => Array(frame === DIGIT_HOLD_FRAME ? holdFrames + 1 : 1).fill(frame)).flat();
    digitSequences.set(key, sequence);
  }
  return sequence;
}
