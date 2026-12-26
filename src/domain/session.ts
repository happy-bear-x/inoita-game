import { CombatClock } from './combat-clock.ts';
import { CombatCooldownStore } from './combat-cooldowns.ts';
import { FrenzyAnimationMemory } from './frenzy-animation.ts';
import { RecoveryItems } from './recovery-items.ts';
import { CombatResourceRecovery, type ResourceRecoveryActor, type ResourceRecoveryPulse } from './combat-resources.ts';
import { ShopVisits } from './shop.ts';
import { ChestVisits } from './chests.ts';
import { SpringVisits } from './springs.ts';
import { LegendaryWeapons } from './legendary-weapon.ts';
import { groundLootFor } from './ground-loot.ts';
import { QuestItemGenerators } from './quest-item-spawns.ts';
import { boundedHealth } from './status-hud.ts';
import { StorySkillProgression } from './story-skills.ts';
import { Bag } from './bag.ts';
import type { ItemCatalog } from './items.ts';
import type { DropCatalog, DropReward, QuestDropRequirement } from './drops.ts';
import type { ActorDefinition, ActorMarker, CampaignEnemyPlacement, ChestKind, EntityPlacement, EnemySpawn, QuestItemSpawn, QuestRewardReceipt, QuestStatus, TravelDestination, VisibilityRules, WorldMap } from './content.ts';
import type { Campaign, CampaignQuest } from './campaign.ts';
import { QuestBook, sideQuestIds, type QuestCommand, type QuestFact, type QuestProgress } from './quest-book.ts';
import { evaluateStoryCondition, type StoryCondition, type StoryConditionContext, type StoryWorldValue } from './story-condition.ts';
import { StoryWorldState, encounterSpawnId, type StoryEncounter } from './story-world.ts';
import type { StoryCommand, StoryEvent } from './story-graph.ts';
import { StoryRuntime, type StoryRuntimeSnapshot } from './story-runtime.ts';
import { toPlaybackCheckpoint } from './playback-checkpoint.ts';
import type { StoryPlayerState } from './story-interface.ts';
import type { BattleCatalog } from './battle.ts';
import { BattleCharacter, type CharacterStatsCatalog } from './character-stats.ts';
import { PartyRoster, type CompanionCatalog } from './party.ts';
import { LootPity } from './loot-pity.ts';
import { emitDomainDiagnostic } from './domain-diagnostics.ts';
import { DEFAULT_ENEMY_RESPAWN_MS, OFFSCREEN_ENEMY_RESPAWN_MS, SessionEnemyStore, type EnemyState } from './session-enemies.ts';
import { SessionQuestCoordinator } from './session-quests.ts';
import { validateSessionStoryLinks } from './session-state-validation.ts';
import { SessionStateSnapshotter, type SessionState } from './session-state-snapshot.ts';
import { applySessionStoryCommands, buildSupersededEncounterRepair, buildWeakenQuestTargetCommand, indexEncounterStatuses, resolveNearStoryEvent, type AtomicSubsystem, type StoryCommitReceipt } from './session-story-commands.ts';
import { SessionTransactionCoordinator, type SessionCorePort } from './session-transactions.ts';
import { openSessionChest, placeSessionGroundRewards, reviseOutOfBoundsLocation, settleSessionEnemyDefeat, type EnemyDefeatInput, type EnemyDefeatResult, type MapBoundary } from './session-settlement.ts';
import { SessionWorldRules, type ActorVisibilityTarget } from './session-world-rules.ts';

export { DEFAULT_ENEMY_RESPAWN_MS, OFFSCREEN_ENEMY_RESPAWN_MS };
export type { EnemyDefeatInput, EnemyDefeatResult, MapBoundary, SessionState, StoryCommitReceipt };

type SessionListener = (session: Session) => void;

/** 本次运行的故事状态。这个模块不依赖 Phaser，也不认识源格式。 */
export class Session {
  readonly chests = new ChestVisits();
  readonly springs = new SpringVisits();
  readonly legendaryWeapons = new LegendaryWeapons();
  readonly shops = new ShopVisits();
  readonly questItemGenerators = new QuestItemGenerators();
  /** 掉落保底：按成员记录连续未出装备/稀有，命中后清零。 */
  readonly lootPity = new LootPity();
  /** 付费道具的解锁保底计数与已经获得的一次性道具。 */
  reservedDropMisses = 0;
  readonly claimedReservedDrops = new Set<string>();
  partyItemChance = 0;

  readonly recovery = new RecoveryItems();
  private readonly resourceRecovery = new CombatResourceRecovery();
  private readonly combatClock = new CombatClock();
  readonly cooldowns = new CombatCooldownStore(() => this.combatClock.currentFrame);
  /** GM 调试开关：免疫战斗伤害、无限法力、一击必杀与升级技能点覆写。均不写存档，不随剧情回退。 */
  private readonly invincible = new Set<string>();
  private readonly infiniteMana = new Set<string>();
  private readonly oneHitKill = new Set<string>();
  private levelUpSkillPointsOverride?: number;

  readonly frenzyAnimations = new FrenzyAnimationMemory();
  readonly skills: StorySkillProgression;
  readonly campaign: Campaign;
  readonly questBook: QuestBook;
  readonly storyWorld = new StoryWorldState();
  readonly bag: Bag;
  readonly hero?: BattleCharacter;
  readonly party?: PartyRoster;
  readonly character?: Readonly<{ classId: string; appearance: ActorDefinition }>;

