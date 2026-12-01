import { applyStorySceneAction, boundSceneActor, hidePendingEntrances, hideUnboundStageActors, resolveStoryScene, syncStoryScene } from '../domain/story-scene.ts';
import { mirroredCollision, NavigationWorld } from '../domain/navigation-world.ts';
import { prepareSceneVisit } from '../domain/scene-visit.ts';
import { assertScenePlan, planScene } from '../domain/scene-plan.ts';
import { diffSceneActors } from '../domain/scene-delta.ts';
import { cachedDropCatalog } from '../domain/drops.ts';
import type { SceneSnapshot } from '../domain/scene-snapshot.ts';
import { SCENE_KEYS } from '../application/scene-keys.ts';
import Phaser from 'phaser';
import type { StoryContext } from '../application/ports.ts';
import type { ActorDefinition, Facing, TravelDestination, WorldMap } from '../domain/content.ts';
import type { PerformanceAction, PerformancePlayback, StoryCurtain, StoryPresentationPort, StoryStage, StoryStageSnapshot } from '../domain/story-performance.ts';
import { cameraDuration, mapEffectTone } from '../domain/story-performance.ts';
import { faceTarget } from '../domain/basic-attack.ts';
import { characterAnimationState, characterAssets, setCharacterClip } from './characters.ts';
import { missingSceneAssets } from './scene-assets.ts';
import type { CharacterVisual } from './characters.ts';
import { createEffect } from './effects.ts';
import type { StoryEntityState } from '../domain/story-world.ts';
import { freezeSnapshot, storyDevMode } from '../domain/dev-mode.ts';
import {
  STORY_CURTAIN_COVERAGE_SCALE, STORY_CURTAIN_DEPTH, STORY_GROUND_EFFECT_DEPTH, STORY_TOP_EFFECT_DEPTH,
  type LogicalSceneAction, type Performer, type StoryStageHost, type StoryWorldHost,
  type VisualAction, type WalkAction,
} from './story-presenter-types.ts';

export type { StoryStageHost, StoryWorldHost };

