import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { sourceAssetPath } from './asset-source.ts';
import { pagesSource } from './atlas-codegen.ts';
import { ATLAS_IMAGE_EXTENSION, encodeAtlasImage } from './atlas-image.ts';
import { contentDigest } from '../src/application/content-hash.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const CONTENT = path.join(PUBLIC, 'content');
const ATLAS_DIR = 'assets/props/atlas';
const GENERATED = path.join(ROOT, 'src', 'generated', 'prop-atlas.ts');
const PAGE_KEY_PREFIX = 'props-atlas:';
/** pngjs 的 colorType 6 = RGBA，图集必须保留透明通道。 */
const MAX_SIZE = 2048;
const PADDING = 2;
const PACKER_VERSION = 1;

interface PropDefinition { key: string; file: string }
interface PropPage {
  key: string;
  file: string;
  data: string;
  frame: string;
  width: number;
  height: number;
  /** 页的原始 RGBA 像素，写文件时编码成无损 WebP；不进入 generated TS。 */
  pixels: Buffer;
  json: string;
  frames: Record<string, unknown>;
}
interface PropAtlas {
  pages: PropPage[];
  byKey: Record<string, { key: string; frame: string }>;
  digest: string;
  layoutDigest: string;
  props: number;
  unique: number;
}

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

interface WorldJson {
  props?: PropDefinition[];
  maps?: { file: string }[];
}

interface MapFeatureJson {
  id: string;
  features?: { texture: string }[];
}

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(CONTENT, file), 'utf8')) as T;

export function propFiles(): PropDefinition[] {
  const world = read<WorldJson>('world.json');
  return (world.props ?? []).map(prop => ({ key: prop.key, file: prop.file }));
}

