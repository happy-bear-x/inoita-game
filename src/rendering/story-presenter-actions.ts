import type Phaser from 'phaser';
import type { StoryContext } from '../application/ports.ts';
import type { ActorDefinition, ClipName } from '../domain/content.ts';
import type { SceneSnapshot } from '../domain/scene-snapshot.ts';
import type { PerformanceAction, PerformancePlayback, StoryStage, StoryStageSnapshot } from '../domain/story-performance.ts';
import { applyStorySceneAction } from '../domain/story-scene.ts';
import type { CharacterVisual } from './characters.ts';
import { createEffect } from './effects.ts';
import type { LogicalSceneAction, Performer, StoryStageHost, VisualAction, WalkAction } from './story-presenter-types.ts';

/** `StoryPresenter` 向动作分发器暴露的窄宿主接口。 */
export interface StoryActionHost {
  readonly app: StoryContext;
  readonly actors: Map<string, Performer>;
  readonly appearance?: ActorDefinition;
  readonly scenes: Map<string, SceneSnapshot>;
  readonly effects: Set<Phaser.GameObjects.Container>;
  state?: StoryStageSnapshot;
  opacity: number;
  color: number;
  mapEffect: boolean;
  scene(): StoryStageHost;
  actor(id: string): Performer;
  present(id: string): Performer | undefined;
  effectLayer(ground: boolean): Phaser.GameObjects.Layer;
  applyMapEffect(enabled: boolean): void;
  captureStage(): StoryStageSnapshot | undefined;
  applyLogicalStage(stage: StoryStageSnapshot): void;
  applyLogicalAction(action: LogicalSceneAction): void;
  applySceneAction(action: PerformanceAction): void;
  refreshLogicalAppearance(): void;
  clearRefreshedAppearances(stage: StoryStageSnapshot): void;
  stage(declaration: StoryStage | StoryStageSnapshot, signal: AbortSignal, pendingEntrances?: readonly string[], skipSignal?: AbortSignal): Promise<void>;
  prepareVisual(signal: AbortSignal, skipSignal: AbortSignal | undefined, task: (visualSignal: AbortSignal) => Promise<void>): Promise<boolean>;
  preparePerformerClip(target: string, performer: Performer, clip: ClipName, signal: AbortSignal): Promise<void>;
  walk(action: WalkAction, playback: PerformancePlayback): Promise<void>;
  poseAction(action: Extract<VisualAction, { type: 'pose' }>, playback: PerformancePlayback): Promise<void>;
  pan(x: number, y: number, motion: 'pan' | 'cut', playback: PerformancePlayback): Promise<void>;
  delay(duration: number, playback: PerformancePlayback): Promise<void>;
  drawCurtain(): void;
  fadeCurtain(opacity: number, durationMs: number, playback: PerformancePlayback, settle: () => void): Promise<void>;
}

function focusLogicalCameraOnActor(state: StoryStageSnapshot | undefined, targetAlias: string): void {
  if (!state) return;
  const target = state.bindings.find(([alias]) => alias === targetAlias)?.[1];
  const actor = state.scene.actors.find(candidate => candidate.id === target);
  if (actor && !actor.unpositioned) state.camera = { x: actor.x, y: actor.y };
}

