import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import type Phaser from 'phaser';
import type { StoryContext } from '../src/application/ports.ts';
import { SCENE_KEYS } from '../src/application/scene-keys.ts';
import type { ActorDefinition, WorldMap } from '../src/domain/content.ts';
import { NavigationWorld } from '../src/domain/navigation-world.ts';
import { StoryWorldState } from '../src/domain/story-world.ts';
import { installTextureLoader } from '../src/rendering/scene-assets.ts';

const require = createRequire(import.meta.url);
const World = require('../node_modules/phaser/src/physics/arcade/World.js') as typeof Phaser.Physics.Arcade.World;
const bodyUrl = new URL('../node_modules/phaser/src/physics/arcade/Body.js', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'phaser'
      ? {
          shortCircuit: true,
          url: `data:text/javascript,${encodeURIComponent(`
            import Body from ${JSON.stringify(bodyUrl)};
            export default {
              Scene: class {},
              Physics: { Arcade: { Body } },
              BlendModes: { NORMAL: 0, SCREEN: 1, ADD: 2, MULTIPLY: 3 },
              Scenes: { Events: { CREATE: 'create', SHUTDOWN: 'shutdown', PRE_UPDATE: 'preupdate', POST_UPDATE: 'postupdate', PRE_RENDER: 'prerender', RENDER: 'render' } },
              Cameras: { Scene2D: { Events: { PAN_COMPLETE: 'pancomplete' } } }
            };
          `)}`,
        }
      : next(specifier, context);
  },
});
const { StoryPresenter } = await import('../src/rendering/story-presenter.ts');
const { StoryStageScene } = await import('../src/scenes/story-stage-scene.ts');
const { OutfitPool } = await import('../src/rendering/outfit-pool.ts');
hook.deregister();

