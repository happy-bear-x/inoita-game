import type { Campaign } from './campaign.ts';
import type { ActorDefinition, EntityPlacement, StoryTrigger, TravelDestination } from './content.ts';
import { reportDomainError } from './domain-diagnostics.ts';
import type { InnRestQuote } from './inns.ts';
import type { Session, StoryCommitReceipt } from './session.ts';
import { storyCommitCommands } from './story-commit.ts';
import { StoryEventWatcher } from './story-event-watcher.ts';
import type { StoryCommand, StoryEvent, StoryNode, StoryTriggerSource } from './story-graph.ts';
import { runEntityInteraction, runHealerVisit, runInnkeeperVisit, type StoryNpcInteractionHost } from './story-npc-interactions.ts';
import type { StoryPresentationPort, StoryStage, StoryStageSnapshot } from './story-performance.ts';
import type { StoryPreparationCursor } from './story-preparation.ts';
import { StoryPresentationDriver, type StorySkipPhase, type StoryUI } from './story-presentation-driver.ts';
import { StoryRuntime, type StoryNodeCommit, type StoryOccurrence, type StoryPlaybackContext } from './story-runtime.ts';

export type { StorySkipPhase, StoryUI } from './story-presentation-driver.ts';

/** 只接受不倒退的接管通知：旧的 false 或更旧的 true 直接丢弃。 */
export function acceptsTakeover(busy: boolean, takeover: number, current: number): boolean {
  return busy ? takeover >= current : takeover === current;
}

export interface StoryWorldPort {
  normalize?(signal: AbortSignal): void | Promise<void>;
  prepare?(commands: readonly StoryCommand[], signal: AbortSignal, stage?: StoryStage, script?: string, cursor?: StoryPreparationCursor): void | Promise<void>;
  prefetch?(scripts: readonly string[], signal: AbortSignal): void | Promise<void>;
  capture(): unknown;
  restore(snapshot: unknown, signal: AbortSignal): Promise<void>;
  project(stage: StoryStageSnapshot | undefined, signal: AbortSignal): Promise<void>;
  checkpoint(): void;
  settle?(): void | Promise<void>;
}

interface PlaybackBaseline {
  world?: unknown;
  stage?: StoryStageSnapshot;
}

/** Coordinates story script presentation before atomic commit to session and world state. */
export class StoryDirector {
  private readonly campaign: Campaign;
  private readonly session: Session;
  private readonly onLock: (locked: boolean) => void;
  private readonly world?: StoryWorldPort;
  private readonly eventWatcher: StoryEventWatcher;
  private readonly driver: StoryPresentationDriver;
  readonly runtime: StoryRuntime;

  private manualBusy = false;
  private manualPlayed = false;
  private manualCheckpoint = false;
  private deferManualTriggers = false;
  private manual = new AbortController();
  private readonly deferredTriggers: (() => void)[] = [];
  private readonly deferredAutomaticRuns: (() => void)[] = [];
  private automaticTriggersDeferred = false;
  private triggersHeld = false;
  private automaticEventFilter?: (event: StoryEvent) => boolean;
  private context?: StoryPlaybackContext;
  private locked = false;
  private runtimeBusy = false;
  private takeover = 0;
  private cleanup: Promise<void> = Promise.resolve();
  private recovery?: PlaybackBaseline;
  private restoring = false;
  private applied?: { runId: string; receipt: StoryCommitReceipt };
  private restorationVersion: number;
  private observedVisitorReleaseRevision = 0;
  private visitorProjectionPending = false;
  private disposed = false;
  private unsubscribe: () => void;
  private unsubscribeDefeats: () => void;
  private projectionPending = false;
  private completedEventPending?: string;
  private projectionStage?: StoryStageSnapshot;
  private travelPending?: TravelDestination;
  private travelApplied = false;
  private readonly prefetchedScripts = new Set<string>();
  private prefetchedRun?: string;
  private readonly idleWaiters: (() => void)[] = [];

  onTravel?: (destination: TravelDestination, signal: AbortSignal) => void | Promise<void>;
  onError?: (error: unknown, retry: () => Promise<boolean>) => void;
  onPresentationStarted?: () => void;
  onSkipProgress?: (phase: StorySkipPhase) => void;
  onEventCompleted?: (eventId: string) => void;