  private readonly enemyStore = new SessionEnemyStore();
  private readonly worldRules: SessionWorldRules;
  private readonly questCoordinator: SessionQuestCoordinator;
  private readonly corePort: SessionCorePort;
  private readonly transactions: SessionTransactionCoordinator;
  private readonly snapshotter: SessionStateSnapshotter;
  private runtimeSnapshot: StoryRuntimeSnapshot = {
    version: 2,
    sequence: 0,
    runs: [],
    completedEvents: [],
    handledOccurrences: [],
    encounterResults: [],
    pendingOccurrences: [],
    occurrenceSequences: [],
  };
  private runtimeValidator?: StoryRuntime;
  /** 每个选择标识被写入的次数，值相同也加一。剧情选择事件靠它判断“玩家又选了一次”。 */
  private readonly choiceWrites = new Map<string, number>();
  private choiceWriteRevisionValue = 0;
  private worldContext: () => Record<string, StoryWorldValue> = () => ({});
  private storyConditionContext?: StoryConditionContext;
  private completedEventsProjection?: { events: readonly string[]; set: ReadonlySet<string> };
  private encounterStatusProjection?: { revision: number; statuses: ReadonlyMap<string, StoryEncounter['status']> };
  private readonly battle?: BattleCatalog;
  private readonly stats?: CharacterStatsCatalog;
  private readonly companions?: CompanionCatalog;
  private readonly listeners: Set<SessionListener>;
  private readonly defeatListeners = new Set<(enemy: string) => void>();
  private deferredDefeats?: string[];
  private gameTimeMs = 0;
  private restoreRevision = 0;
  private runtimeRevisionValue = 0;
  private notificationBatchDepth = 0;
  private pendingNotification = false;
  private coins = 0;
  private playerState?: Readonly<StoryPlayerState>;

  /** 战斗目录只读访问：GM 拉满佣兵技能需要职业技能表与伙伴成长表的最高等级。 */
  get battleCatalog(): BattleCatalog | undefined { return this.battle; }
  get choiceWriteRevision(): number { return this.choiceWriteRevisionValue; }
  get receiptRevision(): number { return this.questCoordinator.receiptRevision; }
  get enemyRevision(): number { return this.enemyStore.revision; }
  get enemySpawnRevision(): number { return this.enemyStore.spawnRevision; }
  get restorationVersion(): number { return this.restoreRevision; }
  get runtimeRevision(): number { return this.runtimeRevisionValue; }
  get money(): number { return this.coins; }
  get player(): Readonly<StoryPlayerState> | undefined { return this.hero?.player ?? this.playerState; }
  /** 上阵队伍是否至少还有一人活着；没有队伍时看主角。存档和检查点用它挡住全灭状态。 */
  get hasLivingMember(): boolean { return this.party ? this.party.livingIds.length > 0 : (this.player?.health ?? 0) > 0; }
  get flags(): ReadonlySet<string> { return this.storyWorld.flagIds; }
  /** 任务列表的只读投影；同一任务簿版本内返回同一份，调用方不得改写。 */
  get quests(): ReadonlyMap<string, Readonly<QuestProgress & { count: number }>> {
    return this.questCoordinator.quests(this.questBook);
  }
  get nowMs(): number { return this.gameTimeMs; }
  get resourceRecoveryDelayMs(): number {
    return this.resourceRecovery.millisecondsUntilNextPulse - this.combatClock.fractionalMs;
  }
  /** 当前战斗帧是否会触发资源恢复脉冲。 */
  get recoveryPulseDue(): boolean { return this.resourceRecovery.pulseDueAtFrame(this.combatTick); }
  get combatTick(): number { return this.combatClock.currentFrame; }
  get levelUpSkillPoints(): number { return this.levelUpSkillPointsOverride ?? this.stats?.skillPointsPerLevel ?? 1; }
  /** 运行时快照不可变，按引用返回；需要修改时由调用方先复制。 */
  get runtimeState(): StoryRuntimeSnapshot { return this.runtimeSnapshot; }
  /** 当前是否有剧情 run 在等待战斗结果；检查点按所在地图避开战斗开局。 */
  get hasWaitingStoryRun(): boolean { return this.runtimeSnapshot.runs.some(run => run.status === 'waiting'); }
  hasWaitingEncounterOnMap(mapId: string): boolean {
    if (!mapId) return false;
    return this.runtimeSnapshot.runs.some(run => {
      if (run.status !== 'waiting' || !run.waiting) return false;
      return this.storyWorld.encounter(run.waiting.encounter)?.map === mapId;
    });
  }
  set runtimeState(value: StoryRuntimeSnapshot) {
    const next = this.prepareRuntime(value);
    validateSessionStoryLinks(this.campaign, this.storyWorld.captureState(), next);
    this.runtimeSnapshot = next;
    this.runtimeRevisionValue++;
  }

