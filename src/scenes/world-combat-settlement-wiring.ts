import type { BattleCharacter } from '../domain/character-stats.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import { CombatActorStats } from '../domain/combat-actor-stats.ts';
import type { CombatConditions } from '../domain/combat-conditions.ts';
import type { BattleStateKey } from '../domain/battle-semantics.ts';
import type { HitEffectStyle } from '../domain/combat-feedback.ts';
import { combatFollowUp, type CombatFollowUpPort } from '../domain/combat-follow-ups.ts';
import type { CombatHitResolution } from '../domain/combat-hit-resolution.ts';
import { CombatSettlementEngine, createCombatConditions } from '../domain/combat-settlement.ts';
import type { CombatThreatSystem } from '../domain/combat-threat-system.ts';
import type { AttackContact } from '../domain/combat.ts';
import type { PhysicalHit } from '../domain/physical-hit.ts';
import { setCharacterStealth } from '../rendering/character-visibility.ts';
import { CombatEffects } from '../rendering/combat-effects.ts';
import { CombatFeedback } from '../rendering/combat-feedback.ts';
import { CombatOutcomes } from '../rendering/combat-outcomes.ts';
import { CombatStatusVisuals } from '../rendering/combat-status-visuals.ts';
import { CombatSkillAssetManager } from './combat-skill-assets.ts';
import type { CombatServices, MapEnemy, WorldCombatHost } from './world-combat-types.ts';

export interface WorldCombatSubsystemHooks {
  readonly host: WorldCombatHost;
  readonly hero: BattleCharacter;
  readonly services: CombatServices;
  readonly hitResolution: CombatHitResolution;
  readonly applyStateConsequences: (id: string, states: readonly BattleStateKey[]) => void;
  readonly showBuffApplication: (sourceId: string, targetId: string, effect: string) => void;
  readonly showHit: (event: AttackContact, hit: PhysicalHit, options: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean }) => void;
  readonly dropMana: (casterId: string, damage: number, target: { x: number; y: number } | undefined, rule?: 'skill' | 'weapon') => void;
  readonly resetActorCooldowns: (id: string) => void;
  readonly recordSummonContact: (sourceId: string, targetId: string) => void;
  readonly enemyTarget: (id: string) => string | undefined;
  readonly memberDefeated: (id: string) => void;
  readonly followUpPort: (casterId: string) => CombatFollowUpPort;
}

export interface WorldCombatSubsystems {
  conditions: CombatConditions;
  skillAssets: CombatSkillAssetManager;
  stats: CombatActorStats;
  settlement: CombatSettlementEngine;
  threat: CombatThreatSystem;
  outcomes: CombatOutcomes;
  statusVisuals: CombatStatusVisuals;
  feedback: CombatFeedback;
  combatEffects: CombatEffects;
}

function createConditionsSubsystem(services: CombatServices, settlementRef: () => CombatSettlementEngine, statsRef: () => CombatActorStats): CombatConditions {
  return createCombatConditions({
    captureResourceCapacities: id => statsRef().readResourceCapacities(id),
    onApply: (id, effect, entry) => settlementRef().applyBuffResources(id, effect, entry),
    isInvincible: id => services.session.isInvincible(id),
    setInvincible: (id, enabled) => services.session.setInvincible(id, enabled),
    isInfiniteMana: id => services.session.isInfiniteMana(id),
    setInfiniteMana: (id, enabled) => services.session.setInfiniteMana(id, enabled),
  });
}

function createSkillAssetsSubsystem(host: WorldCombatHost, services: CombatServices, hero: BattleCharacter): CombatSkillAssetManager {
  const { scene, isSessionClosed } = host;
  const session = services.session;
  return new CombatSkillAssetManager({
    phaserScene: scene.phaserScene,
    get now() {
      return scene.time.now;
    },
    battleCatalog: services.battleCatalog,
    wardrobe: services.wardrobe,
    items: services.items,
    hero,
    get skills() {
      return session.skills;
    },
    party: () => host.app.session?.party,
    activeParty: () => host.activeParty,
    playerActor: () => scene.player?.actor,
    actorForMember: (id, member) => host.visualOf(id)?.actor ?? services.world.actors[member.definition.actor],
    isClosed: isSessionClosed,
    preparePlayerAppearance: async () => {
      await scene.preparePlayerAppearance?.();
    },
    preparePartyMember: (id, signal, options) => scene.preparePartyMember(id, signal, options),
    onBeforeRefresh: () => host.enemies.prepareCombatSounds(),
    onReleaseAllyVisualLease: owner => {
      const ally = host.party.allies.find(value => value.id === owner);
      if (ally) {
        ally.assets?.release();
        ally.assets = undefined;
      }
    },
    scheduleDelayed: (delayMs, callback) => scene.time.delayedCall(delayMs, callback),
  });
}