  constructor(
    campaign: Campaign,
    session: Session,
    ui: StoryUI,
    onLock: (locked: boolean) => void,
    presentation?: StoryPresentationPort,
    world?: StoryWorldPort,
  ) {
    this.campaign = campaign;
    this.session = session;
    this.onLock = onLock;
    this.world = world;
    this.eventWatcher = new StoryEventWatcher(campaign);
    const director = this;
    this.driver = new StoryPresentationDriver({
      session,
      ui,
      presentation,
      get onPresentationStarted() { return director.onPresentationStarted; },
      get onSkipProgress() { return director.onSkipProgress; },
    });
    this.restorationVersion = session.restorationVersion;
    this.observedVisitorReleaseRevision = session.visitorReleaseRevision;
    this.runtime = this.createRuntime(campaign);
    this.unsubscribeDefeats = session.subscribeDefeats(enemy => {
      void this.notify('battle', 'defeat:' + enemy, session.storyWorld.currentLocation?.map).catch(error => {
        this.notifyError(error);
      });
    });
    this.runtime.restore(session.runtimeState);
    this.projectionPending = session.runtimeState.runs.some(run => run.status === 'running');
    this.observeChanges(false);
    this.unsubscribe = session.subscribe(() => this.handleSessionUpdate());
  }

