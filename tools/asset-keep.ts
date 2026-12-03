import fs from 'node:fs';
import path from 'node:path';
import { walkClips } from './content-build.ts';
import { EFFECT_ATLAS_BY_FILE, EFFECT_ATLAS_PAGES } from '../src/generated/effect-atlas.ts';
import { CHARACTER_ATLAS_BY_FILE, CHARACTER_ATLAS_PAGES } from '../src/generated/character-atlas.ts';
import { CHARACTER_ATLAS_ALIASES } from './character-atlas-aliases.ts';
import { UI_ATLAS_FRAMES, UI_ATLAS_PAGES } from '../src/generated/ui-atlas.ts';
import { UI_ICON_FRAMES, UI_ICON_ATLAS_FILE, UI_ICON_ATLAS_DATA } from '../src/generated/icon-atlas.ts';
import { PROP_ATLAS_BY_KEY, PROP_ATLAS_PAGES } from '../src/generated/prop-atlas.ts';
import { COMMON_BUTTON_IMAGES } from '../src/ui/common-button.ts';
import { TITLE_MESSAGE_ASSETS, titleMenuImages, gameMenuImageGroups } from '../src/application/menu-images.ts';
import { pickupMessageAssets } from '../src/rendering/pickup-messages.ts';
import { groundLootAssets } from '../src/rendering/ground-loot.ts';
import { statusHudAssets } from '../src/rendering/status-hud.ts';
import { controlSkinAssets } from '../src/rendering/control-skin.ts';
import { questMarkerAssets } from '../src/rendering/quest-marker.ts';
import { sharedCombatAssets } from '../src/rendering/combat-assets.ts';
import { residentCombatAssets } from '../src/rendering/resident-combat-assets.ts';
import type { PendingAsset } from '../src/rendering/scene-assets.ts';

export type AssetAtlasKind = 'ui-atlas' | 'icon-atlas' | 'effect-atlas' | 'prop-atlas' | 'character-atlas';

export interface AssetKeepResult {
  keep: Set<string>;
  covered: Map<string, AssetAtlasKind>;
  missing: string[];
  references: number;
  phaserFiles: number;
}

export function normalizeAssetPath(value: string): string | undefined {
  let normalized = value.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  const query = normalized.search(/[?#]/);
  if (query >= 0) normalized = normalized.slice(0, query);
  return normalized.startsWith('assets/') ? normalized : undefined;
}

function filesUnder(directory: string, relative = ''): { relative: string; absolute: string }[] {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const result: { relative: string; absolute: string }[] = [];
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const childAbsolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...filesUnder(childAbsolute, childRelative));
    else if (entry.isFile()) result.push({ relative: childRelative, absolute: childAbsolute });
  }
  return result;
}

function readJsonDocuments(directory: string, relative = ''): Map<string, unknown> {
  const documents = new Map<string, unknown>();
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const childAbsolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of readJsonDocuments(childAbsolute, childRelative)) documents.set(key, value);
    } else if (entry.name.endsWith('.json')) {
      try {
        documents.set(childRelative, JSON.parse(fs.readFileSync(childAbsolute, 'utf8')));
      } catch (error) {
        throw new Error(`内容 JSON 无法解析：${childRelative}（${error instanceof Error ? error.message : String(error)}）`);
      }
    }
  }
  return documents;
}

function document(documents: ReadonlyMap<string, unknown>, file: string): Record<string, unknown> {
  const value = documents.get(file);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`缺少内容文件或结构不是对象：${file}`);
  return value as Record<string, unknown>;
}

function collectReferences(value: unknown, references: Set<string>): void {
  if (typeof value === 'string') {
    const asset = normalizeAssetPath(value);
    if (asset) references.add(asset);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, references);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectReferences(item, references);
  }
}

function addPendingAssets(assets: readonly PendingAsset[], add: (file: string) => void): void {
  for (const asset of assets) {
    add(asset.file);
    if (asset.kind === 'atlas') add(asset.atlas);
  }
}