/** 独立剧情舞台协调器：与正式世界隔离执行演出并收集语义变更。 */
export class StoryPresenter implements StoryPresentationPort {
  private readonly world: () => StoryWorldHost | undefined;
  private readonly scene: () => StoryStageHost;
  private readonly app: StoryContext;
  private actors = new Map<string, Performer>();
  private appearance?: ActorDefinition;
  private baseline?: StoryStageSnapshot;
  private worldOrigin?: TravelDestination;
  private worldOriginRevision?: number;
  private finalStage?: StoryStageSnapshot;
  private state?: StoryStageSnapshot;
  private skipping = false;
  private scenes = new Map<string, SceneSnapshot>();
  private committedScenes = new Map<string, SceneSnapshot>();
  private epoch = 0;
  private dynamicStage = true;
  private walkTerrain?: { map: string; navigation: NavigationWorld };
  private closing?: Promise<void>;
  private opening?: Promise<void>;
  private curtain?: Phaser.GameObjects.Rectangle;
  private opacity = 0;
  private color = 0;
  private effects = new Set<Phaser.GameObjects.Container>();
  private groundEffects?: Phaser.GameObjects.Layer;
  private topEffects?: Phaser.GameObjects.Layer;
  private toneFilter?: Phaser.Filters.ColorMatrix;
  private mapEffect = false;
  constructor(app: StoryContext, world: () => StoryWorldHost | undefined, stage?: () => StoryStageHost) {
    this.app = app; this.world = world;
    this.scene = stage ?? (() => this.requireWorld().scene.get(SCENE_KEYS.storyStage) as StoryStageHost);
  }
  private requireWorld(): StoryWorldHost {
    const world = this.world();
    if (!world) throw new DOMException('剧情所属会话已关闭', 'AbortError');
    return world;
  }
  prefetchMap(map: string): void { this.requireWorld().prefetchMap(map); }
  async begin(signal?: AbortSignal, restored?: StoryStage | StoryStageSnapshot, initialCurtain?: StoryCurtain, deferFirstStage = false, skipSignal?: AbortSignal): Promise<void> {
    if (!signal) throw new Error('剧情舞台需要导演的取消信号');
    signal.throwIfAborted();
    const world = this.requireWorld(), player = world.player;
    if (!world.worldReady() || !player) throw new Error('正式地图尚未准备好');
    const mapId = world.map!.id;
    this.appearance = player.actor;
    const source = world.captureStoryScene();
    const sourcePlayer = source.actors.find(actor => actor.id === 'player')!;
    const current = this.captureStage() ?? resolveStoryScene({
      type: 'stage', map: source.map, x: sourcePlayer.x, y: sourcePlayer.y,
      facing: world.facing, playerVisible: sourcePlayer.visible, retainPlayerPosition: true, cast: []
    }, source);
    this.skipping = !!skipSignal?.aborted;
    const stage = restored ?? current;
    if (!this.worldOrigin) {
      this.worldOrigin = { map: mapId, x: sourcePlayer.x, y: sourcePlayer.y, facing: world.facing };
      this.worldOriginRevision = this.app.session.storyWorld.locationRevision;
    }
    this.baseline = structuredClone(current); this.finalStage = undefined;
    this.rememberScene(current.scene);
    const curtain = initialCurtain ?? (stage.map !== mapId ? { opacity: 1, color: 0 } : undefined);
    if (curtain) { this.opacity = curtain.opacity; this.color = curtain.color; }
    const ready = !this.skipping && await this.prepareVisual(signal, skipSignal, visualSignal => this.ready(visualSignal, curtain));
    if (!ready) {
      const logical = deferFirstStage ? current : await this.resolveStage(stage, signal, undefined, true);
      this.applyLogicalStage(logical); return;
    }
    if (deferFirstStage) return;
    await this.stage(stage, signal, undefined, skipSignal);
    if (this.skipping) return;
    const camera = this.scene().cameras.main;
    if (!restored && !stage.camera && stage.map === mapId) camera.setScroll(world.cameras.main.scrollX, world.cameras.main.scrollY);
    this.baseline = this.captureStage();
  }
  private waitPreparation<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      work.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
        error => { signal.removeEventListener('abort', abort); reject(error); });
    });
  }
  private async prepareVisual(signal: AbortSignal, skipSignal: AbortSignal | undefined,
    work: (visualSignal: AbortSignal) => Promise<void>): Promise<boolean> {
    signal.throwIfAborted();
    if (skipSignal?.aborted) return false;
    const controller = new AbortController();
    const abort = () => controller.abort(signal.aborted ? signal.reason : skipSignal?.reason);
    signal.addEventListener('abort', abort, { once: true }); skipSignal?.addEventListener('abort', abort, { once: true });
    try {
      await this.waitPreparation(work(controller.signal), controller.signal);
      signal.throwIfAborted(); return !skipSignal?.aborted;
    } catch (error) {
      signal.throwIfAborted();
      if (!skipSignal?.aborted) throw error;
      return false;
    } finally { signal.removeEventListener('abort', abort); skipSignal?.removeEventListener('abort', abort); }
  }
  private async ready(signal: AbortSignal, initialCurtain?: StoryCurtain): Promise<void> {
    if (this.closing) await this.waitPreparation(this.closing, signal);
    signal.throwIfAborted();
    if (this.opening) await this.waitPreparation(this.opening, signal);
    signal.throwIfAborted();
    const stage = this.scene();
    if (stage.sys.isActive()) { if (initialCurtain) stage.showInitialCurtain?.(initialCurtain); return; }
    // CREATE 仅登记一次，供跳过取消等待后的补画与收尾复用同一启动 Promise。
    const opening = new Promise<void>((resolve, reject) => {
      try {
        this.requireWorld().scene.launch(SCENE_KEYS.storyStage, { signal, onReady: resolve, onError: reject, initialCurtain });
        this.requireWorld().scene.moveAbove('world', 'story-stage');
      } catch (error) { reject(error); }
    });
    this.opening = opening;
    const clear = () => { if (this.opening === opening) this.opening = undefined; };
    void opening.then(clear, clear);
    await this.waitPreparation(opening, signal);
  }
  captureStage(): StoryStageSnapshot | undefined {
    if (this.skipping) return this.captureLogicalStage();
    const scene = this.scene();
    if (!scene.map || !this.state || !this.actors.has('player')) return this.finalStage;
    const actors = this.state.scene.actors.map(actor => {
      const performer = this.actors.get(actor.id);
      if (!performer) return { ...actor };
      const visual = performer.visual;
      const position = scene.movement?.position?.(visual) ?? visual.container;
      const appearance = storyDevMode() ? freezeSnapshot(visual.actor) : visual.actor;
      const next = { ...actor, x: position.x, y: position.y, facing: performer.facing,
        visible: visual.container.visible, unpositioned: performer.unpositioned,
        storyPoseHold: performer.storyPoseHold, clip: visual.clipName ?? undefined, alpha: visual.container.alpha, appearance };
      const animation = visual.layers[0]?.anims;
      if (animation?.currentAnim) {
        const state = characterAnimationState(visual);
        next.animationProgress = state.progress;
        next.animationPlaying = state.playing;
      }
      return next;
    });
    const snapshot: StoryStageSnapshot = { ...this.state, scene: { ...this.state.scene, actors } };
    const camera = scene.cameras.main;
    // Phaser 镜头中点 `scrollX + width / 2` 与 zoom 无关；若再除 zoom 会在 zoom != 1 时漂移。
    const center = { x: camera.scrollX + camera.width / 2, y: camera.scrollY + camera.height / 2 };
    if (Number.isFinite(center.x) && Number.isFinite(center.y)) snapshot.camera = center;
    snapshot.curtain = { opacity: this.opacity, color: this.color };
    snapshot.mapEffect = this.mapEffect;
    if (this.app.audio) snapshot.audio = this.app.audio.captureStoryAudio();
    snapshot.scenes = [...this.scenes.values()].filter(visited => visited.map !== snapshot.map).map(visited => structuredClone(visited));
    return syncStoryScene(snapshot);
  }

  private captureLogicalStage(): StoryStageSnapshot | undefined {
    const state = this.state;
    if (!state) return this.finalStage;
    const snapshot: StoryStageSnapshot = {
      ...state,
      scene: { ...state.scene, actors: state.scene.actors.map(actor => ({ ...actor })) },
      cast: state.cast.map(member => ({ ...member })),
      curtain: { opacity: this.opacity, color: this.color },
      mapEffect: this.mapEffect,
      scenes: [...this.scenes.values()].filter(visited => visited.map !== state.map).map(visited => structuredClone(visited))
    };
    if (this.app.audio) snapshot.audio = this.app.audio.captureStoryAudio();
    return syncStoryScene(snapshot);
  }
  private applyLogicalStage(snapshot: StoryStageSnapshot): void {
    if (snapshot.mapEffect !== undefined) this.mapEffect = snapshot.mapEffect;
    for (const actor of snapshot.scene.actors) if (actor.storyPoseHold !== undefined) {
      if (actor.storyPoseHold) { actor.animationProgress = 1; actor.animationPlaying = false; }
      else { actor.clip = `idle-${actor.facing}`; actor.animationProgress = 0; actor.animationPlaying = true; delete actor.storyPoseHold; }
    }
    for (const actor of this.actors.values()) actor.clearPose?.();
    this.skipping = true;
    this.state = snapshot;
    this.scenes.set(snapshot.map, structuredClone(snapshot.scene));
    this.app.audio?.enterMap?.(snapshot.map);
    if (snapshot.audio) this.app.audio?.restoreStoryAudio(snapshot.audio);
  }
  setBackdrop(covered: boolean): void { this.app.ui.setSkipBackdrop(covered); }
  async flushStage(signal: AbortSignal): Promise<void> {
    if (!this.skipping) return;
    signal.throwIfAborted();
    const stage = this.captureLogicalStage();
    if (!stage) return;
    await this.ready(signal);
    this.skipping = false;
    await this.renderStage(stage, signal, ++this.epoch);
  }
  getStageState(): StoryStageSnapshot | undefined { return this.captureStage(); }
  getBaselineLocation(): TravelDestination | undefined { return this.worldOrigin ? { ...this.worldOrigin } : undefined; }
  getWorldChanges(): readonly StoryEntityState[] {
    const current = this.captureStage();
    if (current) this.scenes.set(current.map, current.scene);
    const changes: StoryEntityState[] = [];
    for (const [map, scene] of this.scenes) {
      const before = this.committedScenes.get(map);
      for (const change of diffSceneActors(before, scene).changes) {
        if (change.kind === 'remove' || !change.after) continue;
        const actor = change.after;
        // 舞台为了不画重复演员而临时隐藏的副本不属于正式世界改动。
        if (!actor.worldEntityId || actor.unpositioned || actor.stageHidden) continue;
        if (change.before && change.before.worldEntityId === actor.worldEntityId
          && change.before.characterId === actor.characterId && change.before.authority === actor.authority
          && change.before.actor === actor.actor && change.before.x === actor.x && change.before.y === actor.y
          && change.before.facing === actor.facing && change.before.visible === actor.visible) continue;
        changes.push({ id: actor.worldEntityId, map, actor: actor.actor,
          ...(actor.characterId ? { characterId: actor.characterId } : {}),
          ...(actor.authority ? { authority: actor.authority } : {}),
          x: actor.x, y: actor.y, facing: actor.facing, visible: actor.visible });
      }
    }
    return changes;
  }
  committed(): void {
    const current = this.captureStage();
    if (current) this.scenes.set(current.map, current.scene);
    this.committedScenes = new Map([...this.scenes].map(([map, scene]) => [map, structuredClone(scene)]));
    const locationRevision = this.app.session.storyWorld.locationRevision;
    if (this.worldOriginRevision !== locationRevision) {
      this.worldOrigin = this.app.session.storyWorld.currentLocation;
      this.worldOriginRevision = locationRevision;
    }
  }
  private rememberScene(scene: SceneSnapshot): void {
    this.scenes.set(scene.map, structuredClone(scene));
    if (!this.committedScenes.has(scene.map)) this.committedScenes.set(scene.map, structuredClone(scene));
  }
  async restoreStage(stage: StoryStageSnapshot, signal: AbortSignal): Promise<void> {
    if (!this.worldOrigin) {
      const world = this.world();
      if (world?.map && world.worldReady() && world.player) {
        const sourcePlayer = world.captureStoryScene().actors.find(actor => actor.id === 'player');
        const x = sourcePlayer?.x ?? world.player.container.x;
        const y = sourcePlayer?.y ?? world.player.container.y;
        this.worldOrigin = { map: world.map.id, x, y, facing: world.facing };
        this.worldOriginRevision = this.app.session.storyWorld.locationRevision;
      }
    }
    await this.ready(signal);
    await this.stage(stage, signal);
    this.scenes = new Map((stage.scenes ?? []).map(scene => [scene.map, structuredClone(scene)]));
    this.scenes.set(stage.map, structuredClone(stage.scene));
    for (const [map, scene] of this.scenes) {
      if (!this.committedScenes.has(map)) this.committedScenes.set(map, structuredClone(scene));
    }
  }
  private actor(id: string): Performer {
    const canonical = this.state?.bindings.find(([alias]) => alias === id)?.[1] ?? id;
    const actor = this.actors.get(canonical);
    if (!actor) throw new Error('剧情人物未出场：' + id);
    return actor;
  }
  private present(id: string): Performer | undefined {
    const canonical = this.state?.bindings.find(([alias]) => alias === id)?.[1] ?? id;
    const actor = this.actors.get(canonical);
    return actor?.unpositioned ? undefined : actor;
  }
  private resetActors(preserveCurtain = false): void {
    for (const actor of this.actors.values()) actor.clearPose?.();
    this.actors.clear();
    for (const effect of this.effects) if (effect.scene) effect.destroy();
    this.effects.clear();
    if (!preserveCurtain) { this.curtain?.destroy(); this.curtain = undefined; }
  }
  private effectLayer(ground: boolean): Phaser.GameObjects.Layer {
    const existing = ground ? this.groundEffects : this.topEffects;
    if (existing?.scene) return existing;
    const layer = this.scene().add.layer().setDepth(ground ? STORY_GROUND_EFFECT_DEPTH : STORY_TOP_EFFECT_DEPTH);
    if (ground) this.groundEffects = layer; else this.topEffects = layer;
    return layer;
  }
  /** 地图色调滤镜仅在剧情结束释放舞台相机时销毁，切幕时不复位。 */
  private applyMapEffect(enabled: boolean): void {
    this.mapEffect = enabled;
    const filters = this.scene().cameras.main.filters;
    if (!this.toneFilter) {
      if (!enabled || !filters) return;
      this.toneFilter = filters.internal.addColorMatrix();
      this.toneFilter.colorMatrix.set(mapEffectTone);
    }
    this.toneFilter.setActive(enabled);
  }
  private async stage(declaration: StoryStage | StoryStageSnapshot, signal: AbortSignal, pendingEntrances?: readonly string[], skipSignal?: AbortSignal): Promise<void> {
    const epoch = ++this.epoch;
    const snapshot = await this.resolveStage(declaration, signal, pendingEntrances, !!skipSignal?.aborted);
    signal.throwIfAborted();
    if (epoch !== this.epoch) throw new DOMException('演出实例已更新', 'AbortError');
    if (this.walkTerrain?.map !== snapshot.map) this.walkTerrain = undefined;
    const rendered = await this.prepareVisual(signal, skipSignal, visualSignal => this.renderStage(snapshot, visualSignal, epoch));
    if (!rendered) {
      if (epoch !== this.epoch) throw new DOMException('演出实例已更新', 'AbortError');
      this.applyLogicalStage(snapshot);
    }
  }
  private loadStageMap(id: string, signal: AbortSignal): Promise<WorldMap> {
    const reference = this.app.world.maps.find(map => map.id === id);
    if (!reference) throw new Error('这片区域的资源尚未准备好');
    return this.app.content.map(reference.file, signal);
  }

  private async navigationForWalk(map: string, signal: AbortSignal): Promise<NavigationWorld> {
    const stage = this.scene(), world = this.requireWorld();
    const owner = stage.map?.id === map ? stage : world.map?.id === map ? world : undefined;
    if (owner?.movement?.navigation) return owner.movement.navigation;
    if (this.walkTerrain?.map === map) return this.walkTerrain.navigation;
    const epoch = this.epoch;
    const terrain = owner?.map ?? await this.loadStageMap(map, signal);
    signal.throwIfAborted();
    if (epoch !== this.epoch) throw new DOMException('演出实例已更新', 'AbortError');
    if (this.walkTerrain?.map !== map) this.walkTerrain = { map, navigation: new NavigationWorld(terrain) };
    return this.walkTerrain.navigation;
  }

  private async resolveWalk(action: WalkAction, signal: AbortSignal): Promise<WalkAction | undefined> {
    const stage = this.state;
    const actor = stage && boundSceneActor(stage, action.target);
    if (!stage || !actor) throw new Error('剧情没有声明对象：' + action.target);
    if (actor.unpositioned || actor.removed) return undefined;
    const scene = this.scene();
    const visual = this.skipping ? undefined : this.actors.get(actor.id)?.visual;
    const appearance = visual?.actor ?? scene.appearanceFor(actor, stage, this.appearance);
    const shape = { collision: mirroredCollision(appearance?.collision, actor.flip) };
    const navigation = await this.navigationForWalk(stage.map, signal);
    signal.throwIfAborted();
    // 正常播放读画面上的实际坐标；跳过没有画面，按同一套落位修正还原逻辑坐标，
    // 两边才能从同一个可站点解析落点。
    const from = visual ? scene.movement!.position(visual)
      : navigation.storyWalkOrigin(shape, { x: actor.x, y: actor.y });
    const destination = navigation.storyWalkDestination(shape, from, action, this.dynamicStage);
    if (!destination) throw new Error(`剧情道路不可达：${action.target} → (${action.x}, ${action.y})`);
    if (destination.x === action.x && destination.y === action.y) return action;
    globalThis.storyDiagnostics?.record('story-walk-fallback', { map: stage.map, target: action.target, from,
      wanted: { x: action.x, y: action.y }, used: destination }, false);
    return { ...action, x: destination.x, y: destination.y };
  }

  private async resolveStage(declaration: StoryStage | StoryStageSnapshot, signal: AbortSignal, pendingEntrances?: readonly string[], skipPrefetch = false): Promise<StoryStageSnapshot> {
    if (!('scene' in declaration)) this.dynamicStage = declaration.mapFromWorld === true;
    else if (this.state?.map !== declaration.map) this.dynamicStage = true;
    const current = this.captureStage() ?? this.baseline;
    if (current) this.scenes.set(current.map, structuredClone(current.scene));
    const map = declaration.mapFromWorld ? current?.map ?? this.requireWorld().map!.id : declaration.map;
    if (!skipPrefetch && map !== this.requireWorld().map?.id) this.prefetchMap(map);
    let snapshot: StoryStageSnapshot;
    if ('scene' in declaration) {
      snapshot = structuredClone(declaration);
      for (const visited of snapshot.scenes ?? []) this.rememberScene(visited);
      this.rememberScene(snapshot.scene);
    }
    else {
      let source = !declaration.resetActors ? this.scenes.get(map) : undefined;
      if (declaration.retainPlayerPosition && map === this.requireWorld().map?.id && this.scene().map?.id !== map && !declaration.resetActors)
        source = this.requireWorld().captureStoryScene();
      if (!source && map === this.requireWorld().map?.id && !declaration.resetActors) source = this.requireWorld().captureStoryScene();
      if (!source) {
        const [worldMap, drops, springs] = await Promise.all([
          this.loadStageMap(map, signal), this.app.content.drops(), this.app.content.springs()
        ]);
        signal.throwIfAborted();
        const player = current?.scene.actors.find(actor => actor.id === 'player')
          ?? this.requireWorld().captureStoryScene().actors.find(actor => actor.id === 'player');
        if (!player) throw new Error('剧情玩家尚未准备好');
        source = prepareSceneVisit({ session: this.app.session, campaign: this.app.campaign, world: this.app.world,
          battleCatalog: this.app.battleCatalog, drops: cachedDropCatalog(drops, this.app.items, this.app.battleCatalog.enemies), springs, partyActors: current?.scene.actors },
          worldMap, { ...player, x: declaration.x, y: declaration.y, facing: declaration.facing });
      }
      if (declaration.resetActors || current?.map !== map) {
        source = structuredClone(source);
        const player = source.actors.find(actor => actor.id === 'player');
        if (player) delete player.townPose;
      }
      this.rememberScene(source);
      snapshot = resolveStoryScene({ ...declaration, map }, source);
    }
    snapshot = hideUnboundStageActors(snapshot);
    // 顺序不能反：hideUnboundStageActors 会按本幕绑定重算 stageHidden，先藏会被它放回来。
    if (!('scene' in declaration) && pendingEntrances?.length)
      snapshot = hidePendingEntrances(snapshot, declaration, pendingEntrances);
    assertScenePlan(planScene(snapshot.scene, snapshot.bindings));
    return snapshot;
  }
  private async renderStage(snapshot: StoryStageSnapshot, signal: AbortSignal, epoch: number): Promise<void> {
    if (!this.appearance) throw new Error('剧情玩家外观尚未准备好');
    await this.scene().showStage(snapshot, signal, this.appearance);
    signal.throwIfAborted();
    if (epoch !== this.epoch) throw new DOMException('演出实例已更新', 'AbortError');
    this.walkTerrain = undefined;
    this.scene().clearEarlyCurtain();
    this.resetActors(true);
    this.state = snapshot;

    const scene = this.scene();
    scene.cameras.main.stopFollow();
    for (const actor of snapshot.scene.actors) {
      const visual = scene.characters.get(actor.id);
      if (!visual) throw new Error('剧情场景对象未绘制：' + actor.id);
      this.actors.set(actor.id, { visual, facing: actor.facing,
        unpositioned: actor.unpositioned, storyPoseHold: actor.storyPoseHold });
      const performer = this.actors.get(actor.id)!;
      if (actor.storyPoseHold !== undefined && actor.animationPlaying !== false) this.watchPose(performer);
    }
    if (snapshot.camera) scene.cameras.main.centerOn(snapshot.camera.x, snapshot.camera.y);
    if (snapshot.curtain) { this.opacity = snapshot.curtain.opacity; this.color = snapshot.curtain.color; }
    if (snapshot.audio) this.app.audio?.restoreStoryAudio(snapshot.audio);
    this.applyMapEffect(snapshot.mapEffect ?? this.mapEffect);
    this.drawCurtain();
  }
  async travel(destination: TravelDestination, signal: AbortSignal): Promise<void> {
    await this.stage({ type: 'stage', ...destination, playerVisible: true, cast: [] }, signal);
  }
  private face(actor: Performer, facing: Facing): void {
    actor.clearPose?.(); delete actor.storyPoseHold;
    actor.facing = facing;
    setCharacterClip(this.scene(), actor.visual, `idle-${facing}`);
  }
  private watchPose(actor: Performer, signal?: AbortSignal): void {
    actor.clearPose?.();
    const layers = actor.visual.layers;
    const hold = actor.storyPoseHold;
    const complete = () => {
      cleanup();
      if (this.skipping || actor.visual.layers !== layers || !actor.visual.container.scene) return;
      if (hold) {
        for (const layer of layers) { layer.anims.setProgress(1); layer.anims.stop(); }
      } else this.face(actor, actor.facing);
    };
    const cleanup = () => {
      layers[0]?.off('animationcomplete', complete);
      signal?.removeEventListener('abort', cleanup);
      if (actor.clearPose === cleanup) delete actor.clearPose;
    };
    actor.clearPose = cleanup;
    layers[0]?.once('animationcomplete', complete);
    signal?.addEventListener('abort', cleanup, { once: true });
  }
  private turn(actor: Performer, facing: Facing): void {
    if (actor.storyPoseHold === undefined || !actor.visual.clipName) { this.face(actor, facing); return; }
    const animation = characterAnimationState(actor.visual);
    const clip = actor.visual.clipName.replace(/-(north|south|east|west)$/, `-${facing}`) as NonNullable<CharacterVisual['clipName']>;
    actor.clearPose?.(); actor.facing = facing;
    setCharacterClip(this.scene(), actor.visual, clip);
    for (const layer of actor.visual.layers) {
      layer.anims.setProgress(animation.progress ?? 0);
      if (animation.playing === false) layer.anims.stop();
    }
    if (animation.playing !== false) this.watchPose(actor);
  }
  private drawCurtain(): void {
    const scene = this.scene();
    if (!this.curtain?.scene) this.curtain = scene.add.rectangle(0, 0, 1, 1, this.color).setOrigin(0).setScrollFactor(0).setDepth(STORY_CURTAIN_DEPTH);
    this.curtain.setPosition(-scene.scale.width, -scene.scale.height)
      .setSize(scene.scale.width * STORY_CURTAIN_COVERAGE_SCALE, scene.scale.height * STORY_CURTAIN_COVERAGE_SCALE)
      .setFillStyle(this.color).setAlpha(this.opacity).setVisible(this.opacity > 0);
    scene.clearEarlyCurtain();
  }
  private wait(playback: PerformancePlayback, start: (complete: () => void) => () => void, settle: () => void = () => {}): Promise<void> {
    playback.signal.throwIfAborted();
    if (playback.skipSignal.aborted) { settle(); return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      let done = false, clean = () => {};
      const finish = (aborted = false) => {
        if (done) return; done = true; clean();
        playback.signal.removeEventListener('abort', abort);
        playback.skipSignal.removeEventListener('abort', skip);
        if (aborted) reject(playback.signal.reason ?? new DOMException('cancelled', 'AbortError'));
        else { try { settle(); resolve(); } catch (error) { reject(error); } }
      };
      const abort = () => finish(true), skip = () => finish();
      playback.signal.addEventListener('abort', abort, { once: true });
      playback.skipSignal.addEventListener('abort', skip, { once: true });
      try { clean = start(() => finish()); if (done) clean(); }
      catch (error) { done = true; playback.signal.removeEventListener('abort', abort); playback.skipSignal.removeEventListener('abort', skip); clean(); reject(error); }
    });
  }
  private delay(duration: number, playback: PerformancePlayback): Promise<void> {
    if (!duration) return Promise.resolve();
    return this.wait(playback, complete => {
      const timer = this.scene().time.delayedCall(duration, complete); return () => timer.remove();
    });
  }
  private async pan(x: number, y: number, motion: 'pan' | 'cut', playback: PerformancePlayback): Promise<void> {
    const camera = this.scene().cameras.main;
    camera.stopFollow();
    const scroll = camera.getScroll(x, y);
    const duration = motion === 'cut' ? 0 : cameraDuration(Math.hypot(scroll.x - camera.scrollX, scroll.y - camera.scrollY));
    if (!duration) { camera.centerOn(x, y); return; }
    await this.wait(playback, complete => {
      camera.once(Phaser.Cameras.Scene2D.Events.PAN_COMPLETE, complete);
      camera.pan(x, y, duration, 'Linear', true);
      return () => { camera.off(Phaser.Cameras.Scene2D.Events.PAN_COMPLETE, complete); camera.panEffect.reset(); };
    }, () => camera.centerOn(x, y));
  }
  private async walk(action: WalkAction, playback: PerformancePlayback): Promise<void> {
    const scene = this.scene(), movement = scene.movement!;
    const actor = this.actor(action.target), visual = actor.visual;
    actor.clearPose?.(); delete actor.storyPoseHold;
    const from = movement.position(visual);
    const destination = { x: action.x, y: action.y };
    const facing = from.x === action.x && from.y === action.y ? actor.facing : faceTarget(from, action);
    const land = () => {
      movement.place(visual, destination);
      this.face(actor, facing);
      if (action.followCamera) scene.cameras.main.centerOn(action.x, action.y);
    };
    if (!movement.actor(visual).enabled()) { land(); return; }
    const body = movement.body(visual), immovable = body.immovable;
    if (action.followCamera) scene.cameras.main.startFollow(visual.container, true, 1, 1);
    try {
      body.setImmovable(false);
      const route = movement.walkTo(visual, destination, action.speedPxPerSecond);
      await this.wait(playback, complete => {
        const update = () => {
          if (route.state === 'failed' || route.state === 'arrived') { complete(); return; }
          const dx = body.velocity.x, dy = body.velocity.y;
          if (Math.hypot(dx, dy) > .01) {
            actor.facing = Math.abs(dx) > Math.abs(dy) ? dx < 0 ? 'west' : 'east' : dy < 0 ? 'north' : 'south';
            setCharacterClip(scene, visual, `walk-${actor.facing}`);
          } else this.face(actor, actor.facing);
        };
        scene.events.on(Phaser.Scenes.Events.POST_UPDATE, update); update();
        return () => scene.events.off(Phaser.Scenes.Events.POST_UPDATE, update);
      }, () => {
        if (route.state === 'failed' && !this.dynamicStage)
          throw new Error(`剧情${route.error?.message ?? '道路不可达'}：${action.target} → (${action.x}, ${action.y})`);
        land();
      });
    } finally {
      movement.stop(visual); body.setImmovable(immovable);
      if (action.followCamera) scene.cameras.main.stopFollow();
    }
  }
  async parallel(actions: PerformanceAction[], playback: PerformancePlayback): Promise<void> {
    const flatten = (action: PerformanceAction): VisualAction[] => action.type === 'parallel' ? action.actions.flatMap(flatten) : [action];
    const flat = actions.flatMap(flatten);
    await Promise.all(flat.map(action => this.executeAction(action, playback)));
    if (playback.skipSignal.aborted) return;
    // 子动作单独落位后，按最终站位整组重新校验一次，避免按到达先后互相阻挡。
    const movement = this.scene().movement;
    if (!movement) return;
    const placements = flat.flatMap(action => {
      if (action.type !== 'walk' && action.type !== 'appear' && action.type !== 'leave') return [];
      const bound = this.state?.bindings.find(([alias]) => alias === action.target)?.[1];
      const performer = this.actors.get(bound ?? action.target);
      if (!performer || action.type === 'walk' && performer.unpositioned) return [];
      return [{ visual: performer.visual,
        position: action.type === 'appear' ? { x: action.x, y: action.y } : movement.position(performer.visual),
        enabled: action.type === 'appear' || action.type === 'walk' && performer.visual.container.visible }];
    });
    if (placements.length) movement.placeAll(placements);
  }
  private applySceneAction(action: PerformanceAction): void {
    const previous = this.captureStage();
    if (!previous) throw new Error('剧情场景尚未准备好');
    const next = applyStorySceneAction(previous, action);
    const scene = this.scene();
    scene.ensureActors(next);
    this.state = next;
    // appear 在朝向不变时也需重设待机；这里直接查新 bindings，因刚创建的实例尚未进 this.actors。
    const appearing = action.type === 'appear'
      ? next.bindings.find(([alias]) => alias === action.target)?.[1] : undefined;
    const placements: {visual: CharacterVisual; position: {x:number;y:number}; enabled: boolean}[] = [];
    for (const actor of next.scene.actors) {
      const visual = scene.characters.get(actor.id);
      if (!visual) throw new Error('剧情场景对象未绘制：' + actor.id);
      const before = previous.scene.actors.find(candidate => candidate.id === actor.id);
      let performer = this.actors.get(actor.id);
      if (!performer || performer.visual !== visual) {
        performer = {visual, facing:actor.facing,unpositioned:actor.unpositioned};
        this.actors.set(actor.id, performer);
      }
      performer.unpositioned = actor.unpositioned;
      if (!before || actor.x !== before.x || actor.y !== before.y || actor.visible !== before.visible || actor.alpha !== before.alpha) {
        placements.push({visual, position:actor, enabled:actor.visible && !actor.unpositioned});
        visual.container.setVisible(actor.visible && !actor.unpositioned).setAlpha(actor.alpha ?? 1);
      }
      if (!before || actor.facing !== before.facing || actor.id === appearing) {
        if (action.type === 'face') this.turn(performer, actor.facing);
        else this.face(performer, actor.facing);
      }
    }
    if (action.type === 'world-object') {
      for (const placement of placements) scene.movement!.placeContent(placement.visual, placement.position, placement.enabled);
    } else if (placements.length) scene.movement!.placeAll(placements);
  }
  async execute(action: VisualAction, playback: PerformancePlayback, pendingEntrances?: readonly string[]): Promise<void> {
    await this.executeAction(action, playback, pendingEntrances);
  }
  private async executeAction(action: VisualAction, playback: PerformancePlayback,
    pendingEntrances?: readonly string[]): Promise<void> {
    playback.signal.throwIfAborted();
    if (action.type === 'walk') {
      const resolved = await this.resolveWalk(action, playback.signal);
      playback.signal.throwIfAborted();
      if (!resolved) return;
      action = resolved;
    }
    if (playback.skipSignal.aborted && !this.skipping) {
      const current = this.captureStage();
      if (current) this.applyLogicalStage(current); else this.skipping = true;
    } else if (!playback.skipSignal.aborted) this.skipping = false;
    if (this.skipping) {
      switch (action.type) {
        case 'instant-message': this.app.ui.showInstant(action.text); return;
        case 'stage': await this.stage(action, playback.signal, pendingEntrances, playback.skipSignal); return;
        case 'town-pose': this.applyLogicalAction(action); return;
        case 'refresh-appearance': this.refreshLogicalAppearance(); return;
        case 'fade': this.opacity = action.opacity; this.color = action.color; return;
        case 'stop-audio': this.app.audio?.stopStoryAudio(); return;
        case 'music': this.app.audio?.setStoryMusic(action.sound); return;
        case 'map-effect': this.mapEffect = action.enabled; return;
        case 'pose': await this.poseAction(action, playback); return;
        case 'camera': {
          const target = this.state?.bindings.find(([alias]) => alias === action.target)?.[1];
          const actor = this.state?.scene.actors.find(actor => actor.id === target);
          if (actor && !actor.unpositioned && this.state) this.state.camera = { x: actor.x, y: actor.y };
          return;
        }
        case 'camera-point': if (this.state) this.state.camera = { x: action.x, y: action.y }; return;
        case 'walk':
          this.applyLogicalAction(action);
          if (action.followCamera && this.state) {
            const target = this.state.bindings.find(([alias]) => alias === action.target)?.[1];
            const actor = this.state.scene.actors.find(actor => actor.id === target);
            if (actor && !actor.unpositioned) this.state.camera = { x: actor.x, y: actor.y };
          }
          return;
        case 'world-object': case 'appear': case 'show': case 'leave': case 'face':
          this.applyLogicalAction(action); return;
        default: return;
      }
    }
    const scene = this.scene();
    switch (action.type) {
      case 'instant-message': this.app.ui.showInstant(action.text);return;
      case 'town-pose': {
        const current = this.captureStage();
        if (!current) return;
        const next = applyStorySceneAction(current, action);
        const player = next.scene.actors.find(actor => actor.id === 'player');
        const scene = this.scene();
        let refreshed: CharacterVisual | undefined;
        if (player) {
          const completed = await this.prepareVisual(playback.signal, playback.skipSignal, async signal => {
            try {
              refreshed = await scene.refreshActorAppearance(player, next, this.appearance, signal);
            } catch {
              // 外观加载失败时由下方的完整舞台重建接手。
              signal.throwIfAborted();
            }
          });
          if (!completed) {
            this.applyLogicalStage(next);
            return;
          }
        }
        if (refreshed) {
          const performer = this.actors.get('player');
          if (performer) performer.visual = refreshed;
          this.state = next;
          this.scenes.set(next.map, structuredClone(next.scene));
          return;
        }
        await this.stage(next, playback.signal, undefined, playback.skipSignal);
        return;
      }
      case 'refresh-appearance': {
        const stage=this.captureStage();
        if(stage){
          this.clearRefreshedAppearances(stage);
          await this.stage(stage,playback.signal,undefined,playback.skipSignal);
        }
        return;
      }
      case 'stage': await this.stage(action, playback.signal, pendingEntrances, playback.skipSignal); return;
      case 'world-object': {
        if (action.command.kind === 'place') {
          const actor = action.command.entity.actor;
          const prepared = await this.prepareVisual(playback.signal, playback.skipSignal,
            visualSignal => scene.prepareActorAssets(actor, visualSignal));
          if (!prepared) {
            const logical = this.captureStage(); if (logical) this.applyLogicalStage(logical);
            this.applyLogicalAction(action); return;
          }
        }
        playback.signal.throwIfAborted(); this.applySceneAction(action); return;
      }
      case 'appear': {
        this.applySceneAction(action); return;
      }
      case 'show': {
        this.applySceneAction(action); return;
      }
      case 'leave': {
        const target = this.actor(action.target).visual.container;
        for (const effect of this.effects) if (effect.parentContainer === target) {
          const x = target.x + effect.x, y = target.y + effect.y;
          target.remove(effect); scene.add.existing(effect); effect.setPosition(x, y).setDepth(target.depth + 1);
        }
        this.applySceneAction(action); return;
      }
      case 'face': {
        const actor = this.present(action.target);
        if (actor?.storyPoseHold !== undefined && actor.visual.clipName) {
          const clip = actor.visual.clipName.replace(/-(north|south|east|west)$/, `-${action.facing}`) as NonNullable<CharacterVisual['clipName']>;
          if (!await this.prepareVisual(playback.signal, playback.skipSignal,
            signal => scene.prepareClipAssets(actor.visual.actor, clip, signal))) {
            const current = this.captureStage(); if (current) this.applyLogicalStage(current);
            this.applyLogicalAction(action); return;
          }
        }
        this.applySceneAction(action); return;
      }
      case 'walk': {
        await this.walk(action, playback);
        this.applySceneAction(action);
        return;
      }
      case 'pose': await this.poseAction(action, playback); return;
      case 'camera': {
        const actor = this.present(action.target);
        if (!actor) return;
        const target = actor.visual.container;
        await this.pan(target.x, target.y, action.motion, playback); return;
      }
      case 'camera-point': await this.pan(action.x, action.y, action.motion, playback); return;
      case 'effect': {
        if (playback.skipSignal.aborted) return;
        const performer = this.present(action.target);
        if (!performer) return;
        const visual = performer.visual;
        const target = visual.container;
        if (!target.visible) return;
        if (!await this.prepareVisual(playback.signal, playback.skipSignal,
          signal => scene.prepareEffectAssets(action.effect, signal))) return;
        const clip = this.app.world.storyEffects?.[action.effect]?.clips.default;
        if (!clip) throw new Error('剧情特效缺失：' + action.effect);
        const anchor = visual.actor.effectAnchor ?? { x: 0, y: 0 };
        const effect = createEffect(scene, clip, anchor.x, anchor.y);
        target.add(effect);
        this.effects.add(effect); effect.once('destroy', () => this.effects.delete(effect)); return;
      }
      case 'location-effect': {
        if (playback.skipSignal.aborted) return;
        if (!await this.prepareVisual(playback.signal, playback.skipSignal,
          signal => scene.prepareEffectAssets(action.effect, signal))) return;
        const placed = this.app.world.storyEffects?.[action.effect];
        if (!placed) throw new Error('剧情特效缺失：' + action.effect);
        const effect = createEffect(scene, placed.clips.default, action.x, action.y);
        this.effectLayer(placed.placement === 'ground').add(effect);
        this.effects.add(effect); effect.once('destroy', () => this.effects.delete(effect)); return;
      }
      case 'map-effect': this.applyMapEffect(action.enabled); return;
      case 'wait': await this.delay(action.durationMs, playback); return;
      case 'sound': if (!playback.skipSignal.aborted) this.app.audio?.effect(action.sound); return;
      case 'stop-audio': this.app.audio?.stopStoryAudio(); return;
      case 'music': this.app.audio?.setStoryMusic(action.sound); return;
      case 'fade': {
        this.color = action.color;
        const settle = () => { this.opacity = action.opacity; this.drawCurtain(); };
        if (!action.durationMs) { settle(); return; }
        await this.wait(playback, complete => {
          const tween = scene.tweens.add({ targets: this, opacity: action.opacity, duration: action.durationMs, onUpdate: () => this.drawCurtain(), onComplete: complete });
          return () => tween.remove();
        }, settle); return;
      }
    }
  }
  private async poseAction(action: Extract<VisualAction, { type: 'pose' }>, playback: PerformancePlayback): Promise<void> {
    const actor = this.present(action.target);
    if (!actor) {
      // 逻辑舞台还没画出演员时，姿态仍要写进快照，之后补画才不会退回待机。
      if (this.skipping && this.state?.scene) this.applyLogicalAction(action);
      return;
    }
    const scene = this.scene();
    const clip = `${action.pose}-${actor.facing}` as const;
    if (this.skipping && scene.textures && missingSceneAssets(scene, characterAssets(actor.visual.actor, [clip])).length) {
      this.applyLogicalAction(action); return;
    }
    if (!this.skipping && !await this.prepareVisual(playback.signal, playback.skipSignal,
      signal => scene.prepareClipAssets(actor.visual.actor, clip, signal))) {
      const logical = this.captureStage(); if (logical) this.applyLogicalStage(logical);
      this.applyLogicalAction(action); return;
    }
    actor.clearPose?.();
    actor.storyPoseHold = action.pose === 'idle' ? undefined : !!action.hold;
    setCharacterClip(scene, actor.visual, clip, true);
    if (actor.storyPoseHold !== undefined) this.watchPose(actor, playback.signal);
    await this.delay(action.durationMs, playback);
    if (playback.skipSignal.aborted || this.skipping) {
      actor.clearPose?.();
      if (action.hold && action.pose !== 'idle') {
        for (const layer of actor.visual.layers) { layer.anims.setProgress(1); layer.anims.stop(); }
      } else this.face(actor, actor.facing);
      if (this.state?.scene) this.applyLogicalAction(action);
    }
  }
  private applyLogicalAction(action: LogicalSceneAction): void {
    if (!this.state) throw new Error('跳过时剧情舞台尚未准备好');
    const next = applyStorySceneAction(this.state, action);
    this.state = next;
    this.scenes.set(next.map, structuredClone(next.scene));
  }
  private refreshLogicalAppearance(): void {
    const stage = this.captureLogicalStage();
    if (!stage) return;
    this.clearRefreshedAppearances(stage);
    this.state = stage;
    this.scenes.set(stage.map, structuredClone(stage.scene));
  }
  private clearRefreshedAppearances(stage: StoryStageSnapshot): void {
    const world = this.app.session.storyWorld;
    for (const actor of stage.scene.actors) {
      if (actor.id === 'player' || actor.memberId || world.hasAppearanceOverride(actor.actor)) delete actor.appearance;
    }
  }
  async finish(completed: boolean, signal?: AbortSignal): Promise<void> {
    if (completed) {
      signal?.throwIfAborted();
      this.finalStage = this.captureStage();
      if (this.skipping) return;
      for (const actor of this.actors.values()) this.scene().movement?.stop(actor.visual);
      return;
    }
    if (this.skipping) { await this.release(); return; }
    this.epoch++;
    if (signal && !signal.aborted && this.baseline) await this.restoreStage(this.baseline, signal);
    else {
      if (this.baseline?.audio) this.app.audio?.restoreStoryAudio(this.baseline.audio);
      await this.release();
    }
  }
  async release(): Promise<void> {
    if (this.closing) return this.closing;
    if (this.opening) await this.opening.catch(() => {});
    if (this.closing) return this.closing;
    this.skipping = false;
    this.epoch++;
    this.resetActors(); this.opacity = 0; this.finalStage = undefined; this.baseline = undefined;
    this.worldOrigin = undefined; this.worldOriginRevision = undefined;
    this.state = undefined; this.walkTerrain = undefined; this.dynamicStage = true;
    this.scenes.clear(); this.committedScenes.clear();
    this.groundEffects = undefined; this.topEffects = undefined; this.toneFilter = undefined; this.mapEffect = false;
    const scene = this.scene();
    if (scene.sys.isActive() || scene.sys.isPaused() || scene.sys.isSleeping?.()) {
      scene.releaseStage();
      const closing = new Promise<void>(resolve => {
        scene.events.once(Phaser.Scenes.Events.SHUTDOWN, resolve);
        scene.scene.stop();
      });
      this.closing = closing;
      try { await closing; } finally { if (this.closing === closing) this.closing = undefined; }
    }
    const world = this.world();
    if (this.app.ui?.mode === 'game' && world?.map) this.app.audio?.enterMap(world.map.id);
  }
}
