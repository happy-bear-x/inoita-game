import type { CampaignQuest } from './campaign.ts';
import type { ChoiceOption, DialogueLine, QuestRewardReceipt } from './content.ts';
import type { Session } from './session.ts';
import type { StoryNode } from './story-graph.ts';
import { pendingEntranceAliases, type PerformanceAction, type StoryPresentationPort, type StoryStage, type StoryStageSnapshot } from './story-performance.ts';
import type { StoryPlaybackContext } from './story-runtime.ts';

export interface StoryUI {
  dialogue(line: DialogueLine, signal?: AbortSignal): Promise<void>;
  choice(prompt: string, options: ChoiceOption[], description?: string, signal?: AbortSignal): Promise<ChoiceOption>;
  questPopup(kind: 'start' | 'complete', quest: CampaignQuest, reward?: QuestRewardReceipt, signal?: AbortSignal): Promise<void>;
  closeDialogue(): void;
  skipDialogue(): void;
}

export type StorySkipPhase =
  | 'requested'
  | 'logic-complete'
  | 'world-ready'
  | 'released'
  | 'choice'
  | 'quest-popup'
  | 'cancelled'
  | 'assets-start'
  | 'assets-ready'
  | 'portraits-ready'
  | 'sounds-ready'
  | 'outfit-ready'
  | 'objects-ready';

