import { actionDamage } from './action-damage.ts';
import { nativeChanceRoll, passesChanceThreshold } from './action-state.ts';
import { attackSplashTargets, selectAttackSplashCenter } from './attack-splash.ts';
import { skillForMember, type BattleBuffEffect } from './battle.ts';
import type { BattleBuffKey, BattleStatKey, BattleStateKey } from './battle-semantics.ts';
import { resolveBuffReactions, type BuffReactionEvent } from './buff-reactions.ts';
import { actionDamageSource, normalDamageForClass } from './combat-damage-source.ts';
import type { HitEffectStyle } from './combat-feedback.ts';
import { resolveHitReactionPipeline, resolveHolySacrifice } from './combat-reaction-pipeline.ts';
import {
  CERTAIN_CHANCE_THRESHOLD,
  PENDULUM_STUN_FRAMES,
  type CombatArenaEnemy,
  type CombatSettlementHost,
} from './combat-settlement-types.ts';
import { resolveCueTargets } from './combat-targeting.ts';
import type { AttackContact, BasicAreaContact, Combatant } from './combatant.ts';
import { disturbanceCandidate } from './disturbance.ts';
import { equipmentStateImmunity } from './equipment-state-immunity.ts';
import { MOLTEN_SPLASH_RANGE_UNITS, moltenReflectionDamage, moltenSplashTargets, rollMoltenSplash } from './molten-armor.ts';
import type { Point } from './navigation.ts';
import { partyProcSucceeds } from './party-combat.ts';
import { calculateEffectiveDefense, rollMagicHit, rollPhysicalHit, type PhysicalHit } from './physical-hit.ts';
import {
  executeBloodThirstReaction,
  resolveSkillReactions,
  type SkillReaction,
  type SkillReactionCommand,
  type SkillReactionEvent,
} from './skill-reactions.ts';
import { MAX_SKILL_TARGETS } from './skill-unit-sequence.ts';
import {
  frameStateDurationProfile,
  resolveStateApplication,
  selectStateDurationProfile,
  type StateApplicationRequest,
} from './state-application.ts';
import { scaledBuffEffect, withLifetimeFrames } from './summon-stats.ts';

const HEALING_ENERGY_MAX_HEALTH_DIVISOR = 50;
/** 火焰附伤以命中点为圆心，波及 3 格内的敌人。 */
const ATTACK_PROC_FIRE_SPLASH_RANGE_UNITS = 3;

function groupModifiersFor(host: CombatSettlementHost): Partial<Record<string, number>> {
  return host.port.groupModifiers?.() ?? host.stats.groupModifiers();
}

export function settleBasicAreaContact(host: CombatSettlementHost, event: BasicAreaContact): void {
  host.port.hitResolution.run(() => {
    const caster = host.port.combatant(event.casterId);
    const targeting = event.basicAttack.targeting;
    if (!caster || !targeting) return;
    const source = event.facing ? { ...caster, facing: event.facing } : caster;
    const lineOfAttack = host.port.hasLineOfAttack ? (from: Point, to: Point) => host.port.hasLineOfAttack!(from, to) : undefined;
    const targets = resolveCueTargets(
      targeting,
      source,
      undefined,
      host.port.combatants(),
      [],
      host.stats.actorAttribute(event.casterId, 'attackRangeBonusUnits'),
      undefined,
      undefined,
      lineOfAttack,
    ).slice(0, MAX_SKILL_TARGETS);
    for (const target of targets) {
      host.attackContact({ casterId: event.casterId, targetId: target.id, basicAttack: event.basicAttack });
    }
  });
}