function createStatsSubsystem(
  hooks: WorldCombatSubsystemHooks,
  conditions: CombatConditions,
  skillAssets: CombatSkillAssetManager,
): CombatActorStats {
  const { host, services, hero, hitResolution } = hooks;
  return new CombatActorStats({
    battleCatalog: services.battleCatalog,
    characterStats: services.characterStats,
    items: services.items,
    wardrobe: services.wardrobe,
    conditions,
    hero,
    sessionSkills: () => host.app.session?.skills,
    party: () => host.app.session?.party,
    frenzyAnimations: services.session?.frenzyAnimations,
    hitResolution: () => hitResolution,
    memberOf: id => host.memberOf(id),
    enemyOf: id => combatActor(host.enemies.arena, id, actor => actor.key),
    enemySnapshot: (id, definition, heroLevel) => host.roster.enemySnapshot(id, definition, heroLevel),
    isEnemyPresent: (id, enemyId) => host.roster.isPresent(id, enemyId),
    isPendingDefeat: id => host.pendingDefeats.has(id),
    activeSummonCount: ownerId => host.enemies.activeSummonsOf(ownerId).length,
    preparedSkills: id => skillAssets.preparedSkillsFor(id),
    requiresPreparedSkills: () => true,
    onMissingPreparedSkill: id => {
      skillAssets.clearFailureForMissingSkill(id);
      skillAssets.scheduleRefresh();
    },
  });
}

