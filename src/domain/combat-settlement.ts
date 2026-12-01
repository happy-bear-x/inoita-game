import type { PreparedActionDamage } from './action-damage.ts';
import { AttackProcExecutor } from './attack-proc.ts';
import type { ActionDispatchDefinition, BattleBuffEffect, CombatUnit, SkillAction } from './battle.ts';
import type { BattleBuffKey, BattleStatKey, BattleStateKey } from './battle-semantics.ts';
import type { BuffReactionEvent } from './buff-reactions.ts';
import type { CombatActorStats } from './combat-actor-stats.ts';
import { applyCombatOperation } from './combat-operation.ts';
import type { PeriodicTick, ResourceCapacities } from './combat-conditions.ts';
import type { CombatEffectExecutor } from './combat-effect-executor.ts';
import type { HitEffectStyle } from './combat-feedback.ts';
import {
  applyAcceptedBuffEffects,
  applyActorBuffEffect,
  applyMoltenDirectDamage,
  applyReactionStateEffect,
  buildStateApplicationRequest,
  dispatchAttackProc,
  dispatchBuffReaction,
  dispatchDisturbanceReaction,
  dispatchHitReactions,
  dispatchMoltenReflection,
  dispatchPhysicalEquipmentProcs,
  dispatchSkillReaction,
  dispatchSummonOwnerReactions,
  resolveAttackSplashCenter,
  settleAttackContact,
  settleBasicAreaContact,
  settleHitDamage,
  transferHolySacrifice,
} from './combat-hit-settlement.ts';
import type {
  CombatActionPlaybackContext,
  CombatArenaEnemy,
  CombatSettlementHost,
  CombatSettlementPort,
} from './combat-settlement-types.ts';
import {
  applySettlementTaunt,
  buildSettlementThreatActor,
  collectHealCandidates,
  computeHealScoreFor,
  createSettlementThreatSystem,
  executeActionDispatchRun,
  executeCommandOwnedSummons,
  executePeriodicTick,
  executeRecoverResources,
  executeSkillUnit,
  executeSkillUnitSequence,
  executeSpringBuff,
  executeSummonFromUnit,
  prepareCombatSkillUnit,
} from './combat-skill-settlement.ts';
import type { CombatThreatActor, CombatThreatSystem } from './combat-threat-system.ts';
import type { AttackContact, BasicAreaContact, Combatant, SkillUnitHit, SkillUnitStart } from './combatant.ts';
import type { HealSlot } from './heal-target.ts';
import type { Point } from './navigation.ts';
import { ACTIVE_PARTY_SLOT_COUNT } from './party-slots.ts';
import type { PartyBuffSlot } from './party-buff-targets.ts';
import type { PhysicalHit } from './physical-hit.ts';
import type { SkillReactionEvent } from './skill-reactions.ts';
import type { SkillUnitOutcome } from './skill-unit-sequence.ts';
import type { SpringBuffScope } from './springs.ts';
import type { StateApplicationRequest } from './state-application.ts';

export {
  createCombatConditions,
  summonCommandAction,
  type CombatActionPlaybackContext,
  type CombatArenaEnemy,
  type CombatSettlementPort,
  type SummonUnitSpawnRequest,
} from './combat-settlement-types.ts';

/** Pure domain combat settlement Facade orchestrating hit resolution, skill units, buffs, threat, and recovery. */
export class CombatSettlementEngine {
  private readonly port: CombatSettlementPort;
  private readonly dealtDamage = new Set<string>();
  private readonly attackProcs = new AttackProcExecutor();
  private effectExecutor?: CombatEffectExecutor;
  private readonly host: CombatSettlementHost;

