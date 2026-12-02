import { prepareActionDamage, type PreparedActionDamage } from './action-damage.ts';
import { runActionDispatch as executeActionDispatch } from './action-dispatch.ts';
import type { ActionDispatchDefinition, CombatUnit, SkillAction } from './battle.ts';
import type { BattleBuffKey } from './battle-semantics.ts';
import { magicNormalDamage, physicalNormalDamage } from './combat-damage-source.ts';
import { CombatEffectExecutor } from './combat-effect-executor.ts';
import { resolvePeriodicEffect } from './combat-periodic.ts';
import type { PeriodicTick } from './combat-conditions.ts';
import {
  TAUNT_FRAMES,
  TAUNT_SHORTENED_FRAMES,
  summonCommandAction,
  type CombatActionPlaybackContext,
  type CombatSettlementHost,
} from './combat-settlement-types.ts';
import { CombatThreatSystem, type CombatThreatActor, type CombatThreatRole } from './combat-threat-system.ts';
import { executeSkillUnits } from './combat-unit-execution.ts';
import { canTargetCombatant, type Combatant, type SkillUnitHit, type SkillUnitStart } from './combatant.ts';
import { enemyAwarenessRangeUnits } from './enemy-engagement.ts';
import { healTargetScore, type HealSlot } from './heal-target.ts';
import type { Point } from './navigation.ts';
import type { SpringBuffScope } from './springs.ts';
import type { SkillUnitOutcome } from './skill-unit-sequence.ts';
import { resolveStateApplication, selectStateDurationProfile } from './state-application.ts';
import { summonDurationMs } from './summon-lifecycle.ts';
import { summonLifetimeFrames, summonOwnerStats } from './summon-stats.ts';

export function createSettlementThreatSystem(host: CombatSettlementHost): CombatThreatSystem {
  return new CombatThreatSystem({
    actor: id => host.threatActor(id),
    actors: () =>
      [...host.port.activeParty(), ...host.port.allEnemies().map(enemy => enemy.key)].flatMap(id => {
        const actor = host.threatActor(id);
        return actor ? [actor] : [];
      }),
    currentTarget: id => host.port.enemyTarget(id),
    logicTick: () => host.port.combatTick(),
    generationRate: id => host.stats.actorAttribute(id, 'threatGenerationRate'),
    reductionRate: id => host.stats.actorAttribute(id, 'threatReductionRate'),
    normalDamage: id => {
      const attributes = host.stats.actorAttributes(id);
      return attributes
        ? { physical: physicalNormalDamage(attributes), magic: magicNormalDamage(attributes) }
        : { physical: 0, magic: 0 };
    },
    tauntSource: id => host.port.conditions.stateSource(id, 'taunted'),
    applyTaunt: (source, target) => host.applyTaunt(source, target),
    summonOwner: id => host.port.enemyOf(id)?.summonedBy,
    isTank: id => host.stats.isTankRole(id),
    combatStarted: id => host.port.onThreatCombatStarted?.(id),
  });
}

export function buildSettlementThreatActor(host: CombatSettlementHost, id: string): CombatThreatActor | undefined {
  if (!host.port.hasDisplay(id)) return;
  const member = host.port.memberOf(id);
  const enemy = host.port.enemyOf(id);
  if (!member && !enemy) return;
  const active = host.port.combatant(id);
  const state = member?.player ?? (enemy && host.port.enemySnapshot(id, enemy.definition, host.heroLevel));
  if (!state) return;
  const bounds =
    active?.bounds ??
    host.port.displayBounds?.(id) ??
    host.port.memberActorDefinition?.(id)?.collision ??
    enemy?.bounds ??
    enemy?.definition.actor.collision;
  const position = active?.position ?? host.port.displayPosition?.(id) ?? { x: 0, y: 0 };
  if (!bounds) return;
  const friendly = !!(member || host.port.memberOf(enemy?.summonedBy ?? ''));
  // Check 'player' before generic member since memberOf('player') is also truthy.
  const role: CombatThreatRole = id === 'player' ? 'player' : member ? 'member' : friendly ? 'summon' : 'enemy';
  return {
    id,
    team: friendly ? 'party' : 'hostile',
    position,
    bounds,
    states: host.port.conditions.activeStates(id),
    active: !!active,
    level: state.level,
    role,
    tracksThreat: !friendly,
    sightRangeUnits: enemy
      ? enemyAwarenessRangeUnits(
          enemy.definition.behavior,
          enemy.definition.behavior.engagement === 'map-wide' ? host.port.navigationBounds() : undefined,
          host.stats.actorAttribute(id, 'sightBonusUnits'),
        )
      : host.stats.actorAttribute(id, 'sightBonusUnits'),
  };
}

