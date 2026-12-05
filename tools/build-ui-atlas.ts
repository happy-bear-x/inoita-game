import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { gameMenuImageGroups, TITLE_MESSAGE_ASSETS, titleMenuImages } from '../src/application/menu-images.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import type { MenuPanels } from '../src/domain/menu-panels.ts';
import type { ShopCatalog } from '../src/domain/shop.ts';
import { MINIMAP_ASSETS, type StoryInterface } from '../src/domain/story-interface.ts';
import { COMMON_BUTTON_IMAGES } from '../src/ui/common-button.ts';
import { UI_ICON_FRAMES } from '../src/generated/icon-atlas.ts';
import { sourceAssetPath } from './asset-source.ts';
import { encodeRows, pagesSource, rowsSource, ROWS_DECODER } from './atlas-codegen.ts';
import { ATLAS_IMAGE_EXTENSION, encodeAtlasImage } from './atlas-image.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const CONTENT = path.join(PUBLIC, 'content');
const PREFIX = 'assets/ui/menu-ui';
const GENERATED = path.join(ROOT, 'src', 'generated', 'ui-atlas.ts');
/** PNG 文件头：签名里的 "PNG" 三字节加 IHDR 宽高偏移。 */
const PNG_SIGNATURE_TEXT_OFFSET = 1;
const PNG_SIGNATURE_TEXT_END = 4;
const PNG_SIGNATURE_TEXT = 'PNG';
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const MAX_SIZE = 2048;
const PADDING = 2;

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(CONTENT, file), 'utf8')) as T;

interface PngInfo { w: number; h: number; hash: string }
function pngInfo(file: string): PngInfo {
  const bytes = fs.readFileSync(sourceAssetPath(file));
  if (bytes.toString('ascii', PNG_SIGNATURE_TEXT_OFFSET, PNG_SIGNATURE_TEXT_END) !== PNG_SIGNATURE_TEXT)
    throw new Error(`UI 图集只接受 PNG：${file}`);
  return { w: bytes.readUInt32BE(PNG_WIDTH_OFFSET), h: bytes.readUInt32BE(PNG_HEIGHT_OFFSET),
    hash: createHash('sha256').update(bytes).digest('hex') };
}

function assetPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const file = value.replace(/^\//, '');
  return file.startsWith('assets/') ? file : undefined;
}

function contentPaths(value: unknown): unknown[] {
  return value && typeof value === 'object' ? Object.values(value) : [];
}

export interface UiAtlasGroup {
  name: string;
  batches: string[][];
  files: string[];
}

interface UiAtlasPlan {
  groups: UiAtlasGroup[];
  shared: Map<string, string>;
}

let planCache: UiAtlasPlan | undefined;

function planUiAtlas(): UiAtlasPlan {
  if (planCache) return planCache;
  const panels = read<MenuPanels>('menu-panels.json');
  const items = read<ItemCatalog>('items.json');
  const battle = read<BattleCatalog>('battle.json');
  const story = read<StoryInterface>('story-interface.json');
  const shops = read<ShopCatalog>('shops.json');
  const storyClasses = read<{ background?: unknown; assets?: unknown; classes?: { icon?: unknown }[] }>('story-classes.json');
  const statusHud = read<{ assets: Record<string, unknown>; buffIcons?: { catalog?: unknown } }>('status-hud.json');
  const controlSkin = read<unknown>('control-skin.json');

  const excluded = new Set<string>([
    ...COMMON_BUTTON_IMAGES,
    ...Object.values(TITLE_MESSAGE_ASSETS),
    ...contentPaths(controlSkin),
    story.assets['quest-popup-window'],
    storyClasses.background,
    statusHud.assets['overhead-frame'],
    statusHud.assets['overhead-leader'],
    story.assets['minimap-ready'],
    story.assets['minimap-active'],
    story.assets['minimap-available'],
    story.assets['minimap-talk'],
    'assets/ui/title-menu/background.png',
    'assets/ui/title-menu/logo.png'
  ].map(assetPath).filter((file): file is string => !!file));

  const menuCore = gameMenuImageGroups(panels, items, battle, story, shops).core;
  const hud = [
    ...contentPaths(statusHud.assets),
    ...contentPaths(statusHud.buffIcons?.catalog),
    ...MINIMAP_ASSETS.map(key => story.assets[key])
  ];
  const storyBatches: unknown[][] = [
    contentPaths(story.portraits),
    [...contentPaths(storyClasses.assets),
      ...((storyClasses.classes ?? []) as { icon?: unknown }[]).map(entry => entry.icon)]
  ];
  const title = titleMenuImages;

  const claimed = new Set<string>();
  const canonicalByHash = new Map<string, string>();
  const shared = new Map<string, string>();
  const take = (name: string, batches: unknown[][]): UiAtlasGroup => {
    const kept: string[][] = [];
    const all = new Set<string>();
    for (const candidates of batches) {
      const files = new Set<string>();
      for (const candidate of candidates) {
        const file = assetPath(candidate);
        if (!file || !file.endsWith('.png') || claimed.has(file) || excluded.has(file)) continue;
        if (UI_ICON_FRAMES[file] !== undefined) continue;
        const info = pngInfo(file);
        if (info.w + PADDING * 2 > MAX_SIZE || info.h + PADDING * 2 > MAX_SIZE) continue;
        claimed.add(file);
        const canonical = canonicalByHash.get(info.hash);
        if (canonical) { shared.set(file, canonical); continue; }
        canonicalByHash.set(info.hash, file);
        files.add(file);
      }
      if (!files.size) continue;
      const sorted = [...files].sort();
      kept.push(sorted);
      for (const file of sorted) all.add(file);
    }
    return { name, batches: kept, files: [...all].sort() };
  };

  const hudGroup = take('hud/status/minimap', [hud]);
  const titleGroup = take('title', [title]);
  const menuGroup = take('menu/core', [menuCore]);
  const storyGroup = take('story/portraits', storyBatches);
  const groups = [menuGroup, storyGroup, hudGroup, titleGroup]
    .filter(group => group.files.length > 0);
  planCache = { groups, shared };
  return planCache;
}

