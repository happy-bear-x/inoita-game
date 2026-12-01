import type Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import type { BattleBuffKey, BattleStatKey } from '../domain/battle-semantics.ts';
import { LOGIC_FRAME_MS, type EnemyPlayableSkill, type PlacedEnemy } from '../domain/battle.ts';
import { combatMovementSpeed } from '../domain/combat-tempo.ts';
import type { BattleCharacter } from '../domain/character-stats.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import { CombatActorStats } from '../domain/combat-actor-stats.ts';
import type { CombatConditions } from '../domain/combat-conditions.ts';
import type { HitEffectStyle } from '../domain/combat-feedback.ts';
import { CombatHitResolution } from '../domain/combat-hit-resolution.ts';
import { PendingEnemyDefeats } from '../domain/combat-outcomes.ts';
import { CombatRuntime } from '../domain/combat-runtime.ts';
import type { CombatSettlementEngine } from '../domain/combat-settlement.ts';
import type { WorldCombatState } from '../domain/combat-snapshot.ts';
import { CombatSpatialIndex, type CombatQueryCircle } from '../domain/combat-spatial-index.ts';
import type { CombatThreatSystem } from '../domain/combat-threat-system.ts';
import { CombatController, canTargetCombatant, type AttackContact, type Combatant } from '../domain/combat.ts';
import type { CompanionSkillProgression } from '../domain/companion-progression.ts';
import type { ActorDefinition, Facing } from '../domain/content.ts';
import type { DropCatalog } from '../domain/drops.ts';
import { FlowFieldStore } from '../domain/flow-field.ts';
import type { ItemResult, ManaPickup } from '../domain/items.ts';
import type { Point } from '../domain/navigation.ts';
import type { CompanionMember } from '../domain/party.ts';
import { PartyController } from '../domain/party-ai.ts';
import type { PassiveModifier } from '../domain/passive-skills.ts';
import { PathBudget } from '../domain/path-budget.ts';
import type { PhysicalHit } from '../domain/physical-hit.ts';
import type { RecoveryResult } from '../domain/recovery-items.ts';
import type { PreparedSceneVisit, SceneActorState } from '../domain/scene-snapshot.ts';
import type { SpringBuffScope } from '../domain/springs.ts';
import type { StorySkillProgression } from '../domain/story-skills.ts';
import { SummonLifecycle, advanceSummonLifetime, summonLifetimeExpired } from '../domain/summon-lifecycle.ts';
import { SummonCombatAwareness, type SummonCombatObservation } from '../domain/summon-tactics.ts';
import { costumeRecipe } from '../domain/wardrobe.ts';
import type { WorldEnemyRoster } from '../domain/world-enemies.ts';
import { isBodyWalking } from '../rendering/arcade-movement.ts';
import { PLAYER_MOVE_SPEED, setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import { enemyCombatAssets, sharedCombatAssets } from '../rendering/combat-assets.ts';
import type { CombatEffects } from '../rendering/combat-effects.ts';
import type { CombatFeedback } from '../rendering/combat-feedback.ts';
import type { CombatOutcomes } from '../rendering/combat-outcomes.ts';
import { CombatPresenter } from '../rendering/combat-presenter.ts';
import { CombatStatusVisuals, enemyTapRect } from '../rendering/combat-status-visuals.ts';
import { bindEnemyTapHitbox } from '../rendering/enemy-tap-hitbox.ts';
import { loadSceneAssets } from '../rendering/scene-assets.ts';
import type { CombatSkillAssetManager } from './combat-skill-assets.ts';
import { WorldCombatActionCoordinator } from './world-combat-actions.ts';
import { WorldCombatDefeatCoordinator } from './world-combat-defeat.ts';
import { buildWorldCombatDiagnostics, reportWorldCombatTick } from './world-combat-diagnostics.ts';
import { WorldCombatEnemyManager } from './world-combat-enemies.ts';
import type { CombatWorldHost } from './world-combat-host.ts';
import { WorldCombatPartyCoordinator } from './world-combat-party.ts';
import { createWorldCombatSubsystems } from './world-combat-settlement-wiring.ts';
import { WorldCombatSnapshotCoordinator } from './world-combat-snapshot.ts';
import {
  PATH_BUDGET_PER_RENDER_FRAME,
  PRESSURE_ENEMY_ID,
  PRESSURE_REVIVE_FRAME_INTERVAL,
  type CombatDiagnosticCounters,
  type CombatServices,
  type CombatantsCache,
  type CombatantsSpatialCache,
  type ForbiddenRegionsCache,
  type MapAlly,
  type MapEnemy,
  type WorldCombatHost,
} from './world-combat-types.ts';

export type { WorldCombatState } from '../domain/combat-snapshot.ts';
export { enemyTapRect };

/** 正式地图的战斗装配、AI/物理/渲染协调与战斗会话门面。 */
export class WorldCombat {
  private controlRevision = 0;
  private readonly partyDefeatWork = new Map<string, () => void>();
  readonly scene: CombatWorldHost;
  readonly app: CombatServices;
  readonly roster: WorldEnemyRoster;
  readonly hero: BattleCharacter;
  readonly drops: DropCatalog;
  private combatRuntime?: CombatRuntime;
  private get runtime(): CombatRuntime {
    return (this.combatRuntime ??= new CombatRuntime(() => this.app.session.combatTick ?? 0));
  }
  private arena: MapEnemy[] = [];
  private allies: MapAlly[] = [];
  private heroAi?: PartyController;
  private readonly fallen = new Set<string>();
  private readonly deathTweens = new Map<string, Phaser.Tweens.Tween>();
  private deathVisualsPaused?: boolean;
  private readonly partyControllers = new Map<string, CombatController>();
  private readonly partySkills = new Map<string, EnemyPlayableSkill[]>();
  private readonly pendingAllies = new Set<string>();
  private readonly allyWaiters = new Set<() => void>();
  private allyLoadFailure?: unknown;
  private syncedPartyRevision = -1;
  private partySyncPending = false;
  private partySyncInFlight = 0;
  private nextPartySyncAt = 0;
  private syncedControlledId = 'player';
  private focusTargetId?: string;
  private readonly summons = new SummonLifecycle();
  private readonly summonObservations: SummonCombatObservation[] = [];
  private summonAwareness?: SummonCombatAwareness;
  private get awareness(): SummonCombatAwareness {
    return (this.summonAwareness ??= new SummonCombatAwareness((this.app.session.combatTick ?? 0) * LOGIC_FRAME_MS));
  }
  private readonly conditions: CombatConditions;
  private readonly stats: CombatActorStats;
  private readonly settlement: CombatSettlementEngine;
  private readonly threat: CombatThreatSystem;
  private readonly pendingDefeats = new PendingEnemyDefeats();
  private readonly hitResolution = new CombatHitResolution();
  private readonly outcomes: CombatOutcomes;
  private readonly feedback: CombatFeedback;
  private readonly statusVisuals: CombatStatusVisuals;
  private readonly skillAssets: CombatSkillAssetManager;
  private combat?: CombatController;
  private presenter?: CombatPresenter;
  private readonly combatEffects: CombatEffects;
  private enemiesRunning = false;
  private pausedValue?: boolean;
  private readonly pathBudget = new PathBudget(PATH_BUDGET_PER_RENDER_FRAME);
  private readonly flowFields = new FlowFieldStore();
  private partyActionsSuspended = false;
  private closed = false;
  private restoring = false;
  private readonly diagnosticCounters: CombatDiagnosticCounters = {
    hits: 0, damageDealt: 0, damageTaken: 0, totalHits: 0, totalDamageDealt: 0, totalDamageTaken: 0, startedAt: 0, elapsedMs: 0,
  };
  private defeated = false;
  private wipeoutPending = false;
  private wipeoutPosition?: Point;
  private generation = 0;
  private playerAssets?: AssetLease;
  private restoredAssets?: AssetLease;
  private storyAssets?: AssetLease;
  private pressureAssets?: AssetLease;
  private pressureEnemyId?: string;
  private combatantsCache?: CombatantsCache;
  private combatantsSpatialCache?: CombatantsSpatialCache;
  private readonly soundedSkills = new WeakSet<object>();
  private readonly isSessionClosed: () => boolean;
  private unsubscribeHero?: () => void;
  private unsubscribeSession?: () => void;
  private readonly lastSkillResets = new Map<string, { configuration: StorySkillProgression | CompanionSkillProgression; revision: number }>();
  private relocationFailures: { id: string; position: Point }[] = [];
  private followerCatchUps = 0;
  private readonly regroupCooldowns = new Map<string, number>();
  private forbiddenRegionsCache?: ForbiddenRegionsCache;

  private readonly hostPort: WorldCombatHost;
  private readonly actionCoordinator: WorldCombatActionCoordinator;
  private readonly defeatCoordinator: WorldCombatDefeatCoordinator;
  private readonly snapshotCoordinator: WorldCombatSnapshotCoordinator;
  private readonly enemyManager: WorldCombatEnemyManager;
  private readonly partyCoordinator: WorldCombatPartyCoordinator;

  constructor(scene: CombatWorldHost, app: CombatServices, roster: WorldEnemyRoster, hero: BattleCharacter, drops: DropCatalog) {
    this.scene = scene;
    const session = app.session;
    this.isSessionClosed = () => this.closed || app.session !== session;
    this.app = {
      session, director: app.director, audio: app.audio, battleCatalog: app.battleCatalog,
      characterStats: app.characterStats, items: app.items, wardrobe: app.wardrobe, world: app.world,
      statusHud: app.statusHud, ui: app.ui,
      get locked() { return app.locked; },
      get suspended() { return app.suspended; },
      get pressureMode() { return app.pressureMode; },
      get pressureSettings() { return app.pressureSettings; },
      get gmSpeedMultiplier() { return app.gmSpeedMultiplier; },
    };
    this.roster = roster;
    this.hero = hero;
    this.drops = drops;

    let sub!: ReturnType<typeof createWorldCombatSubsystems>;
    this.hostPort = this.createHostPort(() => sub);
    this.actionCoordinator = new WorldCombatActionCoordinator(this.hostPort);
    this.defeatCoordinator = new WorldCombatDefeatCoordinator(this.hostPort);
    this.snapshotCoordinator = new WorldCombatSnapshotCoordinator(this.hostPort);
    this.enemyManager = new WorldCombatEnemyManager(this.hostPort);
    this.partyCoordinator = new WorldCombatPartyCoordinator(this.hostPort);

    sub = createWorldCombatSubsystems({
      host: this.hostPort, hero, services: this.app, hitResolution: this.hitResolution,
      applyStateConsequences: (id, states) => this.actionCoordinator.applyStateConsequences(id, states),
      showBuffApplication: (sourceId, targetId, effect) => this.actionCoordinator.showBuffApplication(sourceId, targetId, effect),
      showHit: (event, hit, options) => this.showHit(event, hit, options),
      dropMana: (casterId, damage, target, rule) => this.actionCoordinator.dropMana(casterId, damage, target, rule),
      resetActorCooldowns: id => this.resetActorCooldowns(id),
      recordSummonContact: (sourceId, targetId) => this.recordSummonContact(sourceId, targetId),
      enemyTarget: id => this.enemyTarget(id),
      memberDefeated: id => this.defeatCoordinator.memberDefeated(id),
      followUpPort: casterId => this.actionCoordinator.followUpPort(casterId),
    });
    this.conditions = sub.conditions;
    this.skillAssets = sub.skillAssets;
    this.stats = sub.stats;
    this.settlement = sub.settlement;
    this.threat = sub.threat;
    this.outcomes = sub.outcomes;
    this.statusVisuals = sub.statusVisuals;
    this.feedback = sub.feedback;
    this.combatEffects = sub.combatEffects;
  }

  private createHostPort(sub: () => ReturnType<typeof createWorldCombatSubsystems>): WorldCombatHost {
    const owner = this;
    return {
      get scene() { return owner.scene; }, get app() { return owner.app; }, get roster() { return owner.roster; },
      get hero() { return owner.hero; }, get drops() { return owner.drops; }, get player() { return owner.player; },
      get controlledId() { return owner.controlledId; }, get controlledVisual() { return owner.controlledVisual; },
      get activeParty() { return owner.activeParty; }, get movement() { return owner.movement; },
      get runtime() { return owner.runtime; }, get hasRuntime() { return !!owner.combatRuntime; },
      get awareness() { return owner.awareness; }, get summonAwareness() { return owner.summonAwareness; },
      resetAwareness: () => { owner.summonAwareness = new SummonCombatAwareness((owner.app.session.combatTick ?? 0) * LOGIC_FRAME_MS); },
      summonFactory: () => owner.enemyManager.summonFactory(),
      get summons() { return owner.summons; }, get summonObservations() { return owner.summonObservations; },
      get conditions() { return sub().conditions; }, get stats() { return sub().stats; },
      get settlement() { return sub().settlement; }, get threat() { return sub().threat; },
      get pendingDefeats() { return owner.pendingDefeats; }, get hitResolution() { return owner.hitResolution; },
      get outcomes() { return sub().outcomes; }, get feedback() { return sub().feedback; },
      get statusVisuals() { return sub().statusVisuals; }, get skillAssets() { return sub().skillAssets; },
      get combatEffects() { return sub().combatEffects; }, get pathBudget() { return owner.pathBudget; },
      get flowFields() { return owner.flowFields; }, get fallen() { return owner.fallen; },
      get deathTweens() { return owner.deathTweens; }, get partyDefeatWork() { return owner.partyDefeatWork; },
      get partyControllers() { return owner.partyControllers; }, get partySkills() { return owner.partySkills; },
      get pendingAllies() { return owner.pendingAllies; }, get allyWaiters() { return owner.allyWaiters; },
      get soundedSkills() { return owner.soundedSkills; }, get regroupCooldowns() { return owner.regroupCooldowns; },
      get relocationFailures() { return owner.relocationFailures; }, get lastSkillResets() { return owner.lastSkillResets; },
      get diagnosticCounters() { return owner.diagnosticCounters; }, isSessionClosed: owner.isSessionClosed,
      get arena() { return owner.arena; }, set arena(v) { owner.arena = v; },
      get allies() { return owner.allies; }, set allies(v) { owner.allies = v; },
      get heroAi() { return owner.heroAi; }, set heroAi(v) { owner.heroAi = v; },
      get combat() { return owner.combat; }, set combat(v) { owner.combat = v; },
      get presenter() { return owner.presenter; }, set presenter(v) { owner.presenter = v; },
      get deathVisualsPaused() { return owner.deathVisualsPaused; }, set deathVisualsPaused(v) { owner.deathVisualsPaused = v; },
      get allyLoadFailure() { return owner.allyLoadFailure; }, set allyLoadFailure(v) { owner.allyLoadFailure = v; },
      get syncedPartyRevision() { return owner.syncedPartyRevision; }, set syncedPartyRevision(v) { owner.syncedPartyRevision = v; },
      get partySyncPending() { return owner.partySyncPending; }, set partySyncPending(v) { owner.partySyncPending = v; },
      get partySyncInFlight() { return owner.partySyncInFlight; }, set partySyncInFlight(v) { owner.partySyncInFlight = v; },
      get nextPartySyncAt() { return owner.nextPartySyncAt; }, set nextPartySyncAt(v) { owner.nextPartySyncAt = v; },
      get syncedControlledId() { return owner.syncedControlledId; }, set syncedControlledId(v) { owner.syncedControlledId = v; },
      get controlRevision() { return owner.controlRevision; }, set controlRevision(v) { owner.controlRevision = v; },
      get focusTargetId() { return owner.focusTargetId; }, set focusTargetId(v) { owner.focusTargetId = v; },
      get enemiesRunning() { return owner.enemiesRunning; }, set enemiesRunning(v) { owner.enemiesRunning = v; },
      get pausedValue() { return owner.pausedValue; }, set pausedValue(v) { owner.pausedValue = v; },
      get partyActionsSuspended() { return owner.partyActionsSuspended; }, set partyActionsSuspended(v) { owner.partyActionsSuspended = v; },
      get closed() { return owner.closed; }, set closed(v) { owner.closed = v; },
      get restoring() { return owner.restoring; }, set restoring(v) { owner.restoring = v; },
      get defeated() { return owner.defeated; }, set defeated(v) { owner.defeated = v; },
      get wipeoutPending() { return owner.wipeoutPending; }, set wipeoutPending(v) { owner.wipeoutPending = v; },
      get wipeoutPosition() { return owner.wipeoutPosition; }, set wipeoutPosition(v) { owner.wipeoutPosition = v; },
      get restoredAssets() { return owner.restoredAssets; }, set restoredAssets(v) { owner.restoredAssets = v; },
      get storyAssets() { return owner.storyAssets; }, set storyAssets(v) { owner.storyAssets = v; },
      get pressureAssets() { return owner.pressureAssets; }, set pressureAssets(v) { owner.pressureAssets = v; },
      get pressureEnemyId() { return owner.pressureEnemyId; }, set pressureEnemyId(v) { owner.pressureEnemyId = v; },
      get followerCatchUps() { return owner.followerCatchUps; }, set followerCatchUps(v) { owner.followerCatchUps = v; },
      get forbiddenRegionsCache() { return owner.forbiddenRegionsCache; }, set forbiddenRegionsCache(v) { owner.forbiddenRegionsCache = v; },
      get attackState() { return owner.attackState; }, get targetId() { return owner.targetId; },
      playerCannotMove: () => owner.playerCannotMove(), playerCannotAct: () => owner.playerCannotAct(),
      invalidateCombatantsCache: () => { owner.combatantsCache = undefined; owner.combatantsSpatialCache = undefined; },
      memberOf: id => owner.memberOf(id), skillConfiguration: (id, m) => owner.skillConfiguration(id, m),
      visualOf: id => owner.visualOf(id), combatant: id => owner.combatant(id), combatants: () => owner.combatants(),
      nearbyCandidates: circles => owner.nearbyCandidates(circles), isActorAlive: id => owner.isActorAlive(id),
      actorHealth: id => owner.actorHealth(id), presenterFor: id => owner.presenterFor(id),
      dispatcherFor: p => owner.actionCoordinator.dispatcherFor(p),
      playAction: (p, action, frame, complete) => owner.actionCoordinator.playAction(p, action, frame, complete),
      presentActionFrame: (p, ...args) => owner.actionCoordinator.presentActionFrame(p, ...args),
      skillFeedback: (action, event) => owner.actionCoordinator.skillFeedback(action, event),
      movementSpeed: (id, base) => owner.movementSpeed(id, base),
      canPlaceBodyAt: (v, pos, cl) => owner.canPlaceBodyAt(v, pos, cl),
      relocateVisual: (v, pos, cl) => owner.relocateVisual(v, pos, cl),
      makeSelectable: e => owner.makeSelectable(e), selectEnemy: k => owner.selectEnemy(k),
      removeEnemy: k => owner.removeEnemy(k), spawnEnemy: p => owner.spawnEnemy(p),
      clearEnemies: (pc, ks) => owner.enemyManager.clearEnemies(pc, ks), syncChestEnemies: () => owner.syncChestEnemies(),
      activeSummonsOf: id => owner.enemyManager.activeSummonsOf(id), spawnSummonFromUnit: r => owner.enemyManager.spawnSummonFromUnit(r),
      prepareCombatSounds: () => owner.enemyManager.prepareCombatSounds(), observeSummonCombat: () => owner.enemyManager.observeSummonCombat(),
      tryRecallSummon: e => owner.enemyManager.tryRecallSummon(e),
      beginEnemyDefeat: (e, c, b, cid) => owner.defeatCoordinator.beginEnemyDefeat(e, c, b, cid),
      reconcileZeroHealthEnemies: (c, k) => owner.defeatCoordinator.reconcileZeroHealthEnemies(c, k),
      markAlreadyFallen: id => owner.defeatCoordinator.markAlreadyFallen(id),
      reviveMember: (id, o) => owner.defeatCoordinator.reviveMember(id, o),
      reviveFallenForPressure: () => owner.enemyManager.reviveFallenForPressure(),
      syncControlled: c => owner.partyCoordinator.syncControlled(c),
      stopEnemies: () => owner.enemyManager.stopEnemies(), suspendPartyActions: () => owner.suspendPartyActions(),
      waitForPendingAllies: s => owner.partyCoordinator.waitForPendingAllies(s), syncAllies: () => owner.syncAllies(),
      createPartyController: (id, v, p, a) => owner.partyCoordinator.createPartyController(id, v, p, a),
      forbiddenRegionsForFollower: a => owner.partyCoordinator.forbiddenRegionsForFollower(a),
      isBlockedByStoryRegion: (pt, r) => owner.partyCoordinator.isBlockedByStoryRegion(pt, r),
      wouldStepIntoStoryRegions: (f, t, r) => owner.partyCoordinator.wouldStepIntoStoryRegions(f, t, r),
      canReachWithoutStoryRegions: (f, t, r) => owner.partyCoordinator.canReachWithoutStoryRegions(f, t, r),
      wrapSnapshotWithForbiddenRegions: (s, r) => owner.partyCoordinator.wrapSnapshotWithForbiddenRegions(s, r),
      partyLanding: (sh, i, id, l) => owner.partyCoordinator.partyLanding(sh, i, id, l),
      catchUpFollower: id => owner.partyCoordinator.catchUpFollower(id),
    };
  }

  readonly useRecoveryItem = (entry: string, userId = this.controlledId): RecoveryResult => this.actionCoordinator.useRecoveryItem(entry, userId);
  collectMana(pickup: ManaPickup): boolean { return this.actionCoordinator.collectMana(pickup); }
  private showHit(event: AttackContact, hit: PhysicalHit, options: { style?: HitEffectStyle; periodic?: boolean; sound?: boolean }): void {
    this.actionCoordinator.showHit(event, hit, options);
  }
  attack(key?: string): void { this.actionCoordinator.attack(key); }

  get player(): CharacterVisual { return this.scene.player!; }
  get controlledId(): string { return this.app.session.party?.controlledId ?? 'player'; }
  get syncedControlledMemberId(): string { return this.syncedControlledId; }
  get controlledMember(): BattleCharacter | CompanionMember { return this.memberOf(this.controlledId)!; }
  get controlledVisual(): CharacterVisual { return this.visualOf(this.controlledId) ?? this.player; }
  get controlledState() { return this.controlledMember.player; }
  activeConditions(id: string) { return this.conditions.snapshot(id); }
  effectiveAttribute(id: string, attribute: BattleStatKey, base: number, passives: readonly PassiveModifier[]): number {
    return this.conditions.attribute(id, attribute, base, passives);
  }
  stealthed(id: string): boolean { return this.conditions.hasState(id, 'stealthed'); }
  get activeParty() { return this.app.session?.party?.activeIds ?? ['player']; }
  get movement() { return this.scene.movement!; }
  get facing(): Facing { return this.partyCoordinator.facingOfControlled(); }
  set facing(value: Facing) {
    if (this.controlledId === 'player') this.scene.facing = value;
    else {
      const ally = combatActor(this.allies, this.controlledId, actor => actor.id);
      if (ally) ally.facing = value;
    }
  }
  get attackState() { return this.combat?.actionState() ?? 'idle'; }
  get castingSkill(): boolean { return !!this.combat?.activeAction()?.skill; }
  get targetId() { return this.combat?.selectedTargetId(); }
  get cooldowns() { return this.combat?.snapshot().cooldowns ?? {}; }
  diagnostics() { return buildWorldCombatDiagnostics(this.hostPort); }

  get canCaptureCheckpointSnapshot(): boolean {
    return !this.restoring && !this.closed && !this.defeated && !this.pendingAllies.size &&
      this.activeParty.some(id => this.memberOf(id)?.player.health) &&
      this.activeParty.every(id => this.partyControllers.has(id) && !!this.visualOf(id));
  }

  get canCheckpoint(): boolean {
    return this.canCaptureCheckpointSnapshot && this.runtime.idle && !this.deathTweens.size &&
      [...this.partyControllers.values()].every(controller => controller.actionState() === 'idle') &&
      this.arena.every(enemy => !this.pendingDefeats.has(enemy.key) &&
        (!enemy.controller || enemy.controller.actionState() === 'idle' || enemy.controller.actionState() === 'wandering'));
  }

  get isHealthyForPeriodicCheckpoint(): boolean {
    if (!this.canCheckpoint || this.threat.active) return false;
    const controlled = this.memberOf(this.controlledId);
    if (!controlled || controlled.player.health <= 0 || controlled.player.health * 2 < controlled.player.maxHealth) return false;
    for (const id of this.activeParty) {
      if ((this.memberOf(id)?.player.health ?? 0) <= 0) continue;
      if (this.conditions.hasHarmfulPeriodic(id) || this.conditions.cannotAct(id)) return false;
    }
    return true;
  }

  adoptStoryPositions(actors: readonly SceneActorState[]): void { this.snapshotCoordinator.adoptStoryPositions(actors); }
  captureStoryVisit(): Pick<PreparedSceneVisit, 'roster' | 'breakableRolls'> { return this.snapshotCoordinator.captureStoryVisit(); }
  captureStoryActors(includeActorAppearance = true): SceneActorState[] { return this.snapshotCoordinator.captureStoryActors(includeActorAppearance); }
  specialEnemyMarkers(): { id: string; x: number; y: number }[] { return this.snapshotCoordinator.specialEnemyMarkers(); }
  captureState(): WorldCombatState { return this.snapshotCoordinator.captureState(); }
  restoreState(state: WorldCombatState, signal?: AbortSignal, breakableRolls?: readonly [string, string][]): Promise<void> {
    return this.snapshotCoordinator.restoreState(state, signal, breakableRolls);
  }
  projectStoryEnemies(signal: AbortSignal, options?: { restoring?: boolean }): Promise<void> {
    return this.snapshotCoordinator.projectStoryEnemies(signal, options);
  }
  normalizeForStory(signal: AbortSignal): Promise<void> { return this.snapshotCoordinator.normalizeForStory(signal); }
  get completedStoryEncounters() { return this.roster.completedEncounters(); }

  finishMapVisit(): void { this.enemyManager.finishMapVisit(); }
  removeEnemy(key: string): void { this.enemyManager.removeEnemy(key); }
  private spawnEnemy(placed: PlacedEnemy): void { this.enemyManager.spawnEnemy(placed); }
  syncChestEnemies(): void { this.enemyManager.consumeRosterChanges(this.roster.refresh()); }
  preparePressureEnemy(enemyId = PRESSURE_ENEMY_ID, signal?: AbortSignal): Promise<boolean> { return this.enemyManager.preparePressureEnemy(enemyId, signal); }
  canSpawnPressureEnemy(): boolean { return this.enemyManager.canSpawnPressureEnemy(); }
  spawnPressureEnemy(enemyId = PRESSURE_ENEMY_ID, initialPoint?: { x: number; y: number }): boolean { return this.enemyManager.spawnPressureEnemy(enemyId, initialPoint); }
  pressureEnemyCount(): number { return this.enemyManager.pressureEnemyCount(); }
  applyPressureSettings(options: { applyHealth?: boolean } = {}): void { this.enemyManager.applyPressureSettings(options); }
  reviveFallenForPressure(): void { this.enemyManager.reviveFallenForPressure(); }

  private async syncAllies(): Promise<void> { return this.partyCoordinator.syncAllies(); }
  hasAllyInBlockedStoryRegion(): boolean { return this.partyCoordinator.hasAllyInBlockedStoryRegion(); }
  regroupPartyAroundHero(anchorHero = true): void { this.partyCoordinator.regroupPartyAroundHero(anchorHero); }
  settleFriendlyUnitsAroundHero(): void { this.partyCoordinator.settleFriendlyUnitsAroundHero(); }
  switchControl(id: string): boolean { return this.partyCoordinator.switchControl(id); }
  switchMember(direction: -1 | 1): boolean { return this.partyCoordinator.switchMember(direction); }

  private combatants(): Combatant[] {
    const tick = this.app.session.combatTick;
    const revision = this.conditions.revision;
    const presenceRevision = this.roster.presenceRevision;
    if (this.combatantsCache?.tick === tick && this.combatantsCache.revision === revision && this.combatantsCache.presenceRevision === presenceRevision) {
      return this.combatantsCache.value;
    }
    const value = [...this.activeParty.map(id => this.combatant(id)), ...this.arena.map(enemy => this.combatant(enemy.key))]
      .filter((actor): actor is Combatant => !!actor && (actor.team === 'party' || !this.isUnavailableEnemyTarget(actor.id)));
    this.combatantsCache = { tick, revision, presenceRevision, value };
    return value;
  }

  private nearbyCandidates(circles: readonly CombatQueryCircle[]): Combatant[] {
    const candidates = this.combatants();
    let cached = this.combatantsSpatialCache;
    if (cached?.source !== candidates) {
      cached = { source: candidates, index: new CombatSpatialIndex(candidates) };
      this.combatantsSpatialCache = cached;
    }
    return cached.index.within(circles);
  }

  private memberOf(id: string): BattleCharacter | CompanionMember | undefined {
    return id === 'player' ? this.hero : this.app.session.party?.get(id);
  }

  private skillConfiguration(id: string, member: BattleCharacter | CompanionMember): StorySkillProgression | CompanionSkillProgression {
    return id === 'player' ? this.app.session.skills : (member as CompanionMember).skills;
  }

  private isActorAlive(id: string): boolean {
    const member = this.memberOf(id);
    const enemy = combatActor(this.arena, id, actor => actor.key);
    if (enemy && !this.roster.isPresent(id, enemy.definition.id)) return false;
    return (member?.player.health ?? (enemy ? this.roster.enemySnapshot(id, enemy.definition, this.hero.level)?.health : 0) ?? 0) > 0;
  }

  private actorHealth(id: string): { current: number; maximum: number } | undefined {
    const member = this.memberOf(id);
    const enemy = member ? undefined : combatActor(this.arena, id, actor => actor.key);
    const current = member?.player.health ?? (enemy ? this.roster.enemySnapshot(id, enemy.definition, this.hero.level)?.health : undefined);
    return current === undefined ? undefined : { current, maximum: this.stats.readResourceCapacity(id, 'maxHealth') };
  }

  private presenterFor(id: string): CombatPresenter | undefined {
    return id === 'player'
      ? this.presenter
      : (combatActor(this.allies, id, actor => actor.id)?.presenter ?? combatActor(this.arena, id, actor => actor.key)?.presenter);
  }

  private enemyTarget(id: string): string | undefined {
    const controller = combatActor(this.arena, id, actor => actor.key)?.controller;
    return controller?.combatController ? controller.combatController.selectedTargetId() : controller?.currentTargetId();
  }

  private resetActorCooldowns(id: string): void {
    const controller = this.partyControllers.get(id) ?? combatActor(this.arena, id, actor => actor.key)?.controller?.combatController;
    if (controller) controller.resetSkillCooldowns();
    else this.app.session.cooldowns.resetActor(id);
  }

  skillManaCost(id: string, skillId: string, level: number | undefined): number | undefined {
    return this.stats.skillManaCost(id, skillId, level);
  }

  private movementSpeed(actorId: string, baseSpeed: number): number {
    const gmSpeedMultiplier = actorId === this.controlledId || this.activeParty.includes(actorId) ? (this.app.gmSpeedMultiplier ?? 1) : 1;
    const visual = this.visualOf(actorId);
    const enemy = combatActor(this.arena, actorId, actor => actor.key);
    const onWater = !!visual && this.movement.navigation.isWater(this.movement.position(visual));
    return combatMovementSpeed(baseSpeed, this.conditions.attribute(actorId, 'moveSpeed', 1000), {
      gmSpeedMultiplier, onWater, waterImmune: enemy?.definition.waterImmune,
    });
  }

  private canPlaceBodyAt(visual: CharacterVisual, position: Point, clearanceActorId?: string): boolean {
    if (!this.movement) return false;
    const actor = this.movement.actor(visual);
    const clearance = clearanceActorId ? this.visualOf(clearanceActorId) : undefined;
    const clearanceActor = clearance ? this.movement.actor(clearance) : undefined;
    const placements = clearanceActor ? [{ actor: clearanceActor, position: clearanceActor.position(), enabled: false }] : [];
    return this.movement.navigation.canPlaceBody(actor.shape(), position, actor, placements);
  }

  private relocateVisual(visual: CharacterVisual, position: Point, clearanceActorId?: string): boolean {
    if (!this.movement) return false;
    if (this.canPlaceBodyAt(visual, position, clearanceActorId)) {
      this.movement.place(visual, position);
      return true;
    }
    this.relocationFailures.push({ id: visual.entity.id, position: { ...position } });
    if (this.relocationFailures.length > 8) this.relocationFailures.shift();
    return false;
  }

  private recordSummonContact(sourceId: string, targetId: string): void {
    if (!this.summonAwareness) return;
    const source = this.combatant(sourceId);
    const target = this.combatant(targetId);
    if (source && target && source.team !== target.team) {
      this.summonAwareness.contact(source, target, (this.app.session.combatTick ?? 0) * LOGIC_FRAME_MS);
    }
  }

  skillSlotAvailable(skillId: string): boolean { return this.stats.skillSlotAvailable(this.controlledId, skillId); }
  skillShortcutState(skillId: string, level: number | undefined): { cost: number; enabled: boolean } {
    return this.stats.skillShortcutState(this.controlledId, skillId, level);
  }
  focusTarget(key: string | undefined): void { if (!key || !this.isUnavailableEnemyTarget(key)) this.focusTargetId = key; }
  focusSelected(): void { if (this.targetId) this.focusTarget(this.targetId); else this.followControlled(); }
  followControlled(): void { this.focusTarget(undefined); this.combat?.cancel(false); }

  async start(options: { restore?: boolean } = {}): Promise<void> {
    const catalog = this.app.battleCatalog;
    const attack = this.stats.equipmentAttack(this.player.actor);
    const enemyIds = new Set([
      ...this.scene.combatEnemyIds(),
      ...this.roster.spawns.map(spawn => spawn.enemyId),
      ...this.scene.entities.flatMap(entity => {
        const kind = this.app.world.actors[entity.actor]?.chest;
        const spawn = kind ? this.drops.chests[kind]?.spawn : undefined;
        return spawn ? [spawn.enemyId] : [];
      }),
    ]);
    const needed = [
      ...sharedCombatAssets(catalog, this.app.wardrobe),
      ...[...enemyIds].flatMap(id => {
        const definition = catalog.enemies.find(enemy => enemy.id === id);
        if (!definition) throw new Error(`敌人定义缺失：${id}`);
        return enemyCombatAssets(catalog, definition);
      }),
    ];
    this.enemyManager.prepareCombatSounds();
    const generation = ++this.generation;
    const lease = await loadSceneAssets(this.scene.phaserScene, needed, {});
    if (this.closed || generation !== this.generation) { lease.release(); return; }
    this.playerAssets = lease;
    this.statusVisuals.initFocusRings(this.scene.phaserScene);
    this.outcomes.warm();
    this.feedback.warm();
    await this.skillAssets.prepareInitialPlayer();
    if (this.closed || generation !== this.generation) return;
    if (!this.skillAssets.hasLease('player')) throw new Error('主角战斗素材准备失败，请重试');
    this.presenter = new CombatPresenter(this.scene.phaserScene, catalog, id => this.visualOf(id), () => this.combatants(), this.combatEffects);
    const heroController = this.partyCoordinator.createPartyController('player', this.player, this.presenter, attack);
    this.combat = heroController.controller;
    this.partySkills.set('player', this.stats.partySkillsFor('player'));
    this.heroAi = new PartyController('player', heroController.port, heroController.controller);
    if (!this.hero.player.health) this.defeatCoordinator.markAlreadyFallen('player');
    this.lastSkillResets.clear();
    for (const id of this.activeParty) {
      const configuration = id === 'player' ? this.app.session.skills : this.app.session.party?.get(id)?.skills;
      if (configuration) this.lastSkillResets.set(id, { configuration, revision: configuration.resetVersion });
    }
    this.unsubscribeHero = this.hero.subscribe(() => this.onHeroChanged());
    this.unsubscribeSession = this.app.session.subscribe(() => this.partyCoordinator.onPartyChanged());
    await this.syncAllies();
    if (!options.restore) {
      for (const placed of [...this.roster.enemies]) this.spawnEnemy(placed);
      this.defeatCoordinator.reconcileZeroHealthEnemies('restored');
    }
    this.scene.refreshCombatTarget();
    this.diagnosticCounters.startedAt = performance.now();
    this.diagnosticCounters.elapsedMs = 0;
    globalThis.storyDiagnostics?.record(
      'combat-start',
      { map: this.scene.map?.id, controlled: this.controlledId, party: this.activeParty, heroLevel: this.hero.level, enemies: this.arena.length },
      false,
    );
  }

  updateMemberAppearance(id: string, actor: ActorDefinition): void {
    const ally = combatActor(this.allies, id, entry => entry.id);
    if (!ally) return;
    ally.controller.cancel(true);
    ally.visual.actor = actor;
    this.movement.refreshShape(ally.visual);
    setCharacterClip(this.scene.phaserScene, ally.visual, `idle-${ally.facing}`, true);
  }

  updateEquipment(id = 'player'): void {
    const member = this.memberOf(id);
    if (member) {
      const recipe = costumeRecipe(this.app.wardrobe, this.app.items, member.bag.equipmentItems(member.bag.equipmentFor(id)));
      this.app.session.frenzyAnimations.updateEquipment(id, recipe.frenzyAttack?.cycleFrames);
    }
    const controller = this.partyControllers.get(id);
    if (!controller) return;
    controller.cancel(true);
    if (id === 'player') controller.setBasicAttack(this.stats.equipmentAttack(this.player.actor));
    else {
      const ally = combatActor(this.allies, id, actor => actor.id);
      const character = this.app.battleCatalog.classes.find(value => value.id === ally?.member.classId);
      if (ally && character) controller.setBasicAttack(this.stats.equipmentAttack(ally.visual.actor, id));
    }
  }

  private makeSelectable(enemy: MapEnemy): void {
    if (enemy.summonedBy && this.memberOf(enemy.summonedBy)) return;
    bindEnemyTapHitbox(enemy.visual.container, enemy.definition.actor, () => this.scene.canCombatControl, () => this.selectEnemy(enemy.key));
  }

  private visualOf(id: string): CharacterVisual | undefined {
    return id === 'player'
      ? this.scene.player
      : (combatActor(this.allies, id, actor => actor.id)?.visual ?? combatActor(this.arena, id, actor => actor.key)?.visual);
  }

  private isUnavailableEnemyTarget(id: string): boolean {
    const enemy = combatActor(this.arena, id, actor => actor.key);
    return !this.roster.isPresent(id, enemy?.definition.id) || this.pendingDefeats.has(id) || this.hitResolution.isAwaitingDefeat(id) || this.roster.hasZeroHealth(id);
  }

  private combatant(id: string): Combatant | undefined {
    if (!this.movement || this.pendingDefeats.has(id) || (this.memberOf(id) && !this.activeParty.includes(id))) return undefined;
    const visual = this.visualOf(id);
    if (!visual?.container.active || !visual.actor.collision) return undefined;
    const enemy = combatActor(this.arena, id, actor => actor.key);
    if (enemy && !this.roster.isPresent(id, enemy.definition.id)) return undefined;
    const ally = combatActor(this.allies, id, actor => actor.id);
    if ((id === 'player' || ally) && !this.memberOf(id)?.player.health && !this.hitResolution.isAwaitingDefeat(id)) return undefined;
    return {
      id,
      team: id === 'player' || ally || (enemy?.summonedBy && this.memberOf(enemy.summonedBy)) ? 'party' : 'hostile',
      position: this.movement.position(visual),
      bounds: this.movement.actor(visual).shape().collision!,
      states: this.conditions.activeStates(id),
      facing: id === 'player' ? this.scene.facing : (ally?.facing ?? enemy?.facing),
    };
  }

  selectEnemy(key: string): void {
    if (this.isUnavailableEnemyTarget(key) || !this.combat?.selectTarget(key)) return;
    this.focusTarget(key);
    this.scene.refreshCombatTarget();
  }

  targetStatus() {
    const enemy = this.targetOnMap(this.combat?.selectedTargetId()) ?? this.targetOnMap(this.partyTarget()) ?? this.targetOnMap(this.engagedTarget());
    return enemy ? this.roster.enemyStatus(enemy.key, enemy.definition) : undefined;
  }

  private targetOnMap(id: string | undefined) { return id && !this.isUnavailableEnemyTarget(id) ? this.arena.find(item => item.key === id) : undefined; }
  private partyTarget(): string | undefined {
    for (const [id, controller] of this.partyControllers) {
      if (id === this.controlledId) continue;
      const target = controller.selectedTargetId();
      if (target) return target;
    }
    return undefined;
  }
  private engagedTarget(): string | undefined { return this.awareness.tactics(this.controlledId, this.activeParty, this.focusTargetId).engagedTargetIds[0]; }
  hasHostileTarget(): boolean {
    const source = this.combatant(this.controlledId);
    return !!source && this.combatants().some(target => source.team !== target.team && canTargetCombatant(source, target));
  }

  cancelAttack(): void {
    if (this.combatRuntime?.hasPendingBasicStrike(this.controlledId)) return;
    this.combat?.cancel(false, false);
    this.conditions.clearTemporary(this.controlledId);
  }

  clearTarget(): void { if (!this.combatRuntime?.hasPendingBasicStrike(this.controlledId)) this.combat?.clearSelection(); }
  get paused(): boolean { return this.runtime.paused; }
  settleForSnapshot(): void { this.pendingDefeats.flush(); this.defeatCoordinator.reconcileZeroHealthEnemies('restored'); }
  discardPendingDefeats(): void {
    for (const key of this.pendingDefeats.keys()) { this.runtime.cancel(`defeat:${key}`); this.outcomes.cancelDeath(key); }
    this.pendingDefeats.clear(); this.partyDefeatWork.clear(); this.combatantsCache = undefined;
  }
  settleForSave(): void { this.settleForSnapshot(); for (const finish of [...this.partyDefeatWork.values()]) finish(); }

  setPaused(paused: boolean): void {
    if (this.pausedValue === paused) return;
    this.pausedValue = paused;
    this.runtime.setPaused('control', paused);
    for (const id of [...this.activeParty, ...this.arena.map(enemy => enemy.key)]) {
      const visual = this.visualOf(id);
      if (!visual) continue;
      this.movement.setPaused(visual, paused);
      for (const layer of visual.layers) { if (paused) layer.anims.pause(); else layer.anims.resume(); }
      this.presenterFor(id)?.setPaused(paused);
    }
    this.combatEffects.setPaused(paused);
  }

  suspendPartyActions(): void {
    if (this.partyActionsSuspended) return;
    this.partyActionsSuspended = true;
    for (const id of this.activeParty) {
      if (id === this.controlledId) this.partyControllers.get(id)?.cancel(true, false);
      else if (id === 'player') this.heroAi?.cancel();
      else combatActor(this.allies, id, actor => actor.id)?.ai.cancel();
      this.conditions.clearTemporary(id);
      const visual = this.visualOf(id);
      if (visual) this.movement.stop(visual);
    }
  }

  stopMoving(): void {
    this.movement.stop(this.controlledVisual);
    if (this.controlledMember.player.health && this.attackState !== 'attacking') {
      setCharacterClip(this.scene.phaserScene, this.controlledVisual, `idle-${this.facing}`);
    }
  }

  movementSpeedForPlayer(): number { return this.movementSpeed(this.controlledId, PLAYER_MOVE_SPEED); }
  playerCannotMove(): boolean { return !this.conditions.canMove(this.controlledId) || this.defeated || !this.controlledMember.player.health; }
  cancelAmbushOnDirection(): void { this.settlement.cancelAmbushOnDirection(); }
  applySpringBuff(key: BattleBuffKey, scope: SpringBuffScope): boolean { return this.settlement.applySpringBuff(key, scope); }
  playerCannotAct(): boolean { return this.conditions.cannotAct(this.controlledId) || this.defeated || !this.controlledMember.player.health; }

  private onHeroChanged(): void {
    this.scene.refreshCombatTarget();
    if (this.hero.player.health === 0) {
      this.hitResolution.deferDefeat('player', () => {
        if (this.hero.player.health === 0) this.defeatCoordinator.memberDefeated('player');
      });
    }
    this.skillAssets.scheduleRefresh();
  }

  reviveMember(id: string, origin = this.movement.position(this.controlledVisual)): void { this.defeatCoordinator.reviveMember(id, origin); }
  revive(id: string, item: string): ItemResult { return this.defeatCoordinator.revive(id, item); }
  reviveForDebug(id: string): void { this.defeatCoordinator.reviveForDebug(id); }
  reviveAtHealer(): void { this.defeatCoordinator.reviveAtHealer(); }

  update(delta: number, enabled: boolean): void {
    if (this.closed || !this.player?.container.active || this.restoring) return;
    this.pathBudget.reset();
    this.flowFields.reset();
    this.outcomes.setPaused(!enabled || this.defeated);
    const deathPaused = !enabled || this.defeated;
    if (deathPaused !== this.deathVisualsPaused) {
      this.deathVisualsPaused = deathPaused;
      for (const [id, tween] of this.deathTweens) {
        if (deathPaused) tween.pause(); else tween.resume();
        for (const sprite of this.visualOf(id)?.layers ?? []) { if (deathPaused) sprite.anims.pause(); else sprite.anims.resume(); }
      }
    }
    this.feedback.setPaused(!enabled || this.defeated);
    this.syncStateMarkers(enabled && !this.defeated);
    this.setPaused(!enabled || this.defeated);
    this.syncFocusRings(enabled && !this.defeated, delta);
    if (!enabled || this.defeated) {
      this.syncBuffLoops();
      if (!this.defeated && (this.wipeoutPending || this.defeatCoordinator.isPartyWiped())) this.defeatCoordinator.playerDefeated();
      if (!this.defeated) for (const id of this.activeParty) this.stats.syncCombatResourceLimits(id);
      return;
    }
    this.partyActionsSuspended = false;
    this.forbiddenRegionsCache = undefined;
    this.diagnosticCounters.elapsedMs += delta;
    if (this.diagnosticCounters.elapsedMs >= 5000) { this.diagnosticCounters.elapsedMs = 0; reportWorldCombatTick(this.hostPort); }
    this.app.session.advanceGameTime(delta);
    if (this.partyCoordinator.shouldSyncParty(this.scene.time.now)) {
      void this.syncAllies().catch(error => this.app.ui.showInstant((error as Error).message));
    }
    if (this.controlledId !== this.syncedControlledId && this.partyControllers.has(this.controlledId)) this.partyCoordinator.syncControlled(false);
    this.app.session.batchNotifications(() => this.app.session.advanceCombatFrames(delta, frame => this.stepCombatFrame(frame)));
    this.syncBuffLoops();
  }

  private stepCombatFrame(frame: number): boolean | void {
    this.combatantsCache = undefined;
    this.enemyManager.consumeRosterChanges(this.roster.refresh(this.scene.cameras?.main?.worldView));
    this.conditions.update(LOGIC_FRAME_MS, tick => this.settlement.periodicTick(tick));
    if (this.focusTargetId && !this.conditions.canTarget(this.focusTargetId)) {
      this.focusTargetId = undefined;
      this.scene.refreshCombatTarget();
    }
    for (const id of this.activeParty) {
      if (this.memberOf(id)?.player.health) {
        if (this.fallen.has(id)) this.defeatCoordinator.reviveMember(id);
      } else {
        this.defeatCoordinator.memberDefeated(id);
      }
    }
    if (this.app.pressureMode && this.app.session.combatTick % PRESSURE_REVIVE_FRAME_INTERVAL === 0) this.enemyManager.reviveFallenForPressure();
    for (const id of this.activeParty) this.stats.syncCombatResourceLimits(id);
    this.combat?.update();
    for (const id of this.activeParty) {
      if (id === this.controlledId || !this.memberOf(id)?.player.health) continue;
      this.partySkills.set(id, this.stats.syncAiSkills(id));
      if (id === 'player') this.heroAi?.step();
      else combatActor(this.allies, id, actor => actor.id)?.ai.step();
    }
    for (const enemy of [...this.arena]) {
      if (!this.pendingDefeats.has(enemy.key) && enemy.summonRemainingMs !== undefined) {
        enemy.summonRemainingMs = advanceSummonLifetime(enemy.summonRemainingMs);
        if (summonLifetimeExpired(enemy.summonRemainingMs)) this.removeEnemy(enemy.key);
      }
    }
    this.enemyManager.updateEnemies(frame);
    this.runtime.step(this.app.session.combatTick);
    if (this.defeated || this.closed || !this.scene.canCombatControl) {
      this.combatantsCache = undefined;
      return false;
    }
    this.settlement.recoverResources();
    this.combatantsCache = undefined;
  }

  private syncFocusRings(shown: boolean, delta: number): void {
    const alive = (this.memberOf(this.controlledId)?.player.health ?? 0) > 0;
    const player = shown && alive ? this.movement.displayPosition(this.controlledVisual) : undefined;
    const controller = this.partyControllers.get(this.controlledId);
    const targetId = controller?.activeAction()?.targetId ?? controller?.selectedTargetId() ?? this.partyTarget() ?? this.focusTargetId;
    const target = targetId && !this.pendingDefeats.has(targetId) ? this.visualOf(targetId) : undefined;
    const targetPoint = shown && target?.container.active ? this.movement.displayPosition(target) : undefined;
    this.statusVisuals.syncFocusRings(player, targetPoint, targetPoint ? targetId : undefined, shown, delta);
  }

  private syncStateMarkers(shown: boolean): void {
    this.statusVisuals.syncStateMarkers(shown, this.app.session.combatTick, this.conditions.activeAppearances(), id => this.visualOf(id), id => this.pendingDefeats.has(id));
  }

  private syncBuffLoops(): void {
    this.statusVisuals.syncBuffLoops(
      this.conditions.activeAppearances(), id => this.visualOf(id), id => this.conditions.buffLoopFrames(id),
      id => {
        const member = this.memberOf(id);
        return member ? member.player.health > 0 || this.hitResolution.isAwaitingDefeat(id) : !this.pendingDefeats.has(id);
      },
    );
  }

  afterMovement(): void {
    if (this.hero.player.health > 0 && this.controlledId !== 'player' && this.partyControllers.get('player')?.actionState() !== 'attacking') {
      const moving = isBodyWalking(this.movement.body(this.player));
      setCharacterClip(this.scene.phaserScene, this.player, `${moving ? 'walk' : 'idle'}-${this.scene.facing}`);
    }
    for (const ally of this.allies) {
      if (!ally.member.alive || ally.id === this.controlledId || ally.controller.actionState() === 'attacking') continue;
      setCharacterClip(this.scene.phaserScene, ally.visual, `${isBodyWalking(ally.body) ? 'walk' : 'idle'}-${ally.facing}`);
    }
    for (const enemy of this.arena) {
      if (this.pendingDefeats.has(enemy.key) || enemy.controller?.actionState() === 'attacking') continue;
      const clip = `${isBodyWalking(enemy.body) ? 'walk' : 'idle'}-${enemy.facing}` as const;
      setCharacterClip(this.scene.phaserScene, enemy.visual, enemy.definition.actor.clips[clip] ? clip : 'idle-south');
    }
  }

  destroy(): void {
    if (this.closed) return;
    if (this.diagnosticCounters.startedAt) {
      globalThis.storyDiagnostics?.record('combat-end', {
        map: this.scene.map?.id, durationMs: Math.round(performance.now() - this.diagnosticCounters.startedAt),
        hits: this.diagnosticCounters.totalHits, damageDealt: this.diagnosticCounters.totalDamageDealt,
        damageTaken: this.diagnosticCounters.totalDamageTaken, enemies: this.arena.length, defeated: this.defeated,
      }, false);
    }
    this.closed = true;
    this.generation++;
    this.combatRuntime?.dispose();
    this.partyDefeatWork.clear();
    for (const notify of [...this.allyWaiters]) notify();
    for (const tween of this.deathTweens.values()) tween.stop();
    this.deathTweens.clear();
    this.fallen.clear();
    this.pendingDefeats.clear();
    this.outcomes.destroy();
    this.feedback.destroy();
    this.heroAi?.dispose();
    this.heroAi = undefined;
    for (const ally of [...this.allies]) {
      ally.ai.dispose(); ally.overhead.destroy(); this.movement.remove(ally.visual); ally.visual.container.destroy(); ally.assets?.release();
    }
    this.allies = [];
    this.partyControllers.clear();
    this.partySkills.clear();
    this.lastSkillResets.clear();
    this.stats.clear();
    this.settlement.clear();
    this.combatantsCache = undefined;
    this.combatantsSpatialCache = undefined;
    this.combat = undefined;
    this.presenter?.clear();
    this.presenter = undefined;
    this.combatEffects.clear();
    this.unsubscribeHero?.(); this.unsubscribeHero = undefined;
    this.unsubscribeSession?.(); this.unsubscribeSession = undefined;
    this.statusVisuals.destroy();
    this.enemyManager.clearEnemies();
    this.conditions.clear();
    this.summons.clear();
    this.playerAssets?.release(); this.playerAssets = undefined;
    this.skillAssets.dispose();
    this.restoredAssets?.release(); this.restoredAssets = undefined;
    this.storyAssets?.release(); this.storyAssets = undefined;
    this.pressureAssets?.release(); this.pressureAssets = undefined;
    this.pressureEnemyId = undefined;
  }
}