  constructor(
    campaign: Campaign,
    player?: StoryPlayerState,
    character?: { classId: string; appearance: ActorDefinition },
    items?: ItemCatalog,
    hero?: BattleCharacter,
    battle?: BattleCatalog,
    stats?: CharacterStatsCatalog,
    companions?: CompanionCatalog,
  ) {
    this.campaign = campaign;
    this.worldRules = new SessionWorldRules(campaign, companions);
    this.questCoordinator = new SessionQuestCoordinator(campaign);
    this.playerState = player ? Object.freeze({ ...player }) : undefined;
    this.character = character ? Object.freeze({ ...character }) : undefined;
    this.listeners = new Set();
    this.battle = battle;
    this.stats = stats;
    this.companions = companions;
    this.hero = hero;
    this.skills = new StorySkillProgression(hero, battle);
    hero?.setSkillUseHandler((item, skill, memberId) => {
      const definition = items?.items[item];
      if (!memberId || memberId === 'player') return this.skills.applyItem(item, skill);
      const member = this.party?.get(memberId);
      if (!member || member.source !== 'mercenary' || definition?.use?.kind !== 'learn' || !skill || !battle) {
        throw new Error('无法为该成员使用技能书');
      }
      const rank = member.skills.book(skill, battle);
      return `${battle.skills[skill].name}提升至 ${rank} 级`;
    });
    hero?.setBonusSkillPointsPerLevel(() => this.levelUpBonusSkillPoints());
    this.party = hero && items && stats && companions
      ? new PartyRoster(
        hero,
        stats,
        items,
        companions,
        () => {
          this.transactions.recordPerformance(['party', 'bag']);
          this.emit();
        },
        id => {
          this.cooldowns.removeActor(id);
          this.frenzyAnimations.removeActor(id);
          this.lootPity.removeMember(id);
        },
        sourceItem => this.recordQuestFact('recruit', sourceItem, 'recruit'),
        operation => this.atomic(operation, ['bag', 'party', 'questBook']),
        battle,
        () => this.levelUpBonusSkillPoints(),
      )
      : undefined;
    this.bag = hero?.bag ?? new Bag(
      () => {
        this.transactions.recordPerformance(['bag']);
        this.emit();
      },
      items,
      character?.classId,
      items ? 'game' : 'none',
    );
    if (this.party && battle) {
      this.bag.setSkillUnlockRules({
        has: skill => this.party!.hasSharedSkill(skill),
        unlock: skill => {
          this.party!.unlockSharedSkill(skill);
          return `${battle.skills[skill].name}已永久解锁`;
        },
        atomic: operation => this.atomic(operation, ['party', 'bag']),
      });
    }
    this.questBook = new QuestBook(this.campaign.quests, () => this.questContext(), sideQuestIds(this.campaign.questGroups));
    this.corePort = {
      bag: this.bag,
      hero: this.hero,
      skills: this.skills,
      party: this.party,
      questBook: this.questBook,
      questCoordinator: this.questCoordinator,
      storyWorld: this.storyWorld,
      enemyStore: this.enemyStore,
      lootPity: this.lootPity,
      shops: this.shops,
      chests: this.chests,
      questItemGenerators: this.questItemGenerators,
      choiceWrites: this.choiceWrites,
      claimedReservedDrops: this.claimedReservedDrops,
      groundLoot: () => groundLootFor(this),
      getCoins: () => this.coins,
      setCoins: value => { this.coins = value; },
      getReservedDropMisses: () => this.reservedDropMisses,
      setReservedDropMisses: value => { this.reservedDropMisses = value; },
      getPlayerState: () => this.playerState,
      setPlayerState: value => { this.playerState = value; },
      getRuntimeSnapshot: () => this.runtimeSnapshot,
      restoreRuntimeSnapshot: value => {
        this.runtimeSnapshot = value;
        this.runtimeRevisionValue++;
      },
      bumpChoiceWriteRevision: () => { this.choiceWriteRevisionValue++; },
    };
    this.transactions = new SessionTransactionCoordinator({
      ...this.corePort,
      getPendingNotification: () => this.pendingNotification,
      setPendingNotification: value => { this.pendingNotification = value; },
      batchNotifications: operation => this.batchNotifications(operation),
      emit: () => this.emit(),
    });
    this.snapshotter = new SessionStateSnapshotter({
      ...this.corePort,
      campaign: this.campaign,
      battle: this.battle,
      stats: this.stats,
      companions: this.companions,
      characterClassId: this.character?.classId,
      recovery: this.recovery,
      resourceRecovery: this.resourceRecovery,
      combatClock: this.combatClock,
      cooldowns: this.cooldowns,
      frenzyAnimations: this.frenzyAnimations,
      springs: this.springs,
      legendaryWeapons: this.legendaryWeapons,
      definition: id => this.definition(id),
      prepareRuntime: snapshot => this.prepareRuntime(snapshot),
      getGameTimeMs: () => this.gameTimeMs,
      setGameTimeMs: value => { this.gameTimeMs = value; },
      getPartyItemChance: () => this.partyItemChance,
      setPartyItemChance: value => { this.partyItemChance = value; },
    });
    hero?.subscribe(() => {
      this.transactions.recordPerformance(['hero', 'bag']);
      this.emit();
    });
    this.refresh();
  }

  enterMap(map: string, questItemSpawns?: readonly QuestItemSpawn[], boundary?: MapBoundary, mapSpawns?: readonly EnemySpawn[]): void {
    const entering = this.chests.mapId !== map;
    this.enemyStore.transitionMap(map, this.chests.mapId, this.chests.spawns, this.storyWorld.visit, mapSpawns);
    this.chests.enterMap(map);
    this.springs.enterMap(map);
    this.shops.enterMap(map);
    if (entering) groundLootFor(this).clearOtherMaps(map);
    if (entering) {
      for (const { condition, ...entity } of this.campaign.mapEntryPlacements ?? []) {
        if (entity.map === map && this.evaluateCondition(condition)) {
          this.storyWorld.apply({ kind: 'place', scope: 'visit', entity: { ...entity, visible: true } });
        }
      }
    }
    if (questItemSpawns) this.questItemGenerators.enter(map, this.storyWorld.visit, questItemSpawns, groundLootFor(this));
    if (boundary) reviseOutOfBoundsLocation(this.storyWorld, map, boundary);
  }

  setInvincible(actorId: string, enabled: boolean): void { if (enabled) this.invincible.add(actorId); else this.invincible.delete(actorId); }
  isInvincible(actorId: string): boolean { return this.invincible.has(actorId); }
  setInfiniteMana(actorId: string, enabled: boolean): void { if (enabled) this.infiniteMana.add(actorId); else this.infiniteMana.delete(actorId); }
  isInfiniteMana(actorId: string): boolean { return this.infiniteMana.has(actorId); }
  setOneHitKill(actorId: string, enabled: boolean): void { if (enabled) this.oneHitKill.add(actorId); else this.oneHitKill.delete(actorId); }
  isOneHitKill(actorId: string): boolean { return this.oneHitKill.has(actorId); }