export function applySettlementTaunt(host: CombatSettlementHost, sourceId: string, targetId: string): void {
  const decision = resolveStateApplication(
    { ...host.stateApplicationRequest(sourceId, targetId, 'taunted'), kind: 'buff' },
    () => host.random(),
  );
  if (!decision.allowed) return;
  const lifetime = selectStateDurationProfile(
    {
      normal: { lastActiveFrame: TAUNT_FRAMES },
      buffShortened: { lastActiveFrame: TAUNT_SHORTENED_FRAMES },
      targetShortened: { lastActiveFrame: TAUNT_SHORTENED_FRAMES },
      buffAndTargetShortened: { lastActiveFrame: TAUNT_SHORTENED_FRAMES },
    },
    decision,
  );
  host.port.conditions.applyStateFrames(targetId, 'taunted', lifetime.lastActiveFrame, sourceId);
}

export function computeHealScoreFor(host: CombatSettlementHost, id: string): number | undefined {
  const member = host.port.memberOf(id);
  const enemy = member ? undefined : host.port.enemyOf(id);
  const health = member?.player.health ?? (enemy ? host.port.enemySnapshot(id, enemy.definition, host.heroLevel)?.health : undefined);
  if (health === undefined) return undefined;
  return healTargetScore(health, host.stats.readResourceCapacity(id, 'maxHealth'), host.hasDealtDamage(id));
}

export function collectHealCandidates(host: CombatSettlementHost): readonly HealSlot<Combatant>[] {
  const slots: HealSlot<Combatant>[] = [];
  for (const slot of host.partyBuffSlots()) {
    if (!slot) continue;
    slots.push({ ...slot, score: host.healScoreFor(slot.actor.id) });
  }
  for (const enemy of host.port.allEnemies()) {
    if (!enemy.summonedBy || !host.port.memberOf(enemy.summonedBy)) continue;
    const actor = host.port.combatant(enemy.key);
    if (!actor) continue;
    const health = host.port.enemySnapshot(enemy.key, enemy.definition, host.heroLevel)?.health ?? 0;
    slots.push({
      actor,
      active: !host.port.isPendingDefeat(enemy.key) && (health > 0 || host.port.hitResolution.isAwaitingDefeat(enemy.key)),
      hasDisplay: host.port.hasDisplay(enemy.key),
      score: host.healScoreFor(enemy.key),
    });
  }
  return slots;
}

export function executeActionDispatchRun(
  host: CombatSettlementHost,
  action: CombatActionPlaybackContext,
  definition: ActionDispatchDefinition,
  work: () => void,
  afterDispatch?: () => void,
): void {
  host.port.hitResolution.run(() => {
    executeActionDispatch(definition.breaksStealth, {
      isStealthed: () => host.port.conditions.hasState(action.caster.id, 'stealthed'),
      work: () => {
        work();
        if (definition.shake) host.port.onActionShake?.();
      },
      removeStealth: () => {
        host.port.conditions.removeState(action.caster.id, 'stealthed');
        host.port.onStealthBroken?.(action.caster.id);
      },
      afterStealthBreak: () => host.react({ kind: 'action-stealth-break', ownerId: action.caster.id }),
      sound: () => {
        if (definition.sound && host.port.memberOf(action.caster.id)) {
          host.port.onActionSound?.(action.caster.id, definition.sound);
        }
      },
    });
    afterDispatch?.();
  });
}