export function uiAtlasGroups(): UiAtlasGroup[] {
  return planUiAtlas().groups;
}

export function uiAtlasSharedFiles(): ReadonlyMap<string, string> {
  return planUiAtlas().shared;
}

export function uiAtlasFiles(): string[] {
  const plan = planUiAtlas();
  return [...plan.groups.flatMap(group => group.files), ...plan.shared.keys()].sort();
}

export function uiAtlasSourceDigest(): string {
  const hash = createHash('sha256');
  for (const file of uiAtlasFiles()) {
    hash.update(file);
    hash.update('\0');
    hash.update(fs.readFileSync(sourceAssetPath(file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

interface PackedFrame { x: number; y: number; w: number; h: number }
interface PageBuild {
  group: string;
  width: number;
  height: number;
  frames: Map<string, PackedFrame>;
  sentinel?: string;
}

interface AtlasBuild {
  pages: PageBuild[];
  canonical: Map<string, string>;
}

export function packUiAtlas(): AtlasBuild {
  const plan = planUiAtlas();
  const pages: PageBuild[] = [];
  const canonical = new Map<string, string>();

  for (const group of plan.groups) {
    for (const batch of group.batches) {
      const entries = batch.map(file => {
        const bytes = fs.readFileSync(sourceAssetPath(file));
        return { file, png: PNG.sync.read(bytes) };
      }).sort((a, b) =>
        b.png.height - a.png.height || b.png.width - a.png.width || compareText(a.file, b.file));

      let page: PageBuild | undefined;
      let shelves: { y: number; x: number }[] = [];
      let height = 0, width = 0;
      const startPage = (): void => {
        page = { group: group.name, width: 0, height: 0, frames: new Map() };
        pages.push(page);
        shelves = []; height = 0; width = 0;
      };
      startPage();
      for (const entry of entries) {
        const w = entry.png.width, h = entry.png.height;
        let shelf = shelves.find(value => value.x + w + PADDING * 2 <= MAX_SIZE);
        if (!shelf) {
          if (!page || height + h + PADDING * 2 > MAX_SIZE) startPage();
          shelf = { y: height, x: PADDING };
          shelves.push(shelf);
          height += h + PADDING * 2;
        }
        page!.frames.set(entry.file, { x: shelf.x, y: shelf.y + PADDING, w, h });
        page!.sentinel ??= entry.file;
        shelf.x += w + PADDING * 2;
        width = Math.max(width, shelf.x);
        page!.width = Math.min(MAX_SIZE, Math.max(1, width));
        page!.height = Math.min(MAX_SIZE, Math.max(1, height));
      }
      for (const file of batch) canonical.set(file, file);
    }
  }
  for (const [file, source] of plan.shared) canonical.set(file, source);

  return { pages, canonical };
}

interface UiAtlasWriteResult {
  files: number;
  unique: number;
  pages: number;
  bytes: number;
  groups: { name: string; files: number; pages: number; bytes: number }[];
}

export async function writeUiAtlas(): Promise<UiAtlasWriteResult> {
  const groups = uiAtlasGroups();
  const packed = packUiAtlas();
  const pageInfo = await Promise.all(packed.pages.map(async (page, index) => {
    const image = `${PREFIX}-${index}.${ATLAS_IMAGE_EXTENSION}`, data = `${PREFIX}-${index}.json`;
    const atlas = new PNG({ width: page.width, height: page.height });
    atlas.data.fill(0);
    for (const [file, frame] of page.frames) {
      const png = PNG.sync.read(fs.readFileSync(sourceAssetPath(file)));
      for (let row = 0; row < frame.h; row++) {
        const from = row * frame.w * 4;
        const to = ((frame.y + row) * page.width + frame.x) * 4;
        png.data.copy(atlas.data, to, from, from + frame.w * 4);
      }
      // 帧之间留的是透明空隙；UI 在非整数缩放下走线性过滤，边缘会采到空隙，拼起来就透出黑缝。
      // 把最外一圈像素向四周复制 PADDING 像素，帧外的采样读到的是同一颜色。
      const put = (x: number, y: number, sourceX: number, sourceY: number): void => {
        const from = (sourceY * frame.w + sourceX) * 4;
        const to = ((frame.y + y) * page.width + frame.x + x) * 4;
        png.data.copy(atlas.data, to, from, from + 4);
      };
      for (let offset = 1; offset <= PADDING; offset++) {
        for (let x = 0; x < frame.w; x++) { put(x, -offset, x, 0); put(x, frame.h - 1 + offset, x, frame.h - 1); }
        for (let y = 0; y < frame.h; y++) { put(-offset, y, 0, y); put(frame.w - 1 + offset, y, frame.w - 1, y); }
      }
      for (let dx = 1; dx <= PADDING; dx++) for (let dy = 1; dy <= PADDING; dy++) {
        put(-dx, -dy, 0, 0); put(frame.w - 1 + dx, -dy, frame.w - 1, 0);
        put(-dx, frame.h - 1 + dy, 0, frame.h - 1); put(frame.w - 1 + dx, frame.h - 1 + dy, frame.w - 1, frame.h - 1);
      }
    }
    fs.mkdirSync(path.dirname(path.join(PUBLIC, image)), { recursive: true });
    const bytes = await encodeAtlasImage(atlas.data, page.width, page.height);
    fs.writeFileSync(path.join(PUBLIC, image), bytes);
    const frames: Record<string, unknown> = {};
    for (const [file, frame] of page.frames) {
      frames[file] = {
        frame: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
        rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: frame.w, h: frame.h },
        sourceSize: { w: frame.w, h: frame.h }
      };
    }
    fs.writeFileSync(path.join(PUBLIC, data), JSON.stringify({
      frames,
      meta: { image: path.basename(image), format: 'RGBA8888', size: { w: page.width, h: page.height }, scale: '1' }
    }));
    return { key: `interface:${image}`, file: image, data, frame: page.sentinel!, width: page.width, height: page.height,
      group: page.group, bytes: bytes.byteLength };
  }));

  const directory = path.join(PUBLIC, path.dirname(PREFIX));
  const keep = new Set(pageInfo.flatMap(page => [page.file, page.data]).map(file => path.basename(file)));
  for (const name of fs.readdirSync(directory)) {
    if (/^menu-ui-\d+\.(?:png|webp|json)$/.test(name) && !keep.has(name)) fs.rmSync(path.join(directory, name));
  }

  const mapping: Record<string, { key: string; frame: string; page: number }> = {};
  for (const [file, source] of packed.canonical) {
    const pageIndex = packed.pages.findIndex(page => page.frames.has(source));
    mapping[file] = { key: pageInfo[pageIndex].key, frame: source, page: pageIndex };
  }
  const groupInfo = groups.map(group => {
    const owned = pageInfo.filter(page => page.group === group.name);
    return { name: group.name, files: group.files.length, pages: owned.length,
      bytes: owned.reduce((sum, page) => sum + page.bytes, 0) };
  });
  fs.mkdirSync(path.dirname(GENERATED), { recursive: true });
  fs.writeFileSync(GENERATED, `// 由 npm run atlas:ui 生成，勿手改。
export interface UiAtlasPage { key: string; file: string; data: string; frame: string; width: number; height: number; group: string }
export const UI_ATLAS_PAGES: readonly UiAtlasPage[] = ${pagesSource(pageInfo,
    ['key', 'file', 'data', 'frame', 'width', 'height', 'group'], ['key', 'file', 'data'])};
${ROWS_DECODER}
// 每行：目录|名字,页号[,帧名]；省略帧名时帧名就是文件路径，纹理键取该页的 key
const FRAME_ROWS: readonly string[] = ${rowsSource(encodeRows(Object.entries(mapping).map(([file, entry]) =>
    [file, entry.frame === file ? [String(entry.page)] : [String(entry.page), entry.frame]] as const)))};
const frames: Record<string, { key: string; frame: string; page: number }> = {};
eachRow(FRAME_ROWS, (file, [page, frame]) => {
  frames[file] = { key: UI_ATLAS_PAGES[Number(page)]!.key, frame: frame ?? file, page: Number(page) };
});
export const UI_ATLAS_FRAMES: Readonly<Record<string, { key: string; frame: string; page: number }>> = frames;
export const UI_ATLAS_SOURCE_DIGEST = ${JSON.stringify(uiAtlasSourceDigest())};
`);
  return {
    files: uiAtlasFiles().length,
    unique: packed.canonical.size === 0 ? 0 : new Set(packed.canonical.values()).size,
    pages: pageInfo.length,
    bytes: pageInfo.reduce((sum, page) => sum + page.bytes, 0),
    groups: groupInfo
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await writeUiAtlas();
  for (const group of result.groups) {
    console.log(`${group.name}：${group.files} 张图 → ${group.pages} 页，${(group.bytes / 1024 / 1024).toFixed(2)} MB`);
  }
  console.log(`菜单 UI 图集：${result.files} 张图 → ${result.unique} 帧 / ${result.pages} 页，${(result.bytes / 1024 / 1024).toFixed(2)} MB`);
}
