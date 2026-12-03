import type { BagState } from './bag.ts';
import { LOGIC_FRAME_MS, type BattleCatalog } from './battle.ts';
import type { Campaign, CampaignQuest } from './campaign.ts';
import type { BattleCharacterState, CharacterStatsCatalog } from './character-stats.ts';
import type { ChestVisitsState } from './chests.ts';
import type { CombatClock, CombatClockState } from './combat-clock.ts';
import type { CombatCooldownState, CombatCooldownStore } from './combat-cooldowns.ts';
import type { CombatResourceRecovery, CombatResourceRecoveryState } from './combat-resources.ts';
import type { ReservedDropState } from './drops.ts';
import type { FrenzyAnimationMemory } from './frenzy-animation.ts';
import { GroundLootStore, type GroundLootState } from './ground-loot.ts';
import type { LegendaryWeapons, LegendaryWeaponsState } from './legendary-weapon.ts';
import type { LootPityState } from './loot-pity.ts';
import type { CompanionCatalog, PartyRoster } from './party.ts';
import type { QuestBookState, QuestSettlement } from './quest-book.ts';
import { QuestItemGenerators, type QuestItemGenerationState } from './quest-item-spawns.ts';
import type { RecoveryItems, RecoveryItemsState } from './recovery-items.ts';
import type { EnemyState } from './session-enemies.ts';
import {
  validateSessionInventoryState,
  validateSessionRestoreScalars,
  validateSessionSkillState,
  validateSessionStoryLinks,
} from './session-state-validation.ts';
import type { SessionCorePort } from './session-transactions.ts';
import type { ShopVisitsState } from './shop.ts';
import type { SkillConfigurationState } from './skill-configuration.ts';
import type { SpringVisits, SpringVisitsState } from './springs.ts';
import type { StoryPlayerState } from './story-interface.ts';
import type { StoryRuntimeSnapshot } from './story-runtime.ts';
import type { StoryWorldSnapshot } from './story-world.ts';

type SnapshotSlot = 'questBook' | 'storyWorld' | 'bag' | 'enemies' | 'receipts' | 'chests' | 'groundLoot';

/** 会话恢复闭包：调用方只能应用已校验或已捕获的状态。 */
export type SessionRestore = () => void;

/** 会话拥有的游戏状态；渲染对象与订阅由运行现场持有。 */
export interface SessionState {
  classId?: string;
  questBook: QuestBookState;
  storyWorld: StoryWorldSnapshot;
  runtime: StoryRuntimeSnapshot;
  receipts: QuestSettlement[];
  factSequences: [string, number][];
  trackedQuest?: string;
  player?: StoryPlayerState;
  money: number;
  gameTimeMs: number;
  enemies: [string, EnemyState][];
  bag: BagState;
  hero?: BattleCharacterState;
  skills: SkillConfigurationState;
  party?: ReturnType<PartyRoster['captureState']>;
  recovery: RecoveryItemsState;
  resourceRecovery: CombatResourceRecoveryState;
  combatClock?: CombatClockState;
  cooldowns?: CombatCooldownState;
  frenzyAnimations?: [string, number][];
  chests: ChestVisitsState;
  springs: SpringVisitsState;
  legendaryWeapons?: LegendaryWeaponsState;
  shops: ShopVisitsState;
  groundLoot: GroundLootState;
  questItemGeneration: QuestItemGenerationState;
  /** 温和保底的连续未命中计数与 Boss 首杀记录。 */
  lootPity?: LootPityState;
  /** 付费道具独立掉落的解锁保底与一次性领取记录。 */
  reservedDrops?: ReservedDropState;
  /** 队伍物品掉率乘数（千分比）；当前内容没有已验证来源，默认 0。 */
  partyItemChance?: number;
}

