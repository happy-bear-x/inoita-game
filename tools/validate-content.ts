import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCrafting, validateCrafting } from '../src/domain/crafting.ts';
import type { ActorDefinition, WorldIndex, WorldMap } from '../src/domain/content.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { CompanionCatalog } from '../src/domain/party.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import { wardrobePoseRelativeFile, type WardrobeCatalog } from '../src/domain/wardrobe.ts';
import { parseDrops } from '../src/domain/drops.ts';
import { parseSprings } from '../src/domain/springs.ts';
import {
  parseStatusHud, parseCharacterStats, validateCharacterStats, validateItemSkills,
  parseItemCatalog, parseWardrobe, validateWardrobe, parseMenuPanels, validateMenuClasses,
  parseStoryClasses, parseWorld, parseMap, parseBattle, parseCampaign, parseStoryInterface,
  parseControlSkin, validateStoryItems, validateStoryPortraits, parseShops, validateShops,
  parseCompanions, validateCompanions, parseChangelog, parseShopEquipment,
} from '../src/application/content-validation.ts';
import { contentDigest } from '../src/application/content-hash.ts';
import { validateContentRelations } from '../src/application/content-relations.ts';
import { titleMenuImages } from '../src/application/menu-images.ts';
import { UI_ICON_ATLAS_DATA, UI_ICON_ATLAS_FILE, UI_ICON_FRAMES, UI_ICON_SOURCE_DIGEST } from '../src/generated/icon-atlas.ts';
import { UI_ATLAS_FRAMES, UI_ATLAS_PAGES, UI_ATLAS_SOURCE_DIGEST } from '../src/generated/ui-atlas.ts';
import { EFFECT_ATLAS_BY_FILE, EFFECT_ATLAS_PAGES, EFFECT_ATLAS_SOURCE_DIGEST } from '../src/generated/effect-atlas.ts';
import { CHARACTER_ATLAS_BY_FILE, CHARACTER_ATLAS_PAGES, CHARACTER_ATLAS_SOURCE_DIGEST } from '../src/generated/character-atlas.ts';
import { PROP_ATLAS_BY_KEY, PROP_ATLAS_LAYOUT_DIGEST, PROP_ATLAS_PAGES, PROP_ATLAS_SOURCE_DIGEST } from '../src/generated/prop-atlas.ts';
import { residentCombatAssets } from '../src/rendering/resident-combat-assets.ts';
import { residentCombatCoverageGaps } from '../src/rendering/combat-visual-coverage.ts';
import { validateSpriteSheet } from './validate-spritesheet.ts';
import { iconSourceDigest } from './build-icon-atlas.ts';
import { uiAtlasFiles, uiAtlasSourceDigest } from './build-ui-atlas.ts';
import { effectAtlasSourceDigest, effectUses } from './build-effect-atlas.ts';
import { CHARACTER_ATLAS_ALIASES } from './character-atlas-aliases.ts';
import { characterAtlasSourceDigest, frameName as characterAtlasFrameName } from './build-character-atlas.ts';
import { propSourceDigest } from './build-prop-atlas.ts';
import { sourceAssetPath } from './asset-source.ts';

/** PNG 文件头：读到 IHDR 宽高需要 24 字节，宽高分别位于 +16 和 +20。 */
const PNG_HEADER_BYTES = 24;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
/** 错误信息里最多列出 20 个缺口，避免刷屏。 */
const MAX_REPORTED_GAPS = 20;

interface AtlasFrameData {
  frame?: { x: number; y: number; w: number; h: number };
  spriteSourceSize?: { x: number; y: number; w: number; h: number };
  sourceSize?: { w: number; h: number };
  trimmed?: boolean;
  rotated?: boolean;
}

interface AtlasPageJson {
  frames?: Record<string, AtlasFrameData>;
  meta?: { size?: { w: number; h: number } };
}

type JsonReader = <T = unknown>(file: string) => T;

function ensure(value: unknown, message: string): void {
  if (!value) throw new Error(message);
}

function pngSize(file: string): { w: number; h: number } {
  const bytes = fs.readFileSync(sourceAssetPath(file));
  return { w: bytes.readUInt32BE(PNG_WIDTH_OFFSET), h: bytes.readUInt32BE(PNG_HEIGHT_OFFSET) };
}