export function settleAttackContact(host: CombatSettlementHost, event: AttackContact): void {
  host.port.hitResolution.run(() => {
    if (
      host.port.isDefeated() ||
      host.port.isClosed() ||
      host.port.isFallen(event.casterId) ||
      host.port.isFallen(event.targetId) ||
      host.port.isPendingDefeat(event.casterId) ||
      host.port.isPendingDefeat(event.targetId)
    ) {
      return;
    }
    if (!host.isActorPresent(event.casterId) || !host.isActorPresent(event.targetId)) return;
    if (!event.skillId && host.port.hasLineOfAttack) {
      const sourceCombatant = host.port.combatant(event.casterId);
      const targetCombatant = host.port.combatant(event.targetId);
      const origin = event.launchOrigin ?? sourceCombatant?.position;
      if (origin && targetCombatant && !host.port.hasLineOfAttack(origin, targetCombatant.position)) {
        return;
      }
    }
    host.port.recordSummonContact?.(event.casterId, event.targetId);
    if (event.skillId) {
      const targetEnemy = host.port.enemyOf(event.targetId);
      if (host.port.enemiesRunning() && targetEnemy && !host.port.isPendingDefeat(event.targetId)) {
        host.port.onEnemyContact?.(targetEnemy, event);
      }
      return;
    }
    if (!host.port.conditions.canLoseHealth(event.targetId)) {
      host.port.onShowHit?.(event, { kind: 'hit', damage: 0 }, { style: event.basicAttack?.hitEffectStyle ?? 'weapon', sound: true });
      return;
    }
    const targetEnemy = host.port.enemyOf(event.targetId);
    const sourceEnemy = host.port.enemyOf(event.casterId);
    const source = host.port.memberOf(event.casterId)
      ? host.stats.partyFighter(event.casterId)
      : sourceEnemy && host.stats.enemyFighter(sourceEnemy.key, sourceEnemy.definition, host.heroLevel);
    const target = host.port.memberOf(event.targetId)
      ? host.stats.partyFighter(event.targetId)
      : targetEnemy && host.stats.enemyFighter(targetEnemy.key, targetEnemy.definition, host.heroLevel);
    if (!source || !target) return;
    const targetPosition = host.port.combatant(event.targetId)?.position;
    const sourceActor = host.port.memberOf(event.casterId)
      ? host.port.memberActorDefinition?.(event.casterId)
      : sourceEnemy?.definition.actor;
    const profile =
      event.basicAttack ??
      (host.port.memberOf(event.casterId) && sourceActor
        ? host.stats.equipmentAttack(sourceActor, event.casterId)
        : sourceEnemy?.definition.basicAttack
          ? host.port.battleCatalog.basicAttacks[sourceEnemy.definition.basicAttack.profileId]
          : undefined);
    const attributes = host.stats.actorAttributes(event.casterId);
    if (!profile || !attributes) return;
    const damageSource = actionDamageSource(attributes);
    const rear = profile.damage.effect === 'physical' ? host.rearPenetrationBonus(event.casterId, event.targetId) : 0;
    if (event.hand === 'offhand' && profile.damage.effect === 'physical') {
      const offhandAttack = host.stats.offhandPhysicalAttackFor(event.casterId, damageSource.physicalAttack);
      if (offhandAttack === undefined) return;
      damageSource.physicalAttack = offhandAttack;
    }
    const amount = actionDamage(profile.damage, 1, damageSource);
    const hit =
      profile.damage.effect === 'magic'
        ? rollMagicHit(source, target, amount, () => host.random())
        : rollPhysicalHit(source, target, () => host.random(), amount, rear);
    host.resolveHitReactions(event, hit, profile.damage.effect, 'basic-attack', targetPosition);
    host.settleHit(event, hit, targetEnemy, { style: profile?.hitEffectStyle ?? 'weapon', sound: true });
    host.port.onDropMana?.(event.casterId, hit.damage, targetPosition);
    if (host.port.enemiesRunning() && targetEnemy && !host.port.isPendingDefeat(targetEnemy.key) && host.port.enemyOf(targetEnemy.key)) {
      host.port.onEnemyContact?.(targetEnemy, event);
    }
  });
}

