import type Phaser from 'phaser';
import type { StoryContext } from '../application/ports.ts';
import type { EnemyDefinition, EnemyPlayableSkill, PlacedEnemy, SkillFeedbackEvent } from '../domain/battle.ts';
import type { BattleCharacter } from '../domain/character-stats.ts';
import type { CombatActionDispatcher } from '../domain/combat-action-dispatcher.ts';
import type { CombatActorStats } from '../domain/combat-actor-stats.ts';
import type { CombatConditions } from '../domain/combat-conditions.ts';
import type { CombatHitResolution } from '../domain/combat-hit-resolution.ts';
import type { PendingEnemyDefeats } from '../domain/combat-outcomes.ts';
import type { CombatRuntime } from '../domain/combat-runtime.ts';
import type { CombatSettlementEngine, SummonUnitSpawnRequest } from '../domain/combat-settlement.ts';
import type { CombatSpatialIndex, CombatQueryCircle } from '../domain/combat-spatial-index.ts';
import type { CombatThreatSystem } from '../domain/combat-threat-system.ts';
import type { ActionPlayback, CombatController, Combatant } from '../domain/combat.ts';
import type { CompanionSkillProgression } from '../domain/companion-progression.ts';
import type { Facing } from '../domain/content.ts';
import type { DropCatalog } from '../domain/drops.ts';
import type { EnemyController } from '../domain/enemy-ai.ts';
import type { EnemySnapshot } from '../domain/enemy-stats.ts';
import type { FriendlySummonController } from '../domain/friendly-summon-ai.ts';
import type { GameRectangle, Point } from '../domain/navigation.ts';
import type { NavigationActor, NavigationShape } from '../domain/navigation-world.ts';
import type { CompanionMember, PartyRoster } from '../domain/party.ts';
import type { PartyController, PartyPort } from '../domain/party-ai.ts';
import type { PathBudget } from '../domain/path-budget.ts';
import type { StorySkillProgression } from '../domain/story-skills.ts';
import type { SummonLifecycle } from '../domain/summon-lifecycle.ts';
import type { SummonStats } from '../domain/summon-stats.ts';
import type { SummonCombatAwareness } from '../domain/summon-tactics.ts';
import type { WorldEnemyRoster } from '../domain/world-enemies.ts';
import type { AssetLease } from '../application/assets.ts';
import type { CharacterVisual } from '../rendering/characters.ts';
import type { CombatEffects } from '../rendering/combat-effects.ts';
import type { CombatFeedback } from '../rendering/combat-feedback.ts';
import type { CombatOutcomes } from '../rendering/combat-outcomes.ts';
import type { CombatPresenter } from '../rendering/combat-presenter.ts';
import type { CombatStatusVisuals } from '../rendering/combat-status-visuals.ts';
import type { MovementWorld } from '../rendering/movement-world.ts';
import type { OverheadStatus } from '../rendering/overhead-status.ts';
import type { CombatSkillAssetManager } from './combat-skill-assets.ts';
import type { CombatWorldHost } from './world-combat-host.ts';

export type CombatServices = Readonly<
  Pick<
    StoryContext,
    | 'session'
    | 'director'
    | 'audio'
    | 'battleCatalog'
    | 'characterStats'
    | 'items'
    | 'wardrobe'
    | 'world'
    | 'statusHud'
    | 'ui'
    | 'locked'
    | 'suspended'
    | 'pressureMode'
    | 'pressureSettings'
    | 'gmSpeedMultiplier'
  >
>;

export interface MapAlly {
  id: string;
  member: CompanionMember;
  visual: CharacterVisual;
  body: Phaser.Physics.Arcade.Body;
  facing: Facing;
  controller: CombatController;
  ai: PartyController;
  presenter: CombatPresenter;
  overhead: OverheadStatus;
  assets?: AssetLease;
}

export interface MapEnemy {
  key: string;
  definition: EnemyDefinition;
  visual: CharacterVisual;
  body: Phaser.Physics.Arcade.Body;
  facing: Facing;
  controller?: EnemyController | FriendlySummonController;
  presenter: CombatPresenter;
  assets?: AssetLease;
  summonedBy?: string;
  summonRemainingMs?: number;
  summonTauntChance?: number;
  summonedBySkill?: string;
}

export interface ForbiddenRegionsCache {
  tick: number;
  questVersion: number;
  storyWorldRevision: number;
  leaderX: number;
  leaderY: number;
  regions: readonly GameRectangle[];
}

export interface CombatDiagnosticCounters {
  hits: number;
  damageDealt: number;
  damageTaken: number;
  totalHits: number;
  totalDamageDealt: number;
  totalDamageTaken: number;
  startedAt: number;
  elapsedMs: number;
}