/** 会话全量快照捕获、恢复校验与版本化缓存所需的最小访问端口。 */
export interface SessionSnapshotHost extends SessionCorePort {
  readonly campaign: Campaign;
  readonly battle?: BattleCatalog;
  readonly stats?: CharacterStatsCatalog;
  readonly companions?: CompanionCatalog;
  readonly characterClassId?: string;
  readonly recovery: RecoveryItems;
  readonly resourceRecovery: CombatResourceRecovery;
  readonly combatClock: CombatClock;
  readonly cooldowns: CombatCooldownStore;
  readonly frenzyAnimations: FrenzyAnimationMemory;
  readonly springs: SpringVisits;
  readonly legendaryWeapons: LegendaryWeapons;
  readonly questItemGenerators: QuestItemGenerators;
  definition(id: string): CampaignQuest | undefined;
  prepareRuntime(snapshot: StoryRuntimeSnapshot): StoryRuntimeSnapshot;
  getGameTimeMs(): number;
  setGameTimeMs(value: number): void;
  getPartyItemChance(): number;
  setPartyItemChance(value: number): void;
}

/**
 * 会话快照协调器：
 * 拥有版本化快照复用缓存，承接 `SessionState` 全量序列化、读档前隔离校验与状态恢复。
 */
export class SessionStateSnapshotter {
  private readonly host: SessionSnapshotHost;
  private snapshotCache: Partial<Record<SnapshotSlot, { version: number; value: unknown }>> = {};

  constructor(host: SessionSnapshotHost) {
    this.host = host;
  }

  invalidate(): void {
    this.snapshotCache = {};
  }

  capture(questBook: QuestBookState | undefined, reuse = false): SessionState {
    const h = this.host;
    const captureEnemies = (): SessionState['enemies'] => h.enemyStore.captureEntries();
    const captureReceipts = (): SessionState['receipts'] => h.questCoordinator.captureReceipts();
    const questBookState = reuse
      ? this.cached('questBook', h.questBook.stateVersion, () => h.questBook.captureState())
      : (questBook ?? h.questBook.captureState());
    const storyWorld = reuse
      ? this.cached('storyWorld', h.storyWorld.revision, () => h.storyWorld.captureState())
      : h.storyWorld.captureState();
    const bag = reuse ? this.cached('bag', h.bag.revision, () => h.bag.captureState()) : h.bag.captureState();
    const enemies = reuse ? this.cached('enemies', h.enemyStore.revision, captureEnemies) : captureEnemies();
    const receipts = reuse
      ? this.cached('receipts', h.questCoordinator.receiptRevision, captureReceipts)
      : captureReceipts();
    const chests = reuse ? this.cached('chests', h.chests.revision, () => h.chests.captureState()) : h.chests.captureState();
    const ground = h.groundLoot();
    const groundLoot = reuse
      ? this.cached('groundLoot', ground.revision, () => ground.captureState())
      : ground.captureState();
    return {
      classId: h.hero?.classId ?? h.characterClassId,
      questBook: questBookState,
      storyWorld,
      runtime: h.getRuntimeSnapshot(),
      receipts,
      factSequences: questBookState.factSequences.map(([source, value]) => [source, value]),
      trackedQuest: h.questCoordinator.trackedQuestId,
      player: h.getPlayerState(),
      money: h.getCoins(),
      gameTimeMs: h.getGameTimeMs(),
      enemies,
      bag,
      hero: h.hero?.captureState(),
      skills: h.skills.captureState(),
      party: h.party?.captureState(),
      recovery: h.recovery.captureState(),
      resourceRecovery: h.resourceRecovery.captureState(),
      combatClock: h.combatClock.captureState(),
      cooldowns: h.cooldowns.captureState(),
      frenzyAnimations: h.frenzyAnimations.captureState(),
      chests,
      springs: h.springs.captureState(),
      legendaryWeapons: h.legendaryWeapons.captureState(),
      shops: h.shops.captureState(),
      questItemGeneration: h.questItemGenerators.captureState(),
      groundLoot,
      lootPity: h.lootPity.captureState(),
      reservedDrops: { unlockMisses: h.getReservedDropMisses(), claimed: [...h.claimedReservedDrops].sort() },
      partyItemChance: h.getPartyItemChance(),
    };
  }

