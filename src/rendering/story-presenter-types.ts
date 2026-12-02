import type Phaser from 'phaser';
import type { NavigationWorld } from '../domain/navigation-world.ts';
import type { SceneActorState, SceneSnapshot } from '../domain/scene-snapshot.ts';
import type { ActorDefinition, ClipName, Facing, WorldMap } from '../domain/content.ts';
import type { PerformanceAction, StoryCurtain, StoryStageSnapshot } from '../domain/story-performance.ts';
import type { CharacterVisual } from './characters.ts';
import type { MovementWorld } from './movement-world.ts';

export interface StoryWorldHost {
  readonly map?: WorldMap;
  readonly player?: { readonly actor: ActorDefinition; readonly container: { readonly x: number; readonly y: number } };
  readonly facing: Facing;
  readonly movement?: { readonly navigation: NavigationWorld };
  readonly cameras: { readonly main: { readonly scrollX: number; readonly scrollY: number } };
  readonly scene: {
    get(key: string): unknown;
    launch(key: string, data?: object): unknown;
    moveAbove(keyA: string, keyB: string): unknown;
  };
  worldReady(): boolean;
  captureStoryScene(): SceneSnapshot;
  prefetchMap(destination: string): void;
}

export interface StoryStageHost extends Phaser.Scene {
  readonly map?: WorldMap;
  readonly movement?: MovementWorld;
  readonly characters: ReadonlyMap<string, CharacterVisual>;
  showInitialCurtain?(curtain: StoryCurtain): void;
  clearEarlyCurtain(): void;
  appearanceFor(actor: SceneActorState, stage: StoryStageSnapshot, playerAppearance?: ActorDefinition): ActorDefinition | undefined;
  showStage(stage: StoryStageSnapshot, signal: AbortSignal, playerAppearance?: ActorDefinition): Promise<void>;
  ensureActors(stage: StoryStageSnapshot): void;
  refreshActorAppearance(actor: SceneActorState, stage: StoryStageSnapshot, playerAppearance: ActorDefinition | undefined, signal: AbortSignal): Promise<CharacterVisual | undefined>;
  prepareActorAssets(actorId: string, signal: AbortSignal): Promise<void>;
  prepareClipAssets(actor: ActorDefinition, clip: ClipName, signal: AbortSignal): Promise<void>;
  prepareActorClip?(actorId: string, clip: ClipName, signal: AbortSignal): Promise<void>;
  /** 舞台开场后才入队/换装的队员：下一次动作前补合成实时外观。 */
  hasPendingMemberAppearances?(stage: StoryStageSnapshot): boolean;
  refreshPendingMemberAppearances?(stage: StoryStageSnapshot, playerAppearance: ActorDefinition | undefined, signal: AbortSignal): Promise<Map<string, CharacterVisual>>;
  prepareEffectAssets(name: string, signal: AbortSignal): Promise<void>;
  releaseStage(preserveEarlyCurtain?: boolean): void;
}

export const STORY_GROUND_EFFECT_DEPTH = -9999;
export const STORY_TOP_EFFECT_DEPTH = 9999;
export const STORY_CURTAIN_DEPTH = 20000;
/** 幕布按视口三倍铺开以覆盖镜头缩放。 */
export const STORY_CURTAIN_COVERAGE_SCALE = 3;

export interface Performer {
  visual: CharacterVisual;
  facing: Facing;
  unpositioned?: boolean;
  storyPoseHold?: boolean;
  clearPose?: () => void;
}

export type VisualAction = Exclude<PerformanceAction, { type: 'parallel' }>;
export type WalkAction = Extract<VisualAction, { type: 'walk' }>;
export type LogicalSceneAction = Extract<VisualAction, { type: 'town-pose' | 'world-object' | 'appear' | 'show' | 'leave' | 'face' | 'pose' | 'walk' }>;
