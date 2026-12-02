import type { Bag } from './bag.ts';
import type { BattleCharacter } from './character-stats.ts';
import type { ChestVisits } from './chests.ts';
import type { GroundLootStore } from './ground-loot.ts';
import type { LootPity } from './loot-pity.ts';
import type { PartyRoster } from './party.ts';
import type { QuestBook } from './quest-book.ts';
import type { SessionEnemyStore } from './session-enemies.ts';
import type { SessionQuestCoordinator } from './session-quests.ts';
import type {
  AtomicFrame,
  AtomicSubsystem,
  StoryCommandBaseline,
  StorySubsystem,
} from './session-story-commands.ts';
import type { ShopVisits } from './shop.ts';
import type { StoryPlayerState } from './story-interface.ts';
import type { StoryRuntimeSnapshot } from './story-runtime.ts';
import type { StorySkillProgression } from './story-skills.ts';
import type { StoryWorldState } from './story-world.ts';

/** 会话共享子系统与标量访问端口：事务协调器与快照协调器共用同一实例，避免重复装配。 */
export interface SessionCorePort {
  readonly bag: Bag;
  readonly hero?: BattleCharacter;
  readonly skills: StorySkillProgression;
  readonly party?: PartyRoster;
  readonly questBook: QuestBook;
  readonly questCoordinator: SessionQuestCoordinator;
  readonly storyWorld: StoryWorldState;
  readonly enemyStore: SessionEnemyStore;
  readonly lootPity: LootPity;
  readonly shops: ShopVisits;
  readonly chests: ChestVisits;
  readonly choiceWrites: Map<string, number>;
  readonly claimedReservedDrops: Set<string>;
  groundLoot(): GroundLootStore;
  getCoins(): number;
  setCoins(value: number): void;
  getReservedDropMisses(): number;
  setReservedDropMisses(value: number): void;
  getPlayerState(): Readonly<StoryPlayerState> | undefined;
  setPlayerState(value: Readonly<StoryPlayerState> | undefined): void;
  getRuntimeSnapshot(): StoryRuntimeSnapshot;
  restoreRuntimeSnapshot(value: StoryRuntimeSnapshot): void;
  bumpChoiceWriteRevision(): void;
}

/** 会话事务协调器访问各子系统与标量字段的最小端口（零反向依赖 Session）。 */
export interface SessionTransactionHost extends SessionCorePort {
  getPendingNotification(): boolean;
  setPendingNotification(value: boolean): void;
  batchNotifications<T>(operation: () => T): T;
  emit(): void;
}

/**
 * Memento + Unit-of-Work 事务协调器：
 * 持有嵌套 `atomic` 帧与演出期按子系统懒回滚日志，负责按 touched 集合捕获与恢复基线。
 */
export class SessionTransactionCoordinator {
  private readonly host: SessionTransactionHost;
  private readonly atomicFrames: AtomicFrame[] = [];
  private performanceLogging = false;
  private storyCommandDepth = 0;
  private performanceTouched = new Set<StorySubsystem>();
  private performanceBaseline: StoryCommandBaseline = {};

  constructor(host: SessionTransactionHost) {
    this.host = host;
  }

  get currentAtomicFrame(): AtomicFrame | undefined {
    return this.atomicFrames[0];
  }

  leaveCompanionBaselineState(): {
    performanceLogging: boolean;
    storyCommandDepth: number;
    performanceBaseline: StoryCommandBaseline;
  } {
    return {
      performanceLogging: this.performanceLogging,
      storyCommandDepth: this.storyCommandDepth,
      performanceBaseline: this.performanceBaseline,
    };
  }

  /** 演出开始：打开懒日志，不预先深拷贝任何状态。 */
  beginPerformanceLog(): void {
    this.performanceLogging = true;
    this.performanceTouched.clear();
    this.performanceBaseline = {};
  }

  /** 演出正常提交：丢弃基线缓存。 */
  commitPerformanceLog(): void {
    this.performanceLogging = false;
    this.performanceTouched.clear();
    this.performanceBaseline = {};
  }

  /** 强制读档恢复前清空演出日志，不触发回滚。 */
  resetPerformanceLog(): void {
    this.performanceLogging = false;
    this.performanceTouched = new Set();
    this.performanceBaseline = {};
  }

  /** 取消演出：只恢复演出期间第一次碰到的子系统。 */
  rollbackPerformanceLog(): void {
    if (!this.performanceLogging) return;
    const touched = this.performanceTouched;
    const baseline = this.performanceBaseline;
    this.resetPerformanceLog();
    if (!touched.size) return;
    this.restoreBaseline(touched, baseline);
    this.host.emit();
  }

  recordPerformance(subsystems: Iterable<StorySubsystem>): void {
    if (!this.performanceLogging || this.storyCommandDepth > 0) return;
    const fresh = new Set<StorySubsystem>();
    for (const subsystem of subsystems) {
      if (!this.performanceTouched.has(subsystem)) {
        this.performanceTouched.add(subsystem);
        fresh.add(subsystem);
      }
    }
    if (fresh.size) Object.assign(this.performanceBaseline, this.captureBaseline(fresh));
  }

  touchCurrentAtomic(subsystems: Iterable<AtomicSubsystem>): void {
    const frame = this.atomicFrames[0];
    if (frame) this.touchAtomicFrame(frame, subsystems);
  }

  runDeferredStoryScope<T>(deferFinalize: boolean, operation: () => T): T {
    if (!deferFinalize) return operation();
    this.storyCommandDepth++;
    try {
      return operation();
    } finally {
      this.storyCommandDepth--;
    }
  }

