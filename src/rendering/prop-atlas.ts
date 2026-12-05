import type Phaser from 'phaser';
import { PROP_ATLAS_BY_KEY, PROP_ATLAS_PAGES } from '../generated/prop-atlas.ts';
import type { PendingAsset } from './scene-assets.ts';

interface PropDefinition { key: string; file: string }

interface PropRef { texture: string; frame?: string }
interface PropFrameSource {
  image: CanvasImageSource;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 地图 feature 的 prop key 只在绘制/取像素时解析成图集页 + frame。 */
export function propRef(key: string): PropRef {
  const entry = PROP_ATLAS_BY_KEY[key];
  if (!entry) throw new Error(`地图物件未进入图集：${key}`);
  return { texture: entry.key, frame: entry.frame };
}

const pageAssets = new Map<string, PendingAsset>();
function propAtlasPageAsset(key: string): PendingAsset {
  const cached = pageAssets.get(key);
  if (cached) return cached;
  const page = PROP_ATLAS_PAGES.find(value => value.key === key);
  if (!page) throw new Error(`地图物件图集页缺失：${key}`);
  const asset: PendingAsset = Object.freeze({
    kind: 'atlas', key: page.key, file: page.file, atlas: page.data, frame: page.frame
  });
  pageAssets.set(key, asset);
  return asset;
}

/** 按页合并，并带上本次实际用到的帧；未进图集的 prop 在加载阶段就失败，加载验收还会逐帧核对。 */
export function propAtlasAssets(keys: Iterable<string>, props: readonly PropDefinition[]): PendingAsset[] {
  const known = new Set(props.map(prop => prop.key));
  const pages = new Map<string, Set<string>>();
  for (const key of keys) {
    const entry = PROP_ATLAS_BY_KEY[key];
    if (!entry) throw new Error(known.has(key) ? `地图物件图集已过期：${key}` : `场景物件缺少资源：${key}`);
    const frames = pages.get(entry.key) ?? new Set<string>();
    frames.add(entry.frame);
    pages.set(entry.key, frames);
  }
  return [...pages].map(([key, frames]) => ({ ...propAtlasPageAsset(key), frames: [...frames].sort() }));
}

/** color-dodge 合成需要的原始帧区域；不能对图集页使用整张 getSourceImage。 */
export function propFrameSource(scene: Phaser.Scene, key: string): PropFrameSource {
  const ref = propRef(key);
  if (!scene.textures.exists(ref.texture)) throw new Error(`地图物件图集页未加载：${ref.texture}`);
  const texture = scene.textures.get(ref.texture);
  const frame = texture.get(ref.frame ?? '__BASE');
  if (!texture.has(ref.frame ?? '__BASE')) throw new Error(`地图物件图集缺少帧：${key} / ${ref.frame}`);
  return { image: frame.source.image as CanvasImageSource, x: frame.cutX, y: frame.cutY,
    width: frame.cutWidth, height: frame.cutHeight };
}
