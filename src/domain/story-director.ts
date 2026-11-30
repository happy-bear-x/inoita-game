import type { StoryPreparationCursor } from './story-preparation.ts';
import { storyCommitCommands } from './story-commit.ts';
import type { ActorDefinition, ChoiceOption, DialogueLine, EntityPlacement, QuestRewardReceipt, StoryTrigger, TravelDestination } from './content.ts';
import type { Campaign, CampaignQuest } from './campaign.ts';
import type { PerformanceAction, StoryPresentationPort, StoryStage, StoryStageSnapshot } from './story-performance.ts';
import { pendingEntranceAliases } from './story-performance.ts';
import type { Session, StoryCommitReceipt } from './session.ts';
import { StoryRuntime } from './story-runtime.ts';
import type { StoryNodeCommit, StoryOccurrence, StoryPlaybackContext } from './story-runtime.ts';
import type { StoryCommand, StoryEvent, StoryNode, StoryTriggerSource } from './story-graph.ts';
import { healerRevivalQuote } from './party-revival.ts';
import type { InnRestQuote } from './inns.ts';
import { moneyText } from './money.ts';

export interface StoryUI {
  dialogue(line: DialogueLine, signal?: AbortSignal): Promise<void>;
  choice(prompt: string, options: ChoiceOption[], description?: string, signal?: AbortSignal): Promise<ChoiceOption>;
  questPopup(kind: 'start' | 'complete', quest: CampaignQuest, reward?: QuestRewardReceipt, signal?: AbortSignal): Promise<void>;
  closeDialogue(): void;
  skipDialogue(): void;
}

/** 世界负责把已经提交的游戏状态投影到 Phaser 场景。 */
export interface StoryWorldPort {
  normalize?(signal: AbortSignal): void | Promise<void>;
  prepare?(commands: readonly StoryCommand[], signal: AbortSignal, stage?: StoryStage, script?: string, cursor?: StoryPreparationCursor): void | Promise<void>;
  /** 演出前准备脚本立绘与音效；跳过时只取消等待。 */
  prefetch?(scripts: readonly string[], signal: AbortSignal): void | Promise<void>;
  capture(): unknown;
  restore(snapshot: unknown, signal: AbortSignal): Promise<void>;
  project(stage: StoryStageSnapshot | undefined, signal: AbortSignal): Promise<void>;
  checkpoint(): void;
  /** 一次剧情播放正常交还操作权后的收尾；取消/报错不调用。 */
  settle?(): void | Promise<void>;
}
export type StorySkipPhase = 'requested' | 'logic-complete' | 'world-ready' | 'released' | 'choice' | 'quest-popup' | 'cancelled' | 'assets-start' | 'assets-ready' | 'portraits-ready' | 'sounds-ready' | 'outfit-ready' | 'objects-ready';
interface PlaybackBaseline { world?: unknown; stage?: StoryStageSnapshot }

/** 节点先完成表现，再一次提交状态；场景重建失败可以从已提交节点继续。 */
export class StoryDirector {
  private readonly campaign: Campaign;
  private readonly session: Session;
  private readonly ui: StoryUI;
  private readonly onLock: (locked: boolean) => void;
  private readonly presentation?: StoryPresentationPort;
  private readonly world?: StoryWorldPort;
  readonly runtime: StoryRuntime;
  private manualBusy = false;
  private manualPlayed = false;
  /** 手动交互（治疗师、旅馆、无脚本任务交付等）完成后需要补抓一次检查点。 */
  private manualCheckpoint = false;
  private deferManualTriggers = false;
  private manual = new AbortController();
  private skipping = false;
  private choosing = false;
  private confirming = false;
  private presenting = false;
  /** 当前舞台属于哪个剧情运行；换了一段脚本就从正式世界重新取景，避免继承上一段的临时演员。 */
  private presentationRun?: string;
  private presentationStarted = false;
  /** 手动播放（交付、对话）期间产生的会话变化，等这次播放完全收起后再开演。 */
  private readonly deferredTriggers: (()=>void)[] = [];
  /** 剧情跳转设置期间暂停触发开演；观察表仍更新，恢复后不会把设置过程中的变化补演一遍。 */
  private triggersHeld = false;
  /** 剧情跳转设置阶段可临时关掉自动事件开演；显式 trigger/script 不受影响。 */
  private automaticEventFilter?: (event: StoryEvent) => boolean;
  private skipRequest = new AbortController();
  private context?: StoryPlaybackContext;
  private locked = false;
  private cleanup: Promise<void> = Promise.resolve();
  private recovery?: PlaybackBaseline;
  private restoring = false;
  /** 当前已落地、还没被 `commit` 确认的命令回执；分支求值失败时用它回滚。 */
  private applied?: { runId: string; receipt: StoryCommitReceipt };
  private restorationVersion: number;
  /** 会话恢复交付人可见性的版本；变化后需要重新投影世界人物。 */
  private observedVisitorReleaseRevision = 0;
  /** 演出进行中恢复了交付人；等演出结束、操作权交还后再补投影。 */
  private visitorProjectionPending = false;
  private disposed = false;
  private unsubscribe: () => void;
  private projectionPending = false;
  private completedEventPending?: string;
  private rollbackPresentation = false;
  private projectionStage?: StoryStageSnapshot;
  private travelPending?: TravelDestination;
  /** 转场已经落到正式世界；投影失败重试时只重做投影，不重复建图与切音乐。 */
  private travelApplied = false;
  private unsubscribeDefeats: () => void;
  /** 本次运行已经交给世界预取过的脚本；换一个 run 重新确认。 */
  private readonly prefetchedScripts = new Set<string>();
  private prefetchedRun?: string;
  private observedEvents = new Set<string>();
  private observedQuests = new Map<string, string>();
  private observedQuestVersion?: number;
  private observedItems = new Map<string, number>();
  private observedBagRevision?: number;
  /** 事件按 source/key 预索引：受击与会话派发不必再扫全部事件表。 */
  private readonly eventsByKey = new Map<string, StoryEvent[]>();
  private readonly keylessEvents = new Map<string, StoryEvent[]>();
  /** 选择标识的写入次数；只比较次数，值相同也算玩家又选了一次。 */
  private observedChoiceWrites = new Map<string, number>();
  private observedEncounters = new Map<string, string>();
  private observedChoiceRevision?: number;
  private observedEncounterRevision?: number;
  private observedCompletedEvents?: readonly string[];
  onTravel?: (destination: TravelDestination, signal: AbortSignal) => void | Promise<void>;
  onError?: (error: unknown, retry: () => Promise<boolean>) => void;
  /** 本次播出的第一段画面已经画出；进图加载界面据此收起，避免先露一帧地图。 */
  onPresentationStarted?: () => void;
  /** 只报告流程位置，计时与诊断由应用层装配。 */
  onSkipProgress?: (phase: StorySkipPhase) => void;
  /**
   * 一个剧情事件播完（不是每个节点）。世界投影已经结束才会回调，所以这时候
   * 会话和世界是同一份状态，自动存档可以安全地抓快照。
   */
  onEventCompleted?: (eventId: string) => void;