  constructor(port: CombatSettlementPort) {
    this.port = port;
    const engine = this;
    this.host = {
      get port() { return engine.port; },
      get stats() { return engine.stats; },
      get heroLevel() { return engine.heroLevel; },
      attackProcs: engine.attackProcs,
      get effectExecutor() { return engine.effectExecutor; },
      set effectExecutor(value) { engine.effectExecutor = value; },
      random: () => engine.random(),
      hasDealtDamage: id => engine.dealtDamage.has(id),
      markDealtDamage: id => { engine.dealtDamage.add(id); },
      threatActor: id => engine.threatActor(id),
      applyTaunt: (sourceId, targetId) => engine.applyTaunt(sourceId, targetId),
      activePartySlots: () => engine.activePartySlots(),
      partyBuffSlots: () => engine.partyBuffSlots(),
      healScoreFor: id => engine.healScoreFor(id),
      healCandidates: () => engine.healCandidates(),
      partySide: id => engine.partySide(id),
      unitValueSourceId: (casterId, unit) => engine.unitValueSourceId(casterId, unit),
      prepareSkillUnit: event => engine.prepareSkillUnit(event),
      commandOwnedSummons: event => engine.commandOwnedSummons(event),
      summonFromUnit: (event, unit, rank) => engine.summonFromUnit(event, unit, rank),
      skillUnit: event => engine.skillUnit(event),
      attackContact: event => engine.attackContact(event),
      isActorPresent: id => engine.isActorPresent(id),
      settleHit: (event, hit, targetEnemy, presentation) => engine.settleHit(event, hit, targetEnemy, presentation),
      resolveHitReactions: (event, hit, damageKind, actionId, targetPosition) =>
        engine.resolveHitReactions(event, hit, damageKind, actionId, targetPosition),
      react: event => engine.react(event),
      reactToBuff: event => engine.reactToBuff(event),
      lightningOfHellReaction: (casterId, targetId) => engine.lightningOfHellReaction(casterId, targetId),
      godOfJusticeReaction: (casterId, targetId) => engine.godOfJusticeReaction(casterId, targetId),
      summonOwnerReactions: (event, hit, damageKind) => engine.summonOwnerReactions(event, hit, damageKind),
      currentTargetOf: id => engine.currentTargetOf(id),
      rearPenetrationBonus: (attackerId, targetId) => engine.rearPenetrationBonus(attackerId, targetId),
      disturbanceReaction: (attackerId, defenderId) => engine.disturbanceReaction(attackerId, defenderId),
      partyRevengeReactions: (attackerId, damageKind, outcome) => engine.partyRevengeReactions(attackerId, damageKind, outcome),
      physicalSuccessEquipmentProcs: (event, hit, random) => engine.physicalSuccessEquipmentProcs(event, hit, random),
      instantRecoveryOnMiss: event => engine.instantRecoveryOnMiss(event),
      moltenReflection: (event, rate) => engine.moltenReflection(event, rate),
      moltenDirectDamage: (event, damage) => engine.moltenDirectDamage(event, damage),
      attackSplashCenter: (source, targets, rangeUnits) => engine.attackSplashCenter(source, targets, rangeUnits),
      attackProc: (event, hit) => engine.attackProc(event, hit),
      holySacrificeTransfer: (event, hit, damageKind) => engine.holySacrificeTransfer(event, hit, damageKind),
      stateApplicationRequest: (casterId, targetId, state) => engine.stateApplicationRequest(casterId, targetId, state),
      applyReactionState: command => engine.applyReactionState(command),
      applyActorBuff: (targetId, key, priority, effect, sourceId) =>
        engine.applyActorBuff(targetId, key, priority, effect, sourceId),
      applyAcceptedEffects: (sourceId, targetId, effect) => engine.applyAcceptedEffects(sourceId, targetId, effect),
      restoreHealth: (id, amount) => engine.restoreHealth(id, amount),
      restoreMana: (id, amount) => engine.restoreMana(id, amount),
    };
  }

  private get stats(): CombatActorStats { return this.port.stats; }
  private get heroLevel(): number { return this.port.hero?.level ?? 1; }
  private random(): number { return (this.port.random ?? Math.random)(); }

  hasDealtDamage(id: string): boolean { return this.dealtDamage.has(id); }
  forgetDealtDamage(id: string): void { this.dealtDamage.delete(id); }
  clear(): void { this.dealtDamage.clear(); }
  setThreatSystem(threat: CombatThreatSystem): void { this.port.threat = threat; }

  applyBuffResources(id: string, effect: BattleBuffEffect, entry: Readonly<ResourceCapacities>): void {
    for (const application of effect.onApply ?? []) {
      if (application.kind === 'restore-health-from-max-health') {
        const amount = applyCombatOperation(entry.maxHealth, application.operation) - entry.maxHealth;
        if (amount > 0) this.restoreHealth(id, amount);
      } else {
        const amount = Math.max(0, application.value);
        if (amount > 0) this.restoreMana(id, amount);
      }
    }
  }

  createThreatSystem(): CombatThreatSystem { return createSettlementThreatSystem(this.host); }
  threatActor(id: string): CombatThreatActor | undefined { return buildSettlementThreatActor(this.host, id); }
  applyTaunt(sourceId: string, targetId: string): void { applySettlementTaunt(this.host, sourceId, targetId); }

  activePartySlots(): string[] {
    return this.port.activeParty().slice(0, ACTIVE_PARTY_SLOT_COUNT).filter(id => {
      const member = this.port.memberOf(id);
      return (
        !!member &&
        !this.port.isFallen(id) &&
        !this.port.isPendingDefeat(id) &&
        (member.player.health > 0 || this.port.hitResolution.isAwaitingDefeat(id))
      );
    });
  }