test('equipped hero and in-party companions keep worn hats across live poses, held turns, town-pose refreshes and skipped stage flushes', async () => {
  const stampedByTexture = new Map<string, string[]>();
  const dynamicTextures = new Set<string>();
  const loadedKeys = new Set<string>(['home-ground', 'home-canopy', 'parts']);
  const renderer = new EventEmitter();
  const makeSprite = () =>
    Object.assign(new EventEmitter(), {
      scene: {},
      visible: true,
      anims: {
        progress: 0,
        currentAnim: {},
        isPlaying: false,
        timeScale: 1,
        accumulator: 0,
        getProgress() {
          return this.progress;
        },
        setProgress(v: number) {
          this.progress = v;
        },
        stop() {
          this.isPlaying = false;
        },
      },
      setTexture() {
        return this;
      },
      setPosition() {
        return this;
      },
      setVisible(v: boolean) {
        this.visible = v;
        return this;
      },
      setOrigin() {
        return this;
      },
      setBlendMode() {
        return this;
      },
      setScale() {
        return this;
      },
      play() {
        this.anims.isPlaying = true;
        return this;
      },
      destroy() {
        (this as { scene?: unknown }).scene = undefined;
      },
    });
  const makeContainer = (x: number, y: number) => {
    const children: unknown[] = [];
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
      x,
      y,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      rotation: 0,
      displayOriginX: 0,
      displayOriginY: 0,
      active: true,
      visible: true,
      alpha: 1,
      depth: y,
      scene: {},
      setDepth(d: number) {
        this.depth = d;
        return this;
      },
      setPosition(nx: number, ny: number) {
        this.x = nx;
        this.y = ny;
        return this;
      },
      setVisible(v: boolean) {
        this.visible = v;
        return this;
      },
      setAlpha(a: number) {
        this.alpha = a;
        return this;
      },
      addAt(child: unknown, index: number) {
        children.splice(index, 0, child);
        return this;
      },
      getIndex(child: unknown) {
        return children.indexOf(child);
      },
      moveTo() {
        return this;
      },
      destroy() {
        emitter.emit('destroy');
        (this as { scene?: unknown }).scene = undefined;
      },
    });
  };
  const textures = {
    exists: (key: string) => loadedKeys.has(key) || dynamicTextures.has(key),
    get: () => ({ has: () => true, add() {} }),
    remove: (key: string) => dynamicTextures.delete(key),
    addDynamicTexture(key: string) {
      dynamicTextures.add(key);
      const stamps: string[] = [];
      stampedByTexture.set(key, stamps);
      return {
        clear() {},
        stamp(_tex: string, frame: string) {
          stamps.push(frame);
        },
        add() {},
        render() {},
      };
    },
  };
  const partFrame = (part: string) => [{ part, piece: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, angle: 0, alpha: 1 }];
  const wardrobeCatalog = {
    textures: [{ key: 'parts', file: 'assets/wardrobe/parts-0.png' }],
    sprites: {
      'bare-head': { texture: 'parts', x: 0, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 },
      'hero-hat': { texture: 'parts', x: 8, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 },
      'olaf-mask': { texture: 'parts', x: 16, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 },
      'olaf-body': { texture: 'parts', x: 24, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 },
      'hero-body': { texture: 'parts', x: 32, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 },
    },
    defaults: { body: 'hero-body-var', 'head-front': 'bare-head-var' },
    companions: {
      'mercenary-olaf': { variants: { body: 'olaf-body-var', 'head-front': 'bare-head-var' }, fixedParts: ['body'] },
    },
    variants: {
      'bare-head-var': ['bare-head'],
      'hero-hat-var': ['hero-hat'],
      'olaf-mask-var': ['olaf-mask'],
      'olaf-body-var': ['olaf-body'],
      'hero-body-var': ['hero-body'],
    },
    equipment: {
      'leather-hat': { main: { 'head-front': 'hero-hat-var' }, offHand: {} },
      'disguise-mask': { main: { 'head-front': 'olaf-mask-var' }, offHand: {} },
    },
    stances: {
      'unarmed:empty': {
        'idle-south': 'p-idle',
        'idle-west': 'p-idle',
        'idle-north': 'p-idle',
        'idle-east': 'p-idle',
        'walk-south': 'p-idle',
        'walk-west': 'p-idle',
        'walk-north': 'p-idle',
        'walk-east': 'p-idle',
        'attack-south': 'p-idle',
        'attack-west': 'p-idle',
        'attack-north': 'p-idle',
        'attack-east': 'p-idle',
      },
    },
    skills: { 'dark-knight': {}, warrior: {} },
    skillStances: {},
    attacks: {},
    storyPoses: {
      'look-around-south': 'p-look',
      'cry-south': 'p-cry-s',
      'cry-north': 'p-cry-n',
      'pick-up-south': 'p-pick',
      'lie-side-south': 'p-lie',
    },
    poses: {
      'p-idle': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
      'p-look': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
      'p-cry-s': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
      'p-cry-n': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
      'p-pick': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
      'p-lie': { mirrorX: false, frameRate: 16, frames: [[...partFrame('body'), ...partFrame('head-front')]] },
    },
  };
  const items = {
    items: {
      'leather-hat': { kind: 'helmet', equipment: { slot: 'head' } },
      'disguise-mask': { kind: 'helmet', equipment: { slot: 'head' } },
    },
  };
  const bareStaticClip = {
    frameWidth: 8,
    frameHeight: 8,
    frames: 1,
    originX: 0,
    originY: 0,
    frameRate: 10,
    mirrorX: false,
    layers: [{ key: 'bare-static', file: 'assets/characters/kiyan/look-around-east-normal.png', blend: 'normal' as const }],
  };
  const kiyanBase: ActorDefinition = {
    id: 'kiyan',
    name: '凯恩',
    description: '',
    portrait: null,
    clips: {
      'idle-south': bareStaticClip,
      'look-around-south': bareStaticClip,
      'cry-south': bareStaticClip,
      'cry-north': bareStaticClip,
      'lie-side-south': bareStaticClip,
    },
  };
  const olafBase: ActorDefinition = {
    id: 'mercenary-olaf',
    name: '沃尔达克',
    description: '',
    portrait: null,
    clips: { 'idle-south': bareStaticClip },
  };
  const homeMap: WorldMap = {
    id: 'home',
    name: '营地',
    width: 128,
    height: 128,
    tileSize: 16,
    columns: 8,
    rows: 8,
    blocked: Array(64).fill(false),
    ground: 'assets/maps/home-ground.png',
    canopy: 'assets/maps/home-canopy.png',
    features: [],
    entities: [],
    exits: [],
  };
  const poolHost = { textures, anims: { exists: () => false, get: () => undefined, remove() {} }, game: { renderer } };
  const outfits = new OutfitPool(poolHost as never, wardrobeCatalog as never, items as never);
  // 中段入队：舞台开场时沃尔达克还不在队伍里，只能先画基础外观；
  // 执行第一次动作前必须补合成实时穿戴，否则整段剧情都裸装。
  let olafJoined = true;
  const app = {
    world: {
      maps: [{ id: 'home', name: '营地', file: 'content/maps/home.json' }],
      actors: { kiyan: kiyanBase, 'mercenary-olaf': olafBase, 'story-olaf': olafBase },
      props: [],
    },
    wardrobe: wardrobeCatalog,
    items,
    outfits,
    battleCatalog: { classes: [{ id: 'dark-knight', skills: [] }, { id: 'warrior', skills: [] }], enemies: [] },
    content: { map: async () => homeMap, wardrobePoses: async () => ({}) },
    ui: { setSkipBackdrop() {}, showInstant() {} },
    session: {
      character: { classId: 'dark-knight', appearance: kiyanBase },
      skills: { version: 0, resetVersion: 0, draft: () => ({ ranks: {}, slots: {} }) },
      storyWorld: new StoryWorldState(),
      bag: {
        equipmentFor: (owner: string) => (owner === 'story-mercenary-olaf' ? { head: 'e2' } : { head: 'e1' }),
        equipmentItems: (worn?: Record<string, string>) =>
          worn?.head === 'e2' ? { head: 'disguise-mask' } : { head: 'leather-hat' },
      },
      party: {
        get: (id: string) =>
          id === 'story-mercenary-olaf' && olafJoined
            ? { id, classId: 'warrior', definition: { actor: 'mercenary-olaf' }, skills: { draft: () => ({ ranks: {}, slots: {} }) } }
            : undefined,
      },
    },
  } as unknown as StoryContext;

  const stageEvents = new EventEmitter();
  const stage = new StoryStageScene(app);
  const makeImage = () => ({
    setOrigin() {
      return this;
    },
    setDepth() {
      return this;
    },
    setFlipX() {
      return this;
    },
    setBlendMode() {
      return this;
    },
    destroy() {},
  });
  const scale = Object.assign(new EventEmitter(), {
    width: 320,
    height: 200,
    canvas: { getBoundingClientRect: () => ({ width: 320, height: 200 }) },
  });
  const groupMembers = new Set<unknown>();
  const makeGroup = () => ({
    scene: {},
    add(value: unknown) {
      groupMembers.add(value);
    },
    remove(value: unknown) {
      groupMembers.delete(value);
    },
    destroy() {
      groupMembers.clear();
    },
  });
  Object.assign(stage, {
    events: stageEvents,
    sys: { isActive: () => true, isPaused: () => false, scale, settings: { key: SCENE_KEYS.storyStage } },
    scale,
    input: { enabled: true },
    game: { renderer, canvas: { getBoundingClientRect: () => ({ width: 320, height: 200 }) } },
    textures,
    anims: {
      exists: () => false,
      get: () => undefined,
      create: (def: unknown) => def,
      remove() {},
      generateFrameNumbers: () => [{ key: 'dyn', frame: 0 }],
    },
    load: Object.assign(new EventEmitter(), { image() {}, spritesheet() {}, atlas() {}, start() {} }),
    cameras: {
      main: {
        scrollX: 0,
        scrollY: 0,
        width: 320,
        height: 200,
        setBackgroundColor() {},
        setZoom() {
          return this;
        },
        setRoundPixels() {
          return this;
        },
        setBounds() {},
        centerOn() {},
        setScroll() {},
        stopFollow() {},
      },
    },
    scene: {
      get: () => undefined,
      stop() {
        stageEvents.emit('shutdown');
      },
    },
    add: {
      group: makeGroup,
      image: makeImage,
      sprite: makeSprite,
      container: makeContainer,
      rectangle: () => ({
        scene: {},
        setOrigin() {
          return this;
        },
        setScrollFactor() {
          return this;
        },
        setDepth() {
          return this;
        },
        setAlpha() {
          return this;
        },
        setPosition() {
          return this;
        },
        setSize() {
          return this;
        },
        setFillStyle() {
          return this;
        },
        setVisible() {
          return this;
        },
        destroy() {
          (this as { scene?: unknown }).scene = undefined;
        },
      }),
      layer: () => ({
        scene: {},
        setDepth() {
          return this;
        },
        add() {},
        destroy() {},
      }),
    },
  });
  const physicsWorld = new World(stage, { gravity: { x: 0, y: 0 }, debug: false });
  stage.physics = {
    world: physicsWorld,
    add: {
      collider: (...args: Parameters<typeof physicsWorld.addCollider>) => physicsWorld.addCollider(...args),
    },
  } as Phaser.Physics.Arcade.ArcadePhysics;
  installTextureLoader(stage);

  const worldHost = {
    map: homeMap,
    player: { actor: kiyanBase, container: { x: 32, y: 32 } },
    facing: 'south' as const,
    movement: { navigation: new NavigationWorld(homeMap) },
    cameras: { main: { scrollX: 0, scrollY: 0 } },
    scene: {
      get: () => stage,
      launch: (_key: string, opts?: { onReady?: () => void }) => {
        stage.create(opts);
        stageEvents.emit('create');
      },
      moveAbove() {},
    },
    worldReady: () => true,
    captureStoryScene: () => ({
      map: 'home',
      actors: [
        { id: 'player', actor: 'kiyan', memberId: 'player', x: 32, y: 32, facing: 'south' as const, visible: true },
        {
          id: 'member:story-mercenary-olaf',
          actor: 'mercenary-olaf',
          memberId: 'story-mercenary-olaf',
          x: 64,
          y: 32,
          facing: 'south' as const,
          visible: true,
        },
      ],
    }),
    prefetchMap() {},
  };

  const presenter = new StoryPresenter(app, () => worldHost, () => stage);
  const signal = new AbortController().signal;
  const livePlayback = { signal, skipSignal: new AbortController().signal };
  await presenter.begin(signal);
  olafJoined = false;
  await presenter.execute(
    {
      type: 'stage',
      map: 'home',
      x: 32,
      y: 32,
      facing: 'south',
      playerVisible: true,
      cast: [{ id: 'story-olaf', actor: 'story-olaf', memberId: 'story-mercenary-olaf', x: 64, y: 32, facing: 'south', visible: true }],
    },
    livePlayback,
  );

  assert.equal(stage.player!.actor.clips['look-around-south'], undefined, '播放转头前不预合剧情姿态，也不保留裸装静态图');
  assert.equal(stage.characters.get('member:story-mercenary-olaf')!.actor.clips['pick-up-south'], undefined, '开场时未入队的伙伴只有基础外观');

  // 1. 主角转头（look-around）：使用佩戴头盔的动态合成纹理，播完回待机仍佩戴头盔
  await presenter.execute({ type: 'pose', target: 'player', pose: 'look-around', durationMs: 0 }, livePlayback);
  assert.equal(stage.player!.clipName, 'look-around-south');
  const lookLayer = stage.player!.actor.clips['look-around-south']!.layers[0]!;
  assert.equal(lookLayer.file, '', '转头必须走动态纸娃娃贴图而非裸装静态序列图');
  assert.deepEqual(stampedByTexture.get(lookLayer.key), ['hero-body', 'hero-hat']);
  stage.player!.layers[0]!.emit('animationcomplete');
  assert.equal(stage.player!.clipName, 'idle-south');
  assert.deepEqual(stampedByTexture.get(stage.player!.actor.clips['idle-south']!.layers[0]!.key), ['hero-body', 'hero-hat']);

  // 2. 主角保持姿态（cry + hold）后转身（face north）及切换城镇收放武器（town-pose）：始终保留头盔
  await presenter.execute({ type: 'pose', target: 'player', pose: 'cry', durationMs: 0, hold: true }, livePlayback);
  await presenter.execute({ type: 'face', target: 'player', facing: 'north' }, livePlayback);
  assert.equal(stage.player!.clipName, 'cry-north');
  const cryNorthLayer = stage.player!.actor.clips['cry-north']!.layers[0]!;
  assert.equal(cryNorthLayer.file, '');
  assert.deepEqual(stampedByTexture.get(cryNorthLayer.key), ['hero-body', 'hero-hat']);

  await presenter.execute({ type: 'town-pose', enabled: true }, livePlayback);
  assert.equal(stage.player!.clipName, 'cry-north');
  assert.deepEqual(stampedByTexture.get(stage.player!.actor.clips['cry-north']!.layers[0]!.key), ['hero-body', 'hero-hat']);

  // 3. 中段入队的沃尔达克在第一次动作前补合成；随后佩戴面具执行 pick-up，保留专属身体与面具
  olafJoined = true;
  await presenter.execute({ type: 'pose', target: 'story-olaf', pose: 'pick-up', durationMs: 0, hold: true }, livePlayback);
  const olafVisual = stage.characters.get('member:story-mercenary-olaf')!;
  assert.equal(olafVisual.clipName, 'pick-up-south');
  const olafPickLayer = olafVisual.actor.clips['pick-up-south']!.layers[0]!;
  assert.equal(olafPickLayer.file, '');
  assert.deepEqual(stampedByTexture.get(olafPickLayer.key), ['olaf-body', 'olaf-mask']);

  // 4. 跳过剧情期间遇到未合姿态（lie-side + hold），flushStage 补画定格帧仍保留头盔
  const skip = new AbortController();
  skip.abort();
  await presenter.execute({ type: 'face', target: 'player', facing: 'south' }, { signal, skipSignal: skip.signal });
  await presenter.execute({ type: 'pose', target: 'player', pose: 'lie-side', durationMs: 0, hold: true }, { signal, skipSignal: skip.signal });
  await presenter.flushStage(signal);
  assert.equal(stage.player!.clipName, 'lie-side-south');
  const lieLayer = stage.player!.actor.clips['lie-side-south']!.layers[0]!;
  assert.equal(lieLayer.file, '');
  assert.deepEqual(stampedByTexture.get(lieLayer.key), ['hero-body', 'hero-hat']);
  assert.equal((stage.player!.layers[0]!.anims as unknown as { progress: number }).progress, 1);

  await presenter.release();
  outfits.destroy();
  assert.equal(dynamicTextures.size, 0, '舞台与会话池销毁后无动态贴图残留');
});
