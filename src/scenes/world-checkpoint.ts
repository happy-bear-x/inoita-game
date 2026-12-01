import type { StoryContext } from '../application/ports.ts';
import type { StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import type { WorldMap } from '../domain/content.ts';
import { questNotices, type QuestNoticeState } from '../ui/quest-progress.ts';
import type { WorldCombat } from './world-combat.ts';

const PERIODIC_CHECKPOINT_INTERVAL_MS = 60_000;
const PERIODIC_IDLE_RECHECK_MS = 1_000;

export type CheckpointCaptureReason =
  | 'entry'
  | 'story'
  | 'manual-save'
  | 'legendary-sword'
  | 'periodic'
  | 'gm';

export interface WorldCheckpointHost {
  readonly app: StoryContext;
  readonly map?: WorldMap;
  readonly combat?: WorldCombat;
  readonly stageOccluded: boolean;
  readonly timeNow: number;
  checkpointPending: boolean;
  worldReady(): boolean;
  captureCheckpoint(options?: { reason?: CheckpointCaptureReason }): boolean;
  captureStoryWorld(includeActorAppearance?: boolean): StoryWorldViewSnapshot;
}

/** Policy governing entry, story, and periodic safe-idle checkpoint captures plus quest notices. */
export class WorldCheckpointPolicy {
  private readonly host: WorldCheckpointHost;
  pendingReason: CheckpointCaptureReason = 'entry';
  private waitLogged = false;
  private lastCheckpointAt = 0;
  private nextPeriodicCheckAt = 0;
  private lastCheckpointProgress = '';
  private questStatuses = new Map<string, QuestNoticeState>();
  private questStatusVersion?: number;
  private questRestorationVersion?: number;
  private questNoticesReady = false;

  constructor(host: WorldCheckpointHost) {
    this.host = host;
  }

  reset(pendingOnEntry: boolean): void {
    this.host.checkpointPending = pendingOnEntry;
    this.pendingReason = 'entry';
    this.waitLogged = false;
    this.lastCheckpointAt = 0;
    this.nextPeriodicCheckAt = 0;
    this.lastCheckpointProgress = '';
    this.questStatuses.clear();
    this.questStatusVersion = undefined;
    this.questRestorationVersion = undefined;
    this.questNoticesReady = false;
  }

  clearRuntimeTimers(): void {
    this.questStatuses.clear();
    this.questStatusVersion = undefined;
    this.questRestorationVersion = undefined;
    this.questNoticesReady = false;
    this.lastCheckpointAt = 0;
    this.lastCheckpointProgress = '';
  }

  progressSignature(): string {
    const session = this.host.app.session;
    return [
      this.host.map?.id ?? '',
      session.questBook?.stateVersion ?? 0,
      session.storyWorld?.revision ?? 0,
      session.bag?.revision ?? 0,
      session.money ?? 0,
      session.hero?.level ?? 0,
      session.hero?.player.experience ?? 0,
      session.hero?.statPoints ?? 0,
      session.hero?.skillPoints ?? 0,
      session.skills?.resetVersion ?? 0,
      session.chests?.revision ?? 0,
      session.springs?.usedCount ?? 0,
      session.enemySpawnRevision ?? 0,
      session.party?.activeRevision ?? 0,
      session.party?.groupModifierVersion ?? 0,
      session.party?.ownedCount ?? 0,
      session.party?.rosterSerial ?? 0,
    ].join('|');
  }

  resetPeriodicBaseline(): void {
    const now = this.host.timeNow;
    this.lastCheckpointAt = now;
    this.nextPeriodicCheckAt = now + PERIODIC_CHECKPOINT_INTERVAL_MS;
    this.lastCheckpointProgress = this.progressSignature();
  }

  queuePending(reason: CheckpointCaptureReason): void {
    this.host.checkpointPending = true;
    this.pendingReason = reason;
  }

  shouldRefreshPeriodic(): boolean {
    const host = this.host;
    if (host.app.pressureMode || host.app.storyJumpActive) return false;
    const now = host.timeNow;
    if (now < this.nextPeriodicCheckAt || now - this.lastCheckpointAt < PERIODIC_CHECKPOINT_INTERVAL_MS) return false;
    const signature = this.progressSignature();
    if (signature === this.lastCheckpointProgress) {
      // Idle throtling avoids rebuilding signatures every frame while reacting within 1s of new progress.
      this.nextPeriodicCheckAt = now + PERIODIC_IDLE_RECHECK_MS;
      return false;
    }
    return host.combat?.isHealthyForPeriodicCheckpoint !== false;
  }

  captureCheckpoint(options: { reason?: CheckpointCaptureReason } = {}): boolean {
    const host = this.host;
    if (host.app.pressureMode || host.app.storyJumpActive) return false;
    const reason = options.reason ?? 'story';
    const waitingOnMap = host.map
      ? (host.app.session.hasWaitingEncounterOnMap?.(host.map.id) ?? host.app.session.hasWaitingStoryRun)
      : host.app.session.hasWaitingStoryRun;
    if (host.app.checkpoint.available && waitingOnMap) {
      if (!this.waitLogged) {
        this.waitLogged = true;
        globalThis.storyDiagnostics?.record('checkpoint-kept-waiting-encounter', { map: host.map?.id });
      }
      return false;
    }
    this.waitLogged = false;
    if (!host.worldReady() || !host.combat) return false;
    const hasRunningRun = host.app.session.runtimeState?.runs?.some(run => run.status === 'running') === true;
    if ((host.stageOccluded || host.app.director?.busy || hasRunningRun) && (host.app.checkpoint.available || reason !== 'entry')) {
      if (reason === 'entry' || reason === 'story') this.queuePending(reason);
      return false;
    }
    if (!host.app.session.hasLivingMember) {
      globalThis.storyDiagnostics?.record('checkpoint-skipped-no-survivor', { map: host.map!.id });
      return false;
    }
    if (host.combat.canCaptureCheckpointSnapshot === false) {
      if (reason !== 'periodic') this.queuePending(reason);
      return false;
    }
    if (host.combat.canCheckpoint === false && (host.app.checkpoint.available || reason !== 'entry')) {
      if (reason !== 'periodic') this.queuePending(reason);
      return false;
    }
    if (reason === 'periodic' && host.combat.isHealthyForPeriodicCheckpoint === false) return false;
    if (host.combat.settleForSave) host.combat.settleForSave();
    else host.combat.settleForSnapshot?.();
    if (!host.app.session.hasLivingMember) {
      globalThis.storyDiagnostics?.record('checkpoint-skipped-no-survivor', { map: host.map!.id });
      return false;
    }
    const summary = { mapId: host.map!.id, mapName: host.map!.name || host.map!.id, savedAt: Date.now() };
    if (!host.app.checkpoint.capture(host.app.session, summary, host.captureStoryWorld(false))) {
      return false;
    }
    host.checkpointPending = false;
    this.pendingReason = 'entry';
    this.resetPeriodicBaseline();
    globalThis.storyDiagnostics?.record('checkpoint-captured', { map: host.map!.id, reason }, false);
    return true;
  }

  captureEntryCheckpoint(): void {
    const captured = this.host.captureCheckpoint({ reason: 'entry' });
    this.host.checkpointPending = !captured;
    if (!captured) this.pendingReason = 'entry';
  }

  noticeQuestChanges(): void {
    const session = this.host.app.session;
    if (!session?.questBook) return;
    const restoration = session.restorationVersion ?? 0;
    const version = session.questBook.version;
    const restored = this.questRestorationVersion !== undefined && restoration !== this.questRestorationVersion;
    if (!restored && version === this.questStatusVersion) return;
    const { snapshot, completions, progress } = questNotices(
      restored ? new Map() : this.questStatuses,
      session.quests,
      id => session.definition(id),
    );
    this.questStatuses = snapshot;
    this.questStatusVersion = version;
    this.questRestorationVersion = restoration;
    if (!this.questNoticesReady || restored) {
      this.questNoticesReady = true;
      return;
    }
    for (const message of completions) this.host.app.ui.showInstant(message);
    if (!completions.length && progress) this.host.app.ui.showInstant(progress);
  }
}
