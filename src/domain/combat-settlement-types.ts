import type { AttackProcExecutor } from './attack-proc.ts';
import type {
  BattleBuffEffect,
  BattleCatalog,
  CombatUnit,
  EnemyDefinition,
  EnemyPlayableSkill,
  SkillAction,
  SkillEffectCue,
  SkillVisualEffect,
  SummonPlacement,
} from './battle.ts';
import { memberSkillGrowth } from './battle.ts';
import type { BattleBuffKey, BattleStatKey, BattleStateKey } from './battle-semantics.ts';
import type { BattleCharacter } from './character-stats.ts';
import type { CombatActorStats } from './combat-actor-stats.ts';
import { CombatConditions, type ResourceCapacities } from './combat-conditions.ts';
import type { CombatEffectExecutor } from './combat-effect-executor.ts';
import type { HitEffectStyle } from './combat-feedback.ts';
import type { CombatHitResolution } from './combat-hit-resolution.ts';
import type { ResourceRecoveryActor, ResourceRecoveryPulse } from './combat-resources.ts';
import type { CombatThreatActor, CombatThreatSystem } from './combat-threat-system.ts';
import type { AttackContact, Combatant, PlaybackSkillSelection, SkillUnitHit, SkillUnitStart } from './combatant.ts';
import type { ActorDefinition, CollisionBox, Facing } from './content.ts';
import type { EnemySnapshot } from './enemy-stats.ts';
import type { HealSlot } from './heal-target.ts';
import type { ItemCatalog } from './items.ts';
import type { GameRectangle, Point } from './navigation.ts';
import type { CompanionMember } from './party.ts';
import type { PartyBuffSlot } from './party-buff-targets.ts';
import type { PhysicalHit } from './physical-hit.ts';
import type { RecoveryItems } from './recovery-items.ts';
import type { SkillReactionEvent } from './skill-reactions.ts';
import type { SkillUnitOutcome } from './skill-unit-sequence.ts';
import type { StateApplicationRequest } from './state-application.ts';
import type { SummonStats } from './summon-stats.ts';
import type { BuffReactionEvent } from './buff-reactions.ts';
import type { PreparedActionDamage } from './action-damage.ts';

export const TAUNT_FRAMES = 60;
export const TAUNT_SHORTENED_FRAMES = 35;
export const PENDULUM_STUN_FRAMES = 30;
export const HEALING_ENERGY_MAX_HEALTH_DIVISOR = 50;
export const CERTAIN_CHANCE_THRESHOLD = 1000;

export interface CombatArenaEnemy {
  readonly key: string;
  readonly definition: EnemyDefinition;
  readonly summonedBy?: string;
  summonRemainingMs?: number;
  summonTauntChance?: number;
  readonly summonedBySkill?: string;
  readonly bounds?: CollisionBox;
}

export interface SummonUnitSpawnRequest {
  casterId: string;
  enemyId: string;
  bounds: CollisionBox;
  casterPosition: Point;
  casterCollision: CollisionBox;
  casterFacing: Facing;
  placement: SummonPlacement;
  derivedStats?: SummonStats;
  tauntChanceThreshold?: number;
  skillId: string;
  appearanceEffects?: readonly SkillVisualEffect[];
  lifetimeMs?: number;
}

export interface CombatActionPlaybackContext {
  caster: Combatant;
  skill?: PlaybackSkillSelection;
}