export interface CombatantsCache {
  tick: number;
  revision: number;
  presenceRevision: number;
  value: Combatant[];
}

export interface CombatantsSpatialCache {
  source: Combatant[];
  index: CombatSpatialIndex;
}

export const AWARENESS_SWEEP_FRAMES = 16;
export const PATH_BUDGET_PER_RENDER_FRAME = 512;
export const PRESSURE_ENEMY_ID = 'enemy-red-snake-1';
export const PRESSURE_SPAWN_MIN_DISTANCE = 96;
export const PRESSURE_SPAWN_MAX_DISTANCE = 240;
export const PRESSURE_REVIVE_FRAME_INTERVAL = 10;
export const PRESSURE_SPAWN_ATTEMPTS = 16;
export const SUMMON_RECALL_QUIET_MS = 3000;
export const SUMMON_RECALL_RADII_PX = [24, 32, 40, 48] as const;
export const SUMMON_RECALL_DIRECTIONS = 8;
export const SUMMON_RECALL_ENTITY_CLEARANCE_PX = 16;
export const FRIENDLY_SETTLE_MAX_DISTANCE_PX = 200;
export const REGROUP_COOLDOWN_MS = 5000;
export const FLOW_FIELD_BUCKET_PX = 16;
export const FLOW_FIELD_MIN_BODY_RADIUS_PX = 16;
export const FLOW_FIELD_BODY_PADDING_PX = 8;

/** 敌人与召唤物运行时状态拥有者窄端口（由 WorldCombatEnemyManager 实现）。 */
export interface WorldCombatEnemyOwner {
  readonly arena: MapEnemy[];
  readonly summons: SummonLifecycle;
  readonly awareness: SummonCombatAwareness;
  readonly summonAwareness?: SummonCombatAwareness;
  readonly enemiesRunning: boolean;
  resetAwareness(): void;
  summonFactory(): {
    begin(casterId: string): void;
    create(
      casterId: string,
      enemyId: string,
      spot: Point,
      summonedStats?: SummonStats,
      summonTauntChance?: number,
      summonedBySkill?: string,
      followerAnchor?: Point,
    ): CharacterVisual | undefined;
  };
  spawnEnemy(placed: PlacedEnemy): void;
  removeEnemy(key: string): void;
  clearEnemies(preserveCooldown?: boolean, keepSummonStates?: boolean): void;
  activeSummonsOf(ownerId: string): MapEnemy[];
  spawnSummonFromUnit(request: SummonUnitSpawnRequest): boolean;
  prepareCombatSounds(): void;
  stopEnemies(): void;
  reviveFallenForPressure(): void;
}

/** 队伍伙伴运行时状态拥有者窄端口（由 WorldCombatPartyCoordinator 实现）。 */
export interface WorldCombatPartyOwner {
  readonly allies: MapAlly[];
  heroAi?: PartyController;
  readonly partyControllers: Map<string, CombatController>;
  readonly partySkills: Map<string, EnemyPlayableSkill[]>;
  readonly pendingAllies: Set<string>;
  readonly syncedControlledId: string;
  readonly controlRevision: number;
  partyActionsSuspended: boolean;
  readonly followerCatchUps: number;
  readonly relocationFailures: readonly { id: string; position: Point }[];
  recordRelocationFailure(id: string, position: Point): void;
  needsRestoreResync(party: PartyRoster): boolean;
  reconcileRestoredSyncState(party: PartyRoster): void;
  resetForRestore(): void;
  awaitNormalizedAllies(signal: AbortSignal): Promise<void>;
  waitForPendingAllies(signal?: AbortSignal): Promise<void>;
  syncControlled(cancelActions?: boolean): void;
  createPartyController(
    id: string,
    visual: CharacterVisual,
    presenter: CombatPresenter,
    attack: ReturnType<CombatActorStats['equipmentAttack']>,
  ): { controller: CombatController; port: PartyPort };
  forbiddenRegionsForFollower(anchor?: Point): readonly GameRectangle[];
  isBlockedByStoryRegion(point: Point, regions: readonly GameRectangle[]): boolean;
  wouldStepIntoStoryRegions(from: Point, target: Point, regions: readonly GameRectangle[]): boolean;
  canReachWithoutStoryRegions(from: Point, to: Point, regions: readonly GameRectangle[]): boolean;
  wrapSnapshotWithForbiddenRegions<T extends { canStand(point: Point): boolean; canStandXY?(x: number, y: number): boolean }>(
    snapshot: T,
    regions: readonly GameRectangle[],
  ): T;
  partyLanding(shape: NavigationShape, ignore?: NavigationActor, id?: string, leader?: CharacterVisual): Point | undefined;
  catchUpFollower(id: string): boolean;
}

