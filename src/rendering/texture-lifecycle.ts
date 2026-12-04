import type Phaser from 'phaser';
import { releaseEffectAnimations } from './effect-animations.ts';
import { sceneDisplayList, textureManagerGame } from './phaser-internals.ts';

/**
 * 纹理退役：画面里还有对象在用这张图时先不删。
 *
 * 素材租约只统计「谁加载了这张纹理」，不统计「谁正在画它」。菜单里的角色预览
 * 直接借用世界角色的合成外观，却不持有那套外观的租约；世界换装或重建场景时
 * 旧外观被释放，预览里的图片还在画面上，下一帧渲染器读到已失效的帧，Phaser
 * 的帧循环就停在异常上，表现为黑屏。
 *
 * 删除前扫描所有仍在显示的场景：有可见对象引用它就先记账、等引用消失后再删。
 * 兜底覆盖 Sprite / Image / Container 链和当前动画的全部帧纹理；TilemapLayer
 * 这类通过 tileset 引用纹理的对象不在扫描范围内，它们仍应由场景租约保住。
 *
 * 调用方包括 `AssetPool` 的租约释放，以及 `scene-assets.ts` 在取消后迟到的无主纹理。
 * 后者同样必须先经过这里的可见引用检查，不能直接 remove。
 */

const PENDING_RETRY_MS = 500;
const MAX_SCAN_DEPTH = 8;
interface DrawnIndex { keys: Set<string>; holders: Map<string, DrawnHolder> }
interface DrawnHolder { scene: string; type: string }
interface PendingRemoval {
  anims: Phaser.Animations.AnimationManager;
  texture: Phaser.Textures.Texture;
  nextAt: number;
  /** 纹理真正被移除（或被同 key 新纹理顶替）时通知租约方结账。 */
  onRemoved?: () => void;
}

const pending = new WeakMap<Phaser.Textures.TextureManager, Map<string, PendingRemoval>>();
const watchers = new WeakMap<Phaser.Textures.TextureManager, () => void>();
let scanned: { textures: Phaser.Textures.TextureManager; index: DrawnIndex } | undefined;

function collectIndex(list: readonly unknown[], index: DrawnIndex, scene: string, depth: number): void {
  if (depth > MAX_SCAN_DEPTH) return;
  for (const child of list) {
    const object = child as {
      visible?: boolean; type?: string;
      frame?: { texture?: { key?: string } };
      texture?: { key?: string };
      anims?: { currentAnim?: { frames?: readonly { textureKey?: string; frame?: { texture?: { key?: string } } }[] } };
      list?: unknown[];
    } | undefined;
    // `active` 只控制 update 循环，不参与渲染；只有 visible=false 才不会读帧。
    if (!object || object.visible === false) continue;
    const register = (key: string | undefined): void => {
      if (!key) return;
      index.keys.add(key);
      if (!index.holders.has(key)) index.holders.set(key, { scene, type: object.type ?? 'Sprite' });
    };
    register(object.frame?.texture?.key);
    register(object.texture?.key);
    const frames = object.anims?.currentAnim?.frames;
    if (Array.isArray(frames)) for (const frame of frames) register(frame.textureKey ?? frame.frame?.texture?.key);
    if (Array.isArray(object.list)) collectIndex(object.list, index, scene, depth + 1);
  }
}

function drawnIndex(game: Phaser.Game | undefined, textures: Phaser.Textures.TextureManager): DrawnIndex {
  if (scanned && scanned.textures === textures) return scanned.index;
  const index: DrawnIndex = { keys: new Set(), holders: new Map() };
  const scenes = game?.scene?.scenes;
  if (Array.isArray(scenes)) for (const scene of scenes) {
    const sys = scene?.sys;
    if (!sys || typeof sys.isVisible !== 'function' || !sys.isVisible()) continue;
    const list = sceneDisplayList(scene);
    if (list?.length) collectIndex(list, index, sys.settings.key, 0);
  }
  const record = { textures, index };
  scanned = record;
  queueMicrotask(() => { if (scanned === record) scanned = undefined; });
  return index;
}

