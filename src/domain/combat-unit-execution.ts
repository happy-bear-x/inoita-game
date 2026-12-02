import { type SkillExecutionHost, type SkillUnitHit, type SkillUnitStart } from './combatant.ts';
import { resolveCueTargets } from './combat-targeting.ts';
import type { SkillEffectCue } from './battle.ts';
import type { Point } from './navigation.ts';
import { attackSplashTargets, selectAttackSplashCenter } from './attack-splash.ts';
import { PIXELS_PER_DISTANCE_UNIT } from './basic-attack.ts';
import { MAX_SKILL_TARGETS, resolveSkillUnitSequence, type ResolvedSkillUnit } from './skill-unit-sequence.ts';
import type { PreparedActionDamage } from './action-damage.ts';

import type { Facing } from './content.ts';

interface SkillExecution extends SkillUnitStart {
  cues: readonly SkillEffectCue[];
  origin?: Point;
  launchOrigin?: Point;
  transitionKind?: 'trace' | 'position' | 'stationary';
  selectedTargetId?: string;
  facing?: Facing;
}
interface SkillExecutionPort extends SkillExecutionHost {
  currentTargetId?(): string | undefined;
  selectTarget?(id: string): void;
  resolved?(hit: SkillUnitHit): void;
}

/** 主动释放与追加释放使用同一份目标、预备数值和失败历史。 */
export function executeSkillUnits(request: Omit<SkillExecution, 'cueIndex'>, port: SkillExecutionPort): ResolvedSkillUnit[] {
  const { casterId, cues } = request;
  const skill = { ...request.skill, level: request.skill.level ?? 1 };
  const position = request.origin ?? port.actor(casterId)?.position;
  const origin = position ? { ...position } : undefined;
  const selectedTargetId = request.selectedTargetId;
  let targets: readonly string[] = [], preparedDamage: PreparedActionDamage | undefined;
  let results: ResolvedSkillUnit[] = [];
  const work = () => {
    results = resolveSkillUnitSequence(cues.map((_, index) => skill.action.combatUnits?.[index] ?? { effect: 'visual' as const }), {
      targets: cueIndex => {
        const cue = cues[cueIndex];
        if (cue.targetSelection === 'reuse-previous') return targets;
        const caster = port.actor(casterId);
        if (!caster || !origin) return targets = [];
        const lineOfAttack = port.hasLineOfAttack ? (from: Point, to: Point) => port.hasLineOfAttack!(from, to) : undefined;
        const detachedGroundEffect = request.transitionKind === 'stationary' || request.transitionKind === 'position';
        const referenceOrigin = request.launchOrigin ?? caster.position;
        const originMoved = origin.x !== referenceOrigin.x || origin.y !== referenceOrigin.y;
        const originBlocked = !!(lineOfAttack && !detachedGroundEffect && originMoved && !lineOfAttack(referenceOrigin, origin));
        const source = { ...caster, position: origin, ...(request.facing ? { facing: request.facing } : {}) };
        if (cue.target === 'target-area') {
          if (originBlocked) return targets = [];
          const id = port.currentTargetId?.() ?? selectedTargetId;
          const rawCurrent = id ? port.actor(id) : undefined;
          const current = rawCurrent && (!lineOfAttack || lineOfAttack(caster.position, rawCurrent.position)) ? rawCurrent : undefined;
          const candidates = port.candidates();
          const rangeUnits = Math.floor(cue.targetRangePx / PIXELS_PER_DISTANCE_UNIT) + Math.max(0, port.rangeBonusUnits?.(casterId) ?? 0);
          const selection = selectAttackSplashCenter(caster, current ? [current] : candidates, rangeUnits, {
            currentTargetId: current?.id,
            hasLineOfAttack: lineOfAttack,
          });
          if (selection.targetId) port.selectTarget?.(selection.targetId);
          const splashed = attackSplashTargets(caster, selection.targetId ? selection.center : origin, candidates, rangeUnits, lineOfAttack);
          return targets = (cue.maxTargets !== undefined ? splashed.slice(0, cue.maxTargets) : splashed).map(actor => actor.id);
        }
        if (originBlocked && (cue.target === 'current' || cue.target === 'enemy' || cue.target === 'area')) {
          return targets = [];
        }
        const selected = selectedTargetId ? port.actor(selectedTargetId) : undefined;
        return targets = cue.target === 'none' ? [casterId] : resolveCueTargets(cue, source, selected, port.candidates(),
          cue.target === 'party' || cue.target === 'party-ally' ? port.partySlots?.() : undefined,
          port.rangeBonusUnits?.(casterId), id => port.healScore?.(id), cue.target === 'ally-heal' ? port.healCandidates?.() : undefined,
          lineOfAttack).slice(0, MAX_SKILL_TARGETS).map(actor => actor.id);
      },
      prepare: cueIndex => { preparedDamage = port.prepareUnit?.({ casterId, skill, cueIndex }); },
      unit: (cueIndex, targetId) => port.actor(targetId) ? port.unit?.({ casterId, skill, cueIndex, targetId, preparedDamage }) ?? 'skipped' : 'skipped',
      resolved: ({ cueIndex, targetId, outcome }) => {
        const hit = { casterId, skill, cueIndex, targetId, preparedDamage };
        port.unitFeedback?.(hit, outcome, cues[cueIndex]);
        if (outcome !== 'skipped') port.resolved?.(hit);
      },
    });
  };
  if (port.runUnitSequence) port.runUnitSequence(work); else work();
  return results;
}