/** 敌人死亡单与队伍阵亡状态拥有者窄端口（由 WorldCombatDefeatCoordinator 实现）。 */
export interface WorldCombatDefeatOwner {
  readonly fallen: Set<string>;
  readonly deathTweens: Map<string, Phaser.Tweens.Tween>;
  readonly defeated: boolean;
  readonly wipeoutPending: boolean;
  resetForRestore(): void;
  clearDefeatedFlag(): void;
  flushPartyDefeatWork(): void;
  clearPartyDefeatWork(): void;
  beginEnemyDefeat(
    targetEnemy: MapEnemy,
    cause: 'hit' | 'restored' | 'spawned',
    before?: Readonly<EnemySnapshot>,
    casterId?: string,
  ): boolean;
  reconcileZeroHealthEnemies(cause: 'restored' | 'spawned', keys?: readonly string[]): void;
  markAlreadyFallen(id: string): void;
  reviveMember(id: string, origin?: Point): void;
}

/** 动作演出与反馈拥有者窄端口（由 WorldCombatActionCoordinator 实现）。 */
export interface WorldCombatActionOwner {
  dispatcherFor(presenter: CombatPresenter): CombatActionDispatcher;
  playAction(presenter: CombatPresenter, action: ActionPlayback, frame: (index: number) => void, complete: () => void): () => void;
  presentActionFrame(presenter: CombatPresenter, ...args: Parameters<CombatActionDispatcher['frame']>): void;
  skillFeedback(action: ActionPlayback, event: SkillFeedbackEvent): void;
}

/** WorldCombat 向各协作者暴露的精简协调宿主契约（状态按领域下沉至 4 个子拥有者）。 */
export interface WorldCombatHost {
  readonly scene: CombatWorldHost;
  readonly app: CombatServices;
  readonly roster: WorldEnemyRoster;
  readonly hero: BattleCharacter;
  readonly drops: DropCatalog;
  readonly player: CharacterVisual;
  readonly controlledId: string;
  readonly controlledVisual: CharacterVisual;
  readonly activeParty: readonly string[];
  readonly movement: MovementWorld;
  readonly runtime: CombatRuntime;
  readonly hasRuntime: boolean;
  readonly conditions: CombatConditions;
  readonly stats: CombatActorStats;
  readonly settlement: CombatSettlementEngine;
  readonly threat: CombatThreatSystem;
  readonly pendingDefeats: PendingEnemyDefeats;
  readonly hitResolution: CombatHitResolution;
  readonly outcomes: CombatOutcomes;
  readonly feedback: CombatFeedback;
  readonly statusVisuals: CombatStatusVisuals;
  readonly skillAssets: CombatSkillAssetManager;
  readonly combatEffects: CombatEffects;
  readonly pathBudget: PathBudget;
  readonly diagnosticCounters: CombatDiagnosticCounters;
  readonly isSessionClosed: () => boolean;
  readonly closed: boolean;
  readonly enemies: WorldCombatEnemyOwner;
  readonly party: WorldCombatPartyOwner;
  readonly defeats: WorldCombatDefeatOwner;
  readonly actions: WorldCombatActionOwner;
  combat?: CombatController;
  readonly presenter?: CombatPresenter;
  focusTargetId?: string;
  invalidatePauseState(): void;
  readonly attackState: string;
  readonly targetId?: string;
  playerCannotMove(): boolean;
  playerCannotAct(): boolean;
  invalidateCombatantsCache(): void;
  memberOf(id: string): BattleCharacter | CompanionMember | undefined;
  skillConfiguration(id: string, member: BattleCharacter | CompanionMember): StorySkillProgression | CompanionSkillProgression;
  visualOf(id: string): CharacterVisual | undefined;
  combatant(id: string): Combatant | undefined;
  combatants(): Combatant[];
  nearbyCandidates(circles: readonly CombatQueryCircle[]): Combatant[];
  isActorAlive(id: string): boolean;
  actorHealth(id: string): { current: number; maximum: number } | undefined;
  presenterFor(id: string): CombatPresenter | undefined;
  movementSpeed(actorId: string, baseSpeed: number): number;
  canPlaceBodyAt(visual: CharacterVisual, position: Point, clearanceActorId?: string): boolean;
  relocateVisual(visual: CharacterVisual, position: Point, clearanceActorId?: string): boolean;
  makeSelectable(enemy: MapEnemy): void;
  selectEnemy(key: string): void;
  removeEnemy(key: string): void;
  syncChestEnemies(): void;
  syncAllies(): Promise<void>;
  suspendPartyActions(): void;
}
