import Phaser from 'phaser';
import type { WorldMap } from '../domain/content.ts';
import {
  advanceWeatherInstances,
  createWeatherInstances,
  WEATHER_SPECS,
  writeWeatherCropRect,
  type WeatherBlendStrategy,
  type WeatherCropRect,
  type WeatherInstance,
} from '../domain/weather.ts';
import { MAP_WEATHER_DEPTH } from './depths.ts';
import { ensureWeatherTexture, resolveColorDodgeBlendMode } from './weather-textures.ts';

export interface MapWeatherHandle {
  /** 仅在正常游玩状态调用；推进漂移中的雾与云影横坐标并同步裁切与位置。 */
  update(deltaMs: number): void;
  /** 切换环境天气开关，立即显示或隐藏全部天气层对象（初始关闭时延迟到首次开启再建纹理与精灵）。 */
  setEnabled(enabled: boolean): void;
  /** 幂等销毁本层创建的 Phaser 图像，不删除跨图复用的程序化纹理。 */
  destroy(): void;
}

const EMPTY_HANDLE: MapWeatherHandle = {
  update() {},
  setEnabled() {},
  destroy() {},
};

interface BoundWeatherSprite {
  readonly instance: WeatherInstance;
  readonly images: readonly Phaser.GameObjects.Image[];
  inBounds: boolean;
  cropped: boolean;
}

function blendModeForStrategy(scene: Phaser.Scene, strategy: WeatherBlendStrategy): Phaser.BlendModes | number {
  switch (strategy) {
    case 'screen': return Phaser.BlendModes.SCREEN;
    case 'multiply': return Phaser.BlendModes.MULTIPLY;
    case 'add': return Phaser.BlendModes.ADD;
    case 'color-dodge':
    case 'color-dodge-2x':
      return resolveColorDodgeBlendMode(scene);
  }
}

/**
 * 为一张地图构建环境雾与光影渲染层。
 *
 * - 所有天气精灵画在树冠（10000）之上、头顶任务图标（10001）之下；
 * - 使用 Phaser 4 原生 `setCrop` 裁切到 `[0, map.width] × [0, map.height]`，
 *   防止宽屏/手机横屏下 `SCREEN` 白雾与 `ADD` 阳光溢出到地图外的黑色留边；
 * - 地图没有天气摆放时返回零开销空句柄；初始 `enabled === false` 时延迟到首次开启才合成纹理与创建精灵。
 */
export function createMapWeather(
  scene: Phaser.Scene,
  map: Pick<WorldMap, 'width' | 'height' | 'weather'>,
  options: { enabled?: boolean } = {},
): MapWeatherHandle {
  const placements = map.weather;
  if (!placements?.length) return EMPTY_HANDLE;

  const instances = createWeatherInstances(placements, map.width);
  if (!instances.length) return EMPTY_HANDLE;

  let enabled = options.enabled ?? true;
  let materialized = false;
  let destroyed = false;
  const allBindings: BoundWeatherSprite[] = [];
  const driftingBindings: BoundWeatherSprite[] = [];
  const cropScratch: WeatherCropRect = { x: 0, y: 0, width: 0, height: 0, full: false, empty: false };

  const destroyImages = (): void => {
    for (let index = 0; index < allBindings.length; index++) {
      const images = allBindings[index]!.images;
      for (let i = 0; i < images.length; i++) {
        const image = images[i]!;
        if (image.scene) image.destroy();
      }
    }
    allBindings.length = 0;
    driftingBindings.length = 0;
    materialized = false;
  };

  const syncBindingGeometry = (binding: BoundWeatherSprite): void => {
    const { instance, images } = binding;
    writeWeatherCropRect(cropScratch, instance.kind, instance.x, instance.y, map.width, map.height);
    binding.inBounds = !cropScratch.empty;
    const visible = enabled && binding.inBounds;
    for (let i = 0; i < images.length; i++) {
      const image = images[i]!;
      if (!image.scene) continue;
      if (image.x !== instance.x) image.x = instance.x;
      if (image.visible !== visible) image.setVisible(visible);
      if (cropScratch.empty) continue;
      if (typeof image.setCrop !== 'function') continue;
      if (cropScratch.full) {
        if (binding.cropped) image.setCrop();
      } else {
        image.setCrop(cropScratch.x, cropScratch.y, cropScratch.width, cropScratch.height);
      }
    }
    binding.cropped = !cropScratch.empty && !cropScratch.full;
  };

  const materialize = (): void => {
    if (materialized || destroyed) return;
    try {
      for (let index = 0; index < instances.length; index++) {
        const instance = instances[index]!;
        const spec = WEATHER_SPECS[instance.kind];
        const textureKey = ensureWeatherTexture(scene, instance.kind);
        const blendMode = blendModeForStrategy(scene, spec.blend);
        const passes = spec.blend === 'color-dodge-2x' ? 2 : 1;
        const images: Phaser.GameObjects.Image[] = [];
        for (let pass = 0; pass < passes; pass++) {
          const image = scene.add.image(instance.x, instance.y, textureKey)
            .setOrigin(spec.originX, spec.originY)
            .setDepth(MAP_WEATHER_DEPTH)
            .setBlendMode(blendMode)
            .setVisible(enabled);
          images.push(image);
        }
        const binding: BoundWeatherSprite = { instance, images, inBounds: true, cropped: false };
        allBindings.push(binding);
        if (instance.direction !== 0) driftingBindings.push(binding);
        syncBindingGeometry(binding);
      }
      materialized = true;
    } catch (error) {
      destroyImages();
      throw error;
    }
  };

  if (enabled) materialize();

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    destroyImages();
  };

  return {
    update(deltaMs: number): void {
      if (destroyed || !enabled || !materialized || !driftingBindings.length) return;
      if (!advanceWeatherInstances(instances, deltaMs, map.width)) return;
      for (let index = 0; index < driftingBindings.length; index++) {
        syncBindingGeometry(driftingBindings[index]!);
      }
    },
    setEnabled(nextEnabled: boolean): void {
      if (destroyed || enabled === nextEnabled) return;
      if (nextEnabled && !materialized) {
        enabled = true;
        try {
          materialize();
        } catch (error) {
          enabled = false;
          throw error;
        }
        return;
      }
      enabled = nextEnabled;
      for (let index = 0; index < allBindings.length; index++) {
        const binding = allBindings[index]!;
        const visible = enabled && binding.inBounds;
        const images = binding.images;
        for (let i = 0; i < images.length; i++) {
          const image = images[i]!;
          if (image.scene && image.visible !== visible) image.setVisible(visible);
        }
      }
    },
    destroy,
  };
}