export function propSourceDigest(): string {
  const hash = createHash('sha256').update(`packer:${PACKER_VERSION}\0`);
  // 装箱代码本身也纳入摘要：改 PADDING/排序/拷贝逻辑但忘了 bump 版本号时仍会失效。
  hash.update(fs.readFileSync(new URL(import.meta.url)));
  hash.update('\0');
  for (const prop of [...propFiles()].sort((a, b) => compareText(a.key, b.key))) {
    hash.update(prop.key);
    hash.update('\0');
    hash.update(prop.file);
    hash.update('\0');
    hash.update(fs.readFileSync(sourceAssetPath(prop.file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function validatePropReferences(): void {
  const props = propFiles();
  const keys = new Set(props.map(prop => prop.key));
  if (keys.size !== props.length) throw new Error('world.props 存在重复 key');
  const world = read<WorldJson>('world.json');
  for (const ref of world.maps ?? []) {
    const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, ref.file), 'utf8')) as MapFeatureJson;
    for (const feature of map.features ?? [])
      if (!keys.has(feature.texture)) throw new Error(`地图 ${map.id} 的场景物件缺少资源：${feature.texture}`);
  }
}

interface Entry {
  file: string;
  hash: string;
  png: PNG;
  width: number;
  height: number;
}

interface Shelf { x: number; y: number; height: number }

/**
 * 按内容去重后做货架装箱。所有 frame 保持原尺寸，不 trim、不旋转；
 * 2 px 透明间距避免相机缩放时采样到相邻 frame。
 */
export function packPropAtlas(): PropAtlas {
  validatePropReferences();
  const props = propFiles();
  const unique = new Map<string, Entry>();
  for (const prop of props) {
    const bytes = fs.readFileSync(sourceAssetPath(prop.file));
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!unique.has(hash)) {
      const png = PNG.sync.read(bytes);
      unique.set(hash, { file: prop.file, hash, png, width: png.width, height: png.height });
    } else {
      // 同一内容只保留一个 frame；选字典序最小的路径，避免 world.props 顺序影响映射。
      const existing = unique.get(hash)!;
      if (compareText(prop.file, existing.file) < 0) existing.file = prop.file;
    }
  }
  const entries = [...unique.values()]
    .sort((a, b) => b.height - a.height || b.width - a.width || compareText(a.file, b.file));
  const pagePlans: { entries: { entry: Entry; x: number; y: number }[]; width: number; height: number }[] = [];
  let plan: { entries: { entry: Entry; x: number; y: number }[]; shelves: Shelf[]; width: number; height: number } = {
    entries: [], shelves: [], width: 0, height: 0
  };
  const finishPage = () => {
    if (!plan.entries.length) return;
    pagePlans.push({ entries: plan.entries, width: plan.width, height: plan.height });
    plan = { entries: [], shelves: [], width: 0, height: 0 };
  };
  for (const entry of entries) {
    if (entry.width + PADDING * 2 > MAX_SIZE || entry.height + PADDING * 2 > MAX_SIZE)
      throw new Error(`prop 过大，无法装入图集：${entry.file} (${entry.width}x${entry.height})`);
    let shelf = plan.shelves.find(value => value.x + entry.width + PADDING * 2 <= MAX_SIZE);
    if (!shelf) {
      if (plan.height + entry.height + PADDING * 2 > MAX_SIZE) { finishPage(); }
      shelf = { x: PADDING, y: plan.height, height: entry.height };
      plan.shelves.push(shelf);
      plan.height += entry.height + PADDING * 2;
    }
    plan.entries.push({ entry, x: shelf.x, y: shelf.y + PADDING });
    shelf.x += entry.width + PADDING * 2;
    plan.width = Math.max(plan.width, shelf.x);
  }
  finishPage();
  if (!pagePlans.length) throw new Error('没有可打包的地图 prop');
  const pages: PropPage[] = [];
  const framePage = new Map<string, { page: number; frame: { x: number; y: number; w: number; h: number } }>();
  for (const [pageIndex, page] of pagePlans.entries()) {
    const width = Math.min(MAX_SIZE, Math.max(1, page.width));
    const height = Math.min(MAX_SIZE, Math.max(1, page.height));
    const png = new PNG({ width, height });
    png.data.fill(0);
    const frames: Record<string, unknown> = {};
    let sample = '';
    for (const { entry, x, y } of page.entries) {
      // 同一份 RGBA 直接拷贝，不做颜色混合；padding 区域保持透明。
      for (let row = 0; row < entry.height; row++) {
        const from = row * entry.width * 4;
        const to = ((y + row) * width + x) * 4;
        entry.png.data.copy(png.data, to, from, from + entry.width * 4);
      }
      const frame = { x, y, w: entry.width, h: entry.height };
      framePage.set(entry.file, { page: pageIndex, frame });
      if (!sample) sample = entry.file;
      frames[entry.file] = {
        frame, rotated: false, trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: entry.width, h: entry.height },
        sourceSize: { w: entry.width, h: entry.height }
      };
    }
    const key = `${PAGE_KEY_PREFIX}${pageIndex}`;
    const file = `${ATLAS_DIR}/props-${pageIndex}.${ATLAS_IMAGE_EXTENSION}`;
    const data = `${ATLAS_DIR}/props-${pageIndex}.json`;
    const json = JSON.stringify({
      frames, meta: { image: `props-${pageIndex}.${ATLAS_IMAGE_EXTENSION}`, format: 'RGBA8888', size: { w: width, h: height }, scale: '1' }
    });
    pages.push({ key, file, data, frame: sample, width, height, pixels: png.data, json, frames });
  }
  const byKey: Record<string, { key: string; frame: string }> = {};
  const canonical = new Map<string, string>();
  for (const entry of unique.values()) canonical.set(entry.hash, entry.file);
  for (const prop of props) {
    const hash = createHash('sha256').update(fs.readFileSync(sourceAssetPath(prop.file))).digest('hex');
    const frame = canonical.get(hash)!;
    const page = framePage.get(frame)!;
    byKey[prop.key] = { key: pages[page.page]!.key, frame };
  }
  const layoutDigest = contentDigest({
    pages: pages.map(({ key, file, data, frame, width, height }) => ({ key, file, data, frame, width, height })),
    byKey,
    frames: Object.fromEntries(pages.map(page => [page.key, page.frames]))
  });
  return { pages, byKey, digest: propSourceDigest(), layoutDigest, props: props.length, unique: unique.size };
}