export function prepareCombatSkillUnit(host: CombatSettlementHost, event: SkillUnitStart): PreparedActionDamage | undefined {
  const unit = event.skill.action.combatUnits?.[event.cueIndex];
  if (!unit || !('source' in unit)) return;
  const sourceId = host.unitValueSourceId(event.casterId, unit);
  const member = host.port.memberOf(sourceId);
  if (!member && !host.port.enemyOf(event.casterId)) return;
  const attributes = member?.panel.attributes ?? { strength: 0, dexterity: 0, vitality: 0, intelligence: 0, mentality: 0 };
  return prepareActionDamage(unit, event.skill.level ?? 1, attributes);
}

export function executeCommandOwnedSummons(host: CombatSettlementHost, event: SkillUnitHit): SkillUnitOutcome {
  if (!host.port.memberOf(event.casterId)) return 'success';
  const caster = host.port.combatant(event.casterId);
  if (!caster) return 'failure';
  const summons = host.port.allEnemies().filter(
    enemy => !host.port.isPendingDefeat(enemy.key) && enemy.summonedBy === event.casterId && !!enemy.definition.commandAction,
  );
  let commanded = false;
  for (const summon of summons) {
    const definition = summon.definition.commandAction;
    if (!definition) continue;
    const command = { ...definition, action: summonCommandAction(event.casterId, definition) };
    const current = host.port.enemyTarget(summon.key);
    const target =
      current &&
      host.port.allEnemies().some(enemy => {
        if (enemy.key !== current) return false;
        const targetCombatant = host.port.combatant(current);
        return !!targetCombatant && canTargetCombatant(caster, targetCombatant);
      })
        ? host.port.enemyOf(current)
        : undefined;
    host.port.commandSummon?.(summon.key, command, target?.key, event.skill.level ?? 1);
    commanded = true;
  }
  return commanded ? 'success' : 'failure';
}

export function executeSummonFromUnit(
  host: CombatSettlementHost,
  event: SkillUnitHit,
  unit: Extract<CombatUnit, { effect: 'summon' }>,
  rank: number,
): SkillUnitOutcome {
  if (!unit.creature || !host.port.memberOf(event.casterId)) return 'success';
  const creature = host.port.battleCatalog.enemies.find(enemy => enemy.id === unit.creature);
  const caster = host.port.combatant(event.casterId);
  if (!creature?.actor.collision || !caster) return 'success';
  const ownerLevel = host.port.memberOf(event.casterId)?.level ?? 1;
  const rankValues = unit.ranks[rank];
  const derived = unit.ownerDerived
    ? summonOwnerStats(unit.ownerDerived, rankValues, ownerLevel, host.port.memberOf(event.casterId)?.panel.attributes)
    : undefined;
  const frames =
    unit.lifetimeFromOwner === undefined
      ? undefined
      : summonLifetimeFrames(unit.lifetimeFromOwner, host.stats.actorAttribute(event.casterId, unit.lifetimeFromOwner.attribute));
  const lifetimeMs = summonDurationMs(rankValues.durationMs, frames);
  const ok = host.port.spawnSummonFromUnit?.({
    casterId: event.casterId,
    enemyId: unit.creature,
    bounds: creature.actor.collision,
    casterPosition: caster.position,
    casterCollision: caster.bounds,
    casterFacing: caster.facing ?? 'south',
    placement: { searchGapPx: 32, searchExtentPx: 48, offsetChoices: [{ x: 0, y: 0 }], jitterPx: 0 },
    derivedStats: derived,
    tauntChanceThreshold: rankValues.tauntChanceThreshold,
    skillId: event.skill.id,
    appearanceEffects: unit.appearanceEffects,
    lifetimeMs,
  });
  return ok ? 'success' : 'failure';
}