/** 手动触发时把“沿用当前地图”的舞台改成明确地图；自然触发传 undefined，保持原行为。 */
function withMapOverride(action: PerformanceAction, map: string): PerformanceAction {
  if (action.type === 'stage' && action.mapFromWorld) return { ...action, mapFromWorld: false, map };
  if (action.type === 'parallel') {
    let changed = false;
    const actions = action.actions.map(child => {
      const next = withMapOverride(child, map);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...action, actions } : action;
  }
  return action;
}

export interface StoryPresentationHost {
  readonly session: Session;
  readonly ui: StoryUI;
  readonly presentation?: StoryPresentationPort;
  readonly onPresentationStarted?: () => void;
  readonly onSkipProgress?: (phase: StorySkipPhase) => void;
}

/** Owns stage presentation lifecycle, skip gating, and UI dialogue/choice/popup execution. */
export class StoryPresentationDriver {
  private readonly host: StoryPresentationHost;
  private skipping = false;
  private choosing = false;
  private confirming = false;
  private presenting = false;
  private presentationRun?: string;
  private presentationStarted = false;
  private rollbackPresentation = false;
  private skipRequest = new AbortController();
  /** 手动触发的地图覆盖只作用于这次运行的第一张动态舞台，之后跟随真实切图。 */
  private mapOverrideRun?: string;

  constructor(host: StoryPresentationHost) {
    this.host = host;
  }

  get isSkipping(): boolean { return this.skipping; }
  get isPresenting(): boolean { return this.presenting; }
  get runId(): string | undefined { return this.presentationRun; }
  get skipSignal(): AbortSignal { return this.skipRequest.signal; }
  get awaitingModal(): boolean { return this.choosing || this.confirming; }

  resetPlayback(): void {
    this.skipping = false;
    this.skipRequest = new AbortController();
    this.mapOverrideRun = undefined;
  }

  resetStarted(): void {
    this.presentationStarted = false;
  }

  requestSkip(): void {
    if (!this.skipping) this.host.onSkipProgress?.('requested');
    this.skipping = true;
    this.skipRequest.abort();
    this.host.ui.skipDialogue();
  }

  markRollback(): void {
    this.rollbackPresentation = this.presenting;
  }

  markPresentationStarted(): void {
    if (this.presentationStarted) return;
    this.presentationStarted = true;
    this.host.onPresentationStarted?.();
  }

  getWorldChanges() {
    return this.presenting ? this.host.presentation?.getWorldChanges?.() ?? [] : [];
  }

  getBaselineLocation() {
    return this.presenting ? this.host.presentation?.getBaselineLocation?.() : undefined;
  }

  getStageState(): StoryStageSnapshot | undefined {
    return this.host.presentation?.getStageState?.();
  }

  committed(): void {
    this.host.presentation?.committed?.();
  }

  async finishCommitted(signal: AbortSignal): Promise<void> {
    if (this.presenting) await this.host.presentation!.finish(true, signal);
  }

  async beginRunStage(stage: StoryStage | undefined, runId: string, signal: AbortSignal): Promise<void> {
    await this.host.presentation?.begin(signal, stage, undefined, false, this.skipRequest.signal);
    this.presenting = !!this.host.presentation;
    if (this.presenting) {
      this.presentationRun = runId;
      this.markPresentationStarted();
    }
  }

  async restoreStage(stage: StoryStageSnapshot, runId: string | undefined, signal: AbortSignal): Promise<void> {
    await this.host.presentation?.restoreStage?.(stage, signal);
    this.presenting = true;
    this.presentationRun = runId;
  }

  async releaseTravelStage(): Promise<void> {
    if (!this.presenting) return;
    await this.host.presentation?.release?.();
    this.presenting = false;
    this.presentationRun = undefined;
  }

  async teardown(): Promise<void> {
    try {
      if (this.rollbackPresentation) {
        this.rollbackPresentation = false;
        await this.host.presentation?.finish(false);
      }
    } finally {
      try {
        await this.host.presentation?.release?.();
      } finally {
        this.presenting = false;
        this.presentationRun = undefined;
      }
    }
  }

  clearInteractiveState(): void {
    this.choosing = false;
    this.confirming = false;
    this.host.ui.closeDialogue();
  }

  waitSkippable(work: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const skip = this.skipRequest.signal;
    if (skip.aborted) {
      void work.catch(() => {});
      return Promise.resolve(false);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const clean = () => {
        signal.removeEventListener('abort', abort);
        skip.removeEventListener('abort', skipped);
      };
      const done = (completed: boolean) => {
        if (settled) return;
        settled = true;
        clean();
        resolve(completed);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        clean();
        reject(error);
      };
      const abort = () => fail(signal.reason ?? new DOMException('cancelled', 'AbortError'));
      const skipped = () => done(false);
      signal.addEventListener('abort', abort, { once: true });
      skip.addEventListener('abort', skipped, { once: true });
      work.then(() => done(true), fail);
    });
  }

  async dialogue(line: DialogueLine, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.skipping) return;
    const skip = this.skipRequest.signal;
    if (skip.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort(signal.aborted ? signal.reason : skip.reason);
    signal.addEventListener('abort', abort, { once: true });
    skip.addEventListener('abort', abort, { once: true });
    try {
      await this.host.ui.dialogue(line, controller.signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!skip.aborted) throw error;
      this.host.ui.closeDialogue();
    } finally {
      signal.removeEventListener('abort', abort);
      skip.removeEventListener('abort', abort);
    }
  }

  private async flushStageBehindBackdrop(signal: AbortSignal, skipped: boolean): Promise<void> {
    const presentation = this.host.presentation;
    if (!presentation?.flushStage) return;
    try {
      if (skipped) {
        this.host.ui.closeDialogue();
        presentation.setBackdrop?.(true);
      }
      await presentation.flushStage(signal);
    } finally {
      if (skipped) {
        try { presentation.setBackdrop?.(false); } catch { /* preserve original error */ }
      }
    }
  }

  async choice(prompt: string, options: ChoiceOption[], description: string | undefined, signal: AbortSignal): Promise<ChoiceOption> {
    const skipped = this.skipping;
    signal.throwIfAborted();
    this.skipping = false;
    this.skipRequest = new AbortController();
    this.choosing = true;
    try {
      this.host.onSkipProgress?.('logic-complete');
      await this.flushStageBehindBackdrop(signal, skipped);
      this.host.onSkipProgress?.('world-ready');
      this.host.onSkipProgress?.('choice');
      const option = await this.host.ui.choice(prompt, options, description, signal);
      signal.throwIfAborted();
      return option;
    } finally {
      this.choosing = false;
    }
  }

  async showQuestNotice(kind: 'start' | 'complete', quest: CampaignQuest, signal: AbortSignal): Promise<void> {
    if (quest.journal === false) return;
    signal.throwIfAborted();
    this.confirming = true;
    try {
      await this.host.ui.questPopup(kind, quest, kind === 'complete' ? this.host.session.rewardReceiptFor(quest.id) : undefined, signal);
    } finally {
      this.confirming = false;
    }
  }

  private async perform(
    action: PerformanceAction,
    signal: AbortSignal,
    runId: string,
    pendingEntrances?: readonly string[],
  ): Promise<void> {
    signal.throwIfAborted();
    const presentation = this.host.presentation;
    if (!presentation) throw new Error('剧情演出尚未装配');
    let drawingFirstStage = false;
    if (!this.presenting && action.type !== 'sound' && action.type !== 'music') {
      const firstStage = action.type === 'stage';
      const declaredStage = firstStage && !action.mapFromWorld ? action : undefined;
      await presentation.begin(
        signal,
        declaredStage,
        action.type === 'fade' && action.opacity === 1 && action.durationMs === 0 ? { opacity: action.opacity, color: action.color } : undefined,
        firstStage,
        this.skipRequest.signal,
      );
      this.presenting = true;
      this.presentationRun = runId;
      drawingFirstStage = firstStage;
      if (!drawingFirstStage) this.markPresentationStarted();
    }
    this.host.ui.closeDialogue();
    const playback = { signal, skipSignal: this.skipRequest.signal };
    if (action.type === 'parallel') {
      if (presentation.parallel) await presentation.parallel(action.actions, playback);
      else await Promise.all(action.actions.map(child => this.perform(child, signal, runId)));
    } else {
      await presentation.execute(action, playback, pendingEntrances);
    }
    if (drawingFirstStage) this.markPresentationStarted();
  }

  async present(node: StoryNode, context: StoryPlaybackContext): Promise<{ choice?: string; stage?: StoryStageSnapshot }> {
    let value: string | undefined;
    if (context.mapOverride && this.mapOverrideRun !== context.runId) this.mapOverrideRun = context.runId;
    let appliedMapOverride = false;
    const actions = context.mapOverride && this.mapOverrideRun === context.runId
      ? node.presentation.map(action => {
        if (action.type === 'dialogue' || action.type === 'choice' || action.type === 'quest-popup') return action;
        const next = withMapOverride(action, context.mapOverride!);
        if (next !== action) appliedMapOverride = true;
        return next;
      })
      : node.presentation;
    if (appliedMapOverride) this.mapOverrideRun = undefined;
    for (let index = 0; index < actions.length; index++) {
      const action = actions[index]!;
      context.signal.throwIfAborted();
      if (action.type === 'dialogue') {
        this.markPresentationStarted();
        await this.dialogue(action, context.signal);
      } else if (action.type === 'choice') {
        this.markPresentationStarted();
        const option = await this.choice(action.prompt, action.options, action.description, context.signal);
        value = option.value;
        for (const line of option.lines ?? []) await this.dialogue(line, context.signal);
      } else if (action.type === 'quest-popup') {
        const quest = this.host.session.definition(action.quest);
        if (!quest) throw new Error(`任务不存在：${action.quest}`);
        if (quest.journal === false) continue;
        this.markPresentationStarted();
        const receipt = action.kind === 'complete' ? this.host.session.rewardReceiptFor(quest.id) : undefined;
        if (action.kind === 'complete' && !receipt) throw new Error(`任务尚未结算，无法展示奖励：${quest.id}`);
        this.confirming = true;
        try {
          this.host.onSkipProgress?.('logic-complete');
          await this.flushStageBehindBackdrop(context.signal, this.skipping);
          this.host.onSkipProgress?.('world-ready');
          this.host.onSkipProgress?.('quest-popup');
          await this.host.ui.questPopup(action.kind, quest, receipt, context.signal);
        } finally {
          this.confirming = false;
        }
      } else {
        const pending = action.type === 'stage' ? pendingEntranceAliases(node.presentation.slice(index + 1)) : undefined;
        await this.perform(action, context.signal, context.runId, pending);
      }
    }
    return { choice: value, stage: this.presenting ? this.getStageState() : undefined };
  }
}
