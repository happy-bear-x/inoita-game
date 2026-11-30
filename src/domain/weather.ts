import type { MapWeatherPlacement, WeatherKind } from './content.ts';

/** 全部六种地图环境雾与光影的语义名称。 */
export const WEATHER_KINDS = ['fog', 'sunspot', 'sunbeam', 'shade', 'lantern-glow', 'cloud-shadow'] as const satisfies readonly WeatherKind[];

/** 单张地图天气实例上限，与原版 `WEATHERSYSTEM_Create` 池大小一致（0x180 / 0xc = 32）。 */
export const WEATHER_MAX_COUNT = 32;

/** 原版每 2 个逻辑帧（2 × 60 ms）水平移动 1 地图像素。 */
export const WEATHER_DRIFT_SPEED = 1000 / 120;

/**
 * 原版水平漂移绕回时在地图左右外扩的像素边距（[-50, mapWidth + 50]）。
 * 保持与原版 `WEATHERSYSTEM_Process @0x1b1cf4 / 0x1b1d0c` 完全一致（白雾宽 197px，
 * 绕回瞬间边缘会有轻度截断，属刻意保留的原版节拍与范围）。
 */
export const WEATHER_WRAP_MARGIN = 50;

export type WeatherBlendStrategy = 'screen' | 'multiply' | 'add' | 'color-dodge' | 'color-dodge-2x';

export interface WeatherVisualSpec {
  readonly width: number;
  readonly height: number;
  /** 锚点相对纹理宽高的归一化位置，对应原版 `i_efx` 合成帧的偏移中心。 */
  readonly originX: number;
  readonly originY: number;
  readonly drifts: boolean;
  readonly blend: WeatherBlendStrategy;
}

/** 六种天气效果的尺寸、锚点、漂移特性与混合策略，尺寸和锚点对照原版 `i_efx` 合成结果。 */
export const WEATHER_SPECS: Readonly<Record<WeatherKind, WeatherVisualSpec>> = {
  fog: { width: 197, height: 159, originX: 118 / 197, originY: 79 / 159, drifts: true, blend: 'screen' },
  sunspot: { width: 121, height: 85, originX: 60 / 121, originY: 42 / 85, drifts: false, blend: 'color-dodge' },
  sunbeam: { width: 97, height: 140, originX: 49 / 97, originY: 70 / 140, drifts: false, blend: 'add' },
  shade: { width: 133, height: 117, originX: 66 / 133, originY: 58 / 117, drifts: false, blend: 'multiply' },
  'lantern-glow': { width: 73, height: 95, originX: 36 / 73, originY: 47 / 95, drifts: false, blend: 'color-dodge-2x' },
  'cloud-shadow': { width: 145, height: 114, originX: 72 / 145, originY: 57 / 114, drifts: true, blend: 'multiply' },
};

export interface WeatherInstance {
  readonly kind: WeatherKind;
  x: number;
  readonly y: number;
  /** -1 向西、0 静止、1 向东。 */
  readonly direction: -1 | 0 | 1;
}

/**
 * 计算原版初始漂移方向（`WEATHERSYSTEM_Add @0x1b1a90`）：
 * 仅白雾（`fog`）与暗雾云影（`cloud-shadow`）漂移；初始横坐标在地图中线以西向东漂，中线及以东向西漂。
 */
export function weatherDriftDirection(kind: WeatherKind, x: number, mapWidth: number): -1 | 0 | 1 {
  if (!WEATHER_SPECS[kind].drifts) return 0;
  return x < Math.trunc(mapWidth / 2) ? 1 : -1;
}

/** 按原版上限截断摆放列表并生成运行时天气实例。 */
export function createWeatherInstances(
  placements: readonly MapWeatherPlacement[],
  mapWidth: number,
): WeatherInstance[] {
  const limit = Math.min(placements.length, WEATHER_MAX_COUNT);
  const instances: WeatherInstance[] = [];
  for (let index = 0; index < limit; index++) {
    const placement = placements[index]!;
    instances.push({
      kind: placement.kind,
      x: placement.x,
      y: placement.y,
      direction: weatherDriftDirection(placement.kind, placement.x, mapWidth),
    });
  }
  return instances;
}