export function executeSkillUnit(host: CombatSettlementHost, event: SkillUnitHit): SkillUnitOutcome {
  host.port.recordSummonContact?.(event.casterId, event.targetId);
  return (host.effectExecutor ??= new CombatEffectExecutor({
    conditions: host.port.conditions,
    threat: host.port.threat,
    random: () => host.random(),
    run: work => host.port.hitResolution.run(work),
    available: id =>
      !host.port.isClosed() &&
      !host.port.isDefeated() &&
      !host.port.isPendingDefeat(id) &&
      !host.port.isFallen(id) &&
      host.isActorPresent(id),
    partySide: id => host.partySide(id),
    fighter: id => host.stats.fighterOf(id),
    position: id => host.port.combatant(id)?.position,
    vitals: id => {
      const member = host.port.memberOf(id);
      const enemy = host.port.enemyOf(id);
      return member?.player ?? (enemy && host.port.enemySnapshot(id, enemy.definition, host.heroLevel));
    },
    attribute: (id, key) => host.stats.actorAttribute(id, key),
    valueSourceId: (id, unit) => host.unitValueSourceId(id, unit),
    prepare: hit => host.prepareSkillUnit(hit),
    applyBuff: (id, key, strength, effect, source) => host.applyActorBuff(id, key, strength, effect, source),
    stateRequest: (source, target, state) => host.stateApplicationRequest(source, target, state),
    stateAccepted: (id, state) => host.port.onStateConsequences?.(id, [state]),
    commandSummons: hit => host.commandOwnedSummons(hit),
    summon: (hit, unit, rank) => host.summonFromUnit(hit, unit, rank),
    restoreHealth: (id, amount) => host.restoreHealth(id, amount),
    setMana: (id, value) => {
      const member = host.port.memberOf(id);
      const enemy = host.port.enemyOf(id);
      if (member) member.setMana(value);
      else if (enemy) host.port.setEnemyMana(id, value, enemy.definition);
    },
    healAccepted: (ownerId, targetId) => host.react({ kind: 'direct-heal-accepted', ownerId, targetId }),
    learnedBuff: (id, key) => host.stats.learnedReactionBuff(id, key),
    rearBonus: (source, target) => host.rearPenetrationBonus(source, target),
    reactions: (hit, result, kind, position) => host.resolveHitReactions(hit, result, kind, hit.skill.id, position),
    hit: (hit, result, presentation) => host.settleHit(hit, result, host.port.enemyOf(hit.targetId), presentation),
    dropMana: (id, damage, position, kind) => host.port.onDropMana?.(id, damage, position, kind),
    showHit: (hit, result, presentation) => host.port.onShowHit?.(hit, result, presentation),
  })).execute(event);
}

export function executeSkillUnitSequence(
  host: CombatSettlementHost,
  request: {
    casterId: string;
    skillId: string;
    level: number;
    action: SkillAction;
    origin?: Point;
    selectedTargetId?: string;
  },
): void {
  const { casterId, skillId, level, action } = request;
  const event = action.events.find(entry => entry.kind === 'units');
  executeSkillUnits(
    {
      casterId,
      skill: { id: skillId, level, action },
      cues: event?.kind === 'units' ? event.cues : [],
      origin: request.origin,
      selectedTargetId: request.selectedTargetId,
    },
    {
      actor: id => host.port.combatant(id),
      candidates: () => host.port.combatants(),
      partySlots: () => host.partyBuffSlots(),
      rangeBonusUnits: id => host.stats.actorAttribute(id, 'attackRangeBonusUnits'),
      hasLineOfAttack: host.port.hasLineOfAttack ? (from, to) => host.port.hasLineOfAttack!(from, to) : undefined,
      healScore: id => host.healScoreFor(id),
      healCandidates: () => host.healCandidates(),
      currentTargetId: () => host.currentTargetOf(casterId),
      prepareUnit: start => host.prepareSkillUnit(start),
      unit: hit => host.skillUnit(hit),
      runUnitSequence: work => host.port.hitResolution.run(work),
      unitFeedback: (hit, outcome, cue) => host.port.onUnitFeedback?.(hit, outcome, cue),
    },
  );
}

export function executeSpringBuff(host: CombatSettlementHost, key: BattleBuffKey, scope: SpringBuffScope): boolean {
  const effect = host.port.battleCatalog.statusAttackBuffs?.[key];
  if (!effect) return false;
  const controlled = host.port.controlledId();
  if (scope === 'single') return host.applyActorBuff(controlled, key, 0, effect, controlled);
  let applied = false;
  for (const id of host.port.activeParty()) {
    if ((host.port.memberOf(id)?.player.health ?? 0) <= 0) continue;
    applied = host.applyActorBuff(id, key, 0, effect, id) || applied;
  }
  return applied;
}