  constructor(campaign: Campaign, session: Session, ui: StoryUI,
    onLock: (locked: boolean) => void, presentation?: StoryPresentationPort, world?: StoryWorldPort) {
    this.campaign = campaign; this.session = session; this.ui = ui; this.onLock = onLock; this.presentation = presentation; this.world = world;
    this.restorationVersion = session.restorationVersion;
    this.observedVisitorReleaseRevision = session.visitorReleaseRevision;
    this.runtime = new StoryRuntime(campaign, {
      currentMap:()=>this.session.storyWorld.currentLocation?.map,
      executionContext: () => ({ mapVisit: this.session.storyWorld.visit, skipping: this.skipping }),
      prepare: (node, context) => this.prepare(node, context),
      capture: () => {
        this.session.adoptRuntime(this.runtime.snapshot());
        this.session.beginPerformanceLog();
        return { world: this.world?.capture(), stage: this.presentation?.getStageState?.() } satisfies PlaybackBaseline;
      },
      present: (node, context) => this.present(node, context),
      finish: async context => { if (this.presenting) await this.presentation!.finish(true, context.signal); },
      apply: commit => this.apply(commit),
      commit: commit => this.commit(commit),
      afterCommit: async (commit, context) => {
        const run = commit.checkpoint.runs.find(candidate => candidate.id === commit.runId);
        if (commit.eventId && run?.status === 'completed') this.completedEventPending = commit.eventId;
        const handingBack = run?.status !== 'running';
        if (handingBack) this.onSkipProgress?.('logic-complete');
        await this.project(context.signal, false);
        if (handingBack) this.onSkipProgress?.('world-ready');
        this.notifyCompletedEvent();
      },
      recover: context => this.recover(context.signal),
      checkpoint: snapshot => { this.session.adoptRuntime(snapshot); },
      rollback: (baseline, context) => {
        this.restoring = true;
        try {
          const applied = this.applied;
          this.applied = undefined;
          // 分支求值失败时命令已经落地：用回执只恢复碰到的子系统；
          // 取消演出时命令还没落地，用演出日志恢复期间的外部变化。
          if (applied && applied.runId === context.runId) applied.receipt.rollback();
          this.session.rollbackPerformanceLog();
        } finally { this.restorationVersion = this.session.restorationVersion; this.restoring = false; }
        this.recovery = baseline as PlaybackBaseline;
        this.rollbackPresentation = this.presenting;
      },
      evaluate: condition => this.session.evaluateCondition(condition),
      validOccurrence: occurrence => (!occurrence.map || !this.session.storyWorld.currentLocation || occurrence.map === this.session.storyWorld.currentLocation.map)
        && (occurrence.mapVisit === undefined || occurrence.mapVisit === this.session.storyWorld.visit),
      activeEncounters: () => {
        const active = new Map<string, { map: string; status: string; spawns: readonly { id: string; enemyId: string }[] }>();
        for (const encounter of this.session.storyWorld.activeEncounters) active.set(encounter.id, encounter);
        return active;
      },
      isEncounterSpawnDefeated: (encounterId, spawnId) => this.session.isEncounterSpawnDefeated(encounterId, spawnId),
      eventAllowed: event => this.allowsAutomaticEvent(event),
      onBusy: busy => {
        if (busy) { if (!this.manualBusy) this.resetPlayback(); this.setLocked(true); }
        else if (!this.manualBusy) this.release();
      },
    });
    this.unsubscribeDefeats = session.subscribeDefeats(enemy => {
      void this.notify('battle', 'defeat:' + enemy, session.storyWorld.currentLocation?.map).catch(error => {
        if (this.onError) this.onError(error, () => this.retry()); else console.error(error);
      });
    });
    this.runtime.restore(session.runtimeState);
    this.projectionPending = session.runtimeState.runs.some(run => run.status === 'running');
    for (const event of campaign.events) {
      const key = `${event.source}\0${event.key ?? ''}`;
      const list = this.eventsByKey.get(key);
      if (list) list.push(event); else this.eventsByKey.set(key, [event]);
      if (event.key === undefined) {
        const sourceList = this.keylessEvents.get(event.source);
        if (sourceList) sourceList.push(event); else this.keylessEvents.set(event.source, [event]);
      }
    }
    this.observeChanges(false);
    this.unsubscribe = session.subscribe(() => {
      if (this.restoring || this.restorationVersion !== session.restorationVersion) {
        if (!this.restoring) {
          this.restorationVersion = session.restorationVersion;
          this.deferredTriggers.length = 0; this.deferManualTriggers = false;
          this.runtime.restore(session.runtimeState); this.recovery = undefined; this.completedEventPending = undefined;
          this.projectionPending = session.runtimeState.runs.some(run => run.status === 'running');
          this.projectionStage = undefined; this.travelPending = undefined; this.travelApplied = false;
        }
        this.observeChanges(false); this.observedVisitorReleaseRevision = session.visitorReleaseRevision; return;
      }
      this.observeChanges(true);
      // 任务就绪会恢复被剧情清场删掉的交付人；让世界按最新状态重建一次人物。
      // 演出进行中先记下，等收尾交还操作权后再投影，避免打断正在播放的剧情。
      if (session.visitorReleaseRevision !== this.observedVisitorReleaseRevision) {
        this.observedVisitorReleaseRevision = session.visitorReleaseRevision;
        if (this.busy || this.projectionPending) this.visitorProjectionPending = true;
        else this.queueProjection();
      }
    });
  }
  private observeChanges(dispatch: boolean): void {
    const changes: { source: StoryTriggerSource; key: string }[] = [];
    // 任务簿版本没动就说明任务状态没动：逐条序列化整本任务簿的状态只在版本变化时才值得做，
    // 而 `emit` 的频率远高于任务真正变化的频率。
    const questVersion = this.session.questBook.version;
    if (questVersion !== this.observedQuestVersion) {
      const quests = new Map([...this.session.quests].map(([id, state]) => [id, JSON.stringify(state)]));
      for (const [id, state] of quests) if (this.observedQuests.get(id) !== state) changes.push({ source: 'quest', key: id });
      this.observedQuests = quests; this.observedQuestVersion = questVersion;
    }
    // 背包版本没动就说明物品没动：全包深拷贝 + 逐件计数是 O(n²)，而掉血/恢复的 emit 远多于拾取。
    const bagRevision = this.session.bag.revision;
    if (bagRevision !== this.observedBagRevision) {
      const items = new Map<string, number>(this.session.bag.counts);
      for (const id of new Set([...items.keys(), ...this.observedItems.keys()])) if ((items.get(id) ?? 0) !== (this.observedItems.get(id) ?? 0)) changes.push({ source: 'inventory', key: id });
      this.observedItems = items; this.observedBagRevision = bagRevision;
    }
    // 只取观察需要的两张小表；不要为了 choices/encounters 深拷贝整个剧情世界。
    // 选择看写入次数而不是值：同一个选项连续选两次，值没变，但仍然是两次选择。
    // 选择、遭遇和已完成事件各自有单调修订号或不可变数组引用；没动就不复制观察表。
    const choiceRevision = this.session.choiceWriteRevision;
    if (choiceRevision !== this.observedChoiceRevision) {
      const choiceWrites = this.session.choiceWriteCounts();
      for (const [id, count] of choiceWrites) {
        const previous = this.observedChoiceWrites.get(id) ?? 0;
        if (count > previous) changes.push({ source: 'choice', key: id });
      }
      this.observedChoiceWrites = new Map(choiceWrites);
      this.observedChoiceRevision = choiceRevision;
    }
    const encounterRevision = this.session.storyWorld.encounterRevision;
    if (encounterRevision !== this.observedEncounterRevision) {
      const encounters = this.session.storyWorld.encounterStatuses();
      const encounterStatuses = new Map<string,string>();
      for (const [id, encounter] of encounters) {
        encounterStatuses.set(id, encounter.status);
        if (['won','lost'].includes(encounter.status) && this.observedEncounters.get(id) !== encounter.status)
          changes.push({ source: 'battle', key: encounter.definitionId ?? id });
      }
      this.observedEncounters = encounterStatuses;
      this.observedEncounterRevision = encounterRevision;
    }
    const completedEvents = this.session.runtimeState.completedEvents;
    if (completedEvents !== this.observedCompletedEvents) {
      const completedSet = new Set(completedEvents);
      for (const id of completedSet) if (!this.observedEvents.has(id)) changes.push({ source: 'event', key: id });
      this.observedEvents = completedSet;
      this.observedCompletedEvents = completedEvents;
    }
    // 触发保持期间照常算变化、更新观察表，只是不派发：恢复后这些变化不会被当成新变化重演。
    if (!dispatch || !changes.length || this.triggersHeld) return;
    const version = this.session.restorationVersion;
    // Session publishes while the runtime is still finishing its synchronous commit.
    queueMicrotask(() => {
      if (this.disposed || this.triggersHeld || this.session.restorationVersion !== version) return;
      for (const change of changes) if (this.eventCandidates(change.source, change.key).length) {
        this.triggerAfterManual(() => {
          void this.notify(change.source, change.key, change.source==='choice'?undefined:this.session.storyWorld.currentLocation?.map).catch(error => {
            if (this.onError) this.onError(error, () => this.retry()); else console.error(error);
          });
        });
      }
    });
  }
  get busy(): boolean { return this.manualBusy || this.runtime.busy || this.locked; }
  get canSkip(): boolean { return this.busy && !this.choosing && !this.confirming && !(this.context?.signal ?? this.manual.signal).aborted; }
  skip(): void {
    if (!this.canSkip) return;
    if (!this.skipping) this.onSkipProgress?.('requested');
    this.skipping = true; this.skipRequest.abort(); this.ui.skipDialogue();
  }
  private resetPlayback(): void { this.skipping = false; this.skipRequest = new AbortController(); }
  private setLocked(value: boolean): void { if (this.locked !== value) { this.locked = value; this.onLock(value); } }
  private release(): void {
    this.cleanup = this.cleanup.catch(() => {}).then(async () => {
      try {
        if (this.rollbackPresentation) { this.rollbackPresentation = false; await this.presentation?.finish(false); }
      } finally {
        try { await this.presentation?.release?.(); }
        finally {
          this.presenting = false; this.presentationRun = undefined;
          if (!this.runtime.busy && !this.manualBusy) {
            this.context = undefined; this.choosing = false; this.confirming = false;
            this.ui.closeDialogue(); this.setLocked(false); this.onSkipProgress?.('released');
            if (this.visitorProjectionPending && !this.disposed) {
              this.visitorProjectionPending = false;
              this.projectionPending = true;
              if (this.manual.signal.aborted) this.manual = new AbortController();
              // 直接在当前 cleanup 链路内等投影收尾，避免重入改写 `this.cleanup` 导致 `request()`/`run()` 与异步投影并发跑检查点。
              try {
                await this.project(this.manual.signal, false);
              } catch (error) {
                if (this.onError) this.onError(error, () => this.retry());
                else console.error(error);
              }
            }
          }
        }
      }
    });
    // Keep cleanup observable by request(), without an unhandled rejection on cancellation.
    void this.cleanup.catch(() => {});
  }
  cancel(): void {
    this.onSkipProgress?.('cancelled');
    this.deferredTriggers.length = 0; this.deferManualTriggers = false;
    this.manual.abort(); this.runtime.cancel(); this.ui.closeDialogue();
    if (!this.runtime.busy && !this.manualBusy) this.release();
  }
  dispose(): void { this.disposed = true; this.deferredTriggers.length = 0; this.automaticEventFilter = undefined; this.unsubscribe(); this.unsubscribeDefeats(); this.cancel(); }
  private async request(result: Promise<boolean>): Promise<boolean> {
    this.presentationStarted = false;
    try {
      const played = await result; await this.cleanup;
      if (played) {
        if (this.manualBusy) {
          // 手动交互（interact 等）要到 run() 的 finally 才会释放舞台和 busy 锁；
          // 留到解锁收起舞台后再执行友军收拢与检查点抓取，避免被 stageOccluded/busy 提前挡回。
          this.manualPlayed = true;
        } else {
          await this.world?.settle?.();
          // 收拢也是正式位置的一部分；事件检查点要记录收拢后的站位，死亡回滚才不会把人送回障碍后。
          this.world?.checkpoint?.();
        }
      }
      return played;
    }
    catch (error) { try { await this.cleanup; } catch {} throw error; }
  }
  private async prepare(node: StoryNode, context: StoryPlaybackContext): Promise<void> {
    await this.cleanup.catch(() => {}); context.signal.throwIfAborted(); this.context = context;
    // 上一段脚本可能因为等待战斗而没有收起舞台。新脚本必须先交还上一段的临时演员，
    // 再从正式世界重新取景；否则战斗用的替身会跟着下一段演出留下，和剧情角色重叠。
    if (this.presenting && this.presentationRun !== undefined && this.presentationRun !== context.runId) {
      this.release();
      await this.cleanup;
    }
    context.signal.throwIfAborted();
    // 演出前确认这条脚本会经过的立绘与音效；缺则先加载，避免演出结束后再等。
    if (this.prefetchedRun !== context.runId) {
      this.prefetchedRun = context.runId;
      this.prefetchedScripts.clear();
    }
    const script = this.runtime.runScript(context.runId);
    // 立绘和音效仍按正常流程预取：跳过只结束等待，后台加载继续，后面的选项或对白不会缺资源。
    if (script && !this.prefetchedScripts.has(script)) {
      this.prefetchedScripts.add(script);
      const work = (this.world?.prefetch?.([script], context.signal) ?? Promise.resolve()).catch(error => {
        if (this.prefetchedRun === context.runId) this.prefetchedScripts.delete(script);
        throw error;
      });
      await this.waitSkippable(work, context.signal);
      context.signal.throwIfAborted();
    }
    await this.recover(context.signal);
    await this.world?.normalize?.(context.signal);
    // 跨图预取在跳过时也要发起：逻辑跳过后马上要投影到目标图，提前加载能缩短解锁前的等待。
    // 跳过只结束等待，已经发起的预取继续在后台完成；同图也能补齐后续人物素材。
    const run = this.runtime.snapshot().runs.find(run => run.id === context.runId);
    const preparation = this.world?.prepare?.(node.commands, context.signal, context.stage, script,
      run ? { node: run.cursor, stack: run.stack ?? [] } : undefined);
    if (preparation) await this.waitSkippable(preparation, context.signal);
    context.signal.throwIfAborted();
    if (context.stage && (node.stage || !this.presenting)) {
      await this.presentation?.begin(context.signal, context.stage, undefined, false, this.skipRequest.signal); this.presenting = !!this.presentation;
      // `begin` 已经把这一幕画出来了；进图加载页到这里就可以收。
      if (this.presenting) { this.presentationRun = context.runId; this.markPresentationStarted(); }
    }
  }
  /** 跳过只结束等待，不取消已经在跑的准备；准备本身仍由剧情信号决定成败。 */
  private waitSkippable(work: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const skip = this.skipRequest.signal;
    if (skip.aborted) { void work.catch(() => {}); return Promise.resolve(false); }
    return new Promise((resolve, reject) => {
      let settled = false;
      const clean = () => { signal.removeEventListener('abort', abort); skip.removeEventListener('abort', skipped); };
      const done = (completed: boolean) => { if (settled) return; settled = true; clean(); resolve(completed); };
      const fail = (error: unknown) => { if (settled) return; settled = true; clean(); reject(error); };
      const abort = () => fail(signal.reason ?? new DOMException('cancelled', 'AbortError'));
      const skipped = () => done(false);
      signal.addEventListener('abort', abort, { once: true }); skip.addEventListener('abort', skipped, { once: true });
      work.then(() => done(true), fail);
    });
  }
  private async recover(signal: AbortSignal): Promise<void> {
    await this.cleanup.catch(() => {}); signal.throwIfAborted();
    if (this.recovery) {
      const recovery = this.recovery;
      if (recovery.world !== undefined) await this.world?.restore(recovery.world, signal);
      if (recovery.stage) {
        await this.presentation?.restoreStage?.(recovery.stage, signal);
        this.presenting = true; this.presentationRun = this.context?.runId;
      }
      this.recovery = undefined;
    }
    await this.project(signal, !this.runtime.snapshot().runs.some(run => run.status === 'running'));
    this.notifyCompletedEvent();
  }
  /** 世界场景已经按存档/检查点/回滚快照完整重建后调用，避免随后的 `retry()` 重复投影并覆写检查点。 */
  acknowledgeWorldRestored(): void {
    this.projectionPending = false;
    this.projectionStage = undefined;
    this.travelPending = undefined;
    this.travelApplied = false;
  }
  private notifyCompletedEvent(): void {
    const event = this.completedEventPending;
    if (!event) return;
    this.completedEventPending = undefined;
    this.onEventCompleted?.(event);
  }
  private async dialogue(line: DialogueLine, signal = this.context?.signal ?? this.manual.signal): Promise<void> {
    signal.throwIfAborted(); if (this.skipping) return;
    const skip = this.skipRequest.signal;
    if (skip.aborted) return;
    // 跳过按钮可能落在对白等待还没交给界面的间隙里；这一句同时听跳过信号，
    // 界面来不及结束时也不会把整段剧情挂住。
    const controller = new AbortController();
    const abort = () => controller.abort(signal.aborted ? signal.reason : skip.reason);
    signal.addEventListener('abort', abort, { once: true }); skip.addEventListener('abort', abort, { once: true });
    try { await this.ui.dialogue(line, controller.signal); }
    catch (error) {
      signal.throwIfAborted();
      if (!skip.aborted) throw error;
      this.ui.closeDialogue();
    }
    finally { signal.removeEventListener('abort', abort); skip.removeEventListener('abort', abort); }
  }
  /**
   * 跳过到选项/任务窗：先盖全屏黑底遮住补画过程，按逻辑快照画出对应的剧情画面，
   * 补完撤掉黑底露出画面，随后才弹窗。正常播放不盖黑底。
   */
  private async flushStageBehindBackdrop(signal: AbortSignal, skipped: boolean): Promise<void> {
    const presentation = this.presentation;
    if (!presentation?.flushStage) return;
    try {
      if (skipped) {
        // 对白框画在主界面上层，黑底盖不住；补画前先收起，避免它压在黑底上。
        this.ui.closeDialogue();
        presentation.setBackdrop?.(true);
      }
      await presentation.flushStage(signal);
    } finally {
      // 开黑底本身失败时也要尝试复原；收尾异常不能盖住原来的错误。
      if (skipped) try { presentation.setBackdrop?.(false); } catch { /* 保留原错误 */ }
    }
  }
  private async choice(prompt: string, options: ChoiceOption[], description?: string, signal = this.context?.signal ?? this.manual.signal): Promise<ChoiceOption> {
    const skipped = this.skipping;
    signal.throwIfAborted(); this.skipping = false; this.skipRequest = new AbortController(); this.choosing = true;
    try {
      // 跳过到这里必须停下来让玩家选；先把逻辑舞台画出来，选择框背后的地图和人物才对。
      this.onSkipProgress?.('logic-complete');
      await this.flushStageBehindBackdrop(signal, skipped);
      this.onSkipProgress?.('world-ready'); this.onSkipProgress?.('choice');
      const option = await this.ui.choice(prompt, options, description, signal); signal.throwIfAborted(); return option;
    }
    finally { this.choosing = false; }
  }
  private async perform(action: PerformanceAction, signal: AbortSignal, pendingEntrances?: readonly string[]): Promise<void> {
    signal.throwIfAborted(); if (!this.presentation) throw new Error('剧情演出尚未装配');
    let drawingFirstStage = false;
    if (!this.presenting && action.type !== 'sound' && action.type !== 'music') {
      // 首幕一律交给随后的 `execute` 画：继承当前地图时也不该先按正式世界画一遍基线，
      // 否则同一张图、同一批角色会构建两次，`enterMap` 也会重复切一次音乐。
      const firstStage = action.type === 'stage';
      // `mapFromWorld` 的 `map` 只是预览值，不能拿它判断幕布；`begin` 用正式世界现场做基线。
      const declaredStage = firstStage && !action.mapFromWorld ? action : undefined;
      await this.presentation.begin(signal, declaredStage,
        action.type === 'fade' && action.opacity === 1 && action.durationMs === 0 ? { opacity: action.opacity, color: action.color } : undefined,
        firstStage, this.skipRequest.signal);
      this.presenting = true; this.presentationRun = this.context?.runId;
      drawingFirstStage = firstStage;
      // 首幕由紧随其后的 `execute` 画出；其它动作在 `begin` 里已经画出基线画面。
      if (!drawingFirstStage) this.markPresentationStarted();
    }
    this.ui.closeDialogue();
    const playback = { signal, skipSignal: this.skipRequest.signal };
    if (action.type === 'parallel') {
      if (this.presentation.parallel) await this.presentation.parallel(action.actions, playback);
      else await Promise.all(action.actions.map(child => this.perform(child, signal)));
    } else await this.presentation.execute(action, playback, pendingEntrances);
    if (drawingFirstStage) this.markPresentationStarted();
  }
  /** 只回调一次：第一段画面出现即可收起进图加载页。 */
  private markPresentationStarted(): void {
    if (this.presentationStarted) return;
    this.presentationStarted = true;
    this.onPresentationStarted?.();
  }
  private async present(node: StoryNode, context: StoryPlaybackContext): Promise<{ choice?: string; stage?: StoryStageSnapshot }> {
    let value: string | undefined;
    for (let index = 0; index < node.presentation.length; index++) {
      const action = node.presentation[index]!;
      context.signal.throwIfAborted();
      if (action.type === 'dialogue') { this.markPresentationStarted(); await this.dialogue(action, context.signal); }
      else if (action.type === 'choice') {
        this.markPresentationStarted();
        const option = await this.choice(action.prompt, action.options, action.description, context.signal); value = option.value;
        for (const line of option.lines ?? []) await this.dialogue(line, context.signal);
      } else if (action.type === 'quest-popup') {
        const quest = this.session.definition(action.quest); if (!quest) throw new Error(`任务不存在：${action.quest}`);
        // 日志外任务不进任务日志、不弹任务面板；生成的脚本里即使残留面板动作也在这里跳过。
        if (quest.journal === false) continue;
        this.markPresentationStarted();
        const receipt = action.kind === 'complete' ? this.session.rewardReceiptFor(quest.id) : undefined;
        if (action.kind === 'complete' && !receipt) throw new Error(`任务尚未结算，无法展示奖励：${quest.id}`);
        this.confirming = true;
        try {
          // 任务窗要盖在剧情画面上；跳过期间先把当前逻辑舞台补画出来。
          this.onSkipProgress?.('logic-complete');
          await this.flushStageBehindBackdrop(context.signal, this.skipping);
          this.onSkipProgress?.('world-ready'); this.onSkipProgress?.('quest-popup');
          await this.ui.questPopup(action.kind, quest, receipt, context.signal);
        }
        finally { this.confirming = false; }
      } else {
        // 舞台只需要本幕稍后的出场别名；下一幕的动作在 pendingEntranceAliases 里会被 stage 截断。
        const pending = action.type === 'stage' ? pendingEntranceAliases(node.presentation.slice(index + 1)) : undefined;
        await this.perform(action, context.signal, pending);
      }
    }
    return { choice: value, stage: this.presenting ? this.presentation?.getStageState?.() : undefined };
  }
  /** 把节点命令落到会话；回执保留到 `commit`，供分支求值失败时回滚。 */
  private apply(commit: StoryNodeCommit): void {
    const heroStats = this.session.hero?.player ?? this.session.player;
    const commands=storyCommitCommands(
      commit,
      this.session.storyWorld,
      this.presenting?this.presentation?.getWorldChanges?.()??[]:[],
      memberId=>!!this.session.party?.get(memberId),
      {
        baselineLocation:this.presenting?this.presentation?.getBaselineLocation?.():undefined,
        controlledMemberId:this.session.party?.controlledId,
        heroHealth:heroStats?{health:heroStats.health,maxHealth:heroStats.maxHealth}:undefined,
      },
    );
    const run=commit.checkpoint.runs.find(candidate=>candidate.id===commit.runId);
    const stage=commit.stage??run?.stage;
    const explicitTravel=commit.commands.flatMap(command=>command.type==='travel'?[command.destination]
      :command.type==='world'&&command.command.kind==='travel'?[command.command.destination]:[])[0];
    const receipt=this.session.applyStoryCommands(commands, commit.checkpoint, { deferFinalize: true });
    this.applied={runId:commit.runId,receipt};
    if (commands.some(command => ['world', 'travel', 'encounter', 'party-join', 'party-leave', 'party-control', 'equip', 'unequip-destroy', 'health', 'mana'].includes(command.type))) {
      this.projectionPending = true;
      this.projectionStage = stage;
    }
    if (explicitTravel) {
      this.travelPending = explicitTravel; this.travelApplied = false;
      // The formal travel becomes the new baseline for following nodes.
    }
  }
  /** 运行时收尾：认领最终游标（分支节点在这里才确定）、确认表现层与命令回执。 */
  private commit(commit: StoryNodeCommit): void {
    this.session.adoptRuntime(commit.checkpoint);
    this.presentation?.committed?.();
    const applied=this.applied;
    if(applied){this.applied=undefined;applied.receipt.finalize();}
    this.session.commitPerformanceLog();
  }
  /** 把一次世界投影排到当前清理链后面；任务释放交付人后也要重建场景人物。 */
  private queueProjection(): void {
    this.projectionPending = true;
    if (this.manual.signal.aborted) this.manual = new AbortController();
    this.cleanup = this.cleanup.catch(() => {}).then(() => this.project(this.manual.signal, false));
    void this.cleanup.catch(error => { if (this.onError) this.onError(error, () => this.retry()); else console.error(error); });
  }
  private async project(signal: AbortSignal, checkpointAfter = false): Promise<void> {
    if (!this.projectionPending && !this.travelPending) return;
    signal.throwIfAborted();
    // `onTravel` 成功之后就记下来：随后 `world.project` 失败时，重试只重做投影。
    // 否则重试会把同一张图再重建一次，并重复切一次地图音乐。
    if (this.travelPending && !this.travelApplied) {
      await this.onTravel?.(this.travelPending, signal);
      this.travelApplied = true;
    }
    await this.world?.project(this.projectionStage, signal); signal.throwIfAborted();
    if (this.travelPending && this.presenting) { await this.presentation?.release?.(); this.presenting = false; this.presentationRun = undefined; }
    this.projectionPending = false; this.projectionStage = undefined; this.travelPending = undefined; this.travelApplied = false;
    if (checkpointAfter && !this.runtime.snapshot().runs.some(run => run.status === 'running')) {
      this.world?.checkpoint();
    }
  }
  private occurrence(source: StoryTriggerSource, key?: string, map?: string, entity?: string): StoryOccurrence {
    const state = this.runtime.snapshot();
    const sequence = Math.max(state.sequence, ...state.occurrenceSequences.map(([, value]) => value), ...state.pendingOccurrences.map(value => value.occurrence.sequence), 0) + 1;
    return { id: `${source}:${sequence}`, sequence, source, key, map, entity, ...(map ? { mapVisit: this.session.storyWorld.visit } : {}) };
  }
  /** 某个 trigger 的候选事件：精确 key 的事件在前，无 key 的通配事件在后。 */
  private eventCandidates(source: StoryTriggerSource, key?: string): StoryEvent[] {
    const exact = this.eventsByKey.get(`${source}\0${key ?? ''}`) ?? [];
    const keyless = key === undefined ? undefined : this.keylessEvents.get(source);
    return keyless?.length ? [...exact, ...keyless] : exact;
  }
  /** 原版在伤害跨过 30% 生命值时先检查演出，并让触发者至少保留 1 点生命；致死一击按同样规则处理。 */
  healthChanged(enemy: string, before: number, after: number, maximum: number, source?:{id:string;map:string;x:number;y:number}): boolean {
    if (this.disposed || after >= before || maximum <= 0) return false;
    const threshold = Math.trunc(maximum * 3 / 10);
    // 致死一击也要走捕捉：目标可能已经在 30% 以下（例如先前的攻击把它打残），
    // 只认「跨过 30%」会让这一击直接打死它，任务目标从此没有可交互对象。
    const capture=after<=0||(before>threshold&&after<=threshold);
    if(source&&capture&&this.session.weakenQuestTarget(enemy,source)){
      this.queueProjection();
      return true;
    }
    const key = 'health-below-30:' + enemy;
    const currentMap = this.session.storyWorld.currentLocation?.map;
    const event = (this.eventsByKey.get(`battle\0${key}`) ?? []).find(event => this.allowsAutomaticEvent(event)
      && (!event.map || !currentMap || event.map === currentMap)
      && (!event.condition || this.session.evaluateCondition(event.condition))
      && (this.runtime.eventStatus(event.id) !== 'completed' || event.repeat));
    if (!event) return false;
    const status = this.runtime.eventStatus(event.id);
    if (status === 'running') return true;
    if (status === 'waiting' || before <= threshold || after > threshold) return false;
    void this.notify('battle', key, this.session.storyWorld.currentLocation?.map).catch(error => {
      if (this.onError) this.onError(error, () => this.retry()); else console.error(error);
    });
    return true;
  }
  /**
   * 会话变化可能在一次手动播放内部发生（交付任务时写 completed 就会触发后续事件）。
   * 这时不能立刻开演第二段：两个播放器会抢同一个舞台、对白和输入锁，奖励弹窗还压在上面，
   * 演出等于在弹窗背后跑完。排到这次手动播放完全收起之后再派发。
   */
  private triggerAfterManual(run: () => void): void {
    if (!this.manualBusy && !this.deferManualTriggers) { run(); return; }
    this.deferredTriggers.push(run);
  }
  private flushDeferredTriggers(): void {
    this.deferManualTriggers = false;
    for (const run of this.deferredTriggers.splice(0)) run();
  }
  /**
   * 剧情跳转用：暂停新的触发开演，并丢掉已经排队的手动播放后触发。
   * 只影响 `notify` / `trigger` 与 `observeChanges` 的派发，不进入 `busy`。
   */
  holdTriggers(): void { this.triggersHeld = true; this.deferredTriggers.length = 0; }
  releaseTriggers(): void { this.triggersHeld = false; }
  /** 剧情跳转用：只允许指定事件自动开演；显式 `trigger` / `script` 不受过滤影响。 */
  setAutomaticEventFilter(filter?: (event: StoryEvent) => boolean): void { this.automaticEventFilter = filter; }
  allowsAutomaticEvent(event: StoryEvent): boolean { return this.automaticEventFilter?.(event) !== false; }
  notify(source: StoryTriggerSource, key?: string, map?: string, entity?: string): Promise<boolean> {
    if (this.disposed || this.triggersHeld) return Promise.resolve(false);
    return this.request(this.runtime.dispatch(this.occurrence(source, key, map, entity)));
  }
  start(): Promise<boolean> { return this.notify('start'); }
  enterMap(map: string): Promise<boolean> { return this.notify('map-entry', map, map); }
  /** 场景与任务交互都上报选中的近身事件和实际接触的实体。 */
  approach(event: StoryEvent, entity: Pick<EntityPlacement, 'actor' | 'characterId' | 'id'>, map?: string): Promise<boolean> {
    if (event.source !== 'near' || event.near !== entity.actor || (event.nearCharacterId && event.nearCharacterId !== entity.characterId))
      return Promise.resolve(false);
    return this.notify('near', event.id, map, entity.id);
  }
  enterRegion(id: string, map: string): Promise<boolean> { return this.notify('region', this.campaign.events.find(event=>event.id===id)?.key ?? id, map); }
  async retry(): Promise<boolean> {
    const retryManual = this.deferManualTriggers && !this.manualBusy;
    if (retryManual) await this.cleanup.catch(() => { this.release(); return this.cleanup; });
    const played = await this.request(this.runtime.resume());
    if (retryManual) this.flushDeferredTriggers();
    return played;
  }
  encounterResult(id: string, outcome: string, resultId: string): Promise<boolean> {
    const waiting = this.runtime.snapshot().runs.some(run=>run.status==='waiting'&&run.waiting?.encounter===id);
    if (waiting) return this.request(this.runtime.encounterResult(id, outcome, resultId));
    const encounter = this.session.storyWorld.encounter(id);
    if (encounter?.status !== 'active' || outcome !== 'won' && outcome !== 'lost') return Promise.resolve(false);
    this.session.applyStoryCommands([{type:'world',command:{kind:'encounter-result',id,result:outcome}}]);
    return Promise.resolve(true);
  }
  trigger(trigger: Pick<StoryTrigger, 'id' | 'script'> & Partial<StoryTrigger>): Promise<boolean> {
    if (this.triggersHeld || this.busy || this.session.flags.has(trigger.id)) return Promise.resolve(false);
    const event = this.campaign.events.find(event => event.id === trigger.id);
    if (event) return this.request(this.runtime.start(event.script, event.id));
    return this.request(this.runtime.start(trigger.script)).then(played => { if (played) this.session.mark(trigger.id); return played; });
  }
  async script(name?: string | null): Promise<boolean> {
    return name ? this.request(this.runtime.start(name)) : false;
  }
  async run(work: () => Promise<unknown>): Promise<boolean> {
    if (this.busy || this.disposed || this.deferManualTriggers) return false;
    const manual = new AbortController();
    this.manual = manual; this.manualBusy = true; this.manualPlayed = false; this.manualCheckpoint = false; this.deferManualTriggers = true;
    this.resetPlayback(); this.setLocked(true);
    try {
      try { await work(); manual.signal.throwIfAborted(); }
      finally { this.manualBusy = false; this.release(); await this.cleanup; }
    } catch (error) {
      this.manualPlayed = false;
      this.manualCheckpoint = false;
      if (manual.signal.aborted || error instanceof DOMException && error.name === 'AbortError') {
        this.flushDeferredTriggers(); return false;
      }
      throw error;
    }
    const played = this.manualPlayed;
    const needsCheckpoint = played || this.manualCheckpoint;
    this.manualPlayed = false;
    this.manualCheckpoint = false;
    if (needsCheckpoint && !manual.signal.aborted && !this.disposed) {
      if (played) await this.world?.settle?.();
      if (!manual.signal.aborted && !this.disposed) this.world?.checkpoint?.();
    }
    this.flushDeferredTriggers();
    return true;
  }
  visitHealer(actor: ActorDefinition, revive: () => void): Promise<boolean> {
    return this.run(async () => {
      const quote = healerRevivalQuote(this.session);
      if (!quote.memberIds.length) { await this.dialogue({ actor: actor.id, speaker: actor.name, text: '现在没有需要复活的同伴。' }); return; }
      const answer = await this.choice(actor.name, [{ label: '复活同伴', value: 'revive' }, { label: '离开', value: 'cancel' }], `${actor.description}\n\n复活费用：${moneyText(quote.cost)}`);
      if (answer.value !== 'revive') return;
      if (this.session.money < healerRevivalQuote(this.session).cost) { await this.dialogue({ actor: actor.id, speaker: actor.name, text: '金币不足，无法治疗受伤的灵魂。' }); return; }
      revive();
      this.manualCheckpoint = true;
    });
  }

