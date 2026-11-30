import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import type Phaser from 'phaser';
import type { StoryContext } from '../src/application/ports.ts';
import type { ActorDefinition, MapWeatherPlacement, WeatherKind, WorldMap } from '../src/domain/content.ts';
import {
  advanceWeatherInstances,
  createWeatherInstances,
  WEATHER_DRIFT_SPEED,
  WEATHER_KINDS,
  WEATHER_MAX_COUNT,
  WEATHER_SPECS,
  WEATHER_WRAP_MARGIN,
  weatherCropRect,
  weatherDriftDirection,
} from '../src/domain/weather.ts';
import { displaySettings } from '../src/application/display-settings.ts';
import { MAP_WEATHER_DEPTH } from '../src/rendering/depths.ts';
import { stageSnapshot } from './helpers/story-stage.ts';

const PHASER_TEST_STUB = `
export default {
  BlendModes: { NORMAL: 0, ADD: 1, MULTIPLY: 2, SCREEN: 3 },
  TintModes: { FILL: 0, OVERLAY: 1 },
  Geom: {
    Rectangle: class {
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x; this.y = y; this.width = width; this.height = height;
      }
      static Contains(area, x, y) {
        if (!area || typeof area !== 'object') return true;
        return x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height;
      }
    },
  },
  Core: { Events: { POST_RENDER: 'postrender' } },
  Scenes: { Events: { CREATE: 'create', SHUTDOWN: 'shutdown', PRE_UPDATE: 'preupdate', POST_UPDATE: 'postupdate', PRE_RENDER: 'prerender', RENDER: 'render' } },
  Cameras: { Scene2D: { Events: { PAN_COMPLETE: 'pancomplete' } } },
  Input: { Events: { POINTER_DOWN: 'pointerdown' } },
  Scene: class { constructor(config) { this.config = config; } },
  Physics: { Arcade: { Body: class {} } },
};
`;