/** 跳过模式下的纯逻辑动作执行器（策略分发）。 */
export async function executeSkippingStoryAction(
  host: StoryActionHost,
  action: VisualAction,
  playback: PerformancePlayback,
  pendingEntrances?: readonly string[],
): Promise<void> {
  switch (action.type) {
    case 'instant-message': host.app.ui.showInstant(action.text); return;
    case 'stage': await host.stage(action, playback.signal, pendingEntrances, playback.skipSignal); return;
    case 'town-pose': host.applyLogicalAction(action); return;
    case 'refresh-appearance': host.refreshLogicalAppearance(); return;
    case 'fade': host.opacity = action.opacity; host.color = action.color; return;
    case 'stop-audio': host.app.audio?.stopStoryAudio(); return;
    case 'music': host.app.audio?.setStoryMusic(action.sound); return;
    case 'map-effect': host.mapEffect = action.enabled; return;
    case 'pose': await host.poseAction(action, playback); return;
    case 'camera': focusLogicalCameraOnActor(host.state, action.target); return;
    case 'camera-point': if (host.state) host.state.camera = { x: action.x, y: action.y }; return;
    case 'walk':
      host.applyLogicalAction(action);
      if (action.followCamera) focusLogicalCameraOnActor(host.state, action.target);
      return;
    case 'world-object':
    case 'appear':
    case 'show':
    case 'leave':
    case 'face':
      host.applyLogicalAction(action); return;
    default: return;
  }
}

async function executeTownPoseAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'town-pose' }>,
  playback: PerformancePlayback,
): Promise<void> {
  const current = host.captureStage();
  if (!current) return;
  const next = applyStorySceneAction(current, action);
  const player = next.scene.actors.find(actor => actor.id === 'player');
  const scene = host.scene();
  let refreshed: CharacterVisual | undefined;
  if (player) {
    const completed = await host.prepareVisual(playback.signal, playback.skipSignal, async signal => {
      try {
        refreshed = await scene.refreshActorAppearance(player, next, host.appearance, signal);
      } catch {
        // 外观加载失败时由下方的完整舞台重建接手。
        signal.throwIfAborted();
      }
    });
    if (!completed) { host.applyLogicalStage(next); return; }
  }
  if (refreshed) {
    const performer = host.actors.get('player');
    if (performer) performer.visual = refreshed;
    host.state = next;
    host.scenes.set(next.map, structuredClone(next.scene));
    return;
  }
  await host.stage(next, playback.signal, undefined, playback.skipSignal);
}

async function executeWorldObjectAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'world-object' }>,
  playback: PerformancePlayback,
): Promise<void> {
  if (action.command.kind === 'place') {
    const actor = action.command.entity.actor;
    const prepared = await host.prepareVisual(playback.signal, playback.skipSignal,
      visualSignal => host.scene().prepareActorAssets(actor, visualSignal));
    if (!prepared) {
      const logical = host.captureStage();
      if (logical) host.applyLogicalStage(logical);
      host.applyLogicalAction(action);
      return;
    }
  }
  playback.signal.throwIfAborted();
  host.applySceneAction(action);
}

function executeLeaveAction(host: StoryActionHost, action: Extract<VisualAction, { type: 'leave' }>): void {
  const scene = host.scene();
  const target = host.actor(action.target).visual.container;
  for (const effect of host.effects) {
    if (effect.parentContainer !== target) continue;
    const x = target.x + effect.x;
    const y = target.y + effect.y;
    target.remove(effect);
    scene.add.existing(effect);
    effect.setPosition(x, y).setDepth(target.depth + 1);
  }
  host.applySceneAction(action);
}

async function executeFaceAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'face' }>,
  playback: PerformancePlayback,
): Promise<void> {
  const actor = host.present(action.target);
  if (actor?.storyPoseHold !== undefined && actor.visual.clipName) {
    const clip = actor.visual.clipName.replace(/-(north|south|east|west)$/, `-${action.facing}`) as ClipName;
    if (!await host.prepareVisual(playback.signal, playback.skipSignal,
      signal => host.preparePerformerClip(action.target, actor, clip, signal))) {
      const current = host.captureStage();
      if (current) host.applyLogicalStage(current);
      host.applyLogicalAction(action);
      return;
    }
  }
  host.applySceneAction(action);
}