/** 返回仍会渲染这张纹理的某个画面对象；没有则返回 undefined。 */
export function drawnHolder(game: Phaser.Game | undefined, key: string,
  textures: Phaser.Textures.TextureManager): DrawnHolder | undefined {
  return drawnIndex(game, textures).holders.get(key);
}

function removeNow(anims: Phaser.Animations.AnimationManager, textures: Phaser.Textures.TextureManager, key: string): void {
  releaseEffectAnimations(anims, key);
  if (anims.exists(key)) anims.remove(key);
  if (textures.exists(key)) textures.remove(key);
}

function detachWatcher(textures: Phaser.Textures.TextureManager): void {
  const handler = watchers.get(textures);
  if (!handler) return;
  const game = textureManagerGame(textures);
  game?.events?.off('postrender', handler);
  watchers.delete(textures);
}

function queue(anims: Phaser.Animations.AnimationManager, textures: Phaser.Textures.TextureManager,
  key: string, texture: Phaser.Textures.Texture, holder: DrawnHolder | undefined,
  onRemoved?: () => void): void {
  let entries = pending.get(textures);
  if (!entries) { entries = new Map(); pending.set(textures, entries); }
  if (!entries.has(key)) {
    entries.set(key, { anims, texture, nextAt: 0, ...(onRemoved ? { onRemoved } : {}) });
    globalThis.storyDiagnostics?.record('texture-retained',
      holder ? { key, scene: holder.scene, object: holder.type } : { key });
  } else if (onRemoved) {
    entries.get(key)!.onRemoved = onRemoved;
  }
  const game = textureManagerGame(textures);
  if (!game?.events || watchers.has(textures)) return;
  const handler = () => flush(textures);
  watchers.set(textures, handler);
  game.events.on('postrender', handler);
}

function flush(textures: Phaser.Textures.TextureManager): void {
  const entries = pending.get(textures);
  if (!entries?.size) { pending.delete(textures); detachWatcher(textures); return; }
  const game = textureManagerGame(textures);
  const now = Date.now();
  scanned = undefined;
  for (const [key, entry] of [...entries]) {
    if (now < entry.nextAt) continue;
    if (!textures.exists(key) || textures.get(key) !== entry.texture) {
      entries.delete(key); entry.onRemoved?.(); continue;
    }
    if (drawnIndex(game, textures).keys.has(key)) { entry.nextAt = now + PENDING_RETRY_MS; continue; }
    entries.delete(key);
    removeNow(entry.anims, textures, key);
    entry.onRemoved?.();
  }
  if (!entries.size) { pending.delete(textures); detachWatcher(textures); }
}

/** 新租约接管同一纹理时取消排队，避免兜底队列删掉新使用者刚加载的图。 */
export function cancelPendingTextureRemoval(textures: Phaser.Textures.TextureManager, key: string): void {
  const entries = pending.get(textures);
  if (!entries?.delete(key)) return;
  if (!entries.size) { pending.delete(textures); detachWatcher(textures); }
}

/**
 * 最后一个租约离开时调用。纹理仍被任何可见画面对象引用时保留，等它不再被绘制后
 * 再删；返回是否已经立刻删除。`onRemoved` 在纹理真正移除（含延迟移除）时回调一次，
 * 供租约方同步扣除贴图账目。
 */
export function releaseTextureWhenUnused(textures: Phaser.Textures.TextureManager,
  anims: Phaser.Animations.AnimationManager, key: string, onRemoved?: () => void): boolean {
  if (!textures.exists(key)) { onRemoved?.(); return true; }
  const game = textureManagerGame(textures);
  const index = drawnIndex(game, textures);
  if (index.keys.has(key)) {
    queue(anims, textures, key, textures.get(key), index.holders.get(key), onRemoved);
    return false;
  }
  removeNow(anims, textures, key);
  onRemoved?.();
  return true;
}