export function settleHitDamage(
  host: CombatSettlementHost,
  event: AttackContact,
  hit: PhysicalHit,
  targetEnemy?: CombatArenaEnemy,
  presentation: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean } = {},
): void {
  if (
    host.port.isFallen(event.targetId) ||
    host.port.isPendingDefeat(event.targetId) ||
    !host.port.conditions.canLoseHealth(event.targetId) ||
    (targetEnemy && !host.port.isEnemyPresent(targetEnemy.key, targetEnemy.definition.id))
  ) {
    return;
  }
  let damageDealt = 0;
  let damageTaken = 0;
  host.port.recordSummonContact?.(event.casterId, event.targetId);
  if (targetEnemy && hit.kind !== 'miss' && host.port.isOneHitKill(event.casterId)) {
    const before = host.port.enemySnapshot(targetEnemy.key, targetEnemy.definition, host.heroLevel);
    if (before) hit.damage = Math.max(hit.damage, before.health);
  }
  if (hit.damage) {
    if (hit.damage > 0) host.port.conditions.removeState(event.targetId, 'sleep');
    const recipient = host.port.memberOf(event.targetId);
    if (recipient) {
      const wasAlive = recipient.player.health > 0;
      if (hit.damage > 0) host.stats.readResourceCapacity(event.targetId, 'maxHealth');
      // Read health after capacity clamping so damage subtracts from the clamped value.
      const before = recipient.player.health;
      recipient.setHealth(before - hit.damage);
      const dropped = Math.max(0, Math.min(hit.damage, before));
      if (dropped > 0) damageTaken += dropped;
      if (wasAlive && recipient.player.health === 0) {
        host.port.hitResolution.deferDefeat(event.targetId, () => {
          if (recipient.player.health === 0) host.port.onMemberDefeated?.(event.targetId);
        });
      }
    } else if (targetEnemy) {
      const before = host.port.enemySnapshot(targetEnemy.key, targetEnemy.definition, host.heroLevel)!;
      const proposed = Math.max(0, before.health - hit.damage);
      const outcome =
        hit.damage > 0
          ? (host.port.onEnemyDamaged?.(targetEnemy, before, proposed) ?? { interrupted: false, captured: false })
          : { interrupted: false, captured: false };
      if (outcome.captured) {
        host.port.onHitRecorded?.({ damageDealt, damageTaken });
        host.port.removeEnemy?.(targetEnemy.key);
        return;
      }
      const remaining = outcome.interrupted ? Math.max(1, proposed) : proposed;
      host.port.setEnemyHealth(targetEnemy.key, remaining, targetEnemy.definition);
      const dropped = Math.max(0, before.health - remaining);
      if (dropped > 0) damageDealt += dropped;
      if (before.health > 0 && remaining === 0) {
        host.port.onInvalidateCombatants?.();
        host.port.hitResolution.deferDefeat(targetEnemy.key, () => {
          if (
            host.port.isClosed() ||
            host.port.isPendingDefeat(targetEnemy.key) ||
            (host.port.enemySnapshot(targetEnemy.key, targetEnemy.definition, host.heroLevel)?.health ?? 0) > 0
          ) {
            host.port.onInvalidateCombatants?.();
            return;
          }
          host.port.onEnemyZeroHealth?.(targetEnemy, before, event.casterId);
        });
      }
    }
    if (hit.damage > 0) {
      host.markDealtDamage(event.casterId);
      host.port.threat?.damage(event.casterId, event.targetId, hit.damage);
    }
  }
  host.port.onHitRecorded?.({ damageDealt, damageTaken });
  host.port.onShowHit?.(event, hit, presentation);
}

export function dispatchHitReactions(
  host: CombatSettlementHost,
  event: AttackContact,
  hit: PhysicalHit,
  damageKind: 'physical' | 'magic',
  actionId: string,
  targetPosition?: Point,
): void {
  resolveHitReactionPipeline(
    event,
    hit,
    damageKind,
    actionId,
    {
      conditions: host.port.conditions,
      actorAttribute: (id, key) => host.stats.actorAttribute(id, key),
      react: reaction => host.react(reaction),
      reactToBuff: reaction => host.reactToBuff(reaction),
      lightningOfHellReaction: (caster, target) => host.lightningOfHellReaction(caster, target),
      godOfJusticeReaction: (caster, target) => host.godOfJusticeReaction(caster, target),
      summonOwnerReactions: (contact, result, kind) => host.summonOwnerReactions(contact, result, kind),
      disturbanceReaction: (caster, target) => host.disturbanceReaction(caster, target),
      activePartySlots: () => host.activePartySlots(),
      partySide: id => host.partySide(id),
      partyRevengeReactions: (caster, kind, outcome) => host.partyRevengeReactions(caster, kind, outcome),
      equipmentRecovery: id => host.stats.equipmentRecovery(id),
      isTwoHanded: id => host.stats.isTwoHanded(id),
      moltenReflection: (contact, rate) => host.moltenReflection(contact, rate),
      holySacrificeTransfer: (contact, result, kind) => host.holySacrificeTransfer(contact, result, kind),
      physicalSuccessEquipmentProcs: (contact, result, random) => host.physicalSuccessEquipmentProcs(contact, result, random),
      instantRecoveryOnMiss: contact => host.instantRecoveryOnMiss(contact),
      attackProc: (contact, result) => host.attackProc(contact, result),
    },
    targetPosition,
  );
}