/**
 * 原地推进漂移中的天气横坐标（零临时对象分配）。
 * 越过 `[-WEATHER_WRAP_MARGIN, mapWidth + WEATHER_WRAP_MARGIN]` 时与原版一致直接绕回到另一端。
 */
export function advanceWeatherInstances(
  instances: readonly WeatherInstance[],
  deltaMs: number,
  mapWidth: number,
): boolean {
  if (
    !Number.isFinite(deltaMs)
    || deltaMs <= 0
    || !Number.isFinite(mapWidth)
    || mapWidth <= 0
    || !instances.length
  ) {
    return false;
  }
  const step = (deltaMs / 1000) * WEATHER_DRIFT_SPEED;
  const minX = -WEATHER_WRAP_MARGIN;
  const maxX = mapWidth + WEATHER_WRAP_MARGIN;
  const span = maxX - minX;
  let moved = false;
  for (let index = 0; index < instances.length; index++) {
    const instance = instances[index]!;
    if (instance.direction === 0) continue;
    let nextX = instance.x + instance.direction * step;
    if (instance.direction > 0) {
      if (nextX >= maxX) nextX = minX + ((nextX - maxX) % span);
    } else if (nextX <= minX) {
      nextX = maxX - ((minX - nextX) % span);
    }
    instance.x = nextX;
    moved = true;
  }
  return moved;
}

export interface WeatherCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 整张纹理完全位于地图范围内，无需裁切。 */
  full: boolean;
  /** 整张纹理完全位于地图范围之外，应当隐藏。 */
  empty: boolean;
}

/**
 * 计算天气精灵相对纹理左上角的地图边界裁切矩形（原地写入 `out`，热路径零分配）。
 *
 * 宽屏或手机横屏下小地图两侧有黑色留边，`SCREEN` 与 `ADD` 在黑底上仍会亮起；
 * 将天气精灵裁切到 `[0, mapWidth] × [0, mapHeight]` 可彻底杜绝白雾与光束溢出到黑边。
 */
export function writeWeatherCropRect(
  out: WeatherCropRect,
  kind: WeatherKind,
  x: number,
  y: number,
  mapWidth: number,
  mapHeight: number,
): WeatherCropRect {
  if (
    !Number.isFinite(x)
    || !Number.isFinite(y)
    || !Number.isFinite(mapWidth)
    || !Number.isFinite(mapHeight)
    || mapWidth <= 0
    || mapHeight <= 0
  ) {
    out.x = 0; out.y = 0; out.width = 0; out.height = 0;
    out.full = false; out.empty = true;
    return out;
  }
  const spec = WEATHER_SPECS[kind];
  const left = x - spec.originX * spec.width;
  const top = y - spec.originY * spec.height;
  const cropX = Math.max(0, -left);
  const cropY = Math.max(0, -top);
  const cropRight = Math.min(spec.width, mapWidth - left);
  const cropBottom = Math.min(spec.height, mapHeight - top);
  const cropWidth = cropRight - cropX;
  const cropHeight = cropBottom - cropY;
  if (cropWidth <= 0 || cropHeight <= 0) {
    out.x = 0; out.y = 0; out.width = 0; out.height = 0;
    out.full = false; out.empty = true;
    return out;
  }
  out.x = cropX;
  out.y = cropY;
  out.width = cropWidth;
  out.height = cropHeight;
  out.full = cropX === 0 && cropY === 0 && cropWidth === spec.width && cropHeight === spec.height;
  out.empty = false;
  return out;
}

/** 返回新建裁切矩形对象的便捷入口（供非热路径与单测调用）。 */
export function weatherCropRect(
  kind: WeatherKind,
  x: number,
  y: number,
  mapWidth: number,
  mapHeight: number,
): WeatherCropRect {
  return writeWeatherCropRect({ x: 0, y: 0, width: 0, height: 0, full: false, empty: false }, kind, x, y, mapWidth, mapHeight);
}