  visitInnkeeper(actor: ActorDefinition, quote: InnRestQuote, rest: () => void): Promise<boolean> {
    return this.run(async () => {
      if (this.session.money < quote.cost) { await this.dialogue({ actor: actor.id, speaker: actor.name, text: '您的金币不足。' }); return; }
      const description = `${actor.description ? `${actor.description}\n\n` : ''}休息费用：${moneyText(quote.cost)}`;
      const answer = await this.choice('是否现在休息？', [{ label: '休息', value: 'rest' }, { label: '离开', value: 'cancel' }], description);
      if (answer.value !== 'rest') return;
      rest();
      this.manualCheckpoint = true;
    });
  }
  interact(entity: EntityPlacement, actor: ActorDefinition): Promise<boolean> {
    return this.run(async () => {
      const map = this.session.storyWorld.currentLocation?.map;
      // 上报「交互发生在哪个对象上」时用对象自己的角色键，事件侧就能按角色匹配：原版的
      // `current_object` 条件（EVTSYSTEM_nObjectType/nObjectID）正是这个意思。条件那一侧还没接
      // （复刻里这些交互对象尚未落地，见 findings 117），这里先把对象身份如实带上。
      if (await this.notify('interaction', entity.actor, map, entity.id)) return;
      // 原版按键交互先走 `EVTSYSTEM_DoCheckAllEvent(2)`（`near_npc_field`），命中后直接结束本轮交互，
      // 不再落入普通任务槽对话或闲聊。
      const near = this.session.nearEvent(entity, map);
      if (near && this.allowsAutomaticEvent(near) && await this.approach(near, entity, map)) return;
      if (entity.objective) {
        if (!this.session.canInteract(entity.objective, entity.id)) await this.dialogue({ actor: entity.actor, speaker: actor.name, text: '现在没有需要在这里完成的任务。' });
        else if (entity.afterInteractScript) await this.script(entity.afterInteractScript);
        else { this.session.interact(entity.objective, entity.id); this.manualCheckpoint = true; }
        return;
      }
      await this.talk(entity, actor);
      // 说完这句话交互本身就算数：进行中任务里指到这个 NPC（它的 `actor`）的对话／交互目标
      // 各记一次。中途取消或失败抛出的这一行到不了，目标不会被提前消耗。
      this.session.interact(entity.actor, entity.id, entity.characterId);
      if(entity.id.startsWith('quest-target:')){this.projectionPending=true;await this.project(this.manual.signal,false);this.manualCheckpoint=true;}
    });
  }
  /** 跟一个 NPC 说话：有任务按发布者状态走接取／交付／追进度，没有就说一句闲话。 */
  private async talk(entity: EntityPlacement, actor: ActorDefinition): Promise<void> {
    // 原版 NPC 交互只执行任务槽 0：待交付独占，其次第一条可接主线，再次支线，最后进行中。
    // 不提供任务选择列表（`NPCSYSTEM_MakeFunctionList` 命中即返回，`ExeCurrentNpcTask` 只读槽 0）。
    const quest = this.session.npcQuestSlot(entity.actor, entity.characterId);
    if (!quest) {
      // 没有闲话内容就不弹窗，避免所有无台词 NPC 都说同一句兜底话。
      const text=entity.hint||actor.description;
      if(!text)return;
      await this.dialogue({ actor: entity.actor, speaker: entity.name ?? actor.name, text });
      return;
    }
    const status = this.session.status(quest.id);
    if (quest.interactionEvent) {
      const event = this.campaign.events.find(event => event.id === quest.interactionEvent)!;
      await this.approach(event, entity, this.session.storyWorld.currentLocation?.map);
      return;
    }
    if (status === 'available') {
      if (quest.offerScript) await this.script(quest.offerScript);
      else { this.session.accept(quest.id); this.manualCheckpoint = true; await this.notice('start', quest); }
    } else if (status === 'ready') {
      await this.settle(quest);
      // 有交付脚本时由脚本里的 quest-popup 负责提示，避免同一个窗弹两次。
      if (!quest.completeScript) { this.manualCheckpoint = true; await this.notice('complete', quest); }
    } else await this.dialogue({ actor: entity.actor, speaker: actor.name, text: quest.progressText });
  }
  /** 剧情脚本之外的接取/交付提示：与 `present()` 的 quest-popup 动作同一套窗口。 */
  private async notice(kind: 'start' | 'complete', quest: CampaignQuest): Promise<void> {
    // 日志外任务照常结算，但不弹任务面板；它们本来就不进任务日志。
    if (quest.journal === false) return;
    const signal = this.context?.signal ?? this.manual.signal;
    signal.throwIfAborted();
    this.confirming = true;
    try { await this.ui.questPopup(kind, quest, kind === 'complete' ? this.session.rewardReceiptFor(quest.id) : undefined, signal); }
    finally { this.confirming = false; }
  }
  /**
   * 交付一个待交付的任务。批量接入的任务没有交付演出，交互一次就直接结算，否则它们永远停在
   * 待交付状态——演出只是包装，任务状态本身才是玩家能推进的东西。
   */
  private async settle(quest: CampaignQuest): Promise<void> {
    if (quest.completeScript) await this.script(quest.completeScript);
    else this.session.complete(quest.id);
  }
}