const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'phaser'
      ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(PHASER_TEST_STUB)}` }
      : next(specifier, context);
  },
});
const {
  ensureWeatherTexture,
  resolveColorDodgeBlendMode,
  synthesizeWeatherPixels,
  weatherTextureKey,
} = await import('../src/rendering/weather-textures.ts');
const { createMapWeather } = await import('../src/rendering/map-weather.ts');
const { StoryStageScene } = await import('../src/scenes/story-stage-scene.ts');
const { MovementWorld } = await import('../src/rendering/movement-world.ts');
const { WorldScene } = await import('../src/scenes/world-scene.ts');
hook.deregister();

test('weather drift direction matches native midpoint split and only drifts fog/cloud-shadow', () => {
  // 地图宽 640，中线 320：< 320 向东（+1），>= 320 向西（-1）。
  assert.equal(weatherDriftDirection('fog', 160, 640), 1);
  assert.equal(weatherDriftDirection('fog', 319, 640), 1);
  assert.equal(weatherDriftDirection('fog', 320, 640), -1);
  assert.equal(weatherDriftDirection('fog', 576, 640), -1);

  assert.equal(weatherDriftDirection('cloud-shadow', 100, 416), 1);
  assert.equal(weatherDriftDirection('cloud-shadow', 352, 416), -1);

  for (const staticKind of ['sunspot', 'sunbeam', 'shade', 'lantern-glow'] as const) {
    assert.equal(weatherDriftDirection(staticKind, 100, 640), 0);
    assert.equal(weatherDriftDirection(staticKind, 500, 640), 0);
  }
});

test('weather instances cap at 32, drift at 1px/120ms, wrap at [-50, width + 50], and ignore non-finite or non-positive inputs', () => {
  const many: MapWeatherPlacement[] = Array.from({ length: 40 }, (_, index) => ({
    kind: 'fog',
    x: index * 10,
    y: 100,
  }));
  assert.equal(createWeatherInstances(many, 640).length, WEATHER_MAX_COUNT);

  const instances = createWeatherInstances([
    { kind: 'fog', x: 100, y: 80 },           // 向东（+1）
    { kind: 'cloud-shadow', x: 350, y: 120 }, // 向西（-1）
    { kind: 'sunbeam', x: 128, y: 200 },      // 静止（0）
  ], 400);

  // 原版每 2 帧（120 ms）移动 1 像素。
  assert.equal(advanceWeatherInstances(instances, 120, 400), true);
  assert.ok(Math.abs(instances[0]!.x - 101) < 1e-6);
  assert.ok(Math.abs(instances[1]!.x - 349) < 1e-6);
  assert.equal(instances[2]!.x, 128);
  assert.equal(WEATHER_DRIFT_SPEED, 1000 / 120);

  // 向东越过 mapWidth + 50 时绕回 -50。
  instances[0]!.x = 400 + WEATHER_WRAP_MARGIN - 0.5;
  advanceWeatherInstances(instances, 120, 400); // +1 px → 越过 450
  assert.ok(Math.abs(instances[0]!.x - (-WEATHER_WRAP_MARGIN + 0.5)) < 1e-6);

  // 向西越过 -50 时绕回 mapWidth + 50。
  instances[1]!.x = -WEATHER_WRAP_MARGIN + 0.5;
  advanceWeatherInstances(instances, 120, 400); // -1 px → 越过 -50
  assert.ok(Math.abs(instances[1]!.x - (400 + WEATHER_WRAP_MARGIN - 0.5)) < 1e-6);

  // 非法或非正时间增量、非法地图宽度、空数组、纯静止数组均不推进且不产生 NaN。
  const snapshot = instances.map(item => item.x);
  for (const badDelta of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(advanceWeatherInstances(instances, badDelta, 400), false, `非法 deltaMs=${badDelta} 不得推进`);
  }
  for (const badWidth of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(advanceWeatherInstances(instances, 120, badWidth), false, `非法 mapWidth=${badWidth} 不得推进`);
  }
  assert.deepEqual(instances.map(item => item.x), snapshot);
  assert.equal(advanceWeatherInstances([], 120, 400), false);
  const staticOnly = createWeatherInstances([{ kind: 'sunbeam', x: 100, y: 100 }], 400);
  assert.equal(advanceWeatherInstances(staticOnly, 120, 400), false);
});

test('weatherCropRect clips weather sprites to map bounds across all edges and hides out-of-bounds sprites', () => {
  // 完全落在 400×480 地图内：不裁切
  const inside = weatherCropRect('fog', 200, 240, 400, 480);
  assert.deepEqual(inside, { x: 0, y: 0, width: 197, height: 159, full: true, empty: false });

  // 黑暗骑士团营地真实摆放（400×480，fog 在 x=352, y=240）：left=234, right=431 → 右侧裁掉 31px
  const rightClip = weatherCropRect('fog', 352, 240, 400, 480);
  assert.deepEqual(rightClip, { x: 0, y: 0, width: 166, height: 159, full: false, empty: false });

  // 左侧溢出：x=50 → left=-68, cropX=68, width=129
  const leftClip = weatherCropRect('fog', 50, 240, 400, 480);
  assert.deepEqual(leftClip, { x: 68, y: 0, width: 129, height: 159, full: false, empty: false });

  // 上下同时溢出：sunbeam(97×140, originY=70/140) 在 y=20、高 80 地图上 → top=-50, cropY=50, cropHeight=80
  const verticalClip = weatherCropRect('sunbeam', 100, 20, 400, 80);
  assert.deepEqual(verticalClip, { x: 0, y: 50, width: 97, height: 80, full: false, empty: false });

  // 完全在地图外或非法尺寸：返回 empty
  for (const rect of [
    weatherCropRect('fog', -200, 240, 400, 480),
    weatherCropRect('fog', 600, 240, 400, 480),
    weatherCropRect('fog', 200, 240, 0, 480),
    weatherCropRect('fog', 200, 240, Number.NaN, 480),
  ]) {
    assert.deepEqual(rect, { x: 0, y: 0, width: 0, height: 0, full: false, empty: true });
  }
});

test('procedural weather textures match native sizes, keep seamless zero borders, and are deterministic', () => {
  for (const kind of WEATHER_KINDS) {
    const spec = WEATHER_SPECS[kind];
    const first = synthesizeWeatherPixels(kind);
    const second = synthesizeWeatherPixels(kind);
    assert.equal(first.width, spec.width);
    assert.equal(first.height, spec.height);
    assert.equal(first.data.length, spec.width * spec.height * 4);
    assert.deepEqual(first.data, second.data, `${kind} 必须是完全确定性的程序化像素`);

    let maxRgb = 0;
    let maxAlpha = 0;
    let activePixels = 0;
    for (let y = 0; y < first.height; y++) {
      for (let x = 0; x < first.width; x++) {
        const offset = (y * first.width + x) * 4;
        const r = first.data[offset]!;
        const g = first.data[offset + 1]!;
        const b = first.data[offset + 2]!;
        const a = first.data[offset + 3]!;
        const isBorder = x === 0 || y === 0 || x === first.width - 1 || y === first.height - 1;
        if (isBorder) {
          assert.equal(a, 0, `${kind} 外边界像素 (${x},${y}) 必须透明以防矩形接缝`);
        }
        if (a > 0) {
          activePixels++;
          maxRgb = Math.max(maxRgb, r, g, b);
          maxAlpha = Math.max(maxAlpha, a);
        }
      }
    }
    assert.ok(activePixels > first.width * first.height * 0.25, `${kind} 有效覆盖面积不能过小`);
    if (spec.blend === 'multiply') {
      assert.equal(maxRgb, 0, `${kind} 走 MULTIPLY 压暗时 RGB 固定为 0，仅由 alpha 控制压暗`);
      assert.ok(maxAlpha >= 60 && maxAlpha <= 180, `${kind} 压暗峰值在合理范围（实际 ${maxAlpha}）`);
    } else {
      assert.ok(maxRgb >= 90 && maxRgb <= 200, `${kind} 亮度峰值在合理范围（实际 ${maxRgb}）`);
    }
  }
});

interface FakeCropState {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeWeatherImage {
  key: string;
  x: number;
  y: number;
  originX: number;
  originY: number;
  depth: number;
  blend: number | null;
  visible: boolean;
  crop: FakeCropState | null;
  cropCalls: number;
  scene?: object;
  destroyed: boolean;
  setOrigin(x?: number, y?: number): FakeWeatherImage;
  setDepth(value: number): FakeWeatherImage;
  setBlendMode(value: number): FakeWeatherImage;
  setVisible(value: boolean): FakeWeatherImage;
  setCrop(x?: number, y?: number, width?: number, height?: number): FakeWeatherImage;
  destroy(): void;
}

function createFakeScene(options: {
  failOnAdd?: number;
  buggyAddBlendMode?: boolean;
  noWebGL?: boolean;
  badEquation?: boolean;
  ignorePush?: boolean;
} = {}) {
  const images: FakeWeatherImage[] = [];
  const textures = new Map<string, { width: number; height: number; refreshed: boolean }>();
  const removedTextures: string[] = [];
  let createdCanvasCount = 0;
  let addCount = 0;
  let failOnAdd = options.failOnAdd;

  const blendModes: { func?: number[]; equation?: number }[] = Array.from({ length: 28 }, () => ({}));
  const renderer = options.noWebGL
    ? {}
    : {
        gl: { DST_COLOR: 0x0306, ONE: 0x0001, FUNC_ADD: 0x8006 },
        blendModes,
        addBlendMode(func: number[], equation: number): number {
          if (options.ignorePush) return 0; // 指向不匹配的空槽位 {}
          const storedEquation = options.badEquation ? 0x800a : equation;
          const index = blendModes.push({ func, equation: storedEquation }) - 1;
          // 模拟 Phaser 4.2.1 源码里 `return index - 1` 的 off-by-one 缺陷。
          return options.buggyAddBlendMode ? index - 1 : index;
        },
      };

  const scene = {
    game: { renderer },
    textures: {
      exists: (key: string) => textures.has(key),
      remove: (key: string) => { removedTextures.push(key); textures.delete(key); },
      createCanvas: (key: string, width: number, height: number) => {
        createdCanvasCount++;
        const record = { width, height, refreshed: false };
        textures.set(key, record);
        return {
          key,
          context: {
            createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
            putImageData() {},
          },
          refresh() { record.refreshed = true; },
        };
      },
    },
    add: {
      image(x: number, y: number, key: string) {
        addCount++;
        if (failOnAdd === addCount) throw new Error('模拟精灵创建失败');
        const image: FakeWeatherImage = {
          key, x, y, originX: 0, originY: 0, depth: 0, blend: null, visible: true,
          crop: null, cropCalls: 0, scene: {}, destroyed: false,
          setOrigin(ox = 0, oy = 0) { image.originX = ox; image.originY = oy; return image; },
          setDepth(value) { image.depth = value; return image; },
          setBlendMode(value) { image.blend = value; return image; },
          setVisible(value) { image.visible = value; return image; },
          setCrop(cx?: number, cy?: number, cw?: number, ch?: number) {
            image.cropCalls++;
            image.crop = cx === undefined ? null : { x: cx, y: cy!, width: cw!, height: ch! };
            return image;
          },
          destroy() { image.destroyed = true; image.scene = undefined; },
        };
        images.push(image);
        return image;
      },
    },
  };
  return {
    scene: scene as unknown as Phaser.Scene,
    images,
    textures,
    removedTextures,
    blendModes,
    createdCanvasCount: () => createdCanvasCount,
    clearAddFailure: () => { failOnAdd = undefined; },
  };
}

test('resolveColorDodgeBlendMode handles Phaser 4.2.1 off-by-one bug, normal renderers, fallbacks, and cache verification', () => {
  const buggy = createFakeScene({ buggyAddBlendMode: true });
  assert.equal(resolveColorDodgeBlendMode(buggy.scene), 28, '必须拿到新压入的槽位 28，而非 Phaser 4.2.1 错误返回的 27');
  assert.equal(resolveColorDodgeBlendMode(buggy.scene), 28, '同一渲染器二次调用必须命中缓存，不重复追加混合模式');
  assert.equal(buggy.blendModes.length, 29);
  assert.deepEqual(buggy.blendModes[28]!.func, [0x0306, 0x0001]);

  // 缓存槽位若被外部清空或篡改，再次解析不能盲信旧槽位。
  buggy.blendModes[28] = {};
  assert.equal(resolveColorDodgeBlendMode(buggy.scene), 29);
  assert.equal(buggy.blendModes.length, 30);

  // 无 off-by-one 缺陷的渲染器同样正常工作。
  const clean = createFakeScene({ buggyAddBlendMode: false });
  assert.equal(resolveColorDodgeBlendMode(clean.scene), 28);
  assert.equal(resolveColorDodgeBlendMode(clean.scene), 28);
  assert.equal(clean.blendModes.length, 29);

  // 非 WebGL 渲染器、空槽位、或 equation 不匹配均安全回退 ADD（1）。
  assert.equal(resolveColorDodgeBlendMode(createFakeScene({ noWebGL: true }).scene), 1);
  assert.equal(resolveColorDodgeBlendMode(createFakeScene({ ignorePush: true }).scene), 1);
  assert.equal(resolveColorDodgeBlendMode(createFakeScene({ badEquation: true }).scene), 1);
});

test('createMapWeather renders above canopy, clips to map bounds, uses two passes for lantern-glow, toggles live, and cleans up safely', () => {
  const run = createFakeScene({ buggyAddBlendMode: true });
  const empty = createMapWeather(run.scene, { width: 400, height: 480, weather: undefined });
  empty.update(1000);
  empty.setEnabled(false);
  empty.destroy();
  assert.equal(run.images.length, 0);
  assert.equal(run.createdCanvasCount(), 0, '无天气地图不创建任何程序化纹理');

  const map: Pick<WorldMap, 'width' | 'height' | 'weather'> = {
    width: 400,
    height: 480,
    weather: [
      { kind: 'lantern-glow', x: 176, y: 144 },
      { kind: 'fog', x: 160, y: 336 },
      { kind: 'fog', x: 352, y: 240 },
    ],
  };
  const handle = createMapWeather(run.scene, map, { enabled: true });
  // lantern-glow 双层 + 2 团 fog = 4 个精灵
  assert.equal(run.images.length, 4);
  assert.equal(run.createdCanvasCount(), 2, '同一类型跨实例复用一张程序化纹理');
  assert.ok(run.images.every(image => image.depth === MAP_WEATHER_DEPTH));
  assert.equal(run.images[0]!.key, weatherTextureKey('lantern-glow'));
  assert.equal(run.images[1]!.key, weatherTextureKey('lantern-glow'));
  assert.equal(run.images[0]!.blend, 28);
  assert.equal(run.images[2]!.blend, 3); // SCREEN
  // 东侧 fog 在 x=352 处超出 400px 地图右边界，必须被裁切到宽 166px；其余完全在图内的精灵不裁切
  assert.equal(run.images[0]!.crop, null);
  assert.equal(run.images[2]!.crop, null);
  assert.deepEqual(run.images[3]!.crop, { x: 0, y: 0, width: 166, height: 159 });

  // 推进 120ms：西侧 fog（160）向东 +1，东侧 fog（352）向西 -1，lantern-glow 不动
  handle.update(120);
  assert.equal(run.images[0]!.x, 176);
  assert.ok(Math.abs(run.images[2]!.x - 161) < 1e-6);
  assert.ok(Math.abs(run.images[3]!.x - 351) < 1e-6);
  assert.deepEqual(run.images[3]!.crop, { x: 0, y: 0, width: 167, height: 159 });

  // 东侧 fog 再向西漂移 31px 至 x=320（right=399 <= 400）：自动解除裁切，后续完全在图内不再重复调 setCrop
  handle.update(31 * 120);
  assert.ok(Math.abs(run.images[3]!.x - 320) < 1e-6);
  assert.equal(run.images[3]!.crop, null, '完全回到地图内时调用 setCrop() 恢复全图');
  const cropCallsAfterUncrop = run.images[3]!.cropCalls;
  handle.update(120);
  assert.equal(run.images[3]!.cropCalls, cropCallsAfterUncrop, '完全在图内漂移不重复调用 setCrop()');

  // 关闭天气：立即隐藏且不再推进坐标
  const xBeforeDisable = run.images[2]!.x;
  handle.setEnabled(false);
  assert.ok(run.images.every(image => !image.visible));
  handle.update(600);
  assert.equal(run.images[2]!.x, xBeforeDisable);

  // 重新开启：恢复显示并继续推进
  handle.setEnabled(true);
  assert.ok(run.images.every(image => image.visible));
  handle.update(120);
  assert.ok(Math.abs(run.images[2]!.x - (xBeforeDisable + 1)) < 1e-6);

  // 幂等销毁：销毁精灵但不删除共享的程序化纹理
  handle.destroy();
  handle.destroy();
  assert.ok(run.images.every(image => image.destroyed));
  assert.deepEqual(run.removedTextures, []);
  // 二次进图复用已缓存纹理
  assert.equal(ensureWeatherTexture(run.scene, 'fog'), weatherTextureKey('fog'));
  assert.equal(run.createdCanvasCount(), 2);
});

test('createMapWeather keeps out-of-bounds sprites hidden across toggles until they drift back inside', () => {
  const run = createFakeScene();
  // 宽 400px、高 480px，fog 起点 x=-120（left=-238, right=-41 < 0，完全在左边界外，方向 +1 向东漂）
  const handle = createMapWeather(run.scene, {
    width: 400,
    height: 480,
    weather: [{ kind: 'fog', x: -120, y: 240 }],
  });
  assert.equal(run.images[0]!.visible, false, '完全越界的天气精灵初始化隐藏');

  // 开关关闭再打开，仍处于界外时不能误显示
  handle.setEnabled(false);
  handle.setEnabled(true);
  assert.equal(run.images[0]!.visible, false, '重新开启天气时界外精灵仍保持隐藏');

  // 向东漂移 50px 到 x=-70（left=-188, right=9 > 0）：重新进入图内并按左边界裁切显示
  handle.update(50 * 120);
  assert.equal(run.images[0]!.visible, true);
  assert.deepEqual(run.images[0]!.crop, { x: 188, y: 0, width: 9, height: 159 });
  handle.destroy();
});

test('createMapWeather defers texture and sprite allocation when created disabled and rolls back on failure', () => {
  const map: Pick<WorldMap, 'width' | 'height' | 'weather'> = {
    width: 400,
    height: 480,
    weather: [{ kind: 'fog', x: 100, y: 100 }, { kind: 'sunbeam', x: 200, y: 150 }],
  };

  // 关闭状态下创建再直接销毁：全程零纹理、零精灵
  const neverEnabled = createFakeScene();
  const cold = createMapWeather(neverEnabled.scene, map, { enabled: false });
  cold.update(120);
  assert.equal(neverEnabled.createdCanvasCount(), 0);
  assert.equal(neverEnabled.images.length, 0);
  cold.destroy();
  cold.setEnabled(true);
  assert.equal(neverEnabled.createdCanvasCount(), 0);
  assert.equal(neverEnabled.images.length, 0);

  // 关闭状态下首次开启时若建图抛错，回滚半成品且状态回到 disabled，问题消除后重试可正常开启
  const retryRun = createFakeScene({ failOnAdd: 2 });
  const lazy = createMapWeather(retryRun.scene, map, { enabled: false });
  assert.equal(retryRun.createdCanvasCount(), 0);
  assert.throws(() => lazy.setEnabled(true), /模拟精灵创建失败/);
  assert.equal(retryRun.images.length, 1);
  assert.equal(retryRun.images[0]!.destroyed, true);
  retryRun.clearAddFailure();
  lazy.setEnabled(true);
  assert.equal(retryRun.images.filter(image => !image.destroyed).length, 2);
  lazy.destroy();

  // 开启状态下构造失败同样回滚已建精灵
  const eagerRun = createFakeScene({ failOnAdd: 2 });
  assert.throws(() => createMapWeather(eagerRun.scene, map), /模拟精灵创建失败/);
  assert.equal(eagerRun.images.length, 1);
  assert.equal(eagerRun.images[0]!.destroyed, true);
});

test('StoryStageScene renders static weather, skips weatherless subscription, toggles live, rolls back on error, and unsubscribes on release/shutdown', async t => {
  const prevWeather = displaySettings.weather;
  displaySettings.setWeather(true);
  t.after(() => displaySettings.setWeather(prevWeather));

  const clip = (key: string) => ({
    frameWidth: 8, frameHeight: 8, frames: 1, originX: 0, originY: 0,
    frameRate: 10, mirrorX: false, layers: [{ key, file: '', blend: 'normal' as const }],
  });
  const playerAppearance = {
    id: 'player', name: 'player', description: '', portrait: null,
    clips: { 'idle-south': clip('player-idle-south') },
  } as unknown as ActorDefinition;

  const weatherMap = {
    id: 'camp', name: 'Camp', width: 400, height: 480, columns: 25, rows: 30,
    tileSize: 16, blocked: [], ground: 'ground.png', canopy: 'canopy.png', features: [], entities: [],
    weather: [{ kind: 'fog', x: 352, y: 240 }],
  } as unknown as WorldMap;
  const plainMap = {
    id: 'plain', name: 'Plain', width: 400, height: 480, columns: 25, rows: 30,
    tileSize: 16, blocked: [], ground: 'ground.png', canopy: 'canopy.png', features: [], entities: [],
  } as unknown as WorldMap;

  function createFakeStageHost() {
    const events = new EventEmitter();
    const images: FakeWeatherImage[] = [];
    const textures = new Map<string, { width: number; height: number }>();
    const addImage = (x = 0, y = 0, key = '') => {
      const image: FakeWeatherImage & { setFlipX(): FakeWeatherImage } = {
        key, x, y, originX: 0, originY: 0, depth: 0, blend: null, visible: true,
        crop: null, cropCalls: 0, scene: {}, destroyed: false,
        setOrigin(ox = 0, oy = 0) { image.originX = ox; image.originY = oy; return image; },
        setDepth(value) { image.depth = value; return image; },
        setFlipX() { return image; },
        setBlendMode(value) { image.blend = value; return image; },
        setVisible(value) { image.visible = value; return image; },
        setCrop(cx?: number, cy?: number, cw?: number, ch?: number) {
          image.cropCalls++;
          image.crop = cx === undefined ? null : { x: cx, y: cy!, width: cw!, height: ch! };
          return image;
        },
        destroy() { image.destroyed = true; image.scene = undefined; },
      };
      images.push(image);
      return image;
    };
    const container = () => {
      const value: Record<string, any> = { x: 0, y: 0, scene: {}, visible: true };
      value.setDepth = () => value;
      value.setVisible = (next: boolean) => { value.visible = next; return value; };
      value.setAlpha = () => value;
      value.addAt = () => {};
      value.destroy = () => { value.scene = undefined; };
      return value;
    };
    const sprite = () => {
      const value: Record<string, any> = { anims: {} };
      value.setOrigin = () => value;
      value.setBlendMode = () => value;
      value.setScale = () => value;
      value.destroy = () => {};
      return value;
    };
    const camera = {
      scrollX: 0, scrollY: 0, width: 960, height: 640, zoom: 1,
      setBackgroundColor() { return camera; }, setZoom() { return camera; }, setRoundPixels() { return camera; },
      setBounds() { return camera; }, centerOn() { return camera; },
    };
    return {
      events,
      images,
      host: {
        events,
        scale: { width: 960, height: 640, on() {}, off() {} },
        game: { canvas: { getBoundingClientRect: () => ({ width: 960, height: 640 }) }, renderer: {} },
        sys: { isActive: () => true },
        cameras: { main: camera },
        scene: { get: () => undefined },
        add: { image: addImage, container, sprite, group: () => ({ add() {} }) },
        physics: { world: { on() {}, add() {} }, add: { collider: () => ({}) } },
        textures: {
          exists: (key: string) => !key.startsWith('weather-proc:') || textures.has(key),
          get: () => ({ has: () => true }),
          remove: (key: string) => { textures.delete(key); },
          createCanvas: (key: string, width: number, height: number) => {
            textures.set(key, { width, height });
            return {
              key,
              context: {
                createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
                putImageData() {},
              },
              refresh() {},
            };
          },
        },
        anims: { exists: () => false, remove() {}, create() {}, generateFrameNumbers: () => [] },
        input: { enabled: true },
        load: { image() {}, start() {}, on() {}, once() {}, off() {} },
      },
    };
  }

  const saved = {
    register: MovementWorld.prototype.register,
    setEnabled: MovementWorld.prototype.setEnabled,
    setGhost: MovementWorld.prototype.setGhost,
    remove: MovementWorld.prototype.remove,
    destroy: MovementWorld.prototype.destroy,
  };
  let failRegister = false;
  MovementWorld.prototype.register = function () {
    if (failRegister) throw new Error('模拟舞台搭建失败');
    return {} as never;
  };
  MovementWorld.prototype.setEnabled = function () {};
  MovementWorld.prototype.setGhost = function () {};
  MovementWorld.prototype.remove = function () {};
  MovementWorld.prototype.destroy = function () {};
  t.after(() => {
    MovementWorld.prototype.register = saved.register;
    MovementWorld.prototype.setEnabled = saved.setEnabled;
    MovementWorld.prototype.setGhost = saved.setGhost;
    MovementWorld.prototype.remove = saved.remove;
    MovementWorld.prototype.destroy = saved.destroy;
  });

  const subscribeSpy = t.mock.method(displaySettings, 'subscribeWeather');
  const mapsByFile: Record<string, WorldMap> = { 'camp.json': weatherMap, 'plain.json': plainMap };
  const app = {
    world: {
      maps: [{ id: 'camp', file: 'camp.json' }, { id: 'plain', file: 'plain.json' }],
      props: [], actors: {}, storyEffects: {},
    },
    content: { map: async (file: string) => mapsByFile[file]! },
    wardrobe: { textures: [] },
    battleCatalog: { enemies: [] },
    session: {
      evaluateCondition: () => true,
      storyWorld: {
        visit: 0, currentLocation: { map: 'camp' },
        visible: () => true, actorAppearance: (id: string) => id, projectEntities: (_map: string, base: unknown[]) => base,
      },
    },
    campaign: { start: { actor: 'player' }, placements: [] },
  } as unknown as StoryContext;

  const scene = new StoryStageScene(app);
  const fake = createFakeStageHost();
  Object.assign(scene, fake.host);
  scene.create();

  // 1) 无天气地图不挂全局天气订阅
  const plainStage = stageSnapshot({ type: 'stage', map: 'plain', x: 64, y: 64, facing: 'south', playerVisible: true, cast: [] });
  await scene.showStage(plainStage, new AbortController().signal, playerAppearance);
  assert.equal(subscribeSpy.mock.callCount(), 0, '无天气地图不订阅 displaySettings.weather');
  assert.equal(fake.images.filter(image => image.depth === MAP_WEATHER_DEPTH).length, 0);

  // 2) 有天气地图渲染并按地图边界裁切，实时响应开关变化
  const weatherStage = stageSnapshot({ type: 'stage', map: 'camp', x: 64, y: 64, facing: 'south', playerVisible: true, cast: [] });
  await scene.showStage(weatherStage, new AbortController().signal, playerAppearance);
  assert.equal(subscribeSpy.mock.callCount(), 1);
  const fogImages = fake.images.filter(image => image.depth === MAP_WEATHER_DEPTH && !image.destroyed);
  assert.equal(fogImages.length, 1);
  assert.deepEqual(fogImages[0]!.crop, { x: 0, y: 0, width: 166, height: 159 });
  displaySettings.setWeather(false);
  assert.equal(fogImages[0]!.visible, false);
  displaySettings.setWeather(true);
  assert.equal(fogImages[0]!.visible, true);

  // 3) 换幕中途失败必须回滚 nextWeather，且不破坏现有已展示舞台
  failRegister = true;
  await assert.rejects(
    () => scene.showStage(weatherStage, new AbortController().signal, playerAppearance),
    /模拟舞台搭建失败/,
  );
  failRegister = false;
  const leakedWeather = fake.images.filter(image => image.depth === MAP_WEATHER_DEPTH && !image.destroyed);
  assert.equal(leakedWeather.length, 1, '失败的新天气层已销毁，旧舞台天气层保持完整');
  assert.equal(leakedWeather[0], fogImages[0]);

  // 4) SHUTDOWN 销毁天气层并退订全局监听
  fake.events.emit('shutdown');
  assert.equal(fogImages[0]!.destroyed, true);
  displaySettings.setWeather(false);
  displaySettings.setWeather(true);
  assert.equal(fogImages[0]!.destroyed, true);
});

test('WorldScene advances weather only while canCombatControl is true and cleans up weather and subscription on init and shutdown', t => {
  const prevWeather = displaySettings.weather;
  displaySettings.setWeather(true);
  t.after(() => displaySettings.setWeather(prevWeather));

  const fake = createFakeScene();
  const events = new EventEmitter();
  let locked = false;
  const app = {
    locked: false,
    suspended: false,
    ui: { ready: true, controlLayoutEditing: false, keyBindingEditing: false, closeDefeat() {} },
    director: { busy: false },
    domUi: { setLayerVisible() {} },
  };
  Object.defineProperty(app, 'locked', { get: () => locked, set: (v: boolean) => { locked = v; } });

  const scene = new WorldScene(app as unknown as StoryContext);
  Object.assign(scene, {
    events,
    game: fake.scene.game,
    textures: fake.scene.textures,
    add: fake.scene.add,
    cameras: { main: { setBackgroundColor() {} } },
    scale: { width: 640, height: 360, on() {}, off() {} },
    input: { on() {}, off() {}, keyboard: null },
    sys: { isActive: () => true, isPaused: () => false },
    scene: { isActive: () => false, isPaused: () => false, get: () => undefined, restart() {}, stop() {} },
    loadingWorld: false,
    destroyed: false,
    stageOccluded: false,
    player: { container: { x: 100, y: 100 } },
    movement: { stop() {}, position: () => ({ x: 100, y: 100 }) },
    options: {},
    syncHud() {},
    refreshCombatHudIfTickChanged() {},
    layoutHud() {},
  });

  const handle = createMapWeather(scene as unknown as Phaser.Scene, {
    width: 400,
    height: 480,
    weather: [{ kind: 'fog', x: 160, y: 240 }],
  }, { enabled: displaySettings.weather });
  let unsubscribed = 0;
  const rawUnsub = displaySettings.subscribeWeather(enabled => handle.setEnabled(enabled));
  const trackedUnsub = () => { unsubscribed++; rawUnsub(); };

  Object.assign(scene as unknown as Record<string, unknown>, {
    mapWeather: handle,
    unsubscribeWeather: trackedUnsub,
  });

  // 正常游玩状态：update 推进天气 120ms → 向东 +1px
  scene.update(0, 120);
  assert.ok(Math.abs(fake.images[0]!.x - 161) < 1e-6);

  // 锁定/菜单/剧情状态（canCombatControl=false）：天气停在原地不漂移
  locked = true;
  scene.update(120, 120);
  assert.ok(Math.abs(fake.images[0]!.x - 161) < 1e-6);
  locked = false;

  // 环境开关实时生效
  displaySettings.setWeather(false);
  assert.equal(fake.images[0]!.visible, false);
  displaySettings.setWeather(true);
  assert.equal(fake.images[0]!.visible, true);

  // init() 清理前一张图的天气与订阅
  scene.init({ map: 'next', x: 16, y: 16, facing: 'south' });
  assert.equal(unsubscribed, 1);
  assert.equal(fake.images[0]!.destroyed, true);

  // 真实 create() 注册的 shutdown 回调同样清理天气与订阅
  const secondHandle = createMapWeather(scene as unknown as Phaser.Scene, {
    width: 400,
    height: 480,
    weather: [{ kind: 'fog', x: 160, y: 240 }],
  });
  let secondUnsubscribed = 0;
  const secondRawUnsub = displaySettings.subscribeWeather(enabled => secondHandle.setEnabled(enabled));
  Object.assign(scene as unknown as Record<string, unknown>, {
    open: () => new Promise<void>(() => {}),
  });
  scene.create();
  Object.assign(scene as unknown as Record<string, unknown>, {
    mapWeather: secondHandle,
    unsubscribeWeather: () => { secondUnsubscribed++; secondRawUnsub(); },
  });
  events.emit('shutdown');
  assert.equal(secondUnsubscribed, 1);
  assert.equal(fake.images[1]!.destroyed, true);
});

test('all 416 maps carry exact native weather placements (129 maps, 465 instances)', () => {
  const world = JSON.parse(fs.readFileSync(new URL('../public/content/world.json', import.meta.url), 'utf8')) as {
    maps: { id: string; file: string }[];
  };
  const kindSet = new Set<WeatherKind>(WEATHER_KINDS);
  const counts = new Map<WeatherKind, number>();
  let mapsWithWeather = 0;
  let total = 0;
  for (const ref of world.maps) {
    const doc = JSON.parse(fs.readFileSync(new URL(`../public/${ref.file}`, import.meta.url), 'utf8')) as WorldMap;
    if (!doc.weather) continue;
    assert.ok(doc.weather.length > 0 && doc.weather.length <= WEATHER_MAX_COUNT, `${doc.id} weather 数量有效`);
    mapsWithWeather++;
    for (const item of doc.weather) {
      assert.ok(kindSet.has(item.kind), `${doc.id} 未知天气类型 ${item.kind}`);
      assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y));
      assert.ok(item.x >= 0 && item.x < doc.width && item.y >= 0 && item.y < doc.height, `${doc.id} 天气坐标在地图内`);
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
      total++;
    }
  }
  assert.equal(mapsWithWeather, 129);
  assert.equal(total, 465);
  assert.deepEqual(Object.fromEntries([...counts.entries()].sort()), {
    'cloud-shadow': 9,
    fog: 160,
    'lantern-glow': 2,
    shade: 137,
    sunbeam: 43,
    sunspot: 114,
  });

  // 核对代表性地图：黑暗骑士团营地、浓雾村庄
  const shadowCamp = JSON.parse(fs.readFileSync(new URL('../public/content/maps/shadow-camp.json', import.meta.url), 'utf8')) as WorldMap;
  assert.equal(shadowCamp.weather?.length, 3);
  assert.equal(shadowCamp.weather?.filter(item => item.kind === 'fog').length, 2);
  assert.equal(shadowCamp.weather?.filter(item => item.kind === 'lantern-glow').length, 1);

  const mistVillage = JSON.parse(fs.readFileSync(new URL('../public/content/maps/mist-village-1b503cf0.json', import.meta.url), 'utf8')) as WorldMap;
  assert.equal(mistVillage.weather?.length, 7);
  assert.ok(mistVillage.weather?.every(item => item.kind === 'fog'));
});