  /** 校验读档状态，返回只能应用这份状态的闭包。 */
  prepareRestore(state: SessionState): SessionRestore {
    const h = this.host;
    const restored = structuredClone(state);
    if (
      restored.classId !== (h.hero?.classId ?? h.characterClassId)
      || !!restored.hero !== !!h.hero
      || !!restored.party !== !!h.party
    ) {
      throw new Error('检查点与当前游戏角色不一致');
    }
    if (!Array.isArray(restored.factSequences)) throw new Error('检查点任务事实序号无效');
    restored.questBook = h.questBook.prepareRestore(restored.questBook, restored.factSequences).nextState;
    h.storyWorld.prepareRestore(restored.storyWorld);
    h.prepareRuntime(restored.runtime);
    validateSessionInventoryState(restored, h.bag.catalog, h.battle);
    validateSessionSkillState(restored, {
      catalog: h.bag.catalog,
      battle: h.battle,
      stats: h.stats,
      companions: h.companions,
      partyDefinitions: h.party?.catalog.definitions,
    });
    const ground = new GroundLootStore();
    ground.restoreState(restored.groundLoot);
    new QuestItemGenerators().restoreState(restored.questItemGeneration, ground);
    validateSessionStoryLinks(h.campaign, restored.storyWorld, restored.runtime);
    validateSessionRestoreScalars(restored, { definition: id => h.definition(id), catalog: h.bag.catalog });
    return () => this.applyValidated(restored);
  }

  /** 捕获当前会话状态并返回回滚闭包；读档中途失败时原样恢复。 */
  captureRollback(): SessionRestore {
    const state = this.capture(undefined);
    return () => this.applyValidated(state);
  }

  private applyValidated(restored: SessionState): void {
    const h = this.host;
    this.invalidate();
    h.questCoordinator.invalidateProjections();
    h.bag.restoreState(restored.bag);
    if (restored.hero) h.hero!.restoreState(restored.hero);
    h.skills.restoreState(restored.skills);
    if (restored.party) h.party!.restoreState(restored.party);
    h.questBook.restoreState(restored.questBook);
    h.storyWorld.restoreState(restored.storyWorld);
    h.choiceWrites.clear();
    h.bumpChoiceWriteRevision();
    h.restoreRuntimeSnapshot(restored.runtime);
    h.questCoordinator.restoreReceipts(restored.receipts);
    h.enemyStore.restoreEntries(restored.enemies);
    h.questCoordinator.setTrackedQuestId(restored.trackedQuest);
    h.setPlayerState(restored.player ? Object.freeze({ ...restored.player }) : undefined);
    h.setCoins(restored.money);
    h.setGameTimeMs(restored.gameTimeMs);
    h.recovery.restoreState(restored.recovery);
    h.chests.restoreState(restored.chests);
    h.springs.restoreState(restored.springs);
    h.legendaryWeapons.restoreState(restored.legendaryWeapons);
    h.shops.restoreState(restored.shops);
    const clock = restored.combatClock ?? {
      frame: Math.floor(restored.resourceRecovery.elapsedMs / LOGIC_FRAME_MS),
      remainderMs: restored.resourceRecovery.elapsedMs % LOGIC_FRAME_MS,
    };
    h.combatClock.restoreState(clock);
    h.cooldowns.restoreState(restored.cooldowns ?? { actors: [] });
    h.frenzyAnimations.restoreState(restored.frenzyAnimations ?? []);
    h.resourceRecovery.restoreState({ ...restored.resourceRecovery, elapsedMs: clock.frame * LOGIC_FRAME_MS });
    const ground = h.groundLoot();
    ground.restoreState(restored.groundLoot);
    h.questItemGenerators.restoreState(restored.questItemGeneration, ground);
    h.lootPity.restoreState(restored.lootPity ?? { version: 2, members: [], chests: [], bossDefeats: [] });
    this.restoreReservedDrops(restored.reservedDrops);
    h.setPartyItemChance(restored.partyItemChance ?? 0);
  }

  private restoreReservedDrops(state?: ReservedDropState): void {
    const h = this.host;
    const value = state ?? { unlockMisses: 0, claimed: [] };
    if (
      !Number.isSafeInteger(value.unlockMisses)
      || value.unlockMisses < 0
      || !Array.isArray(value.claimed)
      || value.claimed.some(item => typeof item !== 'string')
    ) {
      throw new Error('保留掉落状态无效');
    }
    h.setReservedDropMisses(value.unlockMisses);
    h.claimedReservedDrops.clear();
    for (const item of value.claimed) h.claimedReservedDrops.add(item);
  }

  private cached<T>(slot: SnapshotSlot, version: number, capture: () => T): T {
    const cached = this.snapshotCache[slot];
    if (cached?.version === version) return cached.value as T;
    const value = capture();
    this.snapshotCache[slot] = { version, value };
    return value;
  }
}