function validateIconAndUiAtlases(read: JsonReader, items: ItemCatalog, battle: BattleCatalog, companions: CompanionCatalog): void {
  const iconFiles = [
    ...Object.values(items.items).map(item => item.icon),
    ...Object.values(battle.skills).map(skill => skill.icon),
    ...Object.values(companions.groupSkills ?? {}).map(skill => skill.icon),
  ];
  for (const icon of iconFiles) {
    if (!UI_ICON_FRAMES[icon]) throw new Error(`图标未进入图集：${icon}；运行 npm run atlas:icons`);
  }
  if (iconSourceDigest() !== UI_ICON_SOURCE_DIGEST) throw new Error('图标图集已过期；运行 npm run atlas:icons');

  const uiPages = new Map(UI_ATLAS_PAGES.map(page => [page.key, read<AtlasPageJson>(page.data)]));
  for (const page of UI_ATLAS_PAGES) {
    if (!uiPages.get(page.key)?.frames?.[page.frame]) throw new Error(`菜单 UI 图集哨兵帧缺失：${page.frame}；运行 npm run atlas:ui`);
  }
  for (const file of uiAtlasFiles()) {
    if (UI_ICON_FRAMES[file]) throw new Error(`菜单 UI 图同时出现在两个图集：${file}`);
    if (!UI_ATLAS_FRAMES[file]) throw new Error(`菜单 UI 图未进入图集：${file}；运行 npm run atlas:ui`);
  }
  for (const [file, entry] of Object.entries(UI_ATLAS_FRAMES)) {
    const page = uiPages.get(entry.key);
    if (!page?.frames?.[entry.frame]) throw new Error(`菜单 UI 图集缺少帧：${file} → ${entry.key}/${entry.frame}；运行 npm run atlas:ui`);
  }
  if (uiAtlasSourceDigest() !== UI_ATLAS_SOURCE_DIGEST) throw new Error('菜单 UI 图集已过期；运行 npm run atlas:ui');
}

function validatePropAtlas(read: JsonReader, world: WorldIndex): Set<string> {
  const propKeys = new Set<string>();
  const propPages = new Map(PROP_ATLAS_PAGES.map(page => [page.key, read<AtlasPageJson>(page.data)]));
  const propLayout = {
    pages: PROP_ATLAS_PAGES.map(({ key, file, data, frame, width, height }) => ({ key, file, data, frame, width, height })),
    byKey: PROP_ATLAS_BY_KEY,
    frames: Object.fromEntries(PROP_ATLAS_PAGES.map(page => [page.key, propPages.get(page.key)?.frames])),
  };
  if (contentDigest(propLayout) !== PROP_ATLAS_LAYOUT_DIGEST) {
    throw new Error('地图 prop 图集映射/布局摘要不一致；运行 npm run atlas:props');
  }
  for (const page of PROP_ATLAS_PAGES) {
    if (!propPages.get(page.key)?.frames?.[page.frame]) throw new Error(`prop 图集哨兵帧缺失：${page.frame}`);
  }
  for (const prop of world.props) {
    if (propKeys.has(prop.key)) throw new Error(`地图物件 key 重复：${prop.key}`);
    propKeys.add(prop.key);
    const entry = PROP_ATLAS_BY_KEY[prop.key];
    if (!entry) throw new Error(`地图物件未进入图集：${prop.key}；运行 npm run atlas:props`);
    const page = propPages.get(entry.key);
    const frame = page?.frames?.[entry.frame];
    if (!frame) throw new Error(`prop 图集缺少帧：${entry.frame}；运行 npm run atlas:props`);
    if (frame.trimmed || frame.rotated) throw new Error(`prop 图集帧不能裁剪或旋转：${entry.frame}`);
    const rect = frame.frame;
    const size = page?.meta?.size;
    if (!rect || !(rect.w > 0) || !(rect.h > 0) || !size || rect.x < 0 || rect.y < 0 || rect.x + rect.w > size.w || rect.y + rect.h > size.h) {
      throw new Error(`prop 图集帧越界或尺寸无效：${entry.frame}`);
    }
    const source = pngSize(entry.frame);
    if (rect.w !== source.w || rect.h !== source.h || frame.sourceSize?.w !== source.w || frame.sourceSize?.h !== source.h) {
      throw new Error(`prop 图集帧尺寸与原图不一致：${entry.frame}`);
    }
  }
  if (propSourceDigest() !== PROP_ATLAS_SOURCE_DIGEST) throw new Error('地图 prop 图集已过期；运行 npm run atlas:props');
  return propKeys;
}

