import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import type Phaser from 'phaser';
import type { MapWeatherPlacement, WeatherKind, WorldMap } from '../src/domain/content.ts';
import {
  advanceWeatherInstances,
  createWeatherInstances,
  WEATHER_DRIFT_SPEED,
  WEATHER_KINDS,
  WEATHER_MAX_COUNT,
  WEATHER_SPECS,
  WEATHER_WRAP_MARGIN,
  weatherDriftDirection,
} from '../src/domain/weather.ts';
import { MAP_WEATHER_DEPTH } from '../src/rendering/depths.ts';

const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'phaser'
      ? { shortCircuit: true, url: 'data:text/javascript,export default {BlendModes:{NORMAL:0,ADD:1,MULTIPLY:2,SCREEN:3}};' }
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

test('weather instances cap at 32, drift at 1px/120ms, and wrap at [-50, width + 50]', () => {
  const many: MapWeatherPlacement[] = Array.from({ length: 40 }, (_, index) => ({
    kind: 'fog',
    x: index * 10,
    y: 100,
  }));
  assert.equal(createWeatherInstances(many, 640).length, WEATHER_MAX_COUNT);

  const instances = createWeatherInstances([
    { kind: 'fog', x: 100, y: 80 },       // 向东（+1）
    { kind: 'cloud-shadow', x: 350, y: 120 }, // 向西（-1）
    { kind: 'sunbeam', x: 128, y: 200 },  // 静止（0）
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

  // 零或负时间增量不推进。
  const snapshot = instances.map(item => item.x);
  assert.equal(advanceWeatherInstances(instances, 0, 400), false);
  assert.deepEqual(instances.map(item => item.x), snapshot);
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

interface FakeWeatherImage {
  key: string;
  x: number;
  y: number;
  originX: number;
  originY: number;
  depth: number;
  blend: number | null;
  visible: boolean;
  scene?: object;
  destroyed: boolean;
  setOrigin(x?: number, y?: number): FakeWeatherImage;
  setDepth(value: number): FakeWeatherImage;
  setBlendMode(value: number): FakeWeatherImage;
  setVisible(value: boolean): FakeWeatherImage;
  destroy(): void;
}

function createFakeScene(options: { failOnAdd?: number; buggyAddBlendMode?: boolean } = {}) {
  const images: FakeWeatherImage[] = [];
  const textures = new Map<string, { width: number; height: number; refreshed: boolean }>();
  const removedTextures: string[] = [];
  let createdCanvasCount = 0;
  let addCount = 0;

  const blendModes: { func?: number[]; equation?: number }[] = Array.from({ length: 28 }, () => ({}));
  const renderer = {
    gl: { DST_COLOR: 0x0306, ONE: 0x0001, FUNC_ADD: 0x8006 },
    blendModes,
    addBlendMode(func: number[], equation: number): number {
      const index = blendModes.push({ func, equation }) - 1;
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
        if (options.failOnAdd === addCount) throw new Error('模拟精灵创建失败');
        const image: FakeWeatherImage = {
          key, x, y, originX: 0, originY: 0, depth: 0, blend: null, visible: true, scene: {}, destroyed: false,
          setOrigin(ox = 0, oy = 0) { image.originX = ox; image.originY = oy; return image; },
          setDepth(value) { image.depth = value; return image; },
          setBlendMode(value) { image.blend = value; return image; },
          setVisible(value) { image.visible = value; return image; },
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
  };
}

test('resolveColorDodgeBlendMode works around Phaser 4.2.1 addBlendMode off-by-one bug and caches per renderer', () => {
  const run = createFakeScene({ buggyAddBlendMode: true });
  const first = resolveColorDodgeBlendMode(run.scene);
  const second = resolveColorDodgeBlendMode(run.scene);
  assert.equal(first, 28, '必须拿到新压入的槽位 28，而非 Phaser 4.2.1 错误返回的 27');
  assert.equal(second, 28, '同一渲染器二次调用必须命中缓存，不重复追加混合模式');
  assert.equal(run.blendModes.length, 29);
  assert.deepEqual(run.blendModes[28]!.func, [0x0306, 0x0001]);
});

test('createMapWeather renders above canopy, uses two passes for lantern-glow, toggles live, and cleans up safely', () => {
  const run = createFakeScene({ buggyAddBlendMode: true });
  const empty = createMapWeather(run.scene, { width: 400, weather: undefined });
  empty.update(1000);
  empty.setEnabled(false);
  empty.destroy();
  assert.equal(run.images.length, 0);
  assert.equal(run.createdCanvasCount(), 0, '无天气地图不创建任何程序化纹理');

  const map: Pick<WorldMap, 'width' | 'weather'> = {
    width: 400,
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

  // 推进 120ms：西侧 fog（160）向东 +1，东侧 fog（352）向西 -1，lantern-glow 不动
  handle.update(120);
  assert.equal(run.images[0]!.x, 176);
  assert.ok(Math.abs(run.images[2]!.x - 161) < 1e-6);
  assert.ok(Math.abs(run.images[3]!.x - 351) < 1e-6);

  // 关闭天气：立即隐藏且不再推进坐标
  handle.setEnabled(false);
  assert.ok(run.images.every(image => !image.visible));
  handle.update(600);
  assert.ok(Math.abs(run.images[2]!.x - 161) < 1e-6);

  // 重新开启：恢复显示并继续推进
  handle.setEnabled(true);
  assert.ok(run.images.every(image => image.visible));
  handle.update(120);
  assert.ok(Math.abs(run.images[2]!.x - 162) < 1e-6);

  // 幂等销毁：销毁精灵但不删除共享的程序化纹理
  handle.destroy();
  handle.destroy();
  assert.ok(run.images.every(image => image.destroyed));
  assert.deepEqual(run.removedTextures, []);
  // 二次进图复用已缓存纹理
  assert.equal(ensureWeatherTexture(run.scene, 'fog'), weatherTextureKey('fog'));
  assert.equal(run.createdCanvasCount(), 2);
});

test('createMapWeather rolls back created images on construction error', () => {
  const run = createFakeScene({ failOnAdd: 2 });
  assert.throws(() => createMapWeather(run.scene, {
    width: 400,
    weather: [{ kind: 'fog', x: 100, y: 100 }, { kind: 'sunbeam', x: 200, y: 150 }],
  }), /模拟精灵创建失败/);
  assert.equal(run.images.length, 1);
  assert.equal(run.images[0]!.destroyed, true);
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