export interface CombatSettlementPort {
  readonly stats: CombatActorStats;
  readonly battleCatalog: BattleCatalog;
  readonly items: ItemCatalog;
  readonly conditions: CombatConditions;
  readonly hitResolution: CombatHitResolution;
  threat?: CombatThreatSystem;
  readonly hero?: BattleCharacter;
  controlledId(): string;
  activeParty(): readonly string[];
  isClosed(): boolean;
  isDefeated(): boolean;
  enemiesRunning(): boolean;
  memberOf(id: string): BattleCharacter | CompanionMember | undefined;
  memberActorDefinition?(id: string): ActorDefinition | undefined;
  groupModifiers?(): Partial<Record<string, number>>;
  enemyOf(id: string): CombatArenaEnemy | undefined;
  allEnemies(): readonly CombatArenaEnemy[];
  enemySnapshot(id: string, definition: EnemyDefinition, heroLevel: number): Readonly<EnemySnapshot> | undefined;
  setEnemyHealth(id: string, health: number, definition: EnemyDefinition): void;
  setEnemyMana(id: string, mana: number, definition: EnemyDefinition): void;
  isEnemyPresent(id: string, enemyId?: string): boolean;
  isPendingDefeat(id: string): boolean;
  isFallen(id: string): boolean;
  hasDisplay(id: string): boolean;
  displayPosition?(id: string): Point | undefined;
  displayBounds?(id: string): CollisionBox | undefined;
  combatant(id: string): Combatant | undefined;
  combatants(): Combatant[];
  currentTargetOf(id: string): string | undefined;
  enemyTarget(id: string): string | undefined;
  setReactionTarget(actorId: string, targetId: string): void;
  resetActorCooldowns(id: string): void;
  recordSummonContact?(sourceId: string, targetId: string): void;
  hasLineOfAttack?(from: Point, to: Point): boolean;
  navigationBounds(): GameRectangle | undefined;
  combatTick(): number;
  isOneHitKill(casterId: string): boolean;
  recoveryPulseDue(): boolean;
  advanceRecoveryClock(): void;
  activeRegeneration(): RecoveryItems['activeRegeneration'];
  recoverCombatResources(actors: readonly ResourceRecoveryActor[]): readonly ResourceRecoveryPulse[];
  onStateConsequences?(id: string, states: readonly BattleStateKey[]): void;
  onStealthBroken?(actorId: string): void;
  onActionShake?(): void;
  onActionSound?(casterId: string, sound: string): void;
  onBuffApplication?(sourceId: string, targetId: string, effect: string): void;
  onShowEffects?(actorId: string, targetId: string, effects: readonly SkillVisualEffect[]): void;
  onUnitFeedback?(hit: SkillUnitHit, outcome: SkillUnitOutcome, cue: SkillEffectCue): void;
  onShowHit?(
    event: AttackContact,
    hit: PhysicalHit,
    presentation: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean },
  ): void;
  onDropMana?(casterId: string, damage: number, target: Point | undefined, rule?: 'skill' | 'weapon'): void;
  onHitRecorded?(stats: { damageDealt: number; damageTaken: number }): void;
  onInvalidateCombatants?(): void;
  onMemberDefeated?(id: string): void;
  onEnemyDamaged?(enemy: CombatArenaEnemy, before: Readonly<EnemySnapshot>, proposed: number): { interrupted: boolean; captured: boolean };
  onEnemyZeroHealth?(enemy: CombatArenaEnemy, before: Readonly<EnemySnapshot>, casterId: string): void;
  onEnemyContact?(enemy: CombatArenaEnemy, event: AttackContact): void;
  onThreatCombatStarted?(enemyKey: string): void;
  removeEnemy?(key: string): void;
  commandSummon?(summonKey: string, command: EnemyPlayableSkill, targetKey: string | undefined, level: number): void;
  spawnSummonFromUnit?(request: SummonUnitSpawnRequest): boolean;
  followUp?(kind: 'lightning-of-hell' | 'god-of-justice', casterId: string, targetId: string): void;
  isSkillPrepared?(ownerId: string, skillId: string): boolean;
  requiresPreparedSkills?(): boolean;
  random?(): number;
}