function validateEffectAndCharacterAtlases(root: string, read: JsonReader, world: WorldIndex, battle: BattleCatalog): void {
  const effectPages = new Map(EFFECT_ATLAS_PAGES.map(page => [page.key, read<AtlasPageJson>(page.data)]));
  for (const page of EFFECT_ATLAS_PAGES) {
    const json = effectPages.get(page.key);
    if (!json?.frames?.[page.frame]) throw new Error(`技能特效图集哨兵帧缺失：${page.frame}；运行 npm run atlas:effects`);
    for (const [name, frame] of Object.entries(json.frames)) {
      const rect = frame.frame;
      const spriteSize = frame.spriteSourceSize;
      const sourceSize = frame.sourceSize;
      if (!rect || !(rect.w > 0) || !(rect.h > 0) || rect.x < 0 || rect.y < 0 || rect.x + rect.w > page.width || rect.y + rect.h > page.height) {
        throw new Error(`技能特效图集帧越界：${name}`);
      }
      if (!spriteSize || !sourceSize || spriteSize.x < 0 || spriteSize.y < 0
        || spriteSize.x + spriteSize.w > sourceSize.w || spriteSize.y + spriteSize.h > sourceSize.h) {
        throw new Error(`技能特效图集裁剪信息越界：${name}`);
      }
    }
  }
  for (const [file, frames] of Object.entries(EFFECT_ATLAS_BY_FILE)) {
    if (!frames.length) throw new Error(`技能特效图集映射为空：${file}`);
    for (const ref of frames) {
      const pageKey = EFFECT_ATLAS_PAGES[ref.page]?.key;
      if (!pageKey || !effectPages.get(pageKey)?.frames?.[ref.frame]) {
        throw new Error(`技能特效图集帧缺失：${file} → ${ref.frame}；运行 npm run atlas:effects`);
      }
    }
  }
  for (const use of effectUses()) {
    if (!EFFECT_ATLAS_BY_FILE[use.file]) throw new Error(`特效文件未进入图集：${use.file}；运行 npm run atlas:effects`);
  }
  if (effectAtlasSourceDigest() !== EFFECT_ATLAS_SOURCE_DIGEST) throw new Error('技能特效图集已过期；运行 npm run atlas:effects');

  const characterPages = new Map(CHARACTER_ATLAS_PAGES.map(page => [page.key, read<AtlasPageJson>(page.data)]));
  for (const page of CHARACTER_ATLAS_PAGES) {
    if (!characterPages.get(page.key)?.frames?.[page.frame]) {
      throw new Error(`角色图集哨兵帧缺失：${page.frame}；运行 npm run atlas:characters`);
    }
  }
  if (characterAtlasSourceDigest() !== CHARACTER_ATLAS_SOURCE_DIGEST) throw new Error('角色图集已过期；运行 npm run atlas:characters');

  if (fs.existsSync(path.join(root, 'content-manifest.json'))) {
    const actors: ActorDefinition[] = [
      ...Object.values(world.actors ?? {}),
      ...(battle.classes ?? []).map(character => character.actor),
      ...(battle.enemies ?? []).map(enemy => enemy.actor),
    ];
    const storyClassJson = JSON.parse(fs.readFileSync(path.join(root, 'content/story-classes.json'), 'utf8')) as {
      classes?: { playerActor?: ActorDefinition; previewActor?: ActorDefinition }[];
    };
    for (const entry of storyClassJson.classes ?? []) {
      if (entry.playerActor) actors.push(entry.playerActor);
      if (entry.previewActor) actors.push(entry.previewActor);
    }
    for (const actor of actors) {
      if (!actor?.id) continue;
      for (const [clipName, clip] of Object.entries(actor.clips ?? {})) {
        if (!clip) continue;
        for (const layer of clip.layers ?? []) {
          if (!layer.file) continue;
          const entry = CHARACTER_ATLAS_BY_FILE[layer.file];
          if (!entry) throw new Error(`角色图集缺少映射：${actor.id}/${clipName} → ${layer.file}；运行 npm run atlas:characters`);
          if (entry.pages.length < clip.frames) {
            throw new Error(`角色图集帧数不足：${actor.id}/${clipName}（${entry.pages.length} < ${clip.frames}）；运行 npm run atlas:characters`);
          }
        }
      }
    }
  }

  for (const [file, entry] of Object.entries(CHARACTER_ATLAS_BY_FILE)) {
    for (let index = 0; index < entry.pages.length; index++) {
      const page = CHARACTER_ATLAS_PAGES[entry.pages[index]!];
      if (!page) throw new Error(`角色图集页索引悬空：${file} 第 ${index} 帧；运行 npm run atlas:characters`);
      const data = characterPages.get(page.key);
      const frame = characterAtlasFrameName(entry.prefix, index);
      if (!data?.frames?.[frame]) {
        throw new Error(`角色图集缺少帧：${file} 第 ${index} 帧（${frame}）；运行 npm run atlas:characters`);
      }
    }
  }
}

