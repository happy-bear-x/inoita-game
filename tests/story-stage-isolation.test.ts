import assert from 'node:assert/strict';
import { installTextureLoader } from '../src/rendering/scene-assets.ts';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { StoryContext } from '../src/application/ports.ts';
import type { ActorDefinition, WorldIndex, WorldMap } from '../src/domain/content.ts';
import { actorWorldPlacement } from '../src/domain/scene-snapshot.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import { mirroredCollision, NavigationWorld } from '../src/domain/navigation-world.ts';
import { WalkRoute } from '../src/domain/walk-route.ts';
import type { Wardrobe } from '../src/rendering/wardrobe.ts';
import { validateStoryStageSnapshot, type StoryStage, type StoryStageSnapshot } from '../src/domain/story-performance.ts';
import { SCENE_KEYS } from '../src/application/scene-keys.ts';
import {StoryWorldState} from '../src/domain/story-world.ts';
import { stageSnapshot } from './helpers/story-stage.ts';
import type { WorldScene } from '../src/scenes/world-scene.ts';
import type { StoryStageScene as StageSceneType } from '../src/scenes/story-stage-scene.ts';
import type { CharacterVisual } from '../src/rendering/characters.ts';

const hook = registerHooks({ resolve(specifier, context, next) {
  return specifier === 'phaser' ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(`
    export default {Scene:class {}, Physics:{Arcade:{Body:class {}}},BlendModes:{NORMAL:0,SCREEN:1,ADD:2,MULTIPLY:3},
      Scenes:{Events:{CREATE:'create',SHUTDOWN:'shutdown',PRE_UPDATE:'preupdate',POST_UPDATE:'postupdate',PRE_RENDER:'prerender',RENDER:'render'}},
      Cameras:{Scene2D:{Events:{PAN_COMPLETE:'pancomplete'}}}};
  `)}` } : next(specifier, context);
} });
const { StoryPresenter } = await import('../src/rendering/story-presenter.ts');
const { StoryStageScene, STAGE_BACKDROP_COLOR, STAGE_TRANSPARENT_COLOR } = await import('../src/scenes/story-stage-scene.ts');
const { MovementWorld } = await import('../src/rendering/movement-world.ts');
hook.deregister();

const appearance = { id: 'hero', clips: {} } as ActorDefinition;

test('the initial curtain is drawn during create before readiness and survives map preparation', () => {
  const sequence: string[] = [], covers: { destroyed: boolean }[] = [], occlusions: boolean[] = [];
  const events = new EventEmitter(), scale = Object.assign(new EventEmitter(), { width: 320, height: 200 });
  const scene = new StoryStageScene({} as StoryContext);
  Object.assign(scene, { events, scale, cameras: { main: { setBackgroundColor() {} } }, input: {},
    scene: { get: (key: string) => key === SCENE_KEYS.world
      ? { setStageOccluded(value: boolean) { occlusions.push(value); } } : undefined },
    add: { rectangle(x: number, y: number, width: number, height: number, color: number) {
      assert.deepEqual({x,y,width,height,color}, {x:-320,y:-200,width:960,height:600,color:0});
      sequence.push('cover');
      const cover = { destroyed: false, setOrigin() { return this; }, setScrollFactor() { return this; },
        setDepth() { return this; }, setAlpha(opacity: number) { assert.equal(opacity, 1); return this; },
        destroy() { this.destroyed = true; } };
      covers.push(cover); return cover;
    } }
  });
  scene.create({ initialCurtain: { opacity: 1, color: 0 }, onReady: () => sequence.push('ready') });
  assert.deepEqual(sequence, ['cover']);
  assert.deepEqual(occlusions, [false], '首幕透明，正式世界保持可见');
  events.emit('create'); assert.deepEqual(sequence, ['cover', 'ready']);
  scene.releaseStage(true); assert.equal(covers[0].destroyed, false);
  assert.deepEqual(occlusions, [false], '保留幕布的中间释放不解除遮挡状态');
  scene.clearEarlyCurtain(); assert.equal(covers[0].destroyed, true);
  scene.showInitialCurtain({ opacity: 1, color: 0 });
  events.emit('shutdown'); assert.equal(covers[1].destroyed, true);
  assert.deepEqual(occlusions, [false, false], 'shutdown 后正式世界恢复可见');
});

test('create failure reaches the caller waiting for the stage', () => {
  const events = new EventEmitter(), errors: unknown[] = [];
  const scene = new StoryStageScene({} as StoryContext);
  Object.assign(scene, { events, scale: Object.assign(new EventEmitter(), { width: 320, height: 200 }),
    cameras: { main: { setBackgroundColor() {} } }, input: {},
    scene: { get: () => ({ setStageOccluded() {} }) },
    add: { rectangle() { throw new Error('rectangle failed'); } }
  });
  assert.throws(() => scene.create({ initialCurtain: { opacity: 1, color: 0 }, onReady() {}, onError: error => errors.push(error) }), /rectangle failed/);
  assert.equal(errors.length, 1, '启动失败必须结算等待者');
});

test('the stage backdrop turns opaque only after a map is drawn and transparent on release', async () => {
  const colors: string[] = [];
  const map = { id: 'small', name: 'Small', width: 256, height: 448, columns: 16, rows: 28,
    tileSize: 16, blocked: [], ground: 'ground.png', canopy: 'canopy.png', features: [], entities: [] } as unknown as WorldMap;
  const app = {
    world: { maps: [{ id: 'small', file: 'small.json' }], props: [], actors: { hero: appearance }, storyEffects: {} },
    content: { map: async () => map },
    wardrobe: { textures: [] },
    session: { evaluateCondition: () => true, storyWorld: { visit: 0, currentLocation: { map: 'small' }, visible: () => true,
      actorAppearance: (actor: string) => actor, projectEntities: (_map: string, base: unknown[]) => base } },
    campaign: { start: { actor: 'hero' }, placements: [] }
  } as unknown as StoryContext;
  const scene = new StoryStageScene(app);
  const image = () => {
    const value: Record<string, unknown> = { scene: {}, setOrigin() { return value; }, setDepth() { return value; },
      setFlipX() { return value; }, setBlendMode() { return value; }, destroy() { value.scene = undefined; } };
    return value;
  };
  const container = () => {
    const value = Object.assign(new EventEmitter(), { x: 0, y: 0, scene: {}, visible: true,
      setOrigin() { return value; }, setDepth() { return value; }, setScrollFactor() { return value; },
      setPosition() { return value; }, setSize() { return value; }, setAlpha() { return value; },
      setVisible(next: boolean) { value.visible = next; return value; },
      destroy() { (value as { scene?: unknown }).scene = undefined; } });
    return value;
  };
  const camera = { scrollX: 0, scrollY: 0, width: 960, height: 640, zoom: 1,
    setBackgroundColor(color: string) { colors.push(color); return camera; },
    setZoom() { return camera; }, setRoundPixels() { return camera; }, setBounds() { return camera; }, centerOn() { return camera; } };
  const occlusions: boolean[] = [];
  Object.assign(scene, {
    scene: { get: (key: string) => key === SCENE_KEYS.world
      ? { setStageOccluded(value: boolean) { occlusions.push(value); } } : undefined },
    events: new EventEmitter(), scale: { width: 960, height: 640, on() {}, off() {} },
    game: { canvas: { getBoundingClientRect: () => ({ width: 960, height: 640 }) } },
    sys: { isActive: () => true }, cameras: { main: camera },
    add: { image, container, group: () => ({ add() {} }) },
    physics: { world: { on() {}, add() {} }, add: { collider: () => ({}) } },
    textures: { exists: () => true, get: () => ({ has: () => true }), remove() {}, createCanvas() {} },
    anims: { exists: () => false, remove() {} }, input: {},
    load: { image() {}, start() {}, on() {}, once() {}, off() {} }
  });
  const saved = { register: MovementWorld.prototype.register, setEnabled: MovementWorld.prototype.setEnabled,
    destroy: MovementWorld.prototype.destroy };
  MovementWorld.prototype.register = function () { return {} as never; };
  MovementWorld.prototype.setEnabled = function () {};
  MovementWorld.prototype.destroy = function () {};
  const stage = stageSnapshot({ type: 'stage', map: 'small', x: 16, y: 16, facing: 'south', playerVisible: true, cast: [] });
  const content = app.content as unknown as { map: (file: string, signal?: AbortSignal) => Promise<WorldMap> };
  try {
    content.map = async () => { throw new Error('load failed'); };
    await assert.rejects(scene.showStage(stage, new AbortController().signal, appearance));
    assert.ok(!colors.includes(STAGE_BACKDROP_COLOR));
    assert.ok(!occlusions.includes(true), '首张图失败时正式世界不被遮挡');

    content.map = async () => map;
    await scene.showStage(stage, new AbortController().signal, appearance);
    assert.equal(colors.at(-1), STAGE_BACKDROP_COLOR);
    assert.deepEqual(occlusions, [true], '舞台铺满后才停掉正式世界');
    const previousPlayer=scene.player;
    app.world.actors.broken={id:'broken',clips:{'idle-east':{layers:[]}}} as unknown as ActorDefinition;
    const invalidCast=stageSnapshot({...stage,cast:[{id:'broken',actor:'broken',x:8,y:8,facing:'south',visible:true}]});
    await assert.rejects(scene.showStage(invalidCast,new AbortController().signal,appearance),/角色动作缺少资源/);
    assert.equal(scene.player,previousPlayer);assert.equal(scene.characters.size,1);
    assert.ok(previousPlayer?.container.scene,'下一幕构造失败保留当前角色');
    previousPlayer!.container.x=99;
    scene.ensureActors(stageSnapshot({...stage},[{id:'entity:door',ref:{source:'world',map:stage.map,entityId:'door'},authority:'static',actor:'hero',x:24,y:40,facing:'west',visible:true}]));
    assert.equal(scene.player,previousPlayer);assert.equal(scene.player!.container.x,99,'补充物件不打断既有走位');
    assert.ok(scene.characters.has('entity:door'));

    content.map = async () => { throw new Error('load failed'); };
    await assert.rejects(scene.showStage({ ...stage, map: 'other' }, new AbortController().signal, appearance));
    assert.equal(colors.at(-1), STAGE_BACKDROP_COLOR);
    assert.equal(occlusions.at(-1), true, '换图失败时保留遮挡，不露出正式世界');

    scene.releaseStage();
    assert.equal(colors.at(-1), STAGE_TRANSPARENT_COLOR);
    assert.deepEqual(occlusions, [true, false], '舞台释放后正式世界恢复渲染');
    // SHUTDOWN 时 CameraManager 可能已经销毁主相机，清理路径不能抛错。
    (scene.cameras as unknown as { main?: unknown }).main = undefined;
    assert.doesNotThrow(() => scene.releaseStage());
    assert.equal(occlusions.at(-1), false);
  } finally {
    MovementWorld.prototype.register = saved.register;
    MovementWorld.prototype.setEnabled = saved.setEnabled;
    MovementWorld.prototype.destroy = saved.destroy;
  }
});

test('a stage map draws static map entities and removes them with the map', async () => {
  const { drawStoryCharacters } = await import('../src/rendering/story-map-view.ts');
  const containers: { x: number; y: number; depth: number; scene?: unknown; setDepth(value: number): unknown; destroy(): void }[] = [];
  const scene = {
    add: {
      image() {
        const value: { scene?: unknown; setOrigin(): unknown; setDepth(): unknown; setFlipX(): unknown; setBlendMode(): unknown; destroy(): void } = {
          scene: {}, setOrigin() { return value; }, setDepth() { return value; }, setFlipX() { return value; },
          setBlendMode() { return value; }, destroy() { value.scene = undefined; }
        };
        return value;
      },
      container(x: number, y: number) {
        const value: { x: number; y: number; depth: number; scene?: unknown; setDepth(next: number): unknown; setVisible(): unknown; setAlpha(): unknown; destroy(): void } = {
          x, y, depth: 0, scene: {},
          setDepth(next) { this.depth = next; return this; },
          setVisible() { return this; }, setAlpha() { return this; },
          destroy() { this.scene = undefined; }
        };
        containers.push(value); return value;
      }
    },
    textures: { exists: () => false, remove() {} }
  };
  const map = { id: 'small', features: [], entities: [
    { id: 'exit', actor: 'map-exit-x', x: 24, y: 48 },
    { id: 'steel', actor: 'steel-door-x', x: 30, y: 64 },
    { id: 'torch', actor: 'torch-x', x: 12, y: 20 },
    { id: 'chest', actor: 'treasure-box-x', x: 8, y: 16 },
    { id: 'spring', actor: 'clear-springs-x', x: 4, y: 8, spring: true }
  ] } as unknown as WorldMap;
  const actors = map.entities.map(entity => ({...entity, ref:{source:'world' as const,map:map.id,entityId:entity.id}, authority:'static' as const, facing:'south' as const, visible:true}));
  const appearances = new Map(actors.map(actor => [actor.id, {id:actor.actor,clips:{}} as ActorDefinition]));
  const characters = drawStoryCharacters(scene as unknown as Parameters<typeof drawStoryCharacters>[0], actors, appearances);
  assert.equal(containers.length, 5, '完整名单中的门、火把、宝箱与泉水全部绘制');
  assert.deepEqual({ x: containers[0]!.x, y: containers[0]!.y, depth: containers[0]!.depth }, { x: 24, y: 48, depth: 48.5 });
  assert.deepEqual({ x: containers[1]!.x, y: containers[1]!.y, depth: containers[1]!.depth }, { x: 30, y: 64, depth: 64.5 });
  assert.deepEqual({ x: containers[2]!.x, y: containers[2]!.y, depth: containers[2]!.depth }, { x: 12, y: 20, depth: 20.5 });
  for(const visual of characters.values())visual.container.destroy();
  assert(containers.every(container => container.scene === undefined), '清理演出地图时一并销毁门');
});

function readGameContent<T>(file: string): T {
  return JSON.parse(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'));
}

function openStageMap(id: string): WorldMap {
  return { id, name: id, width: 1024, height: 1024, tileSize: 16, columns: 64, rows: 64,
    blocked: Array<boolean>(64 * 64).fill(false), ground: '', canopy: '', features: [], entities: [], exits: [] };
}

function harness(map = openStageMap('home'), playerAppearance = appearance) {
  const owner = {};
  const container = (x: number, y: number) => Object.assign(new EventEmitter(), {
    x, y, scene: owner as object | undefined, visible: true,
    setVisible(value: boolean) { this.visible = value; return this; },
    setDepth() { return this; }, setOrigin() { return this; }, setScrollFactor() { return this; },
    setPosition(x: number, y: number) { this.x = x; this.y = y; return this; },
    setSize() { return this; }, setFillStyle() { return this; }, setAlpha() { return this; },
    destroy() { this.scene = undefined; }
  });
  const visual = (x: number, y: number) => ({ actor: playerAppearance, entity: { id: 'player', actor: 'hero', x, y }, container: container(x, y), layers: [], clipName: null });
  const world = { map, player: visual(10, 20), facing: 'south', characters: [], worldReady: () => true,
    cameras: { main: { scrollX: 5, scrollY: 6 } },
    scene: { launch() { throw new Error('active stage must be reused'); }, restart() { throw new Error('formal world must be retained'); } },
    captureStoryScene(this: WorldScene){return {map:this.map!.id,actors:[
      {id:'player',ref:{source:'party',memberId:'player'},actor:'hero',x:this.player!.container.x,y:this.player!.container.y,facing:this.facing,visible:true},
      ...this.characters.map(visual=>({id:'entity:'+visual.entity.id,ref:{source:'world',map:this.map!.id,entityId:visual.entity.id},authority:'static',actor:visual.entity.actor,
        characterId:visual.entity.characterId,x:visual.container.x,y:visual.container.y,facing:'south',visible:visual.container.visible}))]};},
    prefetchMap() {}, showStage() { throw new Error('formal world must not prepare cinematics'); }
  } as unknown as WorldScene;
  let released = 0, rendered = 0;
  const placeAllGroups: number[] = [], audioMaps: string[] = [];
  const navigation = new NavigationWorld(map);
  const movement = {
    stop() {}, remove() {}, register() {}, setEnabled() {}, setGhost() {},
    position(target: ReturnType<typeof visual>) { return { x: target.container.x, y: target.container.y }; },
    actor(target: ReturnType<typeof visual>) { return { enabled: () => target.container.visible !== false }; },
    body() { return { immovable: true, velocity: { x: 0, y: 0 }, setImmovable(value: boolean) { this.immovable = value; } }; },
    walkTo(target: ReturnType<typeof visual>, destination: { x: number; y: number }) {
      this.placeAll([{ visual: target, position: destination, enabled: true }]);
      return { state: 'arrived' as const };
    },
    place(target: ReturnType<typeof visual>, position: { x: number; y: number }) {
      this.placeAll([{ visual: target, position, enabled: target.container.visible }]);
    },
    placeContent(target: ReturnType<typeof visual>, position: { x: number; y: number }, enabled?:boolean) {
      placeAllGroups.push(1);
      target.container.x = position.x; target.container.y = position.y;
      if (enabled !== undefined) target.container.visible = enabled;
    },
    placeAll(values: { visual: ReturnType<typeof visual>; position: { x: number; y: number }; enabled?: boolean }[]) {
      placeAllGroups.push(values.length);
      for (const value of values) {
        const current = { x: value.visual.container.x, y: value.visual.container.y };
        const position = current.x === value.position.x && current.y === value.position.y
          ? value.position : navigation.nearest({ collision: mirroredCollision(value.visual.actor.collision) }, value.position);
        value.visual.container.x = position.x; value.visual.container.y = position.y;
        if (value.enabled !== undefined) value.visual.container.visible = value.enabled;
      }
    }
  };
  const events = new EventEmitter(), cameraEvents = new EventEmitter();
  let refreshed = 0;
  const stage = { characters: new Map(), map: undefined as { id: string } | undefined, player: visual(10, 20), facing: 'south', movement,
    cameras: { main: { scrollX: 0, scrollY: 0, width: 960, height: 640, zoom: 1, stopFollow() {},
      getScroll(x: number, y: number) { return { x: x - 480, y: y - 320 }; },
      once: cameraEvents.once.bind(cameraEvents), off: cameraEvents.off.bind(cameraEvents),
      pan() { cameraEvents.emit('pancomplete'); }, panEffect: { reset() {} },
      setScroll(this: { scrollX: number; scrollY: number }, x: number, y: number) { this.scrollX = x; this.scrollY = y; },
      centerOn(this: { scrollX: number; scrollY: number }, x: number, y: number) { this.scrollX = x - 480; this.scrollY = y - 320; }
    } }, sys: { isActive: () => true, isPaused: () => false },
    add: { container, rectangle: () => container(0, 0) }, scale: { width: 960, height: 640 },
    async showStage(this: { map?: { id: string }; player: ReturnType<typeof visual>; characters: Map<string, ReturnType<typeof visual>> }, value: StoryStageSnapshot, signal: AbortSignal) {
      signal.throwIfAborted(); this.map = value.map === map.id ? map : openStageMap(value.map); rendered++;
      this.characters.clear();
      for(const actor of value.scene.actors){
        const character=visual(actor.x,actor.y);character.entity={id:actor.id,actor:actor.actor,x:actor.x,y:actor.y};
        character.container.visible=actor.visible;this.characters.set(actor.id,character);
      }
      this.player=this.characters.get('player')!;
      audioMaps.push(value.map);
      audio.enterMap(value.map);
    },
    refreshActorAppearance(this:{map?:{id:string};characters:Map<string,ReturnType<typeof visual>>;player:ReturnType<typeof visual>},
      actor:StoryStageSnapshot['scene']['actors'][number],value:StoryStageSnapshot){
      if(this.map?.id!==value.map)return undefined;
      const character=visual(actor.x,actor.y);
      character.entity={id:actor.id,actor:actor.actor,x:actor.x,y:actor.y};
      character.container.visible=actor.visible;this.characters.set(actor.id,character);
      if(actor.id==='player')this.player=character;
      refreshed++;
      return character;
    },
    appearanceFor(actor: StoryStageSnapshot['scene']['actors'][number]) {
      return actor.appearance ?? (actor.id === 'player' ? playerAppearance : appearance);
    },
    ensureActors(this:{characters:Map<string,ReturnType<typeof visual>>},value:StoryStageSnapshot){
      for(const actor of value.scene.actors)if(!this.characters.has(actor.id)){
        const character=visual(actor.x,actor.y);character.entity={id:actor.id,actor:actor.actor,x:actor.x,y:actor.y};
        character.container.visible=actor.visible;this.characters.set(actor.id,character);
      }
    },
    async prepareActorAssets(){},
    async prepareClipAssets(){},
    async prepareEffectAssets(){},
    releaseStage(this: { map?: { id: string } }) { released++; this.map = undefined; }, events,
    clearEarlyCurtain() {},
    scene: { stop() { events.emit('shutdown'); } }
  } as unknown as StageSceneType;
  let currentMusic:string|null=null;
  const audio={enterMap:(map:string)=>{currentMusic=map;},captureStoryAudio:()=>({music:currentMusic,ambience:null}),
    restoreStoryAudio:(state:{music:string|null})=>{currentMusic=state.music;}};
  const storyWorld=new StoryWorldState();
  const app = { session:{storyWorld}, audio, world: { maps: ['hall', 'remote'].map(id => ({ id, file: id })),
    actors: { hero: playerAppearance, guard: { ...appearance, id: 'guard' }, saint: { ...appearance, id: 'saint' } } },
    content: { map: async (id: string) => openStageMap(id) }, campaign: { start: { actor: 'hero' } } } as unknown as StoryContext;
  const presenter = new StoryPresenter(app, () => world, () => stage);
  const prepared=(presenter as unknown as {scenes:Map<string,unknown>}).scenes;
  for(const map of ['hall','remote'])prepared.set(map,{map,actors:[{id:'player',ref:{source:'party' as const,memberId:'player'},actor:'hero',x:10,y:20,facing:'south',visible:true}]});
  return { presenter, stage, world, storyWorld, released: () => released, rendered: () => rendered, refreshed: () => refreshed,
    placeAllGroups: () => placeAllGroups, audioMaps: () => audioMaps, music: () => currentMusic };
}

test('cinematic travel retains formal world and only explicit bindings become world changes', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true,
    cast: [
      { id: 'named-performer', worldEntityId: 'persistent-guard', actor: 'guard', x: 60, y: 70, facing: 'west', visible: true },
      { id: 'temporary-double', actor: 'guard', x: 80, y: 90, facing: 'south', visible: true }
    ] }, { signal, skipSignal: signal });
  await run.presenter.finish(true, signal);
  assert.equal(run.world.map!.id, 'home'); assert.equal(run.world.player!.container.x, 10);
  assert.equal(run.released(), 0, 'final frame remains while runtime commits and projects');
  assert.deepEqual(run.presenter.getWorldChanges(), [{ id: 'persistent-guard', map: 'hall', actor: 'guard', authority: 'story', x: 60, y: 70, facing: 'west', visible: true }]);
  const saved = run.presenter.captureStage()!; saved.cast[0].x = 999;
  assert.equal(run.presenter.captureStage()!.cast[0].x, 60);
  await run.presenter.release(); assert.equal(run.released(), 1);
});

test('a single-frame stage animation never writes NaN progress into the captured scene', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  run.stage.player!.actor = { id: 'hero', name: 'Hero', description: '', portrait: null, clips: {} };
  // Phaser 单帧动画的 getProgress() 是 NaN；舞台快照必须把它收敛成 undefined。
  run.stage.player!.layers.push({ anims: { currentAnim: {}, getProgress: () => NaN, isPlaying: true } } as never);
  const snapshot = run.presenter.captureStage()!;
  const player = snapshot.scene.actors.find(actor => actor.id === 'player')!;
  assert.equal(player.animationProgress, undefined);
  assert.equal(player.animationPlaying, true);
  assert.doesNotThrow(() => validateStoryStageSnapshot(snapshot));
});

test('交还操作权时重新应用正式世界的地图音乐，回菜单后不再应用', async () => {
  const applied: string[] = [];
  const world = { map: { id: 'shadow-camp' } } as unknown as WorldScene;
  const stage = { sys: { isActive: () => false, isPaused: () => false } } as unknown as StageSceneType;
  const presenter = (mode: string) => new StoryPresenter(
    { audio: { enterMap: (id: string) => applied.push(id) }, ui: { mode } } as unknown as StoryContext,
    () => world, () => stage);

  await presenter('game').release();
  assert.deepEqual(applied, ['shadow-camp']);
  await presenter('menu').release();
  assert.deepEqual(applied, ['shadow-camp'], '回菜单后不能再把地图音乐盖到菜单主题上');
  const closed=new StoryPresenter(
    {audio:{enterMap:(id:string)=>applied.push(id)},ui:{mode:'game'}} as unknown as StoryContext,
    ()=>undefined,()=>stage);
  await closed.release();
  assert.deepEqual(applied,['shadow-camp'],'读档取消旧会话后，不恢复旧地图音乐');

});

test('deferred first stage inherits the world actor instead of resolving against its own declaration', async () => {
  const run = harness(), signal = new AbortController().signal;
  (run.world as unknown as { map: { id: string }; player: { container: { x: number; y: number } } }).map = { id: 'depths' };
  run.world.player!.container.x = 40; run.world.player!.container.y = 168;
  (run.world as unknown as { characters: unknown[] }).characters = [{
    entity: { id: 'quest-npc-located-npc-79', characterId: 'npc-79', actor: 'saint', x: 360, y: 136 },
    actor: { id: 'saint' }, container: { x: 360, y: 136, visible: true }, clipName: 'idle-south'
  }];
  (run.stage as unknown as { map: { id: string } }).map = { id: 'depths' };
  run.stage.player!.container.x = 200; run.stage.player!.container.y = 184;
  const action: StoryStage = { type: 'stage', map: 'depths', x: 200, y: 184, facing: 'south', playerVisible: false,
    retainPlayerPosition: true, cast: [{ id: 'saint', actor: 'saint', characterId: 'npc-79', x: 2048, y: 2048,
      facing: 'south', visible: false, unpositioned: true, inheritPosition: true }] };
  await run.presenter.begin(signal, action, undefined, true);
  await run.presenter.execute(action, { signal, skipSignal: signal });
  const stage = run.presenter.captureStage()!;
  const saint = stage.cast.find(member => member.characterId === 'npc-79')!;
  assert.deepEqual([saint.x, saint.y, saint.visible, saint.unpositioned], [360, 136, true, undefined]);
  assert.deepEqual([stage.x, stage.y], [40, 168], '主角接正式世界的入口位置，而不是声明的兜底锚点');
});

test('a pending entrance hides a world-bound actor until appear, then commits the scripted position', async () => {
  const run=harness(),signal=new AbortController().signal,playback={signal,skipSignal:signal};
  (run.world as unknown as {characters:unknown[]}).characters.push({
    entity:{id:'boss',actor:'guard',characterId:'boss-character'},
    actor:{...appearance,id:'guard'},container:{x:300,y:200,visible:true},layers:[],clipName:'idle-south',
  });
  await run.presenter.begin(signal);
  const stage:StoryStage={type:'stage',map:'home',x:30,y:40,facing:'east',playerVisible:true,retainPlayerPosition:true,
    cast:[{id:'boss',actor:'guard',binding:'world',characterId:'boss-character',worldEntityId:'boss',x:40,y:50,facing:'south',visible:false}]};
  await run.presenter.execute(stage,playback,['boss']);
  assert.equal(run.presenter.captureStage()!.scene.actors.find(actor=>actor.id==='entity:boss')!.visible,false);
  assert.equal(run.presenter.getWorldChanges().some(change=>change.id==='boss'),false,'临时隐藏不能写回正式世界');
  await run.presenter.execute({type:'appear',target:'boss',x:40,y:50,facing:'south'},playback);
  const boss=run.presenter.captureStage()!.scene.actors.find(actor=>actor.id==='entity:boss')!;
  assert.deepEqual([boss.visible,boss.x,boss.y],[true,40,50]);
  assert.deepEqual(run.presenter.getWorldChanges(),
    [{id:'boss',map:'home',actor:'guard',authority:'static',characterId:'boss-character',x:40,y:50,facing:'south',visible:true}]);
});

test('a create-mode entrance keeps the old map copy hidden and out of world changes', async () => {
  const run=harness(),signal=new AbortController().signal,playback={signal,skipSignal:signal};
  (run.world as unknown as {characters:unknown[]}).characters.push({
    entity:{id:'boss',actor:'guard',characterId:'boss-character'},
    actor:{...appearance,id:'guard'},container:{x:300,y:200,visible:true},layers:[],clipName:'idle-south',
  });
  await run.presenter.begin(signal);
  const stage:StoryStage={type:'stage',map:'home',x:30,y:40,facing:'east',playerVisible:true,retainPlayerPosition:true,
    cast:[{id:'boss',actor:'guard',binding:'world',characterId:'boss-character',worldEntityId:'boss',x:40,y:50,facing:'south',visible:false}]};
  await run.presenter.execute(stage,playback,['boss']);
  await run.presenter.execute({type:'appear',target:'boss',mode:'create',x:40,y:50,facing:'south'},playback);
  const snapshot=run.presenter.captureStage()!;
  const old=snapshot.scene.actors.find(actor=>actorWorldPlacement(actor)?.entityId==='boss')!;
  assert.deepEqual([old.visible,old.stageHidden],[false,true]);
  const boundId=snapshot.bindings.find(([alias])=>alias==='boss')![1];
  assert.notEqual(boundId,old.id);
  assert.equal(snapshot.scene.actors.find(actor=>actor.id===boundId)!.visible,true);
  assert.equal(run.presenter.getWorldChanges().some(change=>change.id==='boss'),false);
});

test('show reveals an already positioned character without moving it', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: false, cast: [] },
    { signal, skipSignal: signal });
  assert.equal(run.stage.player!.container.visible, false);
  const before = { x: run.stage.player!.container.x, y: run.stage.player!.container.y };
  await run.presenter.execute({ type: 'show', target: 'player' }, { signal, skipSignal: signal });
  assert.equal(run.stage.player!.container.visible, true);
  assert.deepEqual([run.stage.player!.container.x, run.stage.player!.container.y], [before.x, before.y], '显形不能挪位置');
});

test('a stage handed to begin paints once, when the following execute runs', async () => {
  const run = harness(), signal = new AbortController().signal;
  const action = { type: 'stage' as const, map: 'hall', x: 30, y: 40, facing: 'east' as const, playerVisible: true, cast: [] };
  await run.presenter.begin(signal, action, undefined, true);
  assert.equal(run.rendered(), 0, '首幕舞台动作留给 execute 一次画出，begin 不重复建图');
  await run.presenter.execute(action, { signal, skipSignal: signal });
  assert.equal(run.rendered(), 1);
});

test('appear create registers its new instance before the scene pass resolves the alias', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true,
    cast: [{ id: 'soldier', actor: 'guard', x: 60, y: 70, facing: 'south', visible: false }] }, { signal, skipSignal: signal });
  await run.presenter.execute({ type: 'appear', target: 'soldier', mode: 'create', worldEntityId: 'created-soldier',
    x: 80, y: 90, facing: 'north' }, { signal, skipSignal: signal });
  const member = run.presenter.captureStage()!.cast.find(member => member.id === 'soldier')!;
  assert.deepEqual([member.worldEntityId, member.x, member.y, member.facing, member.visible],
    ['created-soldier', 80, 90, 'north', true]);
});

test('stage snapshot records the Phaser camera midpoint without dividing by zoom', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  const camera = run.stage.cameras.main;
  camera.zoom = 2; camera.scrollX = 100; camera.scrollY = 50;
  assert.deepEqual(run.presenter.captureStage()!.camera, { x: 580, y: 370 });
});

test('parallel walks settle as one placement group after every actor arrives', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true,
    cast: [{ id: 'guard', actor: 'guard', x: 60, y: 70, facing: 'south', visible: true },
      { id: 'saint', actor: 'saint', x: 80, y: 90, facing: 'south', visible: true }] }, { signal, skipSignal: signal });
  run.placeAllGroups().length = 0;
  await run.presenter.parallel([
    { type: 'walk', target: 'guard', x: 100, y: 110, speedPxPerSecond: 100 },
    { type: 'walk', target: 'saint', x: 120, y: 130, speedPxPerSecond: 100 }
  ], { signal, skipSignal: signal });
  assert.ok(run.placeAllGroups().some(size => size === 2), '并行走位结束后按整组落位');
  const snapshot = run.presenter.captureStage()!;
  const position = (alias: string) => snapshot.cast.find(member => member.id === alias)!;
  assert.deepEqual([position('guard').x, position('guard').y], [100, 110]);
  assert.deepEqual([position('saint').x, position('saint').y], [120, 130]);
});

test('a deferred mapFromWorld first stage draws its map only once', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal, undefined, undefined, true);
  assert.equal(run.rendered(), 0, '延后的首幕不在 begin 里建图');
  await run.presenter.execute({ type: 'stage', mapFromWorld: true, map: 'home', x: 10, y: 20,
    facing: 'south', playerVisible: true, cast: [] }, { signal, skipSignal: signal });
  assert.equal(run.rendered(), 1);
  assert.deepEqual(run.audioMaps(), ['home'], '同一张图只切一次音乐');
});

test('failure restores cinematic baseline with caller signal and leaves formal world intact', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.travel({ map: 'remote', x: 80, y: 90, facing: 'north' }, signal);
  await run.presenter.execute({ type: 'fade', opacity: 1, color: 0, durationMs: 0 }, { signal, skipSignal: signal });
  assert.equal(run.presenter.captureStage()!.curtain!.opacity, 1);
  await run.presenter.finish(false, signal);
  assert.equal(run.presenter.captureStage()!.map, 'home'); assert.equal(run.world.map!.id, 'home');
  assert.deepEqual(run.presenter.captureStage()!.curtain, { opacity: 0, color: 0 });
  assert.deepEqual(run.presenter.captureStage()!.camera, { x: 485, y: 326 });
  const abort = new AbortController(); abort.abort(new DOMException('cancelled', 'AbortError'));
  await run.presenter.finish(false, abort.signal); assert.equal(run.released(), 1);
});

test('cancelled or superseded resource loading releases the late lease without rebuilding a stage', async () => {
  for (const cancellation of ['abort', 'release']) {
    const events = new EventEmitter(), textureEvents = new EventEmitter(), frames = new Set<string>(), pending: string[] = [];
    const load = Object.assign(new EventEmitter(), { image: (key: string) => pending.push(key), spritesheet() {}, start() {} });
    let mapEntries = 0;
    const app = { world: { maps: [{ id: 'map', file: 'map.json' }], props: [], actors: {} }, wardrobe: { textures: [] },
      session: { enterMap() { mapEntries++; }, evaluateCondition: () => true,
        storyWorld: { visit: 0, currentLocation: { map: 'map' }, visible: () => true,
          actorAppearance: (actor: string) => actor, projectEntities: (_map: string, base: unknown[]) => base } },
      campaign: { start: { actor: 'hero' }, placements: [] },
      content: { map: async () => ({ id: 'map', ground: 'ground.png', canopy: 'canopy.png', features: [], entities: [] } as unknown as WorldMap) }
    } as unknown as StoryContext;
    const scene = new StoryStageScene(app);
    Object.assign(scene, { events, load, sys: { isActive: () => true },
      textures: { on: textureEvents.on.bind(textureEvents), exists: (key: string) => frames.has(key), get: () => ({ has: () => true }), remove: (key: string) => frames.delete(key) },
      anims: { exists: () => false } });
    installTextureLoader(scene);
    const abort = new AbortController();
    const running = scene.showStage(stageSnapshot({ type: 'stage', map: 'map', x: 1, y: 2, facing: 'south', playerVisible: true, cast: [] }), abort.signal, appearance);
    await new Promise(resolve => setImmediate(resolve));
    if (cancellation === 'abort') abort.abort(new DOMException('cancelled', 'AbortError'));
    else scene.releaseStage();
    const rejected = assert.rejects(running, { name: 'AbortError' });
    if (cancellation === 'abort') await rejected;
    for (const key of pending) { frames.add(key); textureEvents.emit('addtexture', key); }
    load.emit('complete'); await rejected; await new Promise(resolve => setImmediate(resolve));
    assert.equal(frames.size, 0); assert.equal(mapEntries, 0); assert.equal(scene.map, undefined);
  }
});

test('skipping a loading stage frees the shared texture queue for another scene', async () => {
  const events = new EventEmitter(), textureEvents = new EventEmitter(), frames = new Set<string>();
  const textures = Object.assign(textureEvents, { exists: (key: string) => frames.has(key),
    get: () => ({ has: () => true }), remove: (key: string) => frames.delete(key) });
  let starts = 0, startCalls = 0, loading = false;
  const queued: string[] = [];
  const load = Object.assign(new EventEmitter(), { image(key: string) { queued.push(key); }, spritesheet() {},
    start() { startCalls++; if (loading) return; loading = true; starts++; } });
  const anims = { exists: () => false };
  const host = { events: new EventEmitter(), textures, anims, load };
  installTextureLoader(host as never);
  const app = { world: { maps: [{ id: 'map', file: 'map.json' }], props: [], actors: {} }, wardrobe: { textures: [] },
    session: { storyWorld: { actorAppearance: (actor: string) => actor } },
    content: { map: async () => ({ id: 'map', ground: 'ground.png', canopy: 'canopy.png', features: [], entities: [] }) }
  } as unknown as StoryContext;
  const scene = new StoryStageScene(app);
  Object.assign(scene, { events, textures, anims, sys: { isActive: () => true },
    load: { start() { throw new Error('业务场景不能启动图片下载'); } } });
  const controller = new AbortController();
  const running = scene.showStage(stageSnapshot({ type: 'stage', map: 'map', x: 1, y: 2, facing: 'south', playerVisible: true, cast: [] }), controller.signal, appearance);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  const nextEvents = new EventEmitter();
  const next = { events: nextEvents, textures, anims, load: { start() { throw new Error('新地图也必须共用加载场景'); } } };
  const { loadSceneAssets } = await import('../src/rendering/scene-assets.ts');
  const pending = loadSceneAssets(next as never, [{ kind: 'image', key: 'next', file: 'next.png' }]);
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(startCalls, 2, '新请求仍通过同一宿主加入下载');
  assert.equal(starts, 1, 'Phaser 正在加载时 start 不会重开批次');
  for (const key of queued) { frames.add(key); textureEvents.emit('addtexture', key); }
  load.emit('complete');
  const lease = await pending;
  assert.equal(frames.has('next'), true);
  assert.equal(frames.has('map-ground'), false, '旧舞台无人接管的图片应回收');
  assert.equal(host.events.listenerCount('shutdown'), 0, '完成后清理本批次监听');
  nextEvents.emit('shutdown');
  assert.equal(frames.has('next'), false);
  lease.release();
});

test('retainPlayerPosition continues from the formal world player when the stage has not shown that map yet', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  (run.stage as unknown as { map?: unknown }).map = undefined;
  run.stage.player!.container.x = 50; run.stage.player!.container.y = 60;
  run.world.player!.container.x = 12; run.world.player!.container.y = 34;
  await run.presenter.execute({ type: 'stage', map: 'home', x: 999, y: 999, facing: 'north', playerVisible: true, cast: [], retainPlayerPosition: true },
    { signal, skipSignal: signal });
  const stage = run.presenter.captureStage()!;
  assert.deepEqual({ x: stage.x, y: stage.y, facing: stage.facing }, { x: 12, y: 34, facing: 'south' });
  await run.presenter.execute({ type: 'stage', map: 'home', x: 999, y: 999, facing: 'north', playerVisible: true, cast: [] },
    { signal, skipSignal: signal });
  assert.deepEqual({ x: run.presenter.captureStage()!.x, y: run.presenter.captureStage()!.y }, { x: 999, y: 999 });
});

test('an invisible actor walks straight to its destination instead of stalling the performance', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'home', x: 10, y: 20, facing: 'south', playerVisible: true,
    cast: [{ id: 'hidden-guard', actor: 'guard', x: 60, y: 70, facing: 'west', visible: false }] }, { signal, skipSignal: signal });
  // 停用的角色不会被移动世界推进：`MovementBody.update` 在 `!actor.enabled()` 时提前返回，而
  // `WalkRoute` 的状态只在 `next()` 里推进。这条走位必须立刻收尾，否则演出会永远等下去。
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      run.presenter.execute({ type: 'walk', target: 'hidden-guard', x: 100, y: 120, speedPxPerSecond: 100 }, { signal, skipSignal: signal }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('停用角色的走位把演出挂住了')), 300); }),
    ]);
  } finally { clearTimeout(timer); }
  const member = run.presenter.captureStage()!.cast.find(cast => cast.id === 'hidden-guard')!;
  assert.deepEqual([member.x, member.y, member.visible], [100, 120, false], '落点照写，人物仍然不显示');
});

test('an off-stage actor is not pointed at: camera and pose do nothing when the position is unknown', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'home', x: 10, y: 20, facing: 'south', playerVisible: true,
    cast: [{ id: 'absent', actor: 'guard', x: 2048, y: 2048, facing: 'west', visible: false, unpositioned: true, inheritPosition: true }] },
    { signal, skipSignal: signal });
  const camera = run.stage.cameras.main as unknown as { scrollX: number; scrollY: number };
  const before = { x: camera.scrollX, y: camera.scrollY };
  // 原版对找不到的角色什么都不做；照做会把镜头摇到场外坐标 (2048,2048)，姿态则对着看不见的人做动作。
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      run.presenter.execute({ type: 'camera', target: 'absent', motion: 'cut' }, { signal, skipSignal: signal }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('镜头动作没有结束')), 300); }),
    ]);
    await run.presenter.execute({ type: 'pose', target: 'absent', pose: 'idle', durationMs: 0 }, { signal, skipSignal: signal });
  } finally { clearTimeout(timer); }
  assert.deepEqual([camera.scrollX, camera.scrollY], [before.x, before.y], '镜头停在原处，没有摇到场外');
});

test('a current-map performance never loads its preview map or restarts the formal world',async()=>{
  const run=harness(),signal=new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({type:'stage',map:'preview',mapFromWorld:true,x:70,y:90,facing:'east',playerVisible:true,cast:[]},
    {signal,skipSignal:signal});
  assert.equal(run.stage.map!.id,'home');
  assert.deepEqual([run.stage.player!.container.x,run.stage.player!.container.y],[70,90]);
  assert.equal(run.world.map!.id,'home');
  assert.equal(run.presenter.getStageState()!.mapFromWorld,undefined);
});

test('an emote is not drawn for a character that is not on screen', async () => {
  const run = harness(), signal = new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', map: 'home', x: 10, y: 20, facing: 'south', playerVisible: true,
    cast: [{ id: 'hidden', actor: 'guard', x: 80, y: 90, facing: 'south', visible: false }] },
    { signal, skipSignal: signal });
  await assert.doesNotReject(run.presenter.execute({ type: 'effect', target: 'hidden', effect: 'story-startle' },
    { signal, skipSignal: signal }));
  await run.presenter.finish(true, signal);
});

test('failed construction destroys every newly created character before exposing a partial scene',async()=>{
  const {drawStoryCharacters}=await import('../src/rendering/story-map-view.ts');
  const containers:{scene?:object;destroy():void}[]=[];
  const scene={add:{container(){const container={scene:{} as object|undefined,setDepth(){return this;},setVisible(){return this;},setAlpha(){return this;},destroy(){this.scene=undefined;}};
    containers.push(container);return container;}}};
  const actors=[{id:'first',ref:{source:'story' as const,runId:'scene',instanceId:'first'},actor:'good',x:1,y:2,facing:'south' as const,visible:true},
    {id:'second',ref:{source:'story' as const,runId:'scene',instanceId:'second'},actor:'bad',x:3,y:4,facing:'south' as const,visible:true}];
  const appearances=new Map([['first',{id:'good',clips:{}} as ActorDefinition],
    ['second',{id:'bad',clips:{'idle-east':{}}} as ActorDefinition]]);
  assert.throws(()=>drawStoryCharacters(scene as never,actors,appearances),/角色动作缺少资源/);
  assert.equal(containers.length,2);assert.ok(containers.every(container=>!container.scene));
});

test('committed scene changes are acknowledged once and restoring a stable snapshot clears failed changes',async()=>{
  const run=harness(),signal=new AbortController().signal;
  await run.presenter.begin(signal);
  await run.presenter.execute({type:'stage',map:'hall',x:30,y:40,facing:'east',playerVisible:true,
    cast:[{id:'guard',worldEntityId:'persistent-guard',actor:'guard',x:60,y:70,facing:'west',visible:true}]},{signal,skipSignal:signal});
  assert.equal(run.presenter.getWorldChanges().length,1);
  run.presenter.committed();assert.deepEqual(run.presenter.getWorldChanges(),[]);
  const stable=run.presenter.captureStage()!;
  await run.presenter.execute({type:'face',target:'guard',facing:'north'},{signal,skipSignal:signal});
  assert.equal(run.presenter.getWorldChanges()[0].facing,'north');
  await run.presenter.restoreStage(stable,signal);
  assert.deepEqual(run.presenter.getWorldChanges(),[]);
  assert.equal(run.presenter.captureStage()!.cast[0].facing,'west');
});

test('on-demand object assets retain the original and override textures and discard late cancelled loads',async()=>{
  for(const cancellation of ['abort','release']){
    const events=new EventEmitter(),textureEvents=new EventEmitter(),frames=new Set<string>(),pending:string[]=[];
    const load=Object.assign(new EventEmitter(),{image:(key:string)=>pending.push(key),spritesheet:(key:string)=>pending.push(key),start(){}});
    const definition=(id:string)=>({id,clips:{'idle-south':{frameWidth:8,frameHeight:8,frames:1,originX:0,originY:0,frameRate:10,mirrorX:false,
      layers:[{key:id,file:id+'.png',blend:'normal'}]}}} as ActorDefinition);
    const app={world:{actors:{gate:definition('gate'),glow:definition('glow')}},session:{storyWorld:{actorAppearance:()=> 'glow'}}} as unknown as StoryContext;
    const scene=new StoryStageScene(app);
    Object.assign(scene,{events,load,sys:{isActive:()=>true},
      textures:{on:textureEvents.on.bind(textureEvents),exists:(key:string)=>frames.has(key),get:()=>({has:()=>true}),remove:(key:string)=>frames.delete(key)},
      anims:{exists:()=>false}});
    installTextureLoader(scene);
    const abort=new AbortController(),running=scene.prepareActorAssets('gate',abort.signal);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(pending.sort(),['gate','glow']);
    if(cancellation==='abort')abort.abort();else scene.releaseStage();
    const rejected=assert.rejects(running,{name:'AbortError'});
    if(cancellation==='abort')await rejected;
    for(const key of pending){frames.add(key);textureEvents.emit('addtexture',key);}
    load.emit('complete');await rejected;await new Promise(resolve=>setImmediate(resolve));
    assert.equal(frames.size,0);
  }
});

test('a place flip mirrors a character that was already drawn on the stage', () => {
  const lies = () => ({
    frameWidth: 8, frameHeight: 8, frames: 1, originX: 0, originY: 0, frameRate: 10,
    mirrorX: false, layers: [{ key: 'lying-body', file: '', blend: 'normal' as const }],
  });
  const lying: ActorDefinition = { id: 'lying', name: '躺床人物', description: '', portrait: null, clips: {
    'idle-south': lies(), 'idle-east': lies(), 'idle-west': lies(),
  } };
  // 舞台开场先把躺床人物画出来（cast 里 unpositioned/visible:false），随后 place 才带 flip。
  // ensureActors 保留旧画面时必须把新 flip 同步到精灵，否则镜像只停留在逻辑状态。
  const sprite = { scaleX: 1, setScale(x: number) { this.scaleX = x; return this; } };
  const visual = { entity: { id: 'entity:lying', actor: 'lying', x: 20, y: 30, flip: undefined },
    actor: lying, container: { addAt() {} }, layers: [sprite], clipName: 'idle-south', facing: 'south' } as unknown as CharacterVisual;
  const scene = new StoryStageScene({} as StoryContext);
  Object.assign(scene, {
    map: { id: 'home' }, characters: new Map([['entity:lying', visual]]),
    movement: { register() {}, setGhost() {}, setEnabled() {}, remove() {} },
    appearanceFor: () => lying,
  });
  const stage = {
    type: 'stage', map: 'home', x: 0, y: 0, facing: 'south', playerVisible: true,
    cast: [{ id: 'lying', actor: 'lying', binding: 'world', x: 20, y: 30, facing: 'south', visible: true }],
    scene: { map: 'home', actors: [{ id: 'entity:lying', ref: { source: 'world', map: 'home', entityId: 'lying' },
      authority: 'world', actor: 'lying', characterId: 'npc-1', x: 20, y: 30, facing: 'south', visible: true, flip: true }] },
    bindings: [['lying', 'entity:lying']],
  } as unknown as StoryStageSnapshot;
  scene.ensureActors(stage);
  assert.equal(scene.characters.size, 1, '复用已画出的人物，不重建');
  assert.equal(visual.entity.flip, true);
  assert.equal(visual.flipped, true);
  assert.equal(sprite.scaleX, -1, '躺床人物按摆放点水平镜像');
});

test('scene reconstruction restores held animation frames on every character layer',async()=>{
  const {drawStoryCharacters}=await import('../src/rendering/story-map-view.ts');
  const clip={frameWidth:8,frameHeight:8,frames:4,originX:0,originY:0,frameRate:10,mirrorX:false,
    layers:[{key:'body',file:'',blend:'normal'},{key:'weapon',file:'',blend:'normal'}]};
  const appearance={id:'hero',clips:{'idle-south':clip,'die-south':clip}} as ActorDefinition;
  const scene={anims:{exists:()=>true},add:{
    container(x:number,y:number){return {x,y,scene:{},setDepth(){return this;},setVisible(){return this;},setAlpha(){return this;},addAt(){},destroy(){}};},
    sprite(){return {anims:{progress:0,currentAnim:{},getProgress(){return this.progress;},isPlaying:false,timeScale:1,accumulator:0,setProgress(value:number){this.progress=value;},stop(){this.isPlaying=false;}},
      setOrigin(){return this;},setBlendMode(){return this;},setScale(){return this;},play(){this.anims.isPlaying=true;},destroy(){}};}
  }};
  const characters=drawStoryCharacters(scene as never,[{id:'player',ref:{source:'party',memberId:'player'},actor:'hero',x:10,y:20,facing:'south',visible:true,
    clip:'die-south',animationProgress:1,animationPlaying:false}],new Map([['player',appearance]]));
  const visual=characters.get('player')!;
  assert.equal(visual.clipName,'die-south');assert.equal(visual.layers.length,2);
  for(const layer of visual.layers){assert.equal((layer.anims as unknown as {progress:number}).progress,1);assert.equal(layer.anims.isPlaying,false);}
});

test('stage loads only requested poses and effects and reuses its ownership until release', async () => {
  const frames = new Set<string>(), queued: string[] = [];
  const load = Object.assign(new EventEmitter(), { image: (key: string) => queued.push(key),
    spritesheet: (key: string) => queued.push(key), start() {} });
  const clip = (key: string) => ({ frameWidth: 8, frameHeight: 8, frames: 1, originX: 0, originY: 0,
    frameRate: 10, mirrorX: false, layers: [{ key, file: key + '.png', blend: 'normal' }] });
  const actor = { id: 'boss', name: 'Boss', description: '', portrait: null, clips: { 'idle-south': clip('idle'), 'skill-monster-meteor-south': clip('meteor') } } as ActorDefinition;
  const app = { world: { actors: { boss: actor }, storyEffects: { flash: { clips: { default: clip('flash') } } } },
    session: { storyWorld: { actorAppearance: (id: string) => id } } } as unknown as StoryContext;
  const scene = new StoryStageScene(app);
  Object.assign(scene, { events: new EventEmitter(), load, sys: { isActive: () => true },
    textures: { exists: (key: string) => frames.has(key), get: () => ({ has: () => true }), remove: (key: string) => frames.delete(key) },
    anims: { exists: () => false } });
  installTextureLoader(scene);
  const signal = new AbortController().signal;
  const finish = async (work: Promise<void>) => {
    await new Promise(resolve => setImmediate(resolve));
    for (const key of queued) frames.add(key);
    load.emit('complete'); await work;
  };
  await finish(scene.prepareActorAssets('boss', signal));
  assert.deepEqual(queued, ['idle']);
  await finish(scene.prepareClipAssets(actor, 'skill-monster-meteor-south', signal));
  assert.deepEqual(queued, ['idle', 'meteor']);
  await scene.prepareClipAssets(actor, 'skill-monster-meteor-south', signal);
  await finish(scene.prepareEffectAssets('flash', signal));
  assert.deepEqual(queued, ['idle', 'meteor', 'flash']);
  scene.releaseStage(); assert.equal(frames.size, 0);
});

test('normal and skipped poses settle on identical held or idle animation frames',async()=>{
  const {drawStoryCharacters}=await import('../src/rendering/story-map-view.ts');
  const run=async(skip:boolean,hold:boolean)=>{
    const clip={frameWidth:8,frameHeight:8,frames:4,originX:0,originY:0,frameRate:10,mirrorX:false,
      layers:[{key:'body',file:'',blend:'normal'}]};
    const appearance={id:'guard',clips:{'idle-south':clip,'fall-down-south':clip,'fall-down-east':clip}} as ActorDefinition;
    const scene={prepareClipAssets:async()=>{},anims:{exists:()=>true},add:{
      container(x:number,y:number){return {x,y,scene:{},setDepth(){return this;},setVisible(){return this;},setAlpha(){return this;},addAt(){},destroy(){}};},
      sprite(){return Object.assign(new EventEmitter(),{anims:{progress:0,currentAnim:{},getProgress(){return this.progress;},isPlaying:false,timeScale:1,accumulator:0,setProgress(value:number){this.progress=value;},stop(){this.isPlaying=false;}},
        setOrigin(){return this;},setBlendMode(){return this;},setScale(){return this;},play(){this.anims.isPlaying=true;},destroy(){}});}
    }};
    const visual=drawStoryCharacters(scene as never,[{id:'entity:guard',ref:{source:'world',map:'map',entityId:'guard'},authority:'static',actor:'guard',x:10,y:20,facing:'south',visible:true}],new Map([['entity:guard',appearance]])).get('entity:guard')!;
    const presenter=new StoryPresenter({} as never,()=>({} as never),()=>scene as never);
    Object.assign(presenter,{delay:async()=>{},state:{bindings:[['guard','entity:guard']]},actors:new Map([['entity:guard',{visual,facing:'south'}]])});
    const signal=new AbortController().signal,skipping=new AbortController();if(skip)skipping.abort();
    await presenter.execute({type:'pose',target:'guard',pose:'fall-down',durationMs:0,hold},{signal,skipSignal:skipping.signal});
    if (!skip) {
      assert.equal(visual.clipName,'fall-down-south','等待时间结束后动作继续播放');
      assert.equal(visual.layers[0]!.anims.isPlaying,true);
      assert.equal((visual.layers[0]!.anims as unknown as {progress:number}).progress,0,'保持动作也从首帧开始');
      const internal = presenter as unknown as {actors:Map<string,unknown>;turn(actor:unknown,facing:string):void};
      visual.layers[0]!.anims.setProgress(.5);
      internal.turn(internal.actors.get('entity:guard'),'east');
      assert.equal(visual.clipName,'fall-down-east');
      assert.equal(visual.layers[0]!.anims.isPlaying,true);
      assert.equal((visual.layers[0]!.anims as unknown as {progress:number}).progress,.5);
      internal.turn(internal.actors.get('entity:guard'),'south');
      visual.layers[0]!.emit('animationcomplete');
    }
    return {clip:visual.clipName,frames:visual.layers.map(layer=>({progress:(layer.anims as unknown as {progress:number}).progress,playing:layer.anims.isPlaying}))};
  };
  for(const hold of [false,true]){
    const normal=await run(false,hold),skipped=await run(true,hold);
    assert.deepEqual(normal,skipped);
    assert.deepEqual(normal,{clip:hold?'fall-down-south':'idle-south',frames:[{progress:hold?1:0,playing:!hold}]});
  }
});

test('skipping keeps logical positions without rebuilding the stage and flush paints once', async () => {
  const run=harness(),signal=new AbortController().signal,skip=new AbortController(),playback={signal,skipSignal:skip.signal};
  await run.presenter.begin(signal);
  const guard={id:'guard',actor:'guard',worldEntityId:'persistent-guard',x:60,y:70,facing:'west' as const,visible:true};
  await run.presenter.execute({type:'stage',map:'hall',x:30,y:40,facing:'east',playerVisible:true,cast:[guard]},playback);
  run.presenter.committed();
  const painted=run.rendered();
  skip.abort();
  await run.presenter.execute({type:'stage',map:'remote',x:12,y:22,facing:'north',playerVisible:true,
    cast:[{...guard,x:70,y:80,facing:'south' as const}]},playback);
  assert.equal(run.rendered(),painted,'跳过后不再重建舞台');
  assert.equal(run.presenter.captureStage()!.map,'remote');
  assert.equal(run.music(),'remote','跳过切换地图时同步切换地图音乐');
  const staged=run.presenter.captureStage()!.cast.find(member=>member.id==='guard')!;
  assert.deepEqual([staged.x,staged.y,staged.facing],[70,80,'south'],'舞台切换仍更新逻辑坐标');
  await run.presenter.execute({type:'walk',target:'guard',x:100,y:120,speedPxPerSecond:100},playback);
  assert.equal(run.rendered(),painted,'纯走位不碰画面');
  const walked=run.presenter.captureStage()!.cast.find(member=>member.id==='guard')!;
  assert.deepEqual([walked.x,walked.y],[100,120],'逻辑走位写进快照');
  assert.deepEqual(run.presenter.getWorldChanges(),[{id:'persistent-guard',map:'remote',actor:'guard',authority:'story',
    x:100,y:120,facing:'south',visible:true}],'正式世界仍能拿到跳过期间的逻辑走位');
  await run.presenter.flushStage(signal);
  assert.equal(run.rendered(),painted+1,'选择或任务弹窗前补画一次');
  const shown=run.presenter.captureStage()!.cast.find(member=>member.id==='guard')!;
  assert.deepEqual([shown.x,shown.y],[100,120],'补画沿用逻辑坐标');
  assert.equal(run.music(),'remote','补画后保持目标地图音乐');
});

test('最后的记忆1在铁门入口正常播放和跳过时都按实际地形落位并取景', async () => {
  const campaign = readGameContent<Campaign>('content/campaign.json');
  const world = readGameContent<WorldIndex>('content/world.json');
  const event = campaign.events.find(event => event.id === 'event-563')!;
  const place = event.place;
  if (place?.type !== 'fixed') throw new Error('event-563 应使用固定落点');
  const actions = campaign.scripts[event.script].nodes[0].presentation;
  const stage = actions.find(action => action.type === 'stage')!;
  const entrance = actions.filter(action => action.type === 'appear').find(action => action.target === 'player')!;
  const walks = actions.filter(action => action.type === 'walk').filter(action => action.target === 'player');
  const camera = actions.filter(action => action.type === 'camera').filter(action => action.target === 'player').at(-1)!;
  const hero = { ...appearance, collision: world.actors[campaign.start.actor].collision };

  const map = readGameContent<WorldMap>(world.maps.find(map => map.id === place.map)!.file);
  const navigation = new NavigationWorld(map);
  const expected = { x: 120, y: 152 };
  for (const mode of ['开场跳过', '播放', '走到一半跳过']) {
      const run = harness(map, hero), skip = new AbortController();
      const playback = { signal: new AbortController().signal, skipSignal: skip.signal };
      if (mode === '开场跳过') skip.abort();
      await run.presenter.begin(playback.signal, stage, undefined, true, skip.signal);
      await run.presenter.execute(stage, playback);
      await run.presenter.execute(entrance, playback);
      for (const walk of walks) {
        if (mode === '走到一半跳过' && walk === walks.at(-1)) {
          let start!: () => void;
          const started = new Promise<void>(resolve => { start = resolve; });
          const movement = run.stage.movement!;
          movement.walkTo = (visual, destination, speed) => {
            const route = new WalkRoute(navigation, { shape: () => hero, position: () => movement.position(visual),
              enabled: () => true }, destination, speed);
            start();
            return route;
          };
          const walking = run.presenter.execute(walk, playback);
          await started;
          skip.abort();
          await walking;
        } else await run.presenter.execute(walk, playback);
      }
      await run.presenter.execute(camera, playback);
      if (mode === '开场跳过') assert.equal(run.rendered(), 0);
      const snapshot = run.presenter.captureStage()!;
      assert.deepEqual({ x: snapshot.x, y: snapshot.y }, expected, map.name + mode);
      assert.deepEqual(snapshot.camera, expected);
      await run.presenter.flushStage(playback.signal);
      assert.deepEqual(run.stage.movement!.position(run.stage.player!), expected);
      assert.deepEqual(run.presenter.captureStage()!.camera, expected);
      await run.presenter.release();
  }
});

for(const skip of [false,true]){
  test('appearance refresh keeps unrelated actors when skip is '+skip,async t=>{
    const run=harness(),skipRequest=new AbortController();
    const actor={actor:'guard',x:8,y:8,visible:true,facing:'south' as const,appearance};
    const snapshot=stageSnapshot({type:'stage',map:'home',x:8,y:8,playerVisible:true,facing:'south',cast:[]},[
      {...actor,id:'partner',actor:'saint',ref:{source:'party' as const,memberId:'story-priest'}},
      {...actor,id:'guard',ref:{source:'story' as const,runId:'scene',instanceId:'guard'}},
      {...actor,id:'extra',actor:'extra',ref:{source:'story' as const,runId:'scene',instanceId:'extra'}},
    ]);
    snapshot.scene.actors[0]!.appearance=appearance;
    run.storyWorld.apply({kind:'actor-appearance',actor:'guard',appearance:'guard'});
    t.mock.method(run.storyWorld,'captureState',()=>{throw new Error('刷新外观无需复制整个世界');});
    t.mock.method(run.presenter,'captureStage',()=>structuredClone(snapshot));
    const presenter=run.presenter as unknown as {state?:StoryStageSnapshot;stage(value:StoryStageSnapshot):Promise<void>};
    let rendered:StoryStageSnapshot|undefined;
    t.mock.method(presenter,'stage',async(value:StoryStageSnapshot)=>{rendered=value;});
    if(skip)skipRequest.abort();
    await run.presenter.execute({type:'refresh-appearance'},{signal:new AbortController().signal,skipSignal:skipRequest.signal});
    const output=skip?presenter.state:rendered;
    assert.deepEqual(output?.scene.actors.map(a=>[a.id,!!a.appearance]),[
      ['player',false],['partner',false],['guard',false],['extra',true],
    ]);
  });
}

test('a dynamic stage keeps its walk fallback after rebuilding from a snapshot', async () => {
  const map = openStageMap('home');
  map.blocked[5 * map.columns + 5] = true;
  const hero = { ...appearance, collision: { x: -8, y: -8, width: 16, height: 16 } };
  const run = harness(map, hero);
  const signal = new AbortController().signal, playback = { signal, skipSignal: signal };
  await run.presenter.begin(signal);
  await run.presenter.execute({ type: 'stage', mapFromWorld: true, map: 'home', x: 10, y: 20,
    facing: 'south', playerVisible: true, cast: [] }, playback);
  const checkpoint = run.presenter.captureStage()!;
  await run.presenter.execute(checkpoint, playback);
  const movement = run.stage.movement as unknown as { walkTo(): { state: string; error?: Error } };
  movement.walkTo = () => ({ state: 'failed', error: new Error('道路不可达') });
  const walk = { type: 'walk' as const, target: 'player', x: 88, y: 88, speedPxPerSecond: 60 };
  await run.presenter.execute(walk, playback);
  const player = run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!;
  assert.deepEqual({ x: player.x, y: player.y }, { x: 84, y: 68 }, '动作中断仍应写回开走时选定的可达落点');
  await run.presenter.release();
  const restored = harness(map, hero), skipSignal = AbortSignal.abort();
  await restored.presenter.begin(signal, checkpoint, undefined, false, skipSignal);
  await restored.presenter.execute(walk, { signal, skipSignal });
  const skipped = restored.presenter.captureStage()!;
  assert.deepEqual([skipped.x, skipped.y], [player.x, player.y]);
  await restored.presenter.release();
});

test('appear repaired out of a blocked cell resolves the same walk destination when skipping', async () => {
  const map = openStageMap('home');
  map.blocked[2 * map.columns + 2] = true;
  for (let row = 0; row < map.rows; row++) map.blocked[row * map.columns + 10] = true;
  const hero = { ...appearance, collision: { x: -8, y: -8, width: 16, height: 16 } };
  const stage: StoryStage = { type: 'stage', mapFromWorld: true, map: 'home', x: 10, y: 20,
    facing: 'south', playerVisible: true, cast: [] };
  const appear = { type: 'appear' as const, target: 'player', x: 40, y: 40, facing: 'south' as const };
  const walk = { type: 'walk' as const, target: 'player', x: 200, y: 40, speedPxPerSecond: 100 };

  const run = async (skipping: boolean) => {
    const instance = harness(map, hero), skip = new AbortController();
    const playback = { signal: new AbortController().signal, skipSignal: skip.signal };
    if (skipping) skip.abort();
    await instance.presenter.begin(playback.signal, undefined, undefined, true, skip.signal);
    await instance.presenter.execute(stage, playback);
    await instance.presenter.execute(appear, playback);
    const painted = instance.stage.movement!.position(instance.stage.player!);
    await instance.presenter.execute(walk, playback);
    const player = instance.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!;
    const result = { x: player.x, y: player.y };
    await instance.presenter.release();
    return { painted, result };
  };

  const normal = await run(false), skipped = await run(true);
  const terrain = new NavigationWorld(map);
  assert.equal(terrain.terrainFree(normal.painted), true, '正常播放的画面被 placeAll 就近修正到可站点');
  assert.notDeepEqual(normal.painted, { x: appear.x, y: appear.y }, '出场落点本身在阻挡格');
  assert.notDeepEqual(skipped.painted, normal.painted, '跳过没有重画舞台，画面仍停在原处');
  assert.deepEqual(normal.result, skipped.result, '正常播放与跳过解析出同一个走位落点');
  assert.ok(normal.result.x < 160 && terrain.terrainFree(normal.result), '落点留在起点这一侧的可达区域，不能穿过墙');
});

test('skipped camera actions and camera-following walks update the restored view', async () => {
  const run=harness(), signal=new AbortController().signal, skip=new AbortController();
  await run.presenter.begin(signal);
  const playback={signal,skipSignal:skip.signal};
  skip.abort();
  await run.presenter.execute({type:'camera-point',x:100,y:120,motion:'cut'},playback);
  assert.deepEqual(run.presenter.captureStage()!.camera,{x:100,y:120});
  await run.presenter.execute({type:'walk',target:'player',x:150,y:160,speedPxPerSecond:100,followCamera:true},playback);
  assert.deepEqual(run.presenter.captureStage()!.camera,{x:150,y:160});
  await run.presenter.flushStage(signal);
  assert.deepEqual(run.presenter.captureStage()!.camera,{x:150,y:160});
});

test('skipping applies persistent audio commands', async () => {
  const run=harness(), signal=new AbortController().signal, skip=new AbortController();
  const calls:string[]=[];
  Object.assign((run.presenter as unknown as {app: object}).app,{audio:{
    captureStoryAudio:()=>({music:null,ambience:null}),
    restoreStoryAudio:()=>{},
    stopStoryAudio:()=>calls.push('stop'), setStoryMusic:(sound:string|null)=>calls.push(String(sound))
  }});
  await run.presenter.begin(signal);skip.abort();
  const playback={signal,skipSignal:skip.signal};
  await run.presenter.execute({type:'stop-audio'},playback);
  await run.presenter.execute({type:'music',sound:'theme'},playback);
  assert.deepEqual(calls,['stop','theme']);
});

test('map tone survives restoring a stage and skipped map effects', async () => {
  const signal=new AbortController().signal, first=harness(), restored=harness();
  let active=false;
  Object.assign(restored.stage.cameras.main,{filters:{internal:{addColorMatrix:()=>({
    colorMatrix:{set(){}},setActive(value:boolean){active=value;}
  })}}});
  await first.presenter.begin(signal);
  const skip=new AbortController();skip.abort();
  await first.presenter.execute({type:'map-effect',enabled:true},{signal,skipSignal:skip.signal});
  const snapshot=first.presenter.captureStage()!;
  assert.equal(snapshot.mapEffect,true);
  await restored.presenter.begin(signal,snapshot);
  assert.equal(active,true);
});

test('a run skipped before its first frame never launches the stage scene', async () => {
  const run=harness(),signal=new AbortController().signal,skip=new AbortController();skip.abort();
  await run.presenter.begin(signal,undefined,undefined,false,skip.signal);
  assert.equal(run.rendered(),0,'开场就跳过时不启动剧情舞台');
  assert.equal(run.presenter.captureStage()!.map,'home');
  await run.presenter.flushStage(signal);
  assert.equal(run.rendered(),1,'真正需要画面时才补画');
});

test('restoring a scene on map B retains prepared map A objects and positions for the return trip',async()=>{
  const signal=new AbortController().signal,run=harness();
  const sceneCache=(run.presenter as unknown as {scenes:Map<string,import('../src/domain/scene-snapshot.ts').SceneSnapshot>}).scenes;
  sceneCache.get('hall')!.actors.push({id:'entity:portal',ref:{source:'world',map:'hall',entityId:'portal'},authority:'static',actor:'guard',x:140,y:180,facing:'south',visible:true});
  await run.presenter.begin(signal);
  const declaration:StoryStage={type:'stage',map:'hall',x:30,y:40,facing:'east',playerVisible:true,
    cast:[{id:'guard',worldEntityId:'persistent-guard',actor:'guard',x:60,y:70,facing:'west',visible:true}]};
  await run.presenter.execute(declaration,{signal,skipSignal:signal});
  await run.presenter.execute({type:'appear',target:'guard',x:72,y:80,facing:'north',mode:'reuse'},{signal,skipSignal:signal});
  const sceneA=run.presenter.captureStage()!.scene;
  await run.presenter.execute({type:'stage',map:'remote',x:10,y:20,facing:'south',playerVisible:true,cast:[]},{signal,skipSignal:signal});
  const saved=JSON.parse(JSON.stringify(run.presenter.captureStage()!)) as StoryStageSnapshot;
  assert.ok(saved.scenes?.some(scene=>scene.map==='hall'));
  saved.audio={music:null,ambience:null};
  const objects=(scene:typeof sceneA)=>scene.actors.filter(actor=>actor.id!=='player').map(actor=>[actor.id,actorWorldPlacement(actor)?.entityId,actor.x,actor.y,actor.visible]);
  for(const skipImmediately of [false,true]){
    const restored=harness(),skip=new AbortController();
    if(skipImmediately)skip.abort();
    await restored.presenter.begin(signal,saved,undefined,false,skip.signal);
    assert.equal(restored.music(),null,'读回静音的舞台');
    await restored.presenter.execute({...declaration,cast:declaration.cast.map(member=>({...member,binding:'world'}))},{signal,skipSignal:skip.signal});
    assert.deepEqual(objects(restored.presenter.captureStage()!.scene),objects(sceneA));
  }
});

test('skipping an in-flight stage load continues logically and ignores the late picture', async () => {
  const run = harness(), signal = new AbortController().signal, skip = new AbortController();
  await run.presenter.begin(signal);
  const show = run.stage.showStage.bind(run.stage), painted = run.rendered();
  let release!: () => void, visualSignal: AbortSignal | undefined, done = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  run.stage.showStage = async (stage, loading, appearance) => {
    visualSignal = loading; await held; await show(stage, loading, appearance);
  };
  const running = run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true,
    cast: [{ id: 'guard', actor: 'guard', worldEntityId: 'persistent-guard', x: 60, y: 70, facing: 'south', visible: true }] },
    { signal, skipSignal: skip.signal }).then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.ok(visualSignal);
  skip.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, true, '旧画面还没有加载完，逻辑已继续'); assert.equal(visualSignal!.aborted, true); await running;
  assert.equal(run.rendered(), painted); assert.equal(run.presenter.captureStage()!.map, 'hall');
  await run.presenter.execute({ type: 'walk', target: 'guard', x: 90, y: 100, speedPxPerSecond: 100 }, { signal, skipSignal: skip.signal });
  run.stage.showStage = show; await run.presenter.flushStage(signal);
  const frame = run.rendered(); release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.rendered(), frame, '迟到的旧加载不能覆盖补画');
  const actor = run.presenter.captureStage()!.scene.actors.find(actor => actorWorldPlacement(actor)?.entityId === 'persistent-guard')!;
  assert.deepEqual([actor.x, actor.y], [90, 100]);
});

test('skipping stage startup returns before CREATE and a choice reuses the pending launch', async () => {
  const run = harness(), signal = new AbortController().signal, skip = new AbortController();
  let active = false, launches = 0, created!: () => void, done = false;
  run.stage.sys.isActive = () => active;
  run.world.scene.launch = (_key, options: { onReady: () => void }) => { launches++; created = options.onReady; return run.world.scene; };
  run.world.scene.moveAbove = () => run.world.scene;
  const starting = run.presenter.begin(signal, { type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true, cast: [] },
    undefined, false, skip.signal).then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(launches, 1);
  skip.abort(); await new Promise(resolve => setImmediate(resolve)); assert.equal(done, true); await starting;
  assert.equal(run.rendered(), 0); assert.equal(run.presenter.captureStage()!.map, 'hall');
  const choice = run.presenter.flushStage(signal); await new Promise(resolve => setImmediate(resolve));
  assert.equal(launches, 1, '选项补画复用正在启动的舞台'); active = true; created(); await choice;
  assert.equal(run.rendered(), 1); await run.presenter.release();
});

test('stage startup failure settles the waiting begin and release', async () => {
  const run = harness(), signal = new AbortController().signal;
  run.stage.sys.isActive = () => false;
  run.world.scene.launch = (_key, options: { onError: (error: unknown) => void }) => {
    options.onError(new Error('stage create failed'));
    return run.world.scene;
  };
  run.world.scene.moveAbove = () => run.world.scene;
  await assert.rejects(run.presenter.begin(signal), /stage create failed/);
  await run.presenter.release();
});

test('skipping on-demand actor preparation still commits its logical placement', async () => {
  const run = harness(), signal = new AbortController().signal, skip = new AbortController();
  await run.presenter.begin(signal);
  const painted = run.rendered(); let visualSignal: AbortSignal | undefined, done = false, release!: () => void;
  run.stage.prepareActorAssets = async (_actor, loading) => { visualSignal = loading; await new Promise<void>(resolve => { release = resolve; }); loading.throwIfAborted(); };
  const action = { type: 'world-object' as const, command: { kind: 'place' as const,
    entity: { id: 'new-guard', map: 'home', actor: 'guard', x: 80, y: 90, facing: 'north' as const, visible: true } } };
  const running = run.presenter.execute(action, { signal, skipSignal: skip.signal }).then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve)); skip.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, true); assert.equal(visualSignal!.aborted, true); await running;
  assert.equal(run.rendered(), painted);
  assert.ok(run.presenter.getWorldChanges().some(actor => actor.id === 'new-guard' && actor.x === 80 && actor.y === 90));
  release(); await new Promise(resolve => setImmediate(resolve));
  await run.presenter.flushStage(signal); assert.equal(run.rendered(), painted + 1);
});

test('cancelling the story while a stage loads still rejects instead of taking the skip path', async () => {
  const run = harness(), story = new AbortController(), skip = new AbortController();
  await run.presenter.begin(story.signal);
  let release!: () => void;
  run.stage.showStage = async (_stage, loading) => { await new Promise<void>(resolve => { release = resolve; }); loading.throwIfAborted(); };
  const running = run.presenter.execute({ type: 'stage', map: 'hall', x: 30, y: 40, facing: 'east', playerVisible: true, cast: [] },
    { signal: story.signal, skipSignal: skip.signal });
  const rejected = assert.rejects(running, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve)); story.abort(); skip.abort(); await rejected; release();
  await new Promise(resolve => setImmediate(resolve));
});

test('entering skip mode captures the actual current actor position and camera before logical actions', async () => {
  const run = harness(), signal = new AbortController().signal, skip = new AbortController();
  await run.presenter.begin(signal);
  run.stage.player!.container.x = 77; run.stage.cameras.main.scrollX = 123;
  skip.abort(); await run.presenter.execute({ type: 'wait', durationMs: 1000 }, { signal, skipSignal: skip.signal });
  const snapshot = run.presenter.captureStage()!;
  assert.equal(snapshot.scene.actors.find(actor => actor.id === 'player')!.x, 77);
  assert.equal(snapshot.camera!.x, 123 + run.stage.cameras.main.width / 2);
});

for (const end of ['跳过', '取消整段剧情'] as const) {
  test(`消失的圣女1收起武器时${end}会立即结束等待，迟到的外观不会覆盖当前人物`, async () => {
    const campaign = readGameContent<Campaign>('content/campaign.json');
    const camp = campaign.scripts['event-20'].nodes.find(node => node.id === 'scene-2')!;
    const pose = camp.presentation.find(action => action.type === 'town-pose' && action.enabled);
    assert.ok(pose?.type === 'town-pose');
    const run = harness(), story = new AbortController(), skip = new AbortController();
    const playback = { signal: story.signal, skipSignal: skip.signal };
    await run.presenter.begin(story.signal);
    const painted = run.rendered();
    let finish!: () => void, loading: AbortSignal | undefined, activations = 0;
    const outfitReady = new Promise<void>(resolve => { finish = resolve; });
    const wardrobe = {
      async prepare(actor, _equipment, _classId, options) {
        loading = options?.signal;
        await outfitReady;
        return { actor, textures: [], users: 0, redraw() {} };
      },
      activate() { activations++; }
    } satisfies Pick<Wardrobe, 'prepare' | 'activate'>;
    Object.assign(run.stage, {
      app: { session: { bag: { equipmentItems: () => ({}) } } },
      wardrobes: new Map([['player', wardrobe]]),
      refreshActorAppearance: StoryStageScene.prototype.refreshActorAppearance
    });
    const reason = new DOMException(end, 'AbortError');
    let settled = false;
    const playing = run.presenter.execute(pose, playback).then(() =>
      run.presenter.execute({ type: 'face', target: 'player', facing: 'east' }, playback));
    const outcome = (end === '跳过' ? playing : assert.rejects(playing, error => error === reason))
      .then(() => { settled = true; });
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(loading);
      (end === '跳过' ? skip : story).abort(reason);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(settled, true, '外观还在准备，剧情已响应操作');
      assert.equal(loading.aborted, true);
      assert.equal(run.rendered(), painted);
      const player = run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!;
      if (end === '跳过') {
        assert.equal(player.townPose, true);
        assert.equal(player.facing, 'east');
        await run.presenter.flushStage(story.signal);
      } else {
        assert.equal(player.townPose, undefined);
        assert.equal(player.facing, 'south');
      }
      const current = run.stage.player;
      finish();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(activations, 0);
      assert.equal(run.stage.player, current);
    } finally {
      finish();
      await outcome;
      await run.presenter.release();
    }
  });
}

test('normal and skipped town pose commands persist across scenes and reset on travel', async () => {
  for (const skipped of [false, true]) {
    const run = harness(), signal = new AbortController().signal, skip = new AbortController();
    await run.presenter.begin(signal);
    if (skipped) skip.abort();
    const playback = { signal, skipSignal: skip.signal };
    const renderedBefore = run.rendered(), refreshedBefore = run.refreshed();
    await run.presenter.execute({ type: 'town-pose', enabled: true }, playback);
    assert.equal(run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!.townPose, true);
    assert.equal(run.rendered(), renderedBefore, '切换姿态不重建整张舞台');
    assert.equal(run.refreshed(), refreshedBefore + (skipped ? 0 : 1), skipped ? '跳过只改逻辑状态' : '正常播放只刷新主角外观');
    await run.presenter.execute({ type: 'stage', map: 'home', mapFromWorld: true, x: 10, y: 20,
      facing: 'south', playerVisible: true, cast: [] }, playback);
    assert.equal(run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!.townPose, true);
    await run.presenter.execute({ type: 'town-pose', enabled: false }, playback);
    assert.equal(run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!.townPose, false);
    await run.presenter.execute({ type: 'stage', map: 'remote', x: 10, y: 20,
      facing: 'south', playerVisible: true, cast: [] }, playback);
    assert.equal(run.presenter.captureStage()!.scene.actors.find(actor => actor.id === 'player')!.townPose, undefined);
  }
});