export function dispatchSkillReaction(host: CombatSettlementHost, event: SkillReactionEvent): void {
  const apply = (command: SkillReactionCommand) => {
    if (command.kind === 'restore-health') host.restoreHealth(command.targetId, command.amount);
    else if (command.kind === 'restore-mana') host.restoreMana(command.targetId, command.amount);
    else if (command.kind === 'play-effect') {
      host.port.onShowEffects?.(event.ownerId, command.targetId, [
        { effect: command.effect, recipient: 'target', placement: 'attached' },
      ]);
    } else if (command.kind === 'reset-skill-cooldowns') host.port.resetActorCooldowns(command.targetId);
    else if (command.kind === 'apply-party-buff') {
      for (const id of host.activePartySlots()) {
        host.applyActorBuff(id, command.buff.key, command.buff.rankPriority, command.buff.effect, command.sourceId);
      }
    } else {
      host.applyActorBuff(command.targetId, command.buff.key, command.buff.rankPriority, command.buff.effect, command.sourceId);
    }
  };
  if (event.kind === 'blood-thirst') {
    if (host.port.requiresPreparedSkills?.() && !host.port.isSkillPrepared?.(event.ownerId, 'blood-thirst')) return;
    executeBloodThirstReaction(event, {
      random: () => host.random(),
      lifeDrainPerThousand: () => host.stats.actorAttribute(event.ownerId, 'bloodThirstLifeDrainPerThousand'),
      manaRecovery: () => host.stats.actorAttribute(event.ownerId, 'bloodThirstManaRecovery'),
      apply,
    });
    return;
  }
  let reactions: readonly SkillReaction[] = [];
  if (
    event.kind !== 'physical-attack-effects' &&
    event.kind !== 'physical-revenge' &&
    event.kind !== 'physical-instinct' &&
    event.kind !== 'physical-defense-instinct'
  ) {
    const skills = host.stats.reactionSkills(event.ownerId);
    if (!skills) return;
    reactions = skills.reactions;
  }
  const commands = resolveSkillReactions(reactions, event, {
    random: () => host.random(),
    learnedBuff: (id, skill) => host.stats.learnedReactionBuff(id, skill),
  });
  for (const command of commands) apply(command);
}

export function dispatchBuffReaction(host: CombatSettlementHost, event: BuffReactionEvent): void {
  const commands = resolveBuffReactions(host.port.conditions.activeBuffReactions(event.ownerId), event);
  for (const command of commands) {
    if (command.kind === 'apply-buff') {
      host.applyActorBuff(command.targetId, command.buff.key, command.buff.rankPriority, command.buff.effect, command.sourceId);
    } else if (command.kind === 'restore-mana') host.restoreMana(command.targetId, command.amount);
    else if (command.kind === 'play-effect') {
      host.port.onShowEffects?.(event.ownerId, command.targetId, [
        { effect: command.effect, recipient: 'target', placement: 'attached' },
      ]);
    } else if (command.kind === 'apply-state') host.applyReactionState(command);
    else host.port.threat?.redistributeAfterPhysicalHit(command.sourceId, command.targetId, command.damage);
  }
}

function summonTauntChanceFor(host: CombatSettlementHost, summon: CombatArenaEnemy, ownerId: string): number {
  const skillId = summon.summonedBySkill;
  if (!skillId) return summon.summonTauntChance ?? 0;
  const level = host.stats.skillLevel(ownerId, skillId);
  if (!level) return 0;
  const unit = skillForMember(host.port.battleCatalog, ownerId, skillId)?.action?.combatUnits?.find(entry => entry.effect === 'summon');
  if (unit?.effect !== 'summon') return summon.summonTauntChance ?? 0;
  return unit.ranks[Math.min(unit.ranks.length - 1, level - 1)]?.tauntChanceThreshold ?? 0;
}