function validateResidentCombatPackages(
  root: string,
  bundle: { battle: BattleCatalog; wardrobe: WardrobeCatalog; world: WorldIndex; companions: CompanionCatalog },
): void {
  const { battle, wardrobe, world, companions } = bundle;
  const resident = residentCombatAssets({ battle, wardrobe, world, companions });
  for (const asset of resident.assets) {
    const canonical = CHARACTER_ATLAS_ALIASES[asset.file] ?? asset.file;
    if (asset.kind === 'spritesheet' && CHARACTER_ATLAS_BY_FILE[canonical]) continue;
    ensure(fs.existsSync(path.join(root, asset.file)), `常驻战斗资源不存在 ${asset.file}`);
  }
  const formatGaps = (gaps: ReturnType<typeof residentCombatCoverageGaps>): string[] => [
    ...gaps.definitions.map(name => `特效定义缺失 ${name}`),
    ...gaps.effects.map(name => `常驻包缺少特效 ${name}`),
    ...gaps.layers.map(key => `常驻包缺少特效纹理 ${key}`),
    ...gaps.actorLayers.map(key => `常驻包缺少角色纹理 ${key}`),
    ...gaps.companions.map(id => `佣兵外观无法按需加载 ${id}`),
  ];
  const uncovered = formatGaps(residentCombatCoverageGaps({ battle, wardrobe, world, companions }));
  ensure(!uncovered.length, `战斗常驻资源不完整：\n${uncovered.slice(0, MAX_REPORTED_GAPS).join('\n')}`);

  const fullAssets = new Map(resident.assets.map(asset => [asset.key, asset]));
  for (const character of battle.classes) {
    const scoped = residentCombatAssets({ battle, wardrobe, world, companions, classIds: [character.id] });
    for (const asset of scoped.assets) {
      const previous = fullAssets.get(asset.key);
      ensure(!!previous, `职业 ${character.id} 的常驻资源不在全量包：${asset.key}`);
      if (previous?.kind === 'atlas' && asset.kind === 'atlas') {
        ensure(previous.file === asset.file && previous.atlas === asset.atlas, `职业 ${character.id} 的常驻资源与全量包不一致：${asset.key}`);
      } else {
        ensure(JSON.stringify(previous) === JSON.stringify(asset), `职业 ${character.id} 的常驻资源与全量包不一致：${asset.key}`);
      }
    }
    const missing = formatGaps(residentCombatCoverageGaps({ battle, wardrobe, world, companions, classIds: [character.id] }));
    ensure(!missing.length, `职业 ${character.id} 的常驻资源不完整：\n${missing.slice(0, MAX_REPORTED_GAPS).join('\n')}`);
  }
}

