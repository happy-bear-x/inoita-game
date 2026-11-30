import Phaser from 'phaser';
import type { WorldMap } from '../domain/content.ts';
import {
  advanceWeatherInstances,
  createWeatherInstances,
  WEATHER_SPECS,
  type WeatherBlendStrategy,
  type WeatherInstance,
} from '../domain/weather.ts';
import { MAP_WEATHER_DEPTH } from './depths.ts';
import { ensureWeatherTexture, resolveColorDodgeBlendMode } from './weather-textures.ts';

export interface MapWeatherHandle {
  /** 仅在正常游玩状态调用；推进漂移中的雾与云影横坐标并同步精灵位置。 */
  update(deltaMs: number): void;
  /** 切换环境天气开关，立即显示或隐藏全部天气层对象。 */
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
 * 所有天气精灵画在树冠（10000）之上、头顶任务图标（10001）之下；
 * 地图没有天气摆放时返回零开销空句柄，不触碰纹理管理器。
 */
export function createMapWeather(
  scene: Phaser.Scene,
  map: Pick<WorldMap, 'width' | 'weather'>,
  options: { enabled?: boolean } = {},
): MapWeatherHandle {
  const placements = map.weather;
  if (!placements?.length) return EMPTY_HANDLE;

  const instances = createWeatherInstances(placements, map.width);
  if (!instances.length) return EMPTY_HANDLE;

  let enabled = options.enabled ?? true;
  let destroyed = false;
  const allImages: Phaser.GameObjects.Image[] = [];
  const driftingBindings: BoundWeatherSprite[] = [];

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    for (let index = 0; index < allImages.length; index++) {
      const image = allImages[index]!;
      if (image.scene) image.destroy();
    }
    allImages.length = 0;
    driftingBindings.length = 0;
  };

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
        allImages.push(image);
        images.push(image);
      }
      if (instance.direction !== 0) {
        driftingBindings.push({ instance, images });
      }
    }
  } catch (error) {
    destroy();
    throw error;
  }

  return {
    update(deltaMs: number): void {
      if (destroyed || !enabled || !driftingBindings.length) return;
      if (!advanceWeatherInstances(instances, deltaMs, map.width)) return;
      for (let index = 0; index < driftingBindings.length; index++) {
        const binding = driftingBindings[index]!;
        const nextX = binding.instance.x;
        const images = binding.images;
        for (let i = 0; i < images.length; i++) {
          const image = images[i]!;
          if (image.scene && image.x !== nextX) image.x = nextX;
        }
      }
    },
    setEnabled(nextEnabled: boolean): void {
      if (destroyed || enabled === nextEnabled) return;
      enabled = nextEnabled;
      for (let index = 0; index < allImages.length; index++) {
        const image = allImages[index]!;
        if (image.scene) image.setVisible(enabled);
      }
    },
    destroy,
  };
}