export function dispatchSummonOwnerReactions(
  host: CombatSettlementHost,
  event: AttackContact,
  hit: PhysicalHit,
  damageKind: 'physical' | 'magic',
): void {
  if (hit.kind === 'miss') return;
  const summon = host.port.enemyOf(event.casterId);
  const ownerId = summon?.summonedBy;
  if (!summon || !ownerId) return;
  if (host.port.memberOf(ownerId)) {
    host.react({ kind: 'summon-attack-success', ownerId, opponentId: event.targetId, damageKind, outcome: hit.kind });
  }
  const chance = summonTauntChanceFor(host, summon, ownerId);
  const currentTarget = host.port.enemyTarget(event.targetId);
  const tankHolding = !!currentTarget && host.stats.isTankRole(currentTarget);
  if (host.port.threat && chance > 0 && currentTarget !== event.casterId && !tankHolding && passesChanceThreshold(chance, () => host.random())) {
    host.port.threat.taunt(event.casterId, event.targetId);
  }
  if (host.port.memberOf(ownerId)) {
    host.react({ kind: 'summon-physical-success', ownerId, opponentId: event.targetId, damageKind, outcome: hit.kind });
  }
}

export function dispatchDisturbanceReaction(host: CombatSettlementHost, attackerId: string, defenderId: string): void {
  const member = host.port.memberOf(defenderId);
  if (!member) return;
  const skills = host.stats.reactionSkills(defenderId);
  if (!skills) return;
  const threshold = skills.reactions.find(reaction => reaction.kind === 'disturbance')?.chanceThreshold ?? 0;
  // Do not consume RNG rolls when disturbance is unlearned so subsequent reaction RNG sequence stays intact.
  if (!(threshold > 0) || nativeChanceRoll(host.random()) >= threshold) return;
  const self = host.port.combatant(defenderId);
  if (!self) return;
  const actors = host.port.combatants().flatMap(candidate => {
    const actor = host.port.combatant(candidate.id);
    if (!actor) return [];
    const summon = host.port.enemyOf(candidate.id)?.summonedBy;
    return [{
      id: candidate.id,
      sameCamp: actor.team === self.team,
      ownSummon: summon === defenderId,
      position: actor.position,
      bounds: actor.bounds,
      effectiveDefense: calculateEffectiveDefense(
        host.stats.actorAttribute(candidate.id, 'defense'),
        host.stats.actorAttribute(candidate.id, 'defenseRate'),
      ),
    }];
  });
  const candidateId = disturbanceCandidate(
    {
      id: defenderId,
      sameCamp: true,
      ownSummon: false,
      position: self.position,
      bounds: self.bounds,
      effectiveDefense: calculateEffectiveDefense(
        host.stats.actorAttribute(defenderId, 'defense'),
        host.stats.actorAttribute(defenderId, 'defenseRate'),
      ),
    },
    actors,
  );
  if (!candidateId || candidateId === host.currentTargetOf(attackerId)) return;
  host.port.threat?.taunt(candidateId, attackerId);
}

export function dispatchPhysicalEquipmentProcs(
  host: CombatSettlementHost,
  event: AttackContact,
  _hit: PhysicalHit,
  random: () => number,
): void {
  const caster = host.stats.combatProcs(event.casterId);
  const target = host.stats.combatProcs(event.targetId);
  if (caster.pendulumStunChance > 0) {
    const decision = resolveStateApplication(
      { ...host.stateApplicationRequest(event.casterId, event.targetId, 'stun'), kind: 'action', chanceThreshold: caster.pendulumStunChance },
      random,
    );
    if (decision.allowed) {
      const timing = selectStateDurationProfile(frameStateDurationProfile(PENDULUM_STUN_FRAMES), decision);
      host.port.conditions.applyStateFrames(event.targetId, 'stun', timing.lastActiveFrame, event.casterId);
      host.port.recordSummonContact?.(event.casterId, event.targetId);
      host.port.onStateConsequences?.(event.targetId, ['stun']);
    }
  }
  if (target.frostRetaliationChance > 0 && passesChanceThreshold(target.frostRetaliationChance, random)) {
    const effect = host.port.battleCatalog.statusAttackBuffs?.['attack-slow'];
    if (effect) host.applyActorBuff(event.casterId, 'attack-slow', 0, effect, event.targetId);
  }
  if (caster.healingEnergyChance > 0 && passesChanceThreshold(caster.healingEnergyChance, random)) {
    host.restoreHealth(event.casterId, Math.trunc(host.stats.readResourceCapacity(event.casterId, 'maxHealth') / HEALING_ENERGY_MAX_HEALTH_DIVISOR));
  }
}