export function validateContent(root = fileURLToPath(new URL('../public/', import.meta.url))): { maps: number; assets: number } {
  const read: JsonReader = <T = unknown>(file: string): T => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) as T;
  const world = parseWorld(read('content/world.json'));
  const battle = parseBattle(read('content/battle.json'));
  const campaign = parseCampaign(read('content/campaign.json'));
  const items = parseItemCatalog(read('content/items.json'));
  const audio = read<Parameters<typeof validateContentRelations>[0]['audio']>('content/audio.json');
  const companions = parseCompanions(read('content/companions.json'));

  validateIconAndUiAtlases(read, items, battle, companions);
  const propKeys = validatePropAtlas(read, world);
  validateEffectAndCharacterAtlases(root, read, world, battle);

  const storyInterface = parseStoryInterface(read('content/story-interface.json'));
  const wardrobeJson = read<{ poses?: Record<string, unknown> }>('content/wardrobe.json');
  if (!Object.keys(wardrobeJson.poses ?? {}).length && fs.existsSync(path.join(root, 'content/wardrobe/pose-index.json'))) {
    wardrobeJson.poses = Object.fromEntries(
      read<string[]>('content/wardrobe/pose-index.json').map(id => [id, read(`content/${wardrobePoseRelativeFile(id)}`)]),
    );
  }
  const wardrobe = parseWardrobe(wardrobeJson);
  validateStoryItems(campaign, items);
  validateWardrobe(wardrobe, items, battle);
  validateItemSkills(items, battle);
  const crafting = parseCrafting(read('content/crafting.json'));
  validateCrafting(crafting, items);
  const stats = parseCharacterStats(read('content/character-stats.json'));
  const shops = parseShops(read('content/shops.json'));
  if (fs.existsSync(path.join(root, 'content/shops-equipment.json'))) {
    shops.equipment = parseShopEquipment(read('content/shops-equipment.json'), stats);
  }
  validateShops(shops, items, world);
  const drops = parseDrops(read('content/drops.json'), items, battle.enemies.map(enemy => enemy.id));
  const springs = parseSprings(read('content/springs.json'));
  validateStoryPortraits(world, storyInterface);
  validateCharacterStats(stats, items, battle);
  validateCompanions(companions, world, battle, stats, campaign);
  const menu = parseMenuPanels(read('content/menu-panels.json'));
  validateMenuClasses(menu, battle);

  const maps = new Map<string, WorldMap>();
  const documents: unknown[] = [
    crafting, companions, parseStatusHud(read('content/status-hud.json')), items, shops, drops, springs,
    wardrobe, menu, world, battle, campaign, storyInterface, parseStoryClasses(read('content/story-classes.json')),
    parseControlSkin(read('content/control-skin.json')), parseChangelog(read('content/changelog.json')), audio,
  ];
  for (const reference of world.maps) {
    const map = parseMap(read(reference.file));
    maps.set(map.id, map);
    documents.push(map);
  }
  for (const map of maps.values()) {
    for (const feature of map.features) {
      if (!propKeys.has(feature.texture)) throw new Error(`地图 ${map.id} 的场景物件缺少资源：${feature.texture}`);
    }
  }
  validateContentRelations({ world, battle, campaign, items, wardrobe, audio, maps });

  const propFileKeys = new Map((world.props ?? []).map(prop => [prop.file, prop.key]));
  const atlasCovered = (file: string): boolean => {
    const propKey = propFileKeys.get(file);
    return !!CHARACTER_ATLAS_BY_FILE[CHARACTER_ATLAS_ALIASES[file] ?? file]
      || !!EFFECT_ATLAS_BY_FILE[file]
      || !!UI_ATLAS_FRAMES[file]
      || !!UI_ICON_FRAMES[file]
      || (propKey !== undefined && !!PROP_ATLAS_BY_KEY[propKey]);
  };
  const assets = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string' && /^(assets|content)\//.test(value)) assets.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  documents.forEach(visit);
  for (const file of [UI_ICON_ATLAS_FILE, UI_ICON_ATLAS_DATA]) assets.add(file);
  for (const page of UI_ATLAS_PAGES) { assets.add(page.file); assets.add(page.data); }
  for (const page of PROP_ATLAS_PAGES) { assets.add(page.file); assets.add(page.data); }
  for (const page of EFFECT_ATLAS_PAGES) { assets.add(page.file); assets.add(page.data); }
  for (const page of CHARACTER_ATLAS_PAGES) { assets.add(page.file); assets.add(page.data); }
  for (const file of titleMenuImages) assets.add(file.replace(/^\//, ''));
  for (const file of assets) {
    if (!atlasCovered(file)) ensure(fs.existsSync(path.join(root, file)), `资源不存在 ${file}`);
  }

  const headers = new Map<string, Buffer>();
  const checkClips = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(checkClips); return; }
    if (!value || typeof value !== 'object') return;
    const candidate = value as { layers?: { file: string }[]; frameWidth?: number; frameHeight?: number; frames?: number };
    if (Array.isArray(candidate.layers) && typeof candidate.frameWidth === 'number') {
      for (const layer of candidate.layers) {
        if (atlasCovered(layer.file)) continue;
        if (!headers.has(layer.file)) {
          const fd = fs.openSync(path.join(root, layer.file), 'r');
          const header = Buffer.alloc(PNG_HEADER_BYTES);
          try {
            const length = fs.readSync(fd, header, 0, PNG_HEADER_BYTES, 0);
            headers.set(layer.file, header.subarray(0, length));
          } finally { fs.closeSync(fd); }
        }
        validateSpriteSheet(headers.get(layer.file)!, candidate as Parameters<typeof validateSpriteSheet>[1], layer.file);
      }
    }
    Object.values(value).forEach(checkClips);
  };
  documents.forEach(checkClips);

  validateResidentCombatPackages(root, { battle, wardrobe, world, companions });
  return { maps: world.maps.length, assets: assets.size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(validateContent(process.argv[2]));
