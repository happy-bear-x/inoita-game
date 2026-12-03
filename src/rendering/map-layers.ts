import type Phaser from 'phaser';
import type { MapFeature, WorldMap } from '../domain/content.ts';
import { blendModeOf } from './blend-modes.ts';
import { propFrameSource, propRef } from './prop-atlas.ts';
export { mapSurfaceAssets } from './map-assets.ts';

let serial = 0;

const MAP_GROUND_DEPTH = -10000;
const MAP_CANOPY_DEPTH = 10000;
const COLOR_CHANNEL_MAX = 255;
const RGBA_STRIDE = 4;
const RGB_CHANNEL_COUNT = 3;

export interface MapLayerHandles {
  /** 幂等：销毁本层创建的图像和合成纹理，不碰地图资源租约里的 ground/canopy/prop。 */
  destroy(): void;
}

/** 颜色减淡的单通道结果；背景为零保留零，前景满值饱和。 */
export function dodgePixel(background: number, foreground: number): number {
  return background === 0 ? 0 : foreground === COLOR_CHANNEL_MAX ? COLOR_CHANNEL_MAX
    : Math.min(COLOR_CHANNEL_MAX, Math.floor(background * COLOR_CHANNEL_MAX / (COLOR_CHANNEL_MAX - foreground)));
}

function composeColorDodge(
  scene: Phaser.Scene, groundKey: string, feature: MapFeature, textureKey: string
): string {
  const prop = propFrameSource(scene, feature.texture);
  const width = feature.width, height = prop.height;
  const left = feature.x - (feature.flip ? width - feature.offsetX : feature.offsetX);
  const top = feature.y - feature.offsetY;
  const texture = scene.textures.createCanvas(textureKey, width, height);
  if (!texture) throw new Error('无法创建颜色减淡贴图：' + textureKey);
  try {
    const ground = scene.textures.get(groundKey).getSourceImage() as HTMLImageElement;
    const context = texture.context;
    context.drawImage(ground, left, top, width, height, 0, 0, width, height);
    const backdrop = context.getImageData(0, 0, width, height);
    const scratch = document.createElement('canvas');
    scratch.width = width; scratch.height = height;
    const scratchContext = scratch.getContext('2d');
    if (!scratchContext) throw new Error('无法创建颜色减淡画布');
    if (feature.flip) { scratchContext.translate(width, 0); scratchContext.scale(-1, 1); }
    scratchContext.drawImage(prop.image, prop.x, prop.y, prop.width, prop.height, 0, 0, prop.width, prop.height);
    const source = scratchContext.getImageData(0, 0, width, height).data;
    const pixels = backdrop.data;
    for (let index = 0; index < pixels.length; index += RGBA_STRIDE) {
      if (!source[index + RGB_CHANNEL_COUNT]) continue;
      for (let channel = 0; channel < RGB_CHANNEL_COUNT; channel++)
        pixels[index + channel] = dodgePixel(pixels[index + channel], source[index + channel]);
    }
    context.putImageData(backdrop, 0, 0);
    texture.refresh();
    return texture.key;
  } catch (error) {
    if (scene.textures.exists(textureKey)) scene.textures.remove(textureKey);
    throw error;
  }
}

/** 只画 ground → features → canopy；实体、角色、相机由调用方负责。 */
export function drawMapLayers(
  scene: Phaser.Scene, map: WorldMap, options: { keyPrefix: string }
): MapLayerHandles {
  const images: Phaser.GameObjects.Image[] = [], composites: string[] = [];
  const destroy = () => {
    for (const image of images) if (image.scene) image.destroy();
    images.length = 0;
    for (const key of composites) if (scene.textures.exists(key)) scene.textures.remove(key);
    composites.length = 0;
  };
  try {
    images.push(scene.add.image(0, 0, map.id + '-ground').setOrigin(0).setDepth(MAP_GROUND_DEPTH));
    for (const feature of map.features) {
      const dodged = feature.blend === 'color-dodge';
      const prop = propRef(feature.texture);
      let key = prop.texture, frame = prop.frame;
      if (dodged) {
        key = composeColorDodge(scene, map.id + '-ground', feature, `${options.keyPrefix}-${++serial}`);
        frame = undefined;
        composites.push(key);
      }
      const left = feature.x - (feature.flip ? feature.width - feature.offsetX : feature.offsetX);
      const top = feature.y - feature.offsetY;
      const image = scene.add.image(left, top, key, frame).setOrigin(0).setDepth(feature.y);
      if (!dodged) image.setFlipX(feature.flip).setBlendMode(blendModeOf(feature.blend));
      images.push(image);
    }
    images.push(scene.add.image(0, 0, map.id + '-canopy').setOrigin(0).setDepth(MAP_CANOPY_DEPTH));
    return { destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}