  partyBuffSlots(): readonly (PartyBuffSlot<Combatant> | undefined)[] {
    return this.port.activeParty().slice(0, ACTIVE_PARTY_SLOT_COUNT).map(id => {
      const actor = this.port.combatant(id);
      if (!actor) return undefined;
      return {
        actor,
        active:
          !this.port.isFallen(id) &&
          ((this.port.memberOf(id)?.player.health ?? 0) > 0 || this.port.hitResolution.isAwaitingDefeat(id)),
        hasDisplay: this.port.hasDisplay(id),
      };
    });
  }

  healScoreFor(id: string): number | undefined { return computeHealScoreFor(this.host, id); }
  healCandidates(): readonly HealSlot<Combatant>[] { return collectHealCandidates(this.host); }

  partySide(id: string): boolean {
    return !!this.port.memberOf(id) || !!this.port.memberOf(this.port.enemyOf(id)?.summonedBy ?? '');
  }

  runActionDispatch(
    action: CombatActionPlaybackContext,
    definition: ActionDispatchDefinition,
    work: () => void,
    afterDispatch?: () => void,
  ): void {
    executeActionDispatchRun(this.host, action, definition, work, afterDispatch);
  }

  unitValueSourceId(casterId: string, unit: CombatUnit): string {
    if (!('ownerValues' in unit) || !unit.ownerValues) return casterId;
    return this.port.enemyOf(casterId)?.summonedBy ?? casterId;
  }

  prepareSkillUnit(event: SkillUnitStart): PreparedActionDamage | undefined { return prepareCombatSkillUnit(this.host, event); }
  commandOwnedSummons(event: SkillUnitHit): SkillUnitOutcome { return executeCommandOwnedSummons(this.host, event); }
  summonFromUnit(event: SkillUnitHit, unit: Extract<CombatUnit, { effect: 'summon' }>, rank: number): SkillUnitOutcome {
    return executeSummonFromUnit(this.host, event, unit, rank);
  }
  skillUnit(event: SkillUnitHit): SkillUnitOutcome { return executeSkillUnit(this.host, event); }
  runSkillUnitSequence(request: {
    casterId: string;
    skillId: string;
    level: number;
    action: SkillAction;
    origin?: Point;
    selectedTargetId?: string;
  }): void {
    executeSkillUnitSequence(this.host, request);
  }

  basicAreaContact(event: BasicAreaContact): void { settleBasicAreaContact(this.host, event); }
  attackContact(event: AttackContact): void { settleAttackContact(this.host, event); }

  isActorPresent(id: string): boolean {
    if (this.port.memberOf(id)) return true;
    const enemy = this.port.enemyOf(id);
    return !!enemy && this.port.isEnemyPresent(id, enemy.definition.id);
  }