function createSettlementSubsystem(
  hooks: WorldCombatSubsystemHooks,
  conditions: CombatConditions,
  stats: CombatActorStats,
  skillAssets: CombatSkillAssetManager,
): CombatSettlementEngine {
  const { host, services, hero, hitResolution } = hooks;
  return new CombatSettlementEngine({
    stats,
    battleCatalog: services.battleCatalog,
    items: services.items,
    conditions,
    hitResolution,
    hero,
    controlledId: () => host.controlledId,
    activeParty: () => host.activeParty,
    isClosed: host.isSessionClosed,
    isDefeated: () => host.defeats.defeated,
    enemiesRunning: () => host.enemies.enemiesRunning,
    memberOf: id => host.memberOf(id),
    memberActorDefinition: id => host.visualOf(id)?.actor,
    groupModifiers: () => host.app.session?.party?.groupModifiers() ?? {},
    enemyOf: id => combatActor(host.enemies.arena, id, actor => actor.key),
    allEnemies: () => host.enemies.arena,
    enemySnapshot: (id, definition, heroLevel) => host.roster.enemySnapshot(id, definition, heroLevel),
    setEnemyHealth: (id, health, definition) => host.roster.setEnemyHealth(id, health, definition),
    setEnemyMana: (id, mana, definition) => host.roster.setEnemyMana(id, mana, definition),
    isEnemyPresent: (id, enemyId) => host.roster.isPresent(id, enemyId),
    isPendingDefeat: id => host.pendingDefeats.has(id),
    isFallen: id => host.defeats.fallen.has(id),
    hasDisplay: id => {
      const visual = host.visualOf(id);
      return !!visual?.container.active && !!visual.actor.collision;
    },
    displayPosition: id => {
      const visual = host.visualOf(id);
      return visual && host.scene.movement ? host.scene.movement.position(visual) : undefined;
    },
    displayBounds: id => {
      const visual = host.visualOf(id);
      return visual ? (host.scene.movement?.actor(visual).shape().collision ?? visual.actor.collision) : undefined;
    },
    combatant: id => host.combatant(id),
    combatants: () => host.combatants(),
    currentTargetOf: id => host.party.partyControllers.get(id)?.selectedTargetId(),
    enemyTarget: id => hooks.enemyTarget(id),
    setReactionTarget: (actorId, targetId) => {
      const controller =
        host.party.partyControllers.get(actorId) ?? combatActor(host.enemies.arena, actorId, actor => actor.key)?.controller?.combatController;
      if (controller && controller.selectedTargetId() !== targetId) controller.setReactionTarget(targetId);
    },
    resetActorCooldowns: hooks.resetActorCooldowns,
    recordSummonContact: hooks.recordSummonContact,
    hasLineOfAttack: (from, to) => (host.scene.movement ? host.scene.movement.navigation.hasLineOfAttack(from, to) : true),
    navigationBounds: () => host.scene.movement?.navigation.bounds,
    combatTick: () => host.app.session.combatTick ?? 0,
    isOneHitKill: casterId => host.app.session.isOneHitKill(casterId),
    recoveryPulseDue: () => host.app.session.recoveryPulseDue,
    advanceRecoveryClock: () => host.app.session.advanceRecoveryClock(),
    activeRegeneration: () => host.app.session.recovery.activeRegeneration,
    recoverCombatResources: actors => host.app.session.recoverCombatResources(actors),
    onStateConsequences: hooks.applyStateConsequences,
    onStealthBroken: actorId => {
      const visual = host.visualOf(actorId);
      if (visual) setCharacterStealth(visual, false);
    },
    onActionShake: () => host.feedback.startShake(),
    onActionSound: (casterId, sound) => {
      if (host.memberOf(casterId)) host.app.audio?.effect(sound);
    },
    onBuffApplication: hooks.showBuffApplication,
    onShowEffects: (actorId, targetId, effects) => host.presenterFor(actorId)?.showEffects(targetId, effects),
    onUnitFeedback: (hit, outcome, cue) => {
      host.presenterFor(hit.casterId)?.showUnitFeedback(hit, outcome, cue);
    },
    onShowHit: hooks.showHit,
    onDropMana: hooks.dropMana,
    onHitRecorded: ({ damageDealt, damageTaken }) => {
      const counters = host.diagnosticCounters;
      counters.hits += 1;
      counters.totalHits += 1;
      counters.damageDealt += damageDealt;
      counters.totalDamageDealt += damageDealt;
      counters.damageTaken += damageTaken;
      counters.totalDamageTaken += damageTaken;
    },
    onInvalidateCombatants: () => host.invalidateCombatantsCache(),
    onMemberDefeated: hooks.memberDefeated,
    onEnemyDamaged: (enemy, before, proposed) => {
      const mapEnemy = enemy as MapEnemy;
      const interrupted =
        host.app.director?.healthChanged?.(mapEnemy.definition.id, before.health, proposed, before.maxHealth, {
          id: mapEnemy.key,
          map: host.scene.map!.id,
          x: mapEnemy.visual.container.x,
          y: mapEnemy.visual.container.y,
        }) ?? false;
      return {
        interrupted: !!interrupted,
        captured: !!interrupted && !!host.app.session.enemyVitals(mapEnemy.key).capture,
      };
    },
    onEnemyZeroHealth: (enemy, before, casterId) => host.defeats.beginEnemyDefeat(enemy as MapEnemy, 'hit', before, casterId),
    onEnemyContact: (enemy, event) => (enemy as MapEnemy).controller?.onContact(event),
    onThreatCombatStarted: id => combatActor(host.enemies.arena, id, actor => actor.key)?.controller?.onThreatAdded(),
    removeEnemy: key => host.removeEnemy(key),
    commandSummon: (summonKey, command, targetKey, level) =>
      combatActor(host.enemies.arena, summonKey, actor => actor.key)?.controller?.command(command, targetKey, level),
    spawnSummonFromUnit: request => host.enemies.spawnSummonFromUnit(request),
    followUp: (kind, casterId, targetId) => {
      if (host.memberOf(casterId)) combatFollowUp(kind, casterId, targetId, hooks.followUpPort(casterId));
    },
    isSkillPrepared: (ownerId, skillId) => !!skillAssets.preparedSkillsFor(ownerId)?.has(skillId),
    requiresPreparedSkills: () => true,
  });
}

export function createWorldCombatSubsystems(hooks: WorldCombatSubsystemHooks): WorldCombatSubsystems {
  let stats!: CombatActorStats;
  let settlement!: CombatSettlementEngine;
  const conditions = createConditionsSubsystem(hooks.services, () => settlement, () => stats);
  const skillAssets = createSkillAssetsSubsystem(hooks.host, hooks.services, hooks.hero);
  stats = createStatsSubsystem(hooks, conditions, skillAssets);
  settlement = createSettlementSubsystem(hooks, conditions, stats, skillAssets);
  const threat = settlement.createThreatSystem();
  settlement.setThreatSystem(threat);
  const { phaserScene } = hooks.host.scene;
  const { battleCatalog } = hooks.services;
  return {
    conditions,
    skillAssets,
    stats,
    settlement,
    threat,
    outcomes: new CombatOutcomes(phaserScene, battleCatalog),
    statusVisuals: new CombatStatusVisuals(phaserScene, battleCatalog),
    feedback: new CombatFeedback(phaserScene, battleCatalog),
    combatEffects: new CombatEffects(phaserScene),
  };
}