  setLevelUpSkillPoints(points: number | undefined): void { this.levelUpSkillPointsOverride = points; }
  private levelUpBonusSkillPoints(): number {
    const base = this.stats?.skillPointsPerLevel ?? 1;
    return this.levelUpSkillPointsOverride === undefined ? 0 : Math.max(0, this.levelUpSkillPointsOverride - base);
  }

  /** 演出开始：打开懒日志，不抓任何状态。 */
  beginPerformanceLog(): void { this.transactions.beginPerformanceLog(); }
  /** 演出正常提交：丢掉旧值。 */
  commitPerformanceLog(): void { this.transactions.commitPerformanceLog(); }
  /** 取消演出：只恢复演出期间第一次碰到的子系统。 */
  rollbackPerformanceLog(): void { this.transactions.rollbackPerformanceLog(); }

  gainMoney(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(this.coins + amount)) throw new Error('金币数量无效');
    this.transactions.recordPerformance(['coins']);
    this.coins += amount;
    if (this.questBook.conditionUsersFor('money').size) this.questCoordinator.invalidateQuestProjection();
    this.emit();
  }
  spendMoney(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > this.coins) throw new Error('金币不足');
    this.transactions.recordPerformance(['coins']);
    this.coins -= amount;
    if (this.questBook.conditionUsersFor('money').size) this.questCoordinator.invalidateQuestProjection();
    this.emit();
  }

  setHealth(value: number): void {
    this.transactions.recordPerformance(['hero', 'party', 'playerState']);
    if (this.hero) { this.hero.setHealth(value); return; }
    if (!this.playerState) return;
    this.playerState = Object.freeze({ ...this.playerState, health: boundedHealth(value, this.playerState.maxHealth) });
    this.emit();
  }

  itemCount(id: string): number { return this.bag.count(id); }

  questDropRequirements(pending: ReadonlyMap<string, number> = groundLootFor(this).pendingItemCounts()): readonly (readonly QuestDropRequirement[])[] {
    this.refresh();
    return this.questCoordinator.questDropRequirements(this.questBook, id => this.itemCount(id), pending, condition => this.evaluateCondition(condition));
  }
  questItemRemaining(quest: string, item: string): number {
    this.refresh();
    const pending = groundLootFor(this).pendingItemCounts().get(item) ?? 0;
    return this.questCoordinator.questItemRemaining(this.questBook, quest, item, id => this.itemCount(id), pending);
  }
  questItemPickupRemaining(item: string): number | undefined {
    this.refresh();
    return this.questCoordinator.questItemPickupRemaining(this.questBook, item, this.itemCount(item), condition => this.evaluateCondition(condition));
  }

  /** 每个选择标识被选中过多少次；导演用次数变化派发选择剧情，值相同也算一次。 */
  choiceWriteCounts(): ReadonlyMap<string, number> { return this.choiceWrites; }

  private questContext() {
    return {
      ...this.conditionContext(),
      classId: this.hero?.classId ?? this.character?.classId,
      itemCount: (id: string) => this.itemCount(id),
      equippedItemCount: (item: string) =>
        Object.values(this.bag.equipmentItems(this.bag.equipmentFor(this.party?.controlledId ?? 'player'))).filter(id => id === item).length,
    };
  }

  conditionContext(): StoryConditionContext {
    return this.storyConditionContext ??= {
      questStatus: id => this.status(id),
      questCompletedCycles: id => this.questBook?.completedCycles(id) ?? 0,
      eventStatus: id => {
        const runs = this.runtimeSnapshot.runs;
        for (let index = runs.length - 1; index >= 0; index--) {
          const run = runs[index]!;
          if (run.eventId !== id) continue;
          if (run.status === 'running') return 'running';
          if (run.status === 'waiting') return 'waiting';
        }
        return this.completedEventSet().has(id) ? 'completed' : 'idle';
      },
      encounterStatus: id => this.encounterStatus(id),
      choice: id => this.storyWorld.choice(id),
      flag: id => this.storyWorld.hasFlag(id),
      world: key => this.worldValue(this.storyWorld, key),
      money: () => this.money,
      itemCount: id => this.itemCount(id),
    };
  }

  private completedEventSet(): ReadonlySet<string> {
    const events = this.runtimeSnapshot.completedEvents;
    const cached = this.completedEventsProjection;
    if (cached?.events === events) return cached.set;
    const set = new Set(events);
    this.completedEventsProjection = { events, set };
    return set;
  }

  private encounterStatus(id: string): StoryEncounter['status'] | undefined {
    const rev = this.storyWorld.encounterRevision;
    if (this.encounterStatusProjection?.revision !== rev) this.encounterStatusProjection = { revision: rev, statuses: indexEncounterStatuses(this.storyWorld.encounterStatuses()) };
    return this.encounterStatusProjection.statuses.get(id);
  }

  private worldValue(world: StoryWorldState, key: string): StoryWorldValue | undefined {
    return key === 'map' ? world.currentLocation?.map ?? this.worldContext()[key] : this.worldContext()[key];
  }

  setStoryWorldContext(context: () => Record<string, StoryWorldValue>): void {
    this.worldContext = context;
    this.questCoordinator.invalidateQuestProjection();
    this.refresh();
  }

  private createRuntimeValidator(): StoryRuntime {
    return new StoryRuntime(this.campaign, {
      prepare: async () => {},
      capture: () => undefined,
      present: async () => ({}),
      finish: async () => {},
      apply: () => {},
      commit: () => {},
      rollback: () => {},
      evaluate: condition => this.evaluateCondition(condition),
    });
  }
  private prepareRuntime(snapshot: StoryRuntimeSnapshot): StoryRuntimeSnapshot {
    const runtime = this.runtimeValidator ??= this.createRuntimeValidator();
    return runtime.prepareRestore(snapshot);
  }
  evaluateCondition(condition: StoryCondition): boolean { return evaluateStoryCondition(condition, this.conditionContext()); }
  /** 预演在独立会话中执行，安装之前不会通知正式导演。 */
  createStorySandbox(): Session {
    const hero = this.hero && this.stats ? new BattleCharacter(this.hero.classId, this.stats, this.bag.catalog) : undefined;
    return new Session(this.campaign, this.playerState, this.character, this.bag.catalog, hero, this.battle, this.stats, this.companions);
  }

  captureState(): SessionState { return this.snapshotter.capture(this.questBook.captureState()); }
  /** 存档用：舞台演员外观不是持久数据，写档前剥离。 */
  capturePersistentState(): SessionState {
    const state = this.snapshotter.capture(undefined, true);
    state.runtime = toPlaybackCheckpoint(state.runtime);
    return state;
  }

  /** 拾取一次性解锁道具：记录后把解锁保底清零。 */
  claimReservedDrop(item: string): void { this.claimedReservedDrops.add(item); this.reservedDropMisses = 0; }
  /** 读取时补齐已经拥有的解锁道具领取记录，不改动物品，也不清掉当前保底。 */
  seedReservedClaims(items: Iterable<string>): void { for (const item of items) this.claimedReservedDrops.add(item); }
  private noteReservedGrant(item: string): void {
    const definition = this.bag.catalog.items[item];
    if (definition?.use?.kind === 'recipe' || definition?.use?.kind === 'box' || definition?.use?.kind === 'unseal') {
      this.seedReservedClaims([item]);
    }
  }

  restoreState(state: SessionState): void {
    this.transactions.resetPerformanceLog();
    const applyRestore = this.snapshotter.prepareRestore(state);
    const rollback = this.snapshotter.captureRollback();
    const pending = this.pendingNotification;
    this.batchNotifications(() => {
      try {
        applyRestore();
        this.refresh();
        this.restoreRevision++;
        this.emit();
      } catch (error) {
        rollback();
        this.pendingNotification = pending;
        throw error;
      }
    });
  }

  advanceGameTime(deltaMs: number): void { if (deltaMs > 0) { this.gameTimeMs += deltaMs; this.recovery.advance(deltaMs); } }
  /** 没有脉冲的帧只推进恢复时钟，保证“距下一脉冲”的读数与逐帧结算一致。 */
  advanceRecoveryClock(): void { this.resourceRecovery.advanceToFrame(this.combatTick, []); }
  advanceCombatFrames(deltaMs: number, step: (frame: number) => unknown): void {
    this.combatClock.advance(deltaMs, frame => {
      this.questItemGenerators.advance(frame, definition => this.questItemRemaining(definition.quest, definition.item) > 0, groundLootFor(this));
      return step(frame);
    });
  }
  recoverCombatResources(actors: readonly ResourceRecoveryActor[]): ResourceRecoveryPulse[] {
    return this.resourceRecovery.advanceToFrame(this.combatTick, actors);
  }
  reviveCombatActor(id: string): void { this.cooldowns.resetActor(id); this.resourceRecovery.resetDeadline(this.combatTick); }

  enemyVitals(id: string): Readonly<EnemyState> { return this.enemyStore.vitals(id); }
  /** 召唤物离场时丢弃它的战斗状态；召唤实例的 key 不会被地图生成点复用。 */
  forgetEnemyVitals(id: string): void { this.enemyStore.forget(id); }
  forgetEnemyVitalsByPrefix(prefix: string): number { return this.enemyStore.forgetByPrefix(prefix); }
  removeStoryEnemy(id: string): void {
    this.storyWorld.apply({ kind: 'remove', id });
    this.enemyStore.markStoryRemoved(id);
    this.emit();
  }
  clearEnemyDefeat(id: string, offscreen = false): boolean { return this.enemyStore.clearDefeat(id, this.gameTimeMs, offscreen); }
  setEnemyVitals(id: string, health: number, mana: number): void { this.enemyStore.setVitals(id, health, mana); }
  canRespawnEnemy(spawn: EnemySpawn | CampaignEnemyPlacement, offscreen = false): boolean {
    return this.enemyStore.canRespawn(spawn, this.gameTimeMs, offscreen);
  }

  /** 类型 3 任务把低血量的怪物变成同格可交互角色，交互之后才记目标次数。 */
  weakenQuestTarget(enemyId: string, source: { id: string; map: string; x: number; y: number }, before: number, after: number, maximum: number): boolean {
    const match = this.questCoordinator.findWeakenTarget(this.questBook, enemyId, before, after, maximum);
    const state = this.enemyStore.raw(source.id);
    if (!match || state?.capture || state?.deadUntil !== undefined) return false;
    this.batchNotifications(() => {
      this.applyStoryCommands([buildWeakenQuestTargetCommand(source, match)]);
      this.enemyStore.markCaptured(source.id, source.map, this.storyWorld.visit);
      this.emit();
    });
    return true;
  }

  isEnemyAvailable(map: string, enemyId: string): boolean {
    return this.worldRules.isEnemyAvailable(this.storyWorld, map, enemyId, condition => this.evaluateCondition(condition));
  }
  isEnemyPlacementActive(spawn: Pick<CampaignEnemyPlacement, 'activeQuest' | 'condition'>): boolean {
    return (!spawn.activeQuest || this.status(spawn.activeQuest) === 'active')
      && (!spawn.condition || this.evaluateCondition(spawn.condition));
  }
  isActorVisible(map: string, entity: ActorVisibilityTarget): boolean {
    return this.worldRules.isActorVisible(
      this.storyWorld,
      map,
      entity,
      condition => this.evaluateCondition(condition),
      this.party ? memberId => Boolean(this.party?.get(memberId)) : undefined,
    );
  }
  isOneTimeChest(map: string, entityId: string): boolean {
    return this.worldRules.isOneTimeChest(this.storyWorld, map, entityId);
  }

  enemyDefeated(spawn: EnemySpawn | CampaignEnemyPlacement, respawnMs = DEFAULT_ENEMY_RESPAWN_MS): boolean {
    if (this.enemyStore.raw(spawn.id)?.deadUntil !== undefined) return false;
    if (('activeQuest' in spawn || 'condition' in spawn) && !this.isEnemyPlacementActive(spawn)) return false;
    const rewardItem = 'rewardItem' in spawn ? spawn.rewardItem : undefined;
    this.batchNotifications(() => {
      const commands: StoryCommand[] = [{ type: 'quest', command: { type: 'fact', fact: this.nextQuestFact('defeat', spawn.enemyId, 'combat') } }];
      if (rewardItem) commands.push({ type: 'item-give', item: rewardItem, quantity: 1 });
      this.applyStoryCommands(commands);
      this.enemyStore.markDefeated(spawn, this.gameTimeMs, respawnMs);
      this.emit();
    });
    if (this.deferredDefeats) this.deferredDefeats.push(spawn.enemyId);
    else for (const listener of this.defeatListeners) listener(spawn.enemyId);
    return Boolean(rewardItem);
  }

  settleEnemyDefeat(input: EnemyDefeatInput): EnemyDefeatResult | undefined {
    return settleSessionEnemyDefeat({
      enemies: this.enemyStore,
      chests: this.chests,
      bag: this.bag,
      groundLoot: groundLootFor(this),
      hero: this.hero,
      party: this.party,
      lootPity: this.lootPity,
      partyItemChance: this.partyItemChance,
      getReservedDropMisses: () => this.reservedDropMisses,
      setReservedDropMisses: value => { this.reservedDropMisses = value; },
      claimedReservedDrops: this.claimedReservedDrops,
      questDropRequirements: () => this.questDropRequirements(),
      enemyDefeated: spawn => this.enemyDefeated(spawn),
      placeGroundRewards: (map, x, y, rewards) => this.placeGroundRewards(map, x, y, rewards),
      atomic: (operation, touched) => this.atomic(operation, touched),
      runDeferredDefeatBatch: (defeats, operation) => {
        const pending = this.pendingNotification;
        const previousDefeats = this.deferredDefeats;
        this.deferredDefeats = defeats;
        this.notificationBatchDepth++;
        try { return operation(); } finally {
          this.notificationBatchDepth--;
          this.pendingNotification = pending;
          this.deferredDefeats = previousDefeats;
        }
      },
      emit: () => this.emit(),
      refresh: () => this.refresh(),
      notifySessionListeners: report => { for (const listener of this.listeners) report(() => listener(this)); },
      notifyDefeatListeners: (enemyId, report) => { for (const listener of this.defeatListeners) report(() => listener(enemyId)); },
    }, input);
  }

  placeGroundRewards(map: string, x: number, y: number, rewards: readonly DropReward[]): void {
    const transactions = this.transactions;
    placeSessionGroundRewards({
      bag: this.bag,
      groundLoot: groundLootFor(this),
      atomic: (operation, touched) => this.atomic(operation, touched),
      get currentAtomicFrame() { return transactions.currentAtomicFrame; },
    }, map, x, y, rewards);
  }

  openChest(input: {
    map: Pick<WorldMap, 'id' | 'lootLevel' | 'chestLevel'>;
    entity: string;
    kind: ChestKind;
    position: { x: number; y: number };
    catalog: DropCatalog;
    stats: CharacterStatsCatalog;
    landing: () => { x: number; y: number };
  }): boolean {
    return openSessionChest({
      chests: this.chests,
      lootPity: this.lootPity,
      hero: this.hero,
      party: this.party,
      storyWorld: this.storyWorld,
      isOneTimeChest: (mapId, entityId) => this.isOneTimeChest(mapId, entityId),
      atomic: (operation, touched) => this.atomic(operation, touched),
      placeGroundRewards: (map, x, y, rewards) => this.placeGroundRewards(map, x, y, rewards),
    }, input);
  }

  subscribeDefeats(listener: (enemy: string) => void): () => void {
    this.defeatListeners.add(listener);
    return () => { this.defeatListeners.delete(listener); };
  }
  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  batchNotifications<T>(operation: () => T): T {
    this.notificationBatchDepth++;
    try { return operation(); } finally {
      this.notificationBatchDepth--;
      if (!this.notificationBatchDepth && this.pendingNotification) {
        this.pendingNotification = false;
        this.emit();
      }
    }
  }

  atomic<T>(operation: () => T, touched: readonly AtomicSubsystem[]): T {
    return this.transactions.runAtomic(operation, touched);
  }

  emit(): void {
    if (this.notificationBatchDepth) { this.pendingNotification = true; return; }
    this.refresh();
    for (const listener of this.listeners) listener(this);
  }

  refresh(): void {
    this.questCoordinator.refresh(
      this.questBook,
      this.bag.revision,
      this.party?.controlledId ?? 'player',
      () => this.questContext(),
      {
        onMutateQuestBook: () => this.transactions.recordPerformance(['questBook']),
      },
    );
  }

  definition(id: string): CampaignQuest | undefined { return this.questCoordinator.definition(id); }
  status(id: string): QuestStatus { return this.questCoordinator.status(this.questBook, id); }
  rewardReceiptFor(id: string): QuestRewardReceipt | undefined { return this.questCoordinator.rewardReceiptFor(id); }
  retainQuestSettlements(delivered: ReadonlySet<string>): void { this.questCoordinator.retainSettlements(delivered); }

  accept(id: string): boolean {
    this.refresh();
    if (this.status(id) !== 'available') return false;
    this.applyStoryCommands([{ type: 'quest', command: { type: 'accept', quest: id, cycle: this.questBook.state(id)!.cycle } }]);
    return true;
  }

  private validQuestTargetInstance(instance: string): boolean {
    const entity = this.storyWorld.entity(instance);
    if (entity?.captureSourceId === undefined) return true;
    const source = this.enemyStore.raw(entity.captureSourceId)?.capture;
    return Boolean(source && source.visit === this.storyWorld.visit && this.storyWorld.visible(instance));
  }

  canInteract(target: string, instance: string, characterId?: string): boolean {
    this.refresh();
    return this.validQuestTargetInstance(instance) && this.questCoordinator.canInteract(this.questBook, target, characterId);
  }

  interact(target: string, instance: string, characterId?: string): boolean {
    this.refresh();
    if (!this.validQuestTargetInstance(instance)) return false;
    const entries = this.questCoordinator.waitingGoalEntries(this.questBook, target, characterId);
    if (!entries.length) return false;
    const progressKey = (quest: CampaignQuest, goal: { id: string }) => quest.id + '\0' + goal.id;
    const before = new Map(entries.map(entry => [progressKey(entry.quest, entry.goal), this.questBook.state(entry.quest.id)?.goals[entry.goal.id] ?? 0]));
    const kinds = [...new Set(entries.map(entry => entry.kind))];
    const remove = this.storyWorld.entity(instance)?.captureSourceId !== undefined && this.questCoordinator.shouldRemoveCapturedAfterInteract(this.questBook, target);
    const commands: StoryCommand[] = kinds.map(kind => ({
      type: 'quest' as const,
      command: { type: 'fact' as const, fact: { ...this.nextQuestFact(kind, target, kind === 'interact' ? 'interaction' : 'talk'), ...(characterId ? { characterId } : {}) } },
    }));
    if (remove) commands.push({ type: 'world', command: { kind: 'remove', id: instance } });
    this.batchNotifications(() => { this.applyStoryCommands(commands); });
    return entries.some(entry =>
      (this.questBook.state(entry.quest.id)?.goals[entry.goal.id] ?? 0) > (before.get(progressKey(entry.quest, entry.goal)) ?? 0));
  }
  nextQuestFact(kind: QuestFact['kind'], target: string, source: string = kind): QuestFact {
    return this.questCoordinator.nextQuestFact(this.questBook, kind, target, source);
  }
  recordQuestFact(kind: QuestFact['kind'], target: string, source: string = kind): void {
    this.applyStoryCommands([{ type: 'quest', command: { type: 'fact', fact: this.nextQuestFact(kind, target, source) } }]);
  }
  recordStoryDefeat(enemyId: string): void {
    if (this.questCoordinator.shouldRecordStoryDefeat(this.questBook, enemyId)) this.recordQuestFact('defeat', enemyId, 'story-removal');
  }
  complete(id: string): boolean {
    if (this.definition(id)?.interactionEvent) return false;
    this.refresh();
    if (this.status(id) !== 'ready') return false;
    this.applyStoryCommands([{ type: 'quest', command: { type: 'complete', quest: id, cycle: this.questBook.state(id)!.cycle } }]);
    return true;
  }
  mark(flag: string): void { this.applyStoryCommands([{ type: 'flag', flag }]); }
  visible(entity: VisibilityRules & { condition?: StoryCondition }): boolean {
    if (!this.storyWorld.visible(entity.id)) return false;
    return entity.condition === undefined || evaluateStoryCondition(entity.condition, this.conditionContext());
  }
  forActor(actor: string, characterId?: string): CampaignQuest[] { this.refresh(); return this.questCoordinator.forActor(this.questBook, actor, characterId); }
  npcQuestSlot(actor: string, characterId?: string, entityId?: string, mapId = this.storyWorld.currentLocation?.map): CampaignQuest | undefined {
    this.refresh();
    const quest = this.questCoordinator.npcQuestSlot(this.questBook, actor, characterId, mapId, this.isStoryPlaced(entityId, mapId));
    return quest && !this.questScriptWaiting(quest) ? quest : undefined;
  }
  marker(actor: string, characterId?: string, entityId?: string, mapId = this.storyWorld.currentLocation?.map): ActorMarker | null {
    this.refresh();
    const storyPlaced = this.isStoryPlaced(entityId, mapId);
    const quest = this.questCoordinator.npcQuestSlot(this.questBook, actor, characterId, mapId, storyPlaced);
    if (quest && this.questScriptWaiting(quest)) return null;
    return this.questCoordinator.marker(this.questBook, actor, characterId, mapId, storyPlaced);
  }
  /** 交付演出已经进入等待遭遇战时，NPC 暂时退出交互与标记，避免在战斗中间重开剧情。 */
  private questScriptWaiting(quest: CampaignQuest): boolean {
    const script = quest.completeScript
      ?? (quest.interactionEvent ? this.campaign.events.find(event => event.id === quest.interactionEvent)?.script : undefined);
    return script !== undefined && this.runtimeSnapshot.runs.some(run =>
      run.status === 'waiting' && (run.script ?? run.cursor.script) === script);
  }
  /** 头顶任务图标不等于可对话：纯进行中（active）只显示图标，不进入交互候选。 */
  markerActor(actor: string, characterId?: string, entityId?: string, mapId = this.storyWorld.currentLocation?.map): boolean {
    const marker = this.marker(actor, characterId, entityId, mapId);
    return marker === 'ready' || marker === 'available' || marker === 'talk';
  }
  /** 剧情放置的实例（含移动 NPC 与捕获目标）不受 places.ready 地图门禁。 */
  private isStoryPlaced(entityId: string | undefined, mapId = this.storyWorld.currentLocation?.map): boolean {
    if (entityId === undefined) return false;
    return this.storyWorld.isPlaced(entityId, mapId)
      || this.worldRules.isRegisteredPlacementActive(entityId, mapId, condition => this.evaluateCondition(condition));
  }
  /** 首次触发优先于可重复回放；运行中的事件不重复命中。 */
  nearEvent(
    entity: Pick<EntityPlacement, 'id' | 'actor' | 'characterId'>,
    mapId = this.storyWorld.currentLocation?.map,
  ): StoryEvent | undefined {
    return resolveNearStoryEvent(
      this.campaign,
      this.runtimeSnapshot,
      () => this.completedEventSet(),
      entity,
      mapId,
      () => this.refresh(),
      condition => this.evaluateCondition(condition),
    );
  }
  hasNearEvent(
    entity: Pick<EntityPlacement, 'id' | 'actor' | 'characterId'>,
    mapId = this.storyWorld.currentLocation?.map,
  ): boolean {
    return this.nearEvent(entity, mapId) !== undefined;
  }
  isEncounterSpawnDefeated(encounterId: string, spawnId: string): boolean {
    const state = this.enemyStore.raw(encounterSpawnId(encounterId, spawnId));
    return state?.deadUntil !== undefined && !state.capture;
  }
  /** 仅用于正式读档（restoreSaveGame）：幂等结清已被后续剧情收尾的残留 waiting 遭遇。 */
  repairSupersededWaitingEncounters(): void {
    const repair = buildSupersededEncounterRepair(
      this.campaign,
      this.storyWorld,
      this.runtimeSnapshot,
      (encounterId, spawnId) => this.isEncounterSpawnDefeated(encounterId, spawnId),
    );
    if (!repair) return;
    this.applyStoryCommands(repair.commands, repair.nextRuntime);
    emitDomainDiagnostic('save-repaired-waiting-encounters', { runs: repair.runs, events: repair.events }, false);
  }
  currentQuest(): CampaignQuest | undefined { return this.questCoordinator.currentQuest(this.questBook); }
  trackQuest(id: string): boolean {
    if (!this.questCoordinator.trackQuest(this.questBook, id)) return false;
    this.emit();
    return true;
  }

  adoptRuntime(snapshot: StoryRuntimeSnapshot): void {
    const prev = this.runtimeSnapshot;
    const runtime = this.runtimeValidator ??= this.createRuntimeValidator();
    this.runtimeSnapshot = runtime.adoptTrusted(snapshot);
    if (this.runtimeSnapshot !== prev) this.runtimeRevisionValue++;
  }

  private grantStoryExperience(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('剧情经验数量无效');
    this.transactions.recordPerformance(['hero', 'skills', 'party']);
    this.hero?.addExperience(amount);
  }

  private applyQuestCommand(command: QuestCommand): void {
    const plan = this.questBook.plan(command, { stateIsCurrent: true });
    for (const item of plan.itemRemovals) if (!this.bag.remove(item.item, item.quantity)) throw new Error('剧情物品不足');
    for (const item of plan.itemGrants) { this.bag.add(item.item, item.quantity); this.noteReservedGrant(item.item); }
    for (const receipt of plan.rewards) {
      this.questCoordinator.recordReceipt(receipt, { addExperience: amount => this.grantStoryExperience(amount), gainMoney: amount => this.gainMoney(amount) });
    }
    this.questBook.commit(plan);
    if (this.questBook.conditionUsersFor('money').size && plan.rewards.some(receipt => receipt.reward.money > 0)) {
      this.questBook.refreshChanges({ keys: ['money'] });
    }
    this.questCoordinator.recordProjection(this.questBook, this.bag.revision, this.party?.controlledId ?? 'player', () => this.questContext());
  }

  applyStoryCommands(
    commands: readonly StoryCommand[],
    checkpoint?: StoryRuntimeSnapshot,
    options: { deferFinalize?: boolean } = {},
  ): StoryCommitReceipt {
    return applySessionStoryCommands({
      ...this.corePort,
      campaign: this.campaign,
      fallbackClassId: this.character?.classId,
      cooldowns: this.cooldowns,
      frenzyAnimations: this.frenzyAnimations,
      leaveBaselineState: () => this.transactions.leaveCompanionBaselineState(),
      gainMoney: amount => this.gainMoney(amount),
      spendMoney: amount => this.spendMoney(amount),
      gainExperience: amount => this.grantStoryExperience(amount),
      noteReservedGrant: item => this.noteReservedGrant(item),
      adoptRuntime: snapshot => this.adoptRuntime(snapshot),
      getPendingNotification: () => this.pendingNotification,
      setPendingNotification: value => { this.pendingNotification = value; },
      batchNotifications: operation => this.batchNotifications(operation),
      emit: () => this.emit(),
      refresh: () => this.refresh(),
      questContext: () => this.questContext(),
      applyQuestCommand: questCommand => this.applyQuestCommand(questCommand),
      recordPerformance: touched => this.transactions.recordPerformance(touched),
      captureBaseline: touched => this.transactions.captureBaseline(touched),
      restoreBaseline: (touched, baseline) => this.transactions.restoreBaseline(touched, baseline),
      runDeferredStoryScope: (deferFinalize, operation) => this.transactions.runDeferredStoryScope(deferFinalize, operation),
    }, commands, checkpoint, options);
  }

  movePlayer(destination: TravelDestination): boolean {
    const current = this.storyWorld.currentLocation;
    if (current && destination.map !== current.map) throw new Error('换图要走剧情转场命令');
    if (current && current.x === destination.x && current.y === destination.y && current.facing === destination.facing) return false;
    this.storyWorld.apply({ kind: 'travel', destination });
    this.emit();
    return true;
  }
}