function mapDocument(
  contentDir: string,
  documents: ReadonlyMap<string, unknown>,
  file: string,
): Record<string, unknown> | undefined {
  const relative = file.replace(/^content\//, '');
  const value = documents.get(relative);
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  const fallback = path.resolve(contentDir, '..', file);
  if (!fs.existsSync(fallback)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(fallback, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * UI 图集帧的路由结果：页存在、缺页，或该路径根本不是 UI 图集帧。
 * 缺页时不能再退回原文件，构建必须把它当成素材引用缺失。
 */
export function uiAtlasFrameRoute(file: string): { page: (typeof UI_ATLAS_PAGES)[number] } | 'missing' | undefined {
  const ui = UI_ATLAS_FRAMES[file];
  if (!ui) return undefined;
  const page = UI_ATLAS_PAGES[ui.page];
  return page ? { page } : 'missing';
}

export async function collectAssetKeep(contentDir: string, assetsDir: string): Promise<AssetKeepResult> {
  const documents = readJsonDocuments(contentDir);

  const keep = new Set<string>();
  const phaser = new Set<string>();
  const covered = new Map<string, AssetAtlasKind>();
  const missing: string[] = [];

  const addPhaser = (value: string | undefined): void => {
    if (!value) return;
    const asset = normalizeAssetPath(value);
    if (!asset) return;
    phaser.add(asset);
    keep.add(asset);
  };

  const addAtlasPage = (page: { file: string; data: string }): void => {
    keep.add(page.file);
    keep.add(page.data);
  };

  for (const value of documents.values()) {
    walkClips(value, clip => {
      for (const layer of clip.layers) {
        const file = normalizeAssetPath(layer.file);
        if (!file) continue;
        const atlas = EFFECT_ATLAS_BY_FILE[file];
        if (atlas) {
          covered.set(file, 'effect-atlas');
          for (const frame of atlas.slice(0, clip.frames)) {
            const page = EFFECT_ATLAS_PAGES[frame.page];
            if (page) addAtlasPage(page);
          }
          continue;
        }
        const character = CHARACTER_ATLAS_BY_FILE[CHARACTER_ATLAS_ALIASES[file] ?? file];
        if (character) {
          covered.set(file, 'character-atlas');
          for (const pageIndex of character.pages) {
            const page = CHARACTER_ATLAS_PAGES[pageIndex];
            if (page) addAtlasPage(page);
          }
          continue;
        }
        addPhaser(file);
      }
    });
  }

  for (const page of [...UI_ATLAS_PAGES, ...EFFECT_ATLAS_PAGES, ...PROP_ATLAS_PAGES, ...CHARACTER_ATLAS_PAGES]) addAtlasPage(page);
  keep.add(UI_ICON_ATLAS_FILE);
  keep.add(UI_ICON_ATLAS_DATA);

  const references = new Set<string>();
  for (const value of documents.values()) collectReferences(value, references);

  const world = document(documents, 'world.json');
  const battle = document(documents, 'battle.json');
  const items = document(documents, 'items.json');
  const wardrobe = document(documents, 'wardrobe.json');
  const companions = document(documents, 'companions.json');
  const statusHud = document(documents, 'status-hud.json');
  const controlSkin = document(documents, 'control-skin.json');
  const menuPanels = document(documents, 'menu-panels.json');
  const storyInterface = document(documents, 'story-interface.json');
  const shops = document(documents, 'shops.json');
  const storyClasses = document(documents, 'story-classes.json');

  addPendingAssets(sharedCombatAssets(battle as never, wardrobe as never), addPhaser);
  addPendingAssets(residentCombatAssets({
    battle: battle as never,
    wardrobe: wardrobe as never,
    world: world as never,
    companions: companions as never,
  }).assets, addPhaser);
  addPendingAssets(statusHudAssets(statusHud as never), addPhaser);
  addPendingAssets(controlSkinAssets(controlSkin as never), addPhaser);
  addPendingAssets(groundLootAssets(items as never), addPhaser);
  addPendingAssets(pickupMessageAssets(), addPhaser);
  addPendingAssets(questMarkerAssets(storyInterface as never), addPhaser);
  for (const texture of (wardrobe.textures ?? []) as { file?: string }[]) addPhaser(texture.file);
  for (const skill of Object.values((battle.skills ?? {}) as Record<string, { icon?: string }>)) addPhaser(skill.icon);
  for (const file of [...phaser]) {
    const canonical = CHARACTER_ATLAS_ALIASES[file];
    const entry = canonical ? CHARACTER_ATLAS_BY_FILE[canonical] : undefined;
    if (!entry) continue;
    phaser.delete(file);
    keep.delete(file);
    covered.set(file, 'character-atlas');
    for (const pageIndex of entry.pages) {
      const page = CHARACTER_ATLAS_PAGES[pageIndex];
      if (page) addAtlasPage(page);
    }
  }
  if (typeof storyClasses.background === 'string') addPhaser(storyClasses.background);

  const propFiles = new Map<string, string>();
  for (const prop of (world.props ?? []) as { key?: string; file?: string }[]) {
    const file = prop.file && normalizeAssetPath(prop.file);
    if (prop.key && file) propFiles.set(prop.key, file);
  }
  const usedProps = new Set<string>();
  for (const entry of (world.maps ?? []) as { file?: string }[]) {
    if (!entry.file) continue;
    const map = mapDocument(contentDir, documents, entry.file);
    if (!map) {
      missing.push(entry.file);
      continue;
    }
    for (const key of ['ground', 'canopy']) {
      if (typeof map[key] === 'string') addPhaser(map[key] as string);
    }
    for (const feature of (map.features ?? []) as { texture?: string }[]) {
      if (feature.texture) usedProps.add(feature.texture);
    }
  }
  for (const key of usedProps) {
    const atlas = PROP_ATLAS_BY_KEY[key];
    if (atlas) {
      const page = PROP_ATLAS_PAGES.find(candidate => candidate.key === atlas.key);
      if (page) addAtlasPage(page);
      else missing.push(`props:${key}`);
      const original = propFiles.get(key);
      if (original) covered.set(original, 'prop-atlas');
      continue;
    }
    const file = propFiles.get(key);
    if (file) addPhaser(file);
    else missing.push(`props:${key}`);
  }

  const menuImages = gameMenuImageGroups(
    menuPanels as never, items as never, battle as never, storyInterface as never, shops as never,
  );
  for (const file of [
    ...titleMenuImages,
    ...Object.values(TITLE_MESSAGE_ASSETS),
    ...COMMON_BUTTON_IMAGES,
    ...menuImages.core,
    ...menuImages.extra,
    'assets/ui/items/money-ground.png',
    'assets/ui/loading-background.webp',
    'assets/ui/app-icon.png',
    'assets/ui/app-icon-192.png',
    'assets/ui/app-icon-512.png',
  ]) {
    const asset = normalizeAssetPath(file);
    if (asset) references.add(asset);
  }

  const route = (file: string): void => {
    if (phaser.has(file) || covered.has(file)) return;
    const effect = EFFECT_ATLAS_BY_FILE[file];
    if (effect?.length) {
      for (const ref of effect) {
        const page = EFFECT_ATLAS_PAGES[ref.page];
        if (page) addAtlasPage(page);
      }
      covered.set(file, 'effect-atlas');
      return;
    }
    const character = CHARACTER_ATLAS_BY_FILE[CHARACTER_ATLAS_ALIASES[file] ?? file];
    if (character) {
      for (const pageIndex of character.pages) {
        const page = CHARACTER_ATLAS_PAGES[pageIndex];
        if (page) addAtlasPage(page);
      }
      covered.set(file, 'character-atlas');
      return;
    }
    if (UI_ICON_FRAMES[file]) {
      covered.set(file, 'icon-atlas');
      keep.add(UI_ICON_ATLAS_FILE);
      keep.add(UI_ICON_ATLAS_DATA);
      return;
    }
    const ui = uiAtlasFrameRoute(file);
    if (ui === 'missing') {
      missing.push(file);
      return;
    }
    if (ui) {
      addAtlasPage(ui.page);
      covered.set(file, 'ui-atlas');
      return;
    }
    keep.add(file);
  };
  for (const file of references) route(file);

  const existing = new Set(filesUnder(assetsDir).map(file => `assets/${file.relative}`));
  for (const file of keep) if (!existing.has(file)) missing.push(file);

  return { keep, covered, missing, references: references.size, phaserFiles: phaser.size };
}