export function dispatchMoltenReflection(host: CombatSettlementHost, event: AttackContact, ratePerThousand: number): void {
  const defenderId = event.targetId;
  const attackerId = event.casterId;
  const monster = !!host.port.enemyOf(defenderId);
  const damage = moltenReflectionDamage(
    monster
      ? { kind: 'monster', physicalAttack: host.stats.actorAttribute(defenderId, 'physicalAttack') }
      : { kind: 'character', defense: host.stats.actorAttribute(defenderId, 'defense'), defenseRate: host.stats.actorAttribute(defenderId, 'defenseRate') },
    ratePerThousand,
  );
  host.moltenDirectDamage({ casterId: defenderId, targetId: attackerId }, damage);
  const splash = rollMoltenSplash(damage, host.stats.actorAttribute(defenderId, 'fireSplashChance'), () => host.random());
  if (splash !== undefined) {
    const source = host.port.combatant(defenderId);
    if (source) {
      const targets = host.port.combatants();
      const lineOfAttack = host.port.hasLineOfAttack ? (from: Point, to: Point) => host.port.hasLineOfAttack!(from, to) : undefined;
      const center = host.attackSplashCenter(source, targets, MOLTEN_SPLASH_RANGE_UNITS);
      for (const target of moltenSplashTargets(source, center, targets, attackerId, lineOfAttack)) {
        if (splash <= 0 || !host.port.combatant(target.id)) continue;
        host.moltenDirectDamage({ casterId: defenderId, targetId: target.id }, splash);
      }
    }
  }
  host.react({ kind: 'molten-reflection-completed', ownerId: defenderId, opponentId: attackerId });
}

export function applyMoltenDirectDamage(host: CombatSettlementHost, event: AttackContact, damage: number): void {
  if (damage <= 0 || host.port.isPendingDefeat(event.targetId) || !host.port.conditions.canLoseHealth(event.targetId)) return;
  const enemy = host.port.enemyOf(event.targetId);
  host.settleHit(event, { kind: 'hit', damage }, enemy, { style: 'weapon', sound: true });
  if (!host.port.enemiesRunning()) return;
  if (enemy && !host.port.isPendingDefeat(enemy.key) && host.port.enemyOf(enemy.key)) {
    host.port.onEnemyContact?.(enemy, event);
  }
}

export function resolveAttackSplashCenter(
  host: CombatSettlementHost,
  source: Combatant,
  targets: readonly Combatant[],
  rangeUnits: number,
): Point {
  const lineOfAttack = host.port.hasLineOfAttack ? (from: Point, to: Point) => host.port.hasLineOfAttack!(from, to) : undefined;
  const selection = selectAttackSplashCenter(source, targets, rangeUnits, {
    currentTargetId: host.port.currentTargetOf(source.id),
    hasLineOfAttack: lineOfAttack,
  });
  if (selection.targetId && selection.targetId !== host.port.currentTargetOf(source.id)) {
    host.port.setReactionTarget(source.id, selection.targetId);
  }
  return selection.center;
}

export function dispatchAttackProc(host: CombatSettlementHost, event: AttackContact, hit: PhysicalHit): void {
  if (hit.kind === 'miss') return;
  partyAttackProc(host, event, hit);
  if (hit.damage <= 0) return;
  const attributes = host.stats.actorAttributes(event.casterId);
  if (!attributes) return;
  const baseDamage = normalDamageForClass(attributes, host.port.memberOf(event.casterId)?.classId ?? null);
  host.attackProcs.execute(baseDamage, {
    readChance: key => host.stats.actorAttribute(event.casterId, key),
    applyDamage: amount => attackProcDamage(host, event, amount),
    applyBuff: key => {
      const effect = host.port.battleCatalog.statusAttackBuffs?.[key];
      if (effect) host.applyActorBuff(event.targetId, key, 0, effect, event.casterId);
    },
    fireSplash: amount => {
      const source = host.port.combatant(event.casterId);
      if (!source) return 0;
      const candidates = host.port.combatants();
      const lineOfAttack = host.port.hasLineOfAttack ? (from: Point, to: Point) => host.port.hasLineOfAttack!(from, to) : undefined;
      const center = host.attackSplashCenter(source, candidates, ATTACK_PROC_FIRE_SPLASH_RANGE_UNITS);
      const targets = attackSplashTargets(source, center, candidates, ATTACK_PROC_FIRE_SPLASH_RANGE_UNITS, lineOfAttack);
      for (const target of targets) attackProcDamage(host, { casterId: event.casterId, targetId: target.id }, amount);
      return targets.length;
    },
  });
}