  runAtomic<T>(operation: () => T, touched: readonly AtomicSubsystem[]): T {
    const outer = this.atomicFrames.length === 0;
    const frame: AtomicFrame = outer ? { touched: new Set(), baseline: {} } : this.atomicFrames[0]!;
    if (outer) this.atomicFrames.push(frame);
    const pending = this.host.getPendingNotification();
    try {
      this.touchAtomicFrame(frame, touched);
      return this.host.batchNotifications(() => {
        try {
          return operation();
        } catch (error) {
          if (outer) {
            this.restoreBaseline(frame.touched, frame.baseline);
            if (frame.groundMaps) {
              for (const restore of [...frame.groundMaps.values()].reverse()) restore();
            }
            this.host.setPendingNotification(pending);
          }
          throw error;
        }
      });
    } finally {
      if (outer) this.atomicFrames.pop();
    }
  }

  captureBaseline(touched: ReadonlySet<AtomicSubsystem>): StoryCommandBaseline {
    const h = this.host;
    const baseline: StoryCommandBaseline = {};
    if (touched.has('bag')) baseline.bag = h.bag.captureState();
    if (touched.has('hero') && h.hero) baseline.hero = h.hero.captureState();
    if (touched.has('skills')) baseline.skills = h.skills.captureState();
    if (touched.has('party') && h.party) baseline.restoreParty = h.party.checkpoint();
    if (touched.has('questBook')) baseline.quests = h.questBook.checkpoint();
    if (touched.has('storyWorld')) {
      baseline.world = h.storyWorld.captureState();
      baseline.choiceWrites = [...h.choiceWrites];
      baseline.visitorReleaseRevision = h.questCoordinator.visitorReleaseRevision;
    }
    if (touched.has('enemies')) baseline.enemies = h.enemyStore.captureEntries();
    if (touched.has('groundLoot')) baseline.loot = h.groundLoot().captureState();
    if (touched.has('coins')) baseline.coins = h.getCoins();
    if (touched.has('receipts')) baseline.receipts = h.questCoordinator.captureBaselineReceipts();
    if (touched.has('reservedDrops')) {
      baseline.reservedDrops = { unlockMisses: h.getReservedDropMisses(), claimed: [...h.claimedReservedDrops] };
    }
    if (touched.has('lootPity')) baseline.lootPity = h.lootPity.captureState();
    if (touched.has('playerState')) baseline.playerState = h.getPlayerState();
    if (touched.has('runtimeSnapshot')) baseline.runtime = h.getRuntimeSnapshot();
    if (touched.has('shops')) baseline.shops = h.shops.captureState();
    if (touched.has('chests')) baseline.chests = h.chests.captureState();
    return baseline;
  }

  restoreBaseline(touched: ReadonlySet<AtomicSubsystem>, baseline: StoryCommandBaseline): void {
    const h = this.host;
    if (touched.has('bag')) h.bag.restoreUnchecked(baseline.bag!);
    if (touched.has('hero') && baseline.hero) h.hero!.restoreState(baseline.hero);
    if (touched.has('skills')) h.skills.restoreState(baseline.skills!);
    if (touched.has('party')) baseline.restoreParty?.();
    if (baseline.departures) {
      for (const restore of baseline.departures.values()) restore();
    }
    if (touched.has('questBook')) {
      h.questBook.rollbackTo(baseline.quests!);
      h.questCoordinator.invalidateProjections();
    }
    if (touched.has('storyWorld')) {
      h.storyWorld.restoreState(baseline.world!);
      h.choiceWrites.clear();
      for (const [id, count] of baseline.choiceWrites ?? []) h.choiceWrites.set(id, count);
      h.bumpChoiceWriteRevision();
      if (baseline.visitorReleaseRevision !== undefined) {
        h.questCoordinator.setVisitorReleaseRevision(baseline.visitorReleaseRevision);
      }
    }
    if (touched.has('enemies')) h.enemyStore.restoreEntries(baseline.enemies!);
    if (touched.has('groundLoot')) h.groundLoot().restoreState(baseline.loot!);
    if (touched.has('coins')) h.setCoins(baseline.coins!);
    if (touched.has('receipts')) h.questCoordinator.restoreReceipts(baseline.receipts!.map(([, receipt]) => receipt));
    if (touched.has('reservedDrops')) {
      h.setReservedDropMisses(baseline.reservedDrops!.unlockMisses);
      h.claimedReservedDrops.clear();
      for (const item of baseline.reservedDrops!.claimed) h.claimedReservedDrops.add(item);
    }
    if (touched.has('lootPity')) h.lootPity.restoreState(baseline.lootPity!);
    if (touched.has('playerState')) h.setPlayerState(baseline.playerState);
    if (touched.has('runtimeSnapshot')) h.restoreRuntimeSnapshot(baseline.runtime!);
    if (touched.has('shops')) h.shops.restoreState(baseline.shops!);
    if (touched.has('chests')) h.chests.restoreState(baseline.chests!);
  }

  private touchAtomicFrame(frame: AtomicFrame, subsystems: Iterable<AtomicSubsystem>): void {
    const fresh = new Set<AtomicSubsystem>();
    for (const subsystem of subsystems) {
      if (!frame.touched.has(subsystem)) fresh.add(subsystem);
    }
    if (!fresh.size) return;
    const baseline = this.captureBaseline(fresh);
    for (const subsystem of fresh) frame.touched.add(subsystem);
    Object.assign(frame.baseline, baseline);
  }
}
