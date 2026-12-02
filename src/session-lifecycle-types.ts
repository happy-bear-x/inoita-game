import type { StoryApp } from './app.ts';
import type { AutoSaver } from './application/auto-save.ts';
import type { GmWorldScenePort } from './gm-session-bridge.ts';
import type { SavedGameLoader } from './application/saved-game-loader.ts';
import type { StoryWorldViewSnapshot } from './application/world-snapshot.ts';
import type { BattleStatKey } from './domain/battle-semantics.ts';
import type { EquipmentSlot, ItemResult } from './domain/items.ts';
import type { PassiveModifier } from './domain/passive-skills.ts';
import type { RecoveryResult } from './domain/recovery-items.ts';
import type { Session } from './domain/session.ts';
import type { StoryPresentationPort } from './domain/story-performance.ts';

export const SCENE_SHUTDOWN_EVENT = 'shutdown';
export const AUDIO_READY_DIAGNOSTIC_DELAY_MS = 4000;
export const PRESSURE_MAP = 'arena-map2-aa7923cc';
export const PRESSURE_START = { x: 280, y: 200 } as const;

export interface SessionSceneHandle {
  readonly sys: {
    isActive(): boolean;
    isPaused(): boolean;
    isSleeping?(): boolean;
    readonly settings?: { readonly key: string };
  };
  readonly events: {
    once(event: string, listener: () => void): unknown;
  };
  readonly scene: {
    start(key: string, data?: object): unknown;
    pause?(): unknown;
    resume?(): unknown;
  };
}

export interface LifecycleWorldScene extends GmWorldScenePort {
  readonly loadingWorld?: boolean;
  readonly sys?: SessionSceneHandle['sys'];
  readonly events?: SessionSceneHandle['events'] & {
    on?(event: string, listener: () => void): unknown;
    off?(event: string, listener: () => void): unknown;
  };
  readonly scene?: Pick<SessionSceneHandle['scene'], 'pause' | 'resume'>;
  setPlayerIdleClip?(): void;
  discardWorldWork(): void;
  summonLampMerchant(entry: string, signal: AbortSignal): Promise<void>;
  changeEquipment(
    entry: string | undefined,
    slot: EquipmentSlot,
    signal?: AbortSignal,
    memberId?: string,
  ): Promise<void>;
  equipmentAppearance(memberId: string): ReturnType<NonNullable<StoryApp['equipmentAppearance']>>;
  previewAppearance(memberId: string): ReturnType<NonNullable<StoryApp['previewAppearance']>>;
  useRecoveryItem(entry: string, memberId?: string): RecoveryResult;
  preparePartyMember(id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }): Promise<void>;
  releasePartyPreview(): void;
  combatAttribute(
    actorId: string,
    attribute: BattleStatKey,
    base: number,
    passives: readonly PassiveModifier[],
  ): number;
  combatStealthed(actorId: string): boolean;
  revivePartyMember(id: string, item: string): ItemResult;
  waitWorldReady(signal?: AbortSignal): Promise<void>;
  normalizeForStory(signal?: AbortSignal): Promise<void>;
  settleStoryPlayback(): void;
  prefetchStoryEntry(mapId: string, script: string | undefined, signal: AbortSignal): Promise<void>;
  ensureStoryAssets(scripts: readonly string[], signal: AbortSignal): Promise<void>;
  diagnosticSnapshot(): { readonly map?: unknown; readonly player?: unknown } | Record<string, unknown>;
  recoverWorld(signal?: AbortSignal): Promise<void>;
  startPressureSpawner?(): Promise<void>;
  applyPressureSettings?(options?: { applyHealth?: boolean }): void;
  pressureEnemyCount?(): number;
}

export interface SessionLifecycleHooks {
  lifetime: { current: AbortController };
  worldScene(): LifecycleWorldScene | undefined;
  currentScene(): SessionSceneHandle | undefined;
  gmOn(): boolean;
  runtimeDiagnostics(): Record<string, unknown>;
  prepareStory(signal: AbortSignal): Promise<void>;
  prepareMenuCore(signal: AbortSignal, progress?: (value: number) => void): Promise<void>;
  refreshMenuWhenReady(signal: AbortSignal): void;
  cancelCommonPreload(): void;
  clearMenuPreparations(): void;
  recordSceneChange(scene: string, details: Record<string, unknown>): void;
  remeasureRefreshAfterStart(): void;
  startAutoSave(session: Session): void;
  stopAutoSave(): void;
  autoSaver(): AutoSaver<StoryWorldViewSnapshot> | undefined;
  createOutfits?: () => StoryApp['outfits'];
  createStoryPresentation?: (isWorldActive: () => boolean) => StoryPresentationPort | undefined;
  recordStartPhase?: (phase: string, details?: Record<string, unknown>) => void;
  setScenePaused?: (scene: LifecycleWorldScene, paused: boolean) => void;
}

export interface SessionInstallOptions {
  keepMapFile?: string;
  preserveCheckpoint?: boolean;
  preserveAssetCaches?: boolean;
}

export interface SessionRuntimeContext {
  readonly app: StoryApp;
  readonly hooks: SessionLifecycleHooks;
  readonly savedGameLoader: SavedGameLoader;
  readonly lifetime: { current: AbortController };
  rawWorldScene(): LifecycleWorldScene | undefined;
  currentScene(): SessionSceneHandle | undefined;
  beginEntry(): AbortSignal;
  stopStoryStage(): void;
  stopCurrentWork(): void;
  installSession(session: Session, options?: string | SessionInstallOptions): void;
  returnToMenu(options?: { force?: boolean }): void;
  applyScenePaused(scene: LifecycleWorldScene, paused: boolean): void;
}