function attackProcDamage(host: CombatSettlementHost, event: AttackContact, amount: number): void {
  if (amount <= 0 || !host.port.combatant(event.targetId) || !host.port.conditions.canLoseHealth(event.targetId)) return;
  const enemy = host.port.enemyOf(event.targetId);
  host.settleHit(event, { kind: 'hit', damage: amount }, enemy);
}

function partyAttackProc(host: CombatSettlementHost, event: AttackContact, hit: PhysicalHit): void {
  const member = host.port.memberOf(event.casterId);
  if (!member || !host.port.combatant(event.targetId)) return;
  const groupEffects = groupModifiersFor(host);
  const main = member.bag.equipmentItems(member.bag.equipmentFor(event.casterId))['main-hand'];
  const weapon = main ? host.port.items.items[main].kind : '';
  for (const [buff, chance] of [
    ['critical-hit-stun', hit.kind === 'critical' ? (groupEffects['critical-stun-chance'] ?? 0) : 0],
    ['blunt-hit-stun', weapon === 'mace' ? (groupEffects['blunt-stun-chance'] ?? 0) : 0],
  ] as const) {
    if (partyProcSucceeds(chance, () => host.random())) {
      const effect = host.port.battleCatalog.statusAttackBuffs?.[buff];
      if (effect) host.applyActorBuff(event.targetId, buff, 0, effect, event.casterId);
    }
  }
}

export function transferHolySacrifice(
  host: CombatSettlementHost,
  event: AttackContact,
  hit: PhysicalHit,
  damageKind: 'physical' | 'magic',
): void {
  const rate = host.stats.actorAttribute(event.targetId, 'damageTransferPerThousand');
  const result = resolveHolySacrifice(hit.damage, damageKind, rate, () => {
    const id = host.port.conditions.buffSource(event.targetId, 'holy-sacrifice');
    const fighter = id ? host.stats.fighterOf(id) : undefined;
    if (!id || !fighter) return;
    return {
      id,
      fallen: host.port.isFallen(id),
      pendingDefeat: host.port.isPendingDefeat(id),
      canLoseHealth: host.port.conditions.canLoseHealth(id),
      physicalResistance: fighter.physicalResistance,
      magicResistance: fighter.magicResistance,
    };
  });
  if (!result) return;
  hit.damage = result.victimDamage;
  if (result.protectorDamage > 0) {
    const enemy = host.port.enemyOf(result.protectorId);
    host.settleHit({ casterId: event.casterId, targetId: result.protectorId }, { kind: 'hit', damage: result.protectorDamage }, enemy, {
      style: 'weapon',
      sound: true,
    });
  }
}

export function buildStateApplicationRequest(
  host: CombatSettlementHost,
  casterId: string,
  targetId: string,
  state: BattleStateKey,
): Omit<Extract<StateApplicationRequest, { kind: 'buff' }>, 'kind'> {
  const member = host.port.memberOf(targetId);
  const enemy = host.port.enemyOf(targetId);
  const sourceEnemy = host.port.enemyOf(casterId);
  const sourceMember = host.port.memberOf(casterId);
  const sourceParty = !!(sourceMember || host.port.memberOf(sourceEnemy?.summonedBy ?? ''));
  const targetParty = !!(member || host.port.memberOf(enemy?.summonedBy ?? ''));
  const immunity = equipmentStateImmunity(host.stats.equipmentEffects(targetId).totals, state);
  const immunityAttribute = state === 'sleep' ? 'sleepImmunity' : state === 'stun' ? 'stunImmunity' : undefined;
  const passives = member ? host.stats.partyPassives(targetId) : [];
  const groupModifiers = groupModifiersFor(host);
  return {
    state,
    sourceRelation: !sourceMember && !sourceEnemy ? 'none' : sourceParty === targetParty ? 'friendly' : 'hostile',
    rules: enemy?.definition.stateRules,
    specificImmunityValue: immunityAttribute ? host.port.conditions.attribute(targetId, immunityAttribute, immunity, passives) : 0,
    resistanceThreshold: host.port.conditions.attribute(
      targetId,
      'stateResistance',
      member ? (groupModifiers['status-resistance'] ?? 0) : 0,
      passives,
    ),
  };
}