async function executeActorEffectAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'effect' }>,
  playback: PerformancePlayback,
): Promise<void> {
  if (playback.skipSignal.aborted) return;
  const performer = host.present(action.target);
  if (!performer) return;
  const visual = performer.visual;
  const target = visual.container;
  if (!target.visible) return;
  const scene = host.scene();
  if (!await host.prepareVisual(playback.signal, playback.skipSignal,
    signal => scene.prepareEffectAssets(action.effect, signal))) return;
  const clip = host.app.world.storyEffects?.[action.effect]?.clips.default;
  if (!clip) throw new Error('剧情特效缺失：' + action.effect);
  const anchor = visual.actor.effectAnchor ?? { x: 0, y: 0 };
  const effect = createEffect(scene, clip, anchor.x, anchor.y);
  target.add(effect);
  host.effects.add(effect);
  effect.once('destroy', () => host.effects.delete(effect));
}

async function executeLocationEffectAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'location-effect' }>,
  playback: PerformancePlayback,
): Promise<void> {
  if (playback.skipSignal.aborted) return;
  const scene = host.scene();
  if (!await host.prepareVisual(playback.signal, playback.skipSignal,
    signal => scene.prepareEffectAssets(action.effect, signal))) return;
  const placed = host.app.world.storyEffects?.[action.effect];
  if (!placed) throw new Error('剧情特效缺失：' + action.effect);
  const effect = createEffect(scene, placed.clips.default, action.x, action.y);
  host.effectLayer(placed.placement === 'ground').add(effect);
  host.effects.add(effect);
  effect.once('destroy', () => host.effects.delete(effect));
}

async function executeFadeAction(
  host: StoryActionHost,
  action: Extract<VisualAction, { type: 'fade' }>,
  playback: PerformancePlayback,
): Promise<void> {
  host.color = action.color;
  const settle = () => { host.opacity = action.opacity; host.drawCurtain(); };
  if (!action.durationMs) { settle(); return; }
  await host.fadeCurtain(action.opacity, action.durationMs, playback, settle);
}

/** 正常演出模式下的单步可视化动作分发器。 */
export async function executeLiveStoryAction(
  host: StoryActionHost,
  action: VisualAction,
  playback: PerformancePlayback,
  pendingEntrances?: readonly string[],
): Promise<void> {
  switch (action.type) {
    case 'instant-message': host.app.ui.showInstant(action.text); return;
    case 'town-pose': await executeTownPoseAction(host, action, playback); return;
    case 'refresh-appearance': {
      const stage = host.captureStage();
      if (stage) {
        host.clearRefreshedAppearances(stage);
        await host.stage(stage, playback.signal, undefined, playback.skipSignal);
      }
      return;
    }
    case 'stage': await host.stage(action, playback.signal, pendingEntrances, playback.skipSignal); return;
    case 'world-object': await executeWorldObjectAction(host, action, playback); return;
    case 'appear':
    case 'show':
      host.applySceneAction(action); return;
    case 'leave': executeLeaveAction(host, action); return;
    case 'face': await executeFaceAction(host, action, playback); return;
    case 'walk': await host.walk(action, playback); host.applySceneAction(action); return;
    case 'pose': await host.poseAction(action, playback); return;
    case 'camera': {
      const actor = host.present(action.target);
      if (!actor) return;
      await host.pan(actor.visual.container.x, actor.visual.container.y, action.motion, playback);
      return;
    }
    case 'camera-point': await host.pan(action.x, action.y, action.motion, playback); return;
    case 'effect': await executeActorEffectAction(host, action, playback); return;
    case 'location-effect': await executeLocationEffectAction(host, action, playback); return;
    case 'map-effect': host.applyMapEffect(action.enabled); return;
    case 'wait': await host.delay(action.durationMs, playback); return;
    case 'sound': if (!playback.skipSignal.aborted) host.app.audio?.effect(action.sound); return;
    case 'stop-audio': host.app.audio?.stopStoryAudio(); return;
    case 'music': host.app.audio?.setStoryMusic(action.sound); return;
    case 'fade': await executeFadeAction(host, action, playback); return;
  }
}