  settleHit(
    event: AttackContact,
    hit: PhysicalHit,
    targetEnemy?: CombatArenaEnemy,
    presentation: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean } = {},
  ): void {
    settleHitDamage(this.host, event, hit, targetEnemy, presentation);
  }

  resolveHitReactions(
    event: AttackContact,
    hit: PhysicalHit,
    damageKind: 'physical' | 'magic',
    actionId: string,
    targetPosition?: Point,
  ): void {
    dispatchHitReactions(this.host, event, hit, damageKind, actionId, targetPosition);
  }

  react(event: SkillReactionEvent): void { dispatchSkillReaction(this.host, event); }
  reactToBuff(event: BuffReactionEvent): void { dispatchBuffReaction(this.host, event); }

  lightningOfHellReaction(casterId: string, targetId: string): void {
    if (this.port.memberOf(casterId)) this.port.followUp?.('lightning-of-hell', casterId, targetId);
  }

  godOfJusticeReaction(casterId: string, targetId: string): void {
    if (this.port.memberOf(casterId)) this.port.followUp?.('god-of-justice', casterId, targetId);
  }

  summonOwnerReactions(event: AttackContact, hit: PhysicalHit, damageKind: 'physical' | 'magic'): void {
    dispatchSummonOwnerReactions(this.host, event, hit, damageKind);
  }

  currentTargetOf(id: string): string | undefined {
    const enemy = this.port.enemyOf(id);
    return enemy ? this.port.enemyTarget(id) : this.port.currentTargetOf(id);
  }

  rearPenetrationBonus(attackerId: string, targetId: string): number {
    const rate = this.stats.actorAttribute(attackerId, 'rearPenetrationRate');
    if (rate <= 0) return 0;
    return this.currentTargetOf(targetId) === attackerId ? 0 : rate;
  }

  disturbanceReaction(attackerId: string, defenderId: string): void {
    dispatchDisturbanceReaction(this.host, attackerId, defenderId);
  }

  partyRevengeReactions(attackerId: string, damageKind: 'physical' | 'magic', outcome: PhysicalHit['kind']): void {
    for (const id of this.activePartySlots()) {
      this.react({ kind: 'blood-revenge', ownerId: id, opponentId: attackerId, damageKind, outcome });
    }
  }

  physicalSuccessEquipmentProcs(event: AttackContact, hit: PhysicalHit, random: () => number = () => this.random()): void {
    dispatchPhysicalEquipmentProcs(this.host, event, hit, random);
  }

  instantRecoveryOnMiss(event: AttackContact): void {
    const rate = this.stats.combatProcs(event.targetId).instantRecoveryPerThousand;
    if (rate < 1) return;
    this.restoreHealth(event.targetId, Math.trunc((this.stats.readResourceCapacity(event.targetId, 'maxHealth') * rate) / 1000));
  }

  moltenReflection(event: AttackContact, ratePerThousand: number): void { dispatchMoltenReflection(this.host, event, ratePerThousand); }
  moltenDirectDamage(event: AttackContact, damage: number): void { applyMoltenDirectDamage(this.host, event, damage); }
  attackSplashCenter(source: Combatant, targets: readonly Combatant[], rangeUnits: number): Point {
    return resolveAttackSplashCenter(this.host, source, targets, rangeUnits);
  }
  attackProc(event: AttackContact, hit: PhysicalHit): void { dispatchAttackProc(this.host, event, hit); }
  holySacrificeTransfer(event: AttackContact, hit: PhysicalHit, damageKind: 'physical' | 'magic'): void {
    transferHolySacrifice(this.host, event, hit, damageKind);
  }

  stateApplicationRequest(
    casterId: string,
    targetId: string,
    state: BattleStateKey,
  ): Omit<Extract<StateApplicationRequest, { kind: 'buff' }>, 'kind'> {
    return buildStateApplicationRequest(this.host, casterId, targetId, state);
  }

  applyReactionState(command: { attributeOwner: string; targetId: string; state: BattleStateKey; durationAttribute: BattleStatKey }): void {
    applyReactionStateEffect(this.host, command);
  }

  applyActorBuff(targetId: string, key: BattleBuffKey, priority: number, effect: BattleBuffEffect, sourceId: string): boolean {
    return applyActorBuffEffect(this.host, targetId, key, priority, effect, sourceId);
  }

  applyAcceptedEffects(sourceId: string, targetId: string, effect: BattleBuffEffect): void {
    applyAcceptedBuffEffects(this.host, sourceId, targetId, effect);
  }

  cancelAmbushOnDirection(): void {
    const id = this.port.controlledId();
    if (!this.port.conditions.hasBuff(id, 'ambush')) return;
    this.port.conditions.removeBuff(id, 'ambush');
    this.port.conditions.removeBuff(id, 'sniping');
    const recovery = this.port.battleCatalog.statusAttackBuffs?.['ambush-recovery'];
    if (recovery) this.applyActorBuff(id, 'ambush-recovery', 0, recovery, id);
  }

  applySpringBuff(key: BattleBuffKey, scope: SpringBuffScope): boolean { return executeSpringBuff(this.host, key, scope); }
  periodicTick(tick: PeriodicTick): void { executePeriodicTick(this.host, tick); }
  recoverResources(): void { executeRecoverResources(this.host); }

  restoreHealth(id: string, amount: number): void {
    const member = this.port.memberOf(id);
    if (member) {
      if (!this.port.isFallen(id) && (member.player.health > 0 || this.port.hitResolution.isAwaitingDefeat(id))) {
        const capacity = this.stats.readResourceCapacity(id, 'maxHealth');
        member.setHealth(Math.min(capacity, member.player.health + amount));
      }
      return;
    }
    const enemy = this.port.enemyOf(id);
    if (!enemy || this.port.isPendingDefeat(id)) return;
    const state = this.port.enemySnapshot(id, enemy.definition, this.heroLevel);
    if (state && (state.health > 0 || this.port.hitResolution.isAwaitingDefeat(id))) {
      this.port.setEnemyHealth(id, state.health + amount, enemy.definition);
    }
  }

  restoreMana(id: string, amount: number): void {
    const member = this.port.memberOf(id);
    if (member) {
      if (!this.port.isFallen(id) && (member.player.health > 0 || this.port.hitResolution.isAwaitingDefeat(id))) {
        const value = member.player.mana + amount;
        member.setMana(value < 0 ? 0 : Math.min(this.stats.readResourceCapacity(id, 'maxMana'), value));
      }
      return;
    }
    const enemy = this.port.enemyOf(id);
    if (!enemy || this.port.isPendingDefeat(id)) return;
    const state = this.port.enemySnapshot(id, enemy.definition, this.heroLevel);
    if (state && (state.health > 0 || this.port.hitResolution.isAwaitingDefeat(id))) {
      this.port.setEnemyMana(id, state.mana + amount, enemy.definition);
    }
  }
}