  private createRuntime(campaign: Campaign): StoryRuntime {
    return new StoryRuntime(campaign, {
      currentMap: () => this.session.storyWorld.currentLocation?.map,
      executionContext: () => ({ mapVisit: this.session.storyWorld.visit, skipping: this.driver.isSkipping }),
      prepare: (node, context) => this.prepare(node, context),
      capture: () => {
        this.session.adoptRuntime(this.runtime.snapshot());
        this.session.beginPerformanceLog();
        return { world: this.world?.capture(), stage: this.driver.getStageState() } satisfies PlaybackBaseline;
      },
      present: (node, context) => this.driver.present(node, context),
      finish: context => this.driver.finishCommitted(context.signal),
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
          if (applied && applied.runId === context.runId) applied.receipt.rollback();
          this.session.rollbackPerformanceLog();
        } finally {
          this.restorationVersion = this.session.restorationVersion;
          this.restoring = false;
        }
        this.recovery = baseline as PlaybackBaseline;
        this.driver.markRollback();
      },
      evaluate: condition => this.session.evaluateCondition(condition),
      validOccurrence: occurrence =>
        (!occurrence.map || !this.session.storyWorld.currentLocation || occurrence.map === this.session.storyWorld.currentLocation.map)
        && (occurrence.mapVisit === undefined || occurrence.mapVisit === this.session.storyWorld.visit),
      activeEncounters: () => {
        const active = new Map<string, { map: string; status: string; spawns: readonly { id: string; enemyId: string }[] }>();
        for (const encounter of this.session.storyWorld.activeEncounters) active.set(encounter.id, encounter);
        return active;
      },
      isEncounterSpawnDefeated: (encounterId, spawnId) => this.session.isEncounterSpawnDefeated(encounterId, spawnId),
      eventAllowed: event => this.allowsAutomaticEvent(event),
      onBusy: (busy, takeover) => {
        if (!acceptsTakeover(busy, takeover, this.takeover)) return;
        this.takeover = takeover;
        this.runtimeBusy = busy;
        if (busy) {
          if (!this.manualBusy) this.driver.resetPlayback();
          this.setLocked(true);
        } else if (!this.manualBusy) {
          this.release(takeover);
        }
      },
    });
  }

  private handleSessionUpdate(): void {
    const session = this.session;
    if (this.restoring || this.restorationVersion !== session.restorationVersion) {
      if (!this.restoring) {
        this.restorationVersion = session.restorationVersion;
        this.deferredTriggers.length = 0;
        this.deferredAutomaticRuns.length = 0;
        this.deferManualTriggers = false;
        this.runtime.restore(session.runtimeState);
        this.recovery = undefined;
        this.completedEventPending = undefined;
        this.projectionPending = session.runtimeState.runs.some(run => run.status === 'running');
        this.projectionStage = undefined;
        this.travelPending = undefined;
        this.travelApplied = false;
      }
      this.observeChanges(false);
      this.observedVisitorReleaseRevision = session.visitorReleaseRevision;
      return;
    }
    this.observeChanges(true);
    if (session.visitorReleaseRevision !== this.observedVisitorReleaseRevision) {
      this.observedVisitorReleaseRevision = session.visitorReleaseRevision;
      if (this.busy || this.projectionPending) this.visitorProjectionPending = true;
      else this.queueProjection();
    }
  }

  private notifyError(error: unknown): void {
    if (this.onError) this.onError(error, () => this.retry());
    else reportDomainError(error);
  }

  private observeChanges(dispatch: boolean): void {
    const changes = this.eventWatcher.collectChanges(this.session);
    if (!dispatch || !changes.length || this.triggersHeld) return;
    const version = this.session.restorationVersion;
    const run = () => queueMicrotask(() => {
      if (this.disposed || this.triggersHeld || this.session.restorationVersion !== version) return;
      for (const change of changes) {
        const candidates = this.eventWatcher.candidates(change.source, change.key);
        if (!candidates.length) continue;
        this.triggerAfterManual(() => {
          const map = candidates.some(event => event.map !== undefined)
            ? this.session.storyWorld.currentLocation?.map
            : undefined;
          void this.notify(change.source, change.key, map).catch(error => this.notifyError(error));
        });
      }
    });
    if (this.automaticTriggersDeferred) this.deferredAutomaticRuns.push(run);
    else run();
  }

  get busy(): boolean { return this.manualBusy || this.runtimeBusy || this.locked; }
  get canSkip(): boolean { return this.busy && !this.driver.awaitingModal && !(this.context?.signal ?? this.manual.signal).aborted; }
  skip(): void { if (this.canSkip) this.driver.requestSkip(); }

  /** 等当前演出与排队中的触发全部结束；切换地图前用它保证旧图剧情先演完。 */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }
  private releaseIdleWaiters(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private setLocked(value: boolean): void {
    if (this.locked === value) return;
    this.locked = value;
    this.onLock(value);
    if (!value && !this.busy) this.releaseIdleWaiters();
  }

  private release(expectedTakeover?: number): void {
    this.cleanup = this.cleanup.catch(() => {}).then(async () => {
      try {
        await this.driver.teardown();
      } finally {
        if (!this.manualBusy && !this.runtimeBusy
          && (expectedTakeover === undefined || expectedTakeover === this.takeover)) {
          this.context = undefined;
          this.driver.clearInteractiveState();
          this.setLocked(false);
          this.onSkipProgress?.('released');
          if (this.visitorProjectionPending && !this.disposed) {
            this.visitorProjectionPending = false;
            this.projectionPending = true;
            if (this.manual.signal.aborted) this.manual = new AbortController();
            try {
              await this.project(this.manual.signal, false);
            } catch (error) {
              this.notifyError(error);
            }
          }
        }
      }
    });
    void this.cleanup.catch(() => {});
  }

  cancel(): void {
    this.onSkipProgress?.('cancelled');
    this.deferredTriggers.length = 0;
    this.deferManualTriggers = false;
    this.manual.abort();
    this.runtime.cancel();
    this.driver.clearInteractiveState();
    if (!this.runtimeBusy && !this.manualBusy) this.release();
  }

  dispose(): void {
    this.disposed = true;
    this.deferredTriggers.length = 0;
    this.deferredAutomaticRuns.length = 0;
    this.automaticEventFilter = undefined;
    this.unsubscribe();
    this.unsubscribeDefeats();
    this.cancel();
    this.releaseIdleWaiters();
  }

  private async request(result: Promise<boolean>): Promise<boolean> {
    this.driver.resetStarted();
    try {
      const played = await result;
      await this.cleanup;
      if (played) {
        if (this.manualBusy) this.manualPlayed = true;
        else {
          await this.world?.settle?.();
          this.world?.checkpoint?.();
        }
      }
      return played;
    } catch (error) {
      try { await this.cleanup; } catch { /* preserve original playback failure */ }
      throw error;
    }
  }

  private async prepare(node: StoryNode, context: StoryPlaybackContext): Promise<void> {
    await this.cleanup.catch(() => {});
    context.signal.throwIfAborted();
    this.context = context;
    if (this.driver.isPresenting && this.driver.runId !== undefined && this.driver.runId !== context.runId) {
      this.release();
      await this.cleanup;
    }
    context.signal.throwIfAborted();
    if (this.prefetchedRun !== context.runId) {
      this.prefetchedRun = context.runId;
      this.prefetchedScripts.clear();
    }
    const script = this.runtime.runScript(context.runId);
    if (script && !this.prefetchedScripts.has(script)) {
      this.prefetchedScripts.add(script);
      const work = (this.world?.prefetch?.([script], context.signal) ?? Promise.resolve()).catch(error => {
        if (this.prefetchedRun === context.runId) this.prefetchedScripts.delete(script);
        throw error;
      });
      await this.driver.waitSkippable(work, context.signal);
      context.signal.throwIfAborted();
    }
    await this.recover(context.signal);
    await this.world?.normalize?.(context.signal);
    const run = this.runtime.snapshot().runs.find(candidate => candidate.id === context.runId);
    const preparation = this.world?.prepare?.(
      node.commands,
      context.signal,
      context.stage,
      script,
      run ? { node: run.cursor, stack: run.stack ?? [] } : undefined,
    );
    if (preparation) await this.driver.waitSkippable(preparation, context.signal);
    context.signal.throwIfAborted();
    if (context.stage && (node.stage || !this.driver.isPresenting)) {
      await this.driver.beginRunStage(context.stage, context.runId, context.signal);
    }
  }

  private async recover(signal: AbortSignal): Promise<void> {
    await this.cleanup.catch(() => {});
    signal.throwIfAborted();
    if (this.recovery) {
      const recovery = this.recovery;
      if (recovery.world !== undefined) await this.world?.restore(recovery.world, signal);
      if (recovery.stage) await this.driver.restoreStage(recovery.stage, this.context?.runId, signal);
      this.recovery = undefined;
    }
    await this.project(signal, !this.runtime.snapshot().runs.some(run => run.status === 'running'));
    this.notifyCompletedEvent();
  }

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

  private apply(commit: StoryNodeCommit): void {
    const heroStats = this.session.hero?.player ?? this.session.player;
    const commands = storyCommitCommands(
      commit,
      this.session.storyWorld,
      this.driver.getWorldChanges(),
      memberId => !!this.session.party?.get(memberId),
      {
        baselineLocation: this.driver.getBaselineLocation(),
        controlledMemberId: this.session.party?.controlledId,
        heroHealth: heroStats ? { health: heroStats.health, maxHealth: heroStats.maxHealth } : undefined,
      },
    );
    const run = commit.checkpoint.runs.find(candidate => candidate.id === commit.runId);
    const stage = commit.stage ?? run?.stage;
    const explicitTravel = commit.commands.flatMap(command =>
      command.type === 'travel'
        ? [command.destination]
        : command.type === 'world' && command.command.kind === 'travel' ? [command.command.destination] : [],
    )[0];
    const receipt = this.session.applyStoryCommands(commands, commit.checkpoint, { deferFinalize: true });
    this.applied = { runId: commit.runId, receipt };
    if (commands.some(command => ['world', 'travel', 'encounter', 'party-join', 'party-leave', 'party-control', 'equip', 'unequip-destroy', 'health', 'mana'].includes(command.type))) {
      this.projectionPending = true;
      this.projectionStage = stage;
    }
    if (explicitTravel) {
      this.travelPending = explicitTravel;
      this.travelApplied = false;
    }
  }

  private commit(commit: StoryNodeCommit): void {
    this.session.adoptRuntime(commit.checkpoint);
    this.driver.committed();
    const applied = this.applied;
    if (applied) {
      this.applied = undefined;
      applied.receipt.finalize();
    }
    this.session.commitPerformanceLog();
  }

  private queueProjection(): void {
    this.projectionPending = true;
    if (this.manual.signal.aborted) this.manual = new AbortController();
    this.cleanup = this.cleanup.catch(() => {}).then(() => this.project(this.manual.signal, false));
    void this.cleanup.catch(error => this.notifyError(error));
  }

  private async project(signal: AbortSignal, checkpointAfter = false): Promise<void> {
    if (!this.projectionPending && !this.travelPending) return;
    signal.throwIfAborted();
    if (this.travelPending && !this.travelApplied) {
      await this.onTravel?.(this.travelPending, signal);
      this.travelApplied = true;
    }
    await this.world?.project(this.projectionStage, signal);
    signal.throwIfAborted();
    if (this.travelPending) await this.driver.releaseTravelStage();
    this.projectionPending = false;
    this.projectionStage = undefined;
    this.travelPending = undefined;
    this.travelApplied = false;
    if (checkpointAfter && !this.runtime.snapshot().runs.some(run => run.status === 'running')) {
      this.world?.checkpoint();
    }
  }

  private occurrence(source: StoryTriggerSource, key?: string, map?: string, entity?: string): StoryOccurrence {
    const state = this.runtime.snapshot();
    const sequence = Math.max(
      state.sequence,
      ...state.occurrenceSequences.map(([, value]) => value),
      ...state.pendingOccurrences.map(value => value.occurrence.sequence),
      0,
    ) + 1;
    return { id: `${source}:${sequence}`, sequence, source, key, map, entity, ...(map ? { mapVisit: this.session.storyWorld.visit } : {}) };
  }

  healthChanged(enemy: string, before: number, after: number, maximum: number, source?: { id: string; map: string; x: number; y: number }): boolean {
    if (this.disposed) return false;
    return this.eventWatcher.checkHealthChanged(enemy, before, after, maximum, source, {
      session: this.session,
      runtime: this.runtime,
      allowsAutomaticEvent: event => this.allowsAutomaticEvent(event),
      queueProjection: () => this.queueProjection(),
      notifyBattle: (key, map) => {
        void this.notify('battle', key, map).catch(error => this.notifyError(error));
      },
    });
  }

  private triggerAfterManual(run: () => void): void {
    if (!this.manualBusy && !this.deferManualTriggers) {
      run();
      return;
    }
    this.deferredTriggers.push(run);
  }

  private flushDeferredTriggers(): void {
    this.deferManualTriggers = false;
    for (const run of this.deferredTriggers.splice(0)) run();
  }

  holdTriggers(): void {
    this.triggersHeld = true;
    this.deferredTriggers.length = 0;
    this.deferredAutomaticRuns.length = 0;
  }
  releaseTriggers(): void { this.triggersHeld = false; }

  /** 打开菜单手动存档时暂挂自动剧情，菜单关闭后再补演，避免剧情在存档界面背后起演。 */
  deferAutomaticTriggers(): void { this.automaticTriggersDeferred = true; }
  resumeAutomaticTriggers(): void {
    if (!this.automaticTriggersDeferred) return;
    this.automaticTriggersDeferred = false;
    for (const run of this.deferredAutomaticRuns.splice(0)) run();
  }
  setAutomaticEventFilter(filter?: (event: StoryEvent) => boolean): void { this.automaticEventFilter = filter; }
  allowsAutomaticEvent(event: StoryEvent): boolean { return this.automaticEventFilter?.(event) !== false; }

  notify(source: StoryTriggerSource, key?: string, map?: string, entity?: string): Promise<boolean> {
    if (this.disposed || this.triggersHeld) return Promise.resolve(false);
    return this.request(this.runtime.dispatch(this.occurrence(source, key, map, entity)));
  }

  start(): Promise<boolean> { return this.notify('start'); }
  enterMap(map: string): Promise<boolean> { return this.notify('map-entry', map, map); }

  approach(event: StoryEvent, entity: Pick<EntityPlacement, 'actor' | 'characterId' | 'id'>, map?: string): Promise<boolean> {
    if (event.source !== 'near' || event.near !== entity.actor || (event.nearCharacterId && event.nearCharacterId !== entity.characterId)) {
      return Promise.resolve(false);
    }
    return this.notify('near', event.id, map, entity.id);
  }

  enterRegion(id: string, map: string): Promise<boolean> {
    return this.notify('region', this.campaign.events.find(event => event.id === id)?.key ?? id, map);
  }

  async retry(): Promise<boolean> {
    const retryManual = this.deferManualTriggers && !this.manualBusy;
    if (retryManual) await this.cleanup.catch(() => { this.release(); return this.cleanup; });
    const played = await this.request(this.runtime.resume());
    if (retryManual) this.flushDeferredTriggers();
    return played;
  }

  encounterResult(id: string, outcome: string, resultId: string): Promise<boolean> {
    const waiting = this.runtime.snapshot().runs.some(run => run.status === 'waiting' && run.waiting?.encounter === id);
    if (waiting) return this.request(this.runtime.encounterResult(id, outcome, resultId));
    const encounter = this.session.storyWorld.encounter(id);
    if (encounter?.status !== 'active' || (outcome !== 'won' && outcome !== 'lost')) return Promise.resolve(false);
    this.session.applyStoryCommands([{ type: 'world', command: { kind: 'encounter-result', id, result: outcome } }]);
    return Promise.resolve(true);
  }

  /** 手动触发一个事件是否会被接受；`trigger` 用同一判断，调用方可以先问再给结果。 */
  canTrigger(id: string): boolean {
    return !this.triggersHeld && !this.busy && !this.session.flags.has(id);
  }

  trigger(trigger: Pick<StoryTrigger, 'id' | 'script'> & Partial<StoryTrigger>): Promise<boolean> {
    if (!this.canTrigger(trigger.id)) return Promise.resolve(false);
    const event = this.campaign.events.find(candidate => candidate.id === trigger.id);
    if (event) return this.request(this.runtime.start(event.script, event.id));
    return this.request(this.runtime.start(trigger.script)).then(played => {
      if (played) this.session.mark(trigger.id);
      return played;
    });
  }

  async script(name?: string | null): Promise<boolean> {
    return name ? this.request(this.runtime.start(name)) : false;
  }

  async run(work: () => Promise<unknown>): Promise<boolean> {
    if (this.busy || this.disposed || this.deferManualTriggers) return false;
    const manual = new AbortController();
    this.manual = manual;
    this.manualBusy = true;
    this.manualPlayed = false;
    this.manualCheckpoint = false;
    this.deferManualTriggers = true;
    this.driver.resetPlayback();
    this.setLocked(true);
    try {
      try {
        await work();
        manual.signal.throwIfAborted();
      } finally {
        this.manualBusy = false;
        this.release();
        await this.cleanup;
      }
    } catch (error) {
      this.manualPlayed = false;
      this.manualCheckpoint = false;
      if (manual.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        this.flushDeferredTriggers();
        return false;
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

  private npcHost(): StoryNpcInteractionHost {
    const director = this;
    return {
      campaign: director.campaign,
      session: director.session,
      get signal() { return director.context?.signal ?? director.manual.signal; },
      dialogue: line => director.driver.dialogue(line, director.context?.signal ?? director.manual.signal),
      choice: (prompt, options, description) =>
        director.driver.choice(prompt, options, description, director.context?.signal ?? director.manual.signal),
      questNotice: (kind, quest) =>
        director.driver.showQuestNotice(kind, quest, director.context?.signal ?? director.manual.signal),
      notifyInteraction: (actorId, map, entityId) => director.notify('interaction', actorId, map, entityId),
      approach: (event, entity, map) => director.approach(event, entity, map),
      allowsAutomaticEvent: event => director.allowsAutomaticEvent(event),
      script: name => director.script(name),
      markManualCheckpoint: () => { director.manualCheckpoint = true; },
      projectTargetInteraction: async signal => {
        director.projectionPending = true;
        await director.project(signal, false);
      },
    };
  }

  visitHealer(actor: ActorDefinition, revive: () => void): Promise<boolean> {
    return this.run(() => runHealerVisit(this.npcHost(), actor, revive));
  }

  visitInnkeeper(actor: ActorDefinition, quote: InnRestQuote, rest: () => void): Promise<boolean> {
    return this.run(() => runInnkeeperVisit(this.npcHost(), actor, quote, rest));
  }

  interact(entity: EntityPlacement, actor: ActorDefinition): Promise<boolean> {
    return this.run(() => runEntityInteraction(this.npcHost(), entity, actor));
  }
}