const FRAME_DIR = 'assets/props';

/** 按 prop 原顺序编码成 `键,页号[,帧名]|...`；帧名与键相同的省略。 */
function propRows(atlas: { pages: readonly { key: string }[]; byKey: Record<string, { key: string; frame: string }> }): string {
  return Object.entries(atlas.byKey).map(([key, entry]) => {
    const page = atlas.pages.findIndex(candidate => candidate.key === entry.key);
    const match = new RegExp(`^${FRAME_DIR}/([^/|,]+)\\.png$`).exec(entry.frame);
    if (page < 0 || !match || /[|,]/.test(key)) throw new Error(`prop 图集紧凑编码无法表示：${key} -> ${entry.key} ${entry.frame}`);
    return match[1] === key ? `${key},${page}` : `${key},${page},${match[1]}`;
  }).join('|');
}

export async function writePropAtlas(): Promise<{ pages: number; props: number; unique: number; width: number; height: number; bytes: number }> {
  const atlas = packPropAtlas();
  const dir = path.join(PUBLIC, ATLAS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir))
    if (/^props-\d+\.(png|webp|json)$/.test(file)) fs.unlinkSync(path.join(dir, file));
  const images = await Promise.all(atlas.pages.map(page => encodeAtlasImage(page.pixels, page.width, page.height)));
  for (const [index, page] of atlas.pages.entries()) {
    fs.writeFileSync(path.join(PUBLIC, page.file), images[index]!);
    fs.writeFileSync(path.join(PUBLIC, page.data), page.json);
  }
  fs.mkdirSync(path.dirname(GENERATED), { recursive: true });
  fs.writeFileSync(GENERATED, `// 由 npm run atlas:props 生成，勿手改。
export interface PropAtlasPage { key: string; file: string; data: string; frame: string; width: number; height: number }
export const PROP_ATLAS_PAGES: readonly PropAtlasPage[] = ${pagesSource(atlas.pages,
    ['key', 'file', 'data', 'frame', 'width', 'height'], ['key', 'file', 'data'])};
// 每项：prop 键,页号[,帧名]；帧都在 ${FRAME_DIR}/ 下，省略帧名时帧名就是 prop 键
const BY_KEY_ROWS = ${JSON.stringify(propRows(atlas))};
const byKey: Record<string, { key: string; frame: string }> = {};
for (const row of BY_KEY_ROWS.split('|')) {
  const [key, page, frame] = row.split(',') as [string, string, string | undefined];
  byKey[key] = { key: PROP_ATLAS_PAGES[Number(page)]!.key, frame: \`${FRAME_DIR}/\${frame ?? key}.png\` };
}
export const PROP_ATLAS_BY_KEY: Readonly<Record<string, { key: string; frame: string }>> = byKey;
export const PROP_ATLAS_SOURCE_DIGEST = ${JSON.stringify(atlas.digest)};
export const PROP_ATLAS_LAYOUT_DIGEST = ${JSON.stringify(atlas.layoutDigest)};
`);
  const bytes = images.reduce((sum, image) => sum + image.byteLength, 0);
  return { pages: atlas.pages.length, props: atlas.props, unique: atlas.unique,
    width: atlas.pages[0]!.width, height: atlas.pages[0]!.height, bytes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await writePropAtlas();
  console.log(`地图 prop 图集：${result.props} 个 prop → ${result.unique} 帧 / ${result.pages} 页，${result.width}x${result.height}，${(result.bytes / 1024 / 1024).toFixed(2)} MB`);
}