export function applyReactionStateEffect(
  host: CombatSettlementHost,
  command: { attributeOwner: string; targetId: string; state: BattleStateKey; durationAttribute: BattleStatKey },
): void {
  const duration = host.stats.actorAttribute(command.attributeOwner, command.durationAttribute);
  if (duration <= 0) return;
  const decision = resolveStateApplication(
    { ...host.stateApplicationRequest(command.attributeOwner, command.targetId, command.state), kind: 'action', chanceThreshold: CERTAIN_CHANCE_THRESHOLD },
    () => host.random(),
  );
  if (!decision.allowed) return;
  const timing = selectStateDurationProfile(frameStateDurationProfile(duration), decision);
  host.port.conditions.applyStateFrames(command.targetId, command.state, timing.lastActiveFrame, command.attributeOwner);
  host.port.recordSummonContact?.(command.attributeOwner, command.targetId);
  host.port.onStateConsequences?.(command.targetId, [command.state]);
}

export function applyActorBuffEffect(
  host: CombatSettlementHost,
  targetId: string,
  key: BattleBuffKey,
  priority: number,
  effect: BattleBuffEffect,
  sourceId: string,
): boolean {
  if (host.port.enemyOf(targetId)?.definition.acceptsBuffs === false) return false;
  const rule = effect.durationRateFromOwner;
  let applied = rule === undefined ? effect : scaledBuffEffect(effect, host.stats.actorAttribute(sourceId, rule.attribute));
  const bonus = applied.durationFramesFromOwner;
  if (bonus) {
    const frames = Math.trunc((host.stats.actorAttribute(sourceId, bonus.attribute) * 15) / 10);
    applied = withLifetimeFrames(applied, applied.simulationFrames!.lastActiveFrame + frames);
  }
  const initialized: BattleStateKey[] = [];
  const accepted = host.port.conditions.applyBuff(targetId, key, priority, applied, sourceId, state => {
    const decision = resolveStateApplication({ ...host.stateApplicationRequest(sourceId, targetId, state), kind: 'buff' }, () => host.random());
    if (!decision.allowed) return false;
    const profile = applied.stateDurationProfiles?.[state];
    if (!profile) throw new Error(`Missing state lifetime for ${key}/${state}`);
    initialized.push(state);
    return selectStateDurationProfile(profile, decision);
  });
  if (!accepted) return false;
  host.applyAcceptedEffects(sourceId, targetId, applied);
  if (applied.applicationEffect) host.port.onBuffApplication?.(sourceId, targetId, applied.applicationEffect);
  if (host.port.memberOf(targetId)) host.stats.syncCombatResourceLimits(targetId);
  const activeStates = initialized.filter(state => host.port.conditions.hasState(targetId, state));
  host.port.onStateConsequences?.(targetId, activeStates);
  return true;
}

export function applyAcceptedBuffEffects(
  host: CombatSettlementHost,
  sourceId: string,
  targetId: string,
  effect: BattleBuffEffect,
): void {
  for (const accepted of effect.onAccepted ?? []) {
    const child = host.stats.learnedReactionBuff(sourceId, accepted.skill);
    if (!child) continue;
    const parent: Partial<Record<typeof accepted.skill, BattleBuffKey>> = {
      'bard-of-destruction': 'summon-bard',
      'deep-breath': 'energy-bodhi',
    };
    const parentKey = parent[accepted.skill];
    const parentCap = parentKey === undefined ? undefined : host.port.conditions.buffLifetimeFrames(sourceId, parentKey);
    const inherited = parentCap === undefined ? child.effect : withLifetimeFrames(child.effect, parentCap);
    const recipient = accepted.target === 'source' ? sourceId : targetId;
    host.applyActorBuff(recipient, child.key, child.rankPriority, inherited, sourceId);
  }
}