export interface CombatSettlementHost {
  readonly port: CombatSettlementPort;
  readonly stats: CombatActorStats;
  readonly heroLevel: number;
  readonly attackProcs: AttackProcExecutor;
  effectExecutor?: CombatEffectExecutor;
  random(): number;
  hasDealtDamage(id: string): boolean;
  markDealtDamage(id: string): void;
  threatActor(id: string): CombatThreatActor | undefined;
  applyTaunt(sourceId: string, targetId: string): void;
  activePartySlots(): string[];
  partyBuffSlots(): readonly (PartyBuffSlot<Combatant> | undefined)[];
  healScoreFor(id: string): number | undefined;
  healCandidates(): readonly HealSlot<Combatant>[];
  partySide(id: string): boolean;
  unitValueSourceId(casterId: string, unit: CombatUnit): string;
  prepareSkillUnit(event: SkillUnitStart): PreparedActionDamage | undefined;
  commandOwnedSummons(event: SkillUnitHit): SkillUnitOutcome;
  summonFromUnit(event: SkillUnitHit, unit: Extract<CombatUnit, { effect: 'summon' }>, rank: number): SkillUnitOutcome;
  skillUnit(event: SkillUnitHit): SkillUnitOutcome;
  attackContact(event: AttackContact): void;
  isActorPresent(id: string): boolean;
  settleHit(
    event: AttackContact,
    hit: PhysicalHit,
    targetEnemy?: CombatArenaEnemy,
    presentation?: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean },
  ): void;
  resolveHitReactions(
    event: AttackContact,
    hit: PhysicalHit,
    damageKind: 'physical' | 'magic',
    actionId: string,
    targetPosition?: Point,
  ): void;
  react(event: SkillReactionEvent): void;
  reactToBuff(event: BuffReactionEvent): void;
  lightningOfHellReaction(casterId: string, targetId: string): void;
  godOfJusticeReaction(casterId: string, targetId: string): void;
  summonOwnerReactions(event: AttackContact, hit: PhysicalHit, damageKind: 'physical' | 'magic'): void;
  currentTargetOf(id: string): string | undefined;
  rearPenetrationBonus(attackerId: string, targetId: string): number;
  disturbanceReaction(attackerId: string, defenderId: string): void;
  partyRevengeReactions(attackerId: string, damageKind: 'physical' | 'magic', outcome: PhysicalHit['kind']): void;
  physicalSuccessEquipmentProcs(event: AttackContact, hit: PhysicalHit, random?: () => number): void;
  instantRecoveryOnMiss(event: AttackContact): void;
  moltenReflection(event: AttackContact, ratePerThousand: number): void;
  moltenDirectDamage(event: AttackContact, damage: number): void;
  attackSplashCenter(source: Combatant, targets: readonly Combatant[], rangeUnits: number): Point;
  attackProc(event: AttackContact, hit: PhysicalHit): void;
  holySacrificeTransfer(event: AttackContact, hit: PhysicalHit, damageKind: 'physical' | 'magic'): void;
  stateApplicationRequest(
    casterId: string,
    targetId: string,
    state: BattleStateKey,
  ): Omit<Extract<StateApplicationRequest, { kind: 'buff' }>, 'kind'>;
  applyReactionState(command: { attributeOwner: string; targetId: string; state: BattleStateKey; durationAttribute: BattleStatKey }): void;
  applyActorBuff(targetId: string, key: BattleBuffKey, priority: number, effect: BattleBuffEffect, sourceId: string): boolean;
  applyAcceptedEffects(sourceId: string, targetId: string, effect: BattleBuffEffect): void;
  restoreHealth(id: string, amount: number): void;
  restoreMana(id: string, amount: number): void;
}

/** Creates a CombatConditions instance wired to actor capacity capture and debug toggles. */
export function createCombatConditions(hooks: {
  captureResourceCapacities(id: string): ResourceCapacities;
  onApply(id: string, effect: BattleBuffEffect, entry: Readonly<ResourceCapacities>): void;
  isInvincible(id: string): boolean;
  setInvincible(id: string, enabled: boolean): void;
  isInfiniteMana(id: string): boolean;
  setInfiniteMana(id: string, enabled: boolean): void;
}): CombatConditions {
  return new CombatConditions(
    {
      captureResourceCapacities: hooks.captureResourceCapacities,
      onApply: hooks.onApply,
    },
    {
      has: hooks.isInvincible,
      add: id => hooks.setInvincible(id, true),
      delete: id => hooks.setInvincible(id, false),
    },
    {
      has: hooks.isInfiniteMana,
      add: id => hooks.setInfiniteMana(id, true),
      delete: id => hooks.setInfiniteMana(id, false),
    },
  );
}

export function summonCommandAction(owner: string, command: EnemyPlayableSkill): SkillAction {
  return memberSkillGrowth(owner) === 'companion' ? (command.companionAction ?? command.action) : command.action;
}
