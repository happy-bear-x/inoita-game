import { EFFECT_ATLAS_BY_FILE, EFFECT_ATLAS_PAGES, type EffectAtlasPage } from '../generated/effect-atlas.ts';

export interface EffectAtlasFrameRef {
  page: number;
  frame: string;
  key: string;
}

export interface EffectAtlasLayerFrames {
  frameRefs: readonly EffectAtlasFrameRef[];
  pages: readonly EffectAtlasPage[];
}

/**
 * 一个特效图层在 clip.frames 范围内实际用到的帧和页。
 * 缺文件映射、帧数不足或页缺失都直接失败，预载和渲染不再各自决定要不要回退到原图。
 */
export function effectAtlasLayerFrames(
  layer: { file: string },
  clip: { frames: number },
): EffectAtlasLayerFrames {
  const atlas = EFFECT_ATLAS_BY_FILE[layer.file];
  if (!atlas) throw new Error(`特效图集缺少文件映射：${layer.file}`);
  const refs = atlas.slice(0, clip.frames);
  if (refs.length !== clip.frames)
    throw new Error(`特效图集帧不足：${layer.file} 需要 ${clip.frames} 帧，只映射了 ${refs.length} 帧`);
  const frameRefs = refs.map(ref => {
    const page = EFFECT_ATLAS_PAGES[ref.page];
    if (!page) throw new Error(`特效图集页缺失：${ref.page}（${layer.file}）`);
    return { ...ref, key: page.key };
  });
  const pages: EffectAtlasPage[] = [];
  const seen = new Set<number>();
  for (const ref of frameRefs) {
    if (seen.has(ref.page)) continue;
    seen.add(ref.page);
    pages.push(EFFECT_ATLAS_PAGES[ref.page]!);
  }
  return { frameRefs, pages };
}