export function executePeriodicTick(host: CombatSettlementHost, tick: PeriodicTick): void {
  if (host.port.isDefeated() || host.port.isClosed() || host.port.isPendingDefeat(tick.targetId)) return;
  const effect = tick.effect;
  if (
    effect.kind === 'magic-curse' &&
    (!host.port.conditions.canLoseHealth(tick.targetId) || !host.port.conditions.canReceiveDamage(tick.targetId))
  ) {
    return;
  }
  const attributes = host.stats.actorAttributes(tick.sourceId);
  if (!attributes && !['normal-damage', 'visual', 'fixed-damage'].includes(effect.kind)) return;
  const commands = resolvePeriodicEffect(effect, {
    buffId: tick.buffId,
    stackCount: tick.stackCount,
    targetHealingRate: host.stats.actorAttribute(tick.targetId, 'healingPowerRate'),
    source: attributes
      ? {
          classId: host.port.memberOf(tick.sourceId)?.classId ?? null,
          attributes,
          lifeFeastRate: host.stats.actorAttribute(tick.sourceId, 'lifeFeastRate'),
          attributeValue: key => host.stats.actorAttribute(tick.sourceId, key),
        }
      : null,
  });
  const heal = (recipientId: string, amount: number, visual?: string) => {
    host.restoreHealth(recipientId, amount);
    if (visual) {
      host.port.onShowEffects?.(recipientId, recipientId, [{ effect: visual, recipient: 'target', placement: 'attached' }]);
    }
  };
  for (const command of commands) {
    if (command.kind === 'visual') {
      host.port.onShowEffects?.('player', tick.targetId, [{ effect: command.effect, recipient: 'target', placement: 'attached' }]);
    } else if (command.amount > 0) {
      if (command.kind === 'heal-target') heal(tick.targetId, command.amount, command.effect);
      else if (command.kind === 'heal-source') heal(tick.sourceId, command.amount, command.effect);
      else if (command.kind === 'heal-party') {
        for (const id of host.activePartySlots()) heal(id, command.amount, command.effect);
      } else {
        const enemy = host.port.enemyOf(tick.targetId);
        host.settleHit({ casterId: tick.sourceId, targetId: tick.targetId }, { kind: 'hit', damage: command.amount }, enemy, {
          periodic: true,
        });
      }
    }
  }
}

export function executeRecoverResources(host: CombatSettlementHost): void {
  if (!host.port.recoveryPulseDue()) {
    host.port.advanceRecoveryClock();
    return;
  }
  const actors = [...host.port.activeParty(), ...host.port.allEnemies().map(enemy => enemy.key)].flatMap(id => {
    const member = host.port.memberOf(id);
    const enemy = host.port.enemyOf(id);
    const state = member?.player ?? (enemy && host.port.enemySnapshot(id, enemy.definition, host.heroLevel));
    if (!state) return [];
    const regeneration = host.port.activeRegeneration();
    const bonus = (key: 'healthRecoveryPerPulse' | 'manaRecoveryPerPulse'): number => (member && regeneration ? regeneration[key] : 0);
    return [{
      actorId: id,
      alive: state.health > 0 && !host.port.isPendingDefeat(id),
      level: state.level,
      healthRecoveryPerPulse: host.stats.actorAttribute(id, 'healthRecoveryPerPulse') + bonus('healthRecoveryPerPulse'),
      manaRecoveryPerPulse: host.stats.actorAttribute(id, 'manaRecoveryPerPulse') + bonus('manaRecoveryPerPulse'),
      emergencyRecovery: host.port.conditions.hasBuff(id, 'monster-emergency-recovery'),
    }];
  });
  for (const pulse of host.port.recoverCombatResources(actors)) {
    for (const amount of pulse.amounts) {
      host.restoreHealth(amount.actorId, amount.healthAmount);
      host.restoreMana(amount.actorId, amount.manaAmount);
    }
    host.port.threat?.decay();
  }
}
