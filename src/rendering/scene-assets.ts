import type Phaser from 'phaser';
import { AssetPool } from '../application/assets.ts';
import type { AssetLease } from '../application/assets.ts';
import { versionedAsset } from '../application/asset-version.ts';
import { releaseEffectAnimations } from './effect-animations.ts';
import { loaderFileState, loaderMultiFile, unrefOptionalTimer } from './phaser-internals.ts';
import { cancelPendingTextureRemoval, releaseTextureWhenUnused } from './texture-lifecycle.ts';

const textureLoaders = new WeakMap<Phaser.Textures.TextureManager, Phaser.Scene>();

/** 在全局常驻场景上登记纹理加载器。 */
export function installTextureLoader(host: Phaser.Scene): () => void {
  const previous = textureLoaders.get(host.textures);
  if (previous && previous !== host) throw new Error('图片加载场景已登记');
  textureLoaders.set(host.textures, host);
  return () => {
    if (textureLoaders.get(host.textures) !== host) return;
    textureLoaders.delete(host.textures);
    const ledger = ledgers.get(host.textures);
    if (!ledger) return;
    for (const round of [...ledger.rounds]) settleRound(ledger, round, 'destroy');
    for (const timer of ledger.late.values()) clearTimeout(timer);
    ledger.late.clear();
    ledger.detach?.();
    ledgers.delete(host.textures);
  };
}

export interface SceneAssetOptions {
  progress?: (value: number) => void;
  signal?: AbortSignal;
  lifetime?: 'scene' | 'manual';
  /** 后台静默预载：前台可见时逐张写入并在相邻两张间让出一帧，避免同帧批量上传贴图卡帧，且允许前台进图插队。 */
  background?: boolean;
}

export type PendingAsset =
  | { kind: 'image'; key: string; file: string }
  | { kind: 'spritesheet'; key: string; file: string; config: Phaser.Types.Loader.FileTypes.ImageFrameConfig }
  | { kind: 'atlas'; key: string; file: string; atlas: string; frame?: string; frames?: readonly string[] };
const textureQueues = new WeakMap<Phaser.Textures.TextureManager, Promise<void>>();
const activeLoaders = new WeakMap<Phaser.Textures.TextureManager, Map<string, number>>();
const WRITE_POLL_MS = 200;
const WRITE_DEADLINE_MS = 35_000;

interface TextureWrite {
  key: string;
  identity: string;
  scene: Phaser.Scene;
  round: TextureWriteRound;
  file?: Phaser.Loader.File;
  settled: boolean;
  done: Promise<void>;
  resolve: () => void;
}
interface TextureWriteRound {
  scene: Phaser.Scene;
  writes: TextureWrite[];
  byKey: Map<string, TextureWrite>;
  finished: boolean;
  detach: () => void;
  touch: () => void;
  closed: Promise<void>;
  close: () => void;
}
interface TextureLedger {
  detach?: () => void;
  textures: Phaser.Textures.TextureManager;
  anims: Phaser.Animations.AnimationManager;
  pool: AssetPool;
  writes: Map<string, TextureWrite>;
  rounds: Set<TextureWriteRound>;
  late: Map<string, ReturnType<typeof setTimeout>>;
}
const ledgers = new WeakMap<Phaser.Textures.TextureManager, TextureLedger>();

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  unrefOptionalTimer(timer);
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

const scheduledLoaderKicks = new WeakSet<object>();

/** 页面隐藏时动画帧暂停，改用单次微任务续推 LoaderPlugin 下载队列。 */
function kickLoader(load: Phaser.Loader.LoaderPlugin | undefined): void {
  const candidate = load as (object & Partial<Pick<Phaser.Loader.LoaderPlugin, 'isLoading' | 'update'>>) | undefined;
  if (!candidate || typeof candidate.update !== 'function' || scheduledLoaderKicks.has(candidate)) return;
  scheduledLoaderKicks.add(candidate);
  queueMicrotask(() => {
    scheduledLoaderKicks.delete(candidate);
    if (typeof candidate.isLoading === 'function' && !candidate.isLoading()) return;
    candidate.update?.();
  });
}

function recoverStalledLoader(scene: Phaser.Scene): void {
  const load = scene.load as Partial<Pick<Phaser.Loader.LoaderPlugin, 'isLoading' | 'reset' | 'update'>> | undefined;
  if (!load || typeof load.reset !== 'function') return;
  if (typeof load.isLoading === 'function' && !load.isLoading()) return;
  if (typeof load.update === 'function') scene.events?.off?.('update', load.update, load);
  load.reset();
}

function downloadIdentity(asset: PendingAsset): string {
  if (asset.kind === 'atlas')
    return JSON.stringify(['atlas', versionedAsset(asset.file), versionedAsset(asset.atlas)]);
  if (asset.kind === 'image') return JSON.stringify(['image', versionedAsset(asset.file)]);
  const { frameWidth, frameHeight, startFrame = 0, endFrame = -1, margin = 0, spacing = 0 } = asset.config;
  return JSON.stringify(['spritesheet', versionedAsset(asset.file),
    frameWidth, frameHeight, startFrame, endFrame, margin, spacing]);
}

function armLateWrite(ledger: TextureLedger, key: string): void {
  if (ledger.late.has(key)) return;
  const timer = setTimeout(() => { ledger.late.delete(key); }, WRITE_DEADLINE_MS);
  unrefTimer(timer);
  ledger.late.set(key, timer);
}

function retireUnclaimedTexture(ledger: TextureLedger, key: string): void {
  if (ledger.pool.holders(key) !== 0) return;
  if (!ledger.textures.exists(key)) return;
  releaseTextureWhenUnused(ledger.textures, ledger.anims, key);
}

/** Phaser Loader 的文件状态码：尚未开始、下载中、已下载待处理、处理中、失败。 */
const FILE_PENDING = 10;
const FILE_LOADING = 11;
const FILE_LOADED = 12;
const FILE_FAILED = 13;
const FILE_PROCESSING = 14;
/** 失败（16）与完成（17）才是终态；之前都算还在路上。 */
const FILE_ERRORED = 16;
function fileActive(file: Phaser.Loader.File | undefined): boolean {
  const state = loaderFileState(file) ?? FILE_PENDING;
  return state === FILE_LOADING || state === FILE_LOADED || state === FILE_PROCESSING;
}
/** 图集父对象 state 在收尾前恒为 FILE_PENDING，需检查子文件是否均不在加载态。 */
function fileFinished(file: Phaser.Loader.File | undefined): boolean {
  if (!file) return true;
  const parent = loaderMultiFile(file);
  const children = parent?.files;
  if (parent && Array.isArray(children)) {
    const state = loaderFileState(parent) ?? FILE_PENDING;
    if (state >= FILE_FAILED) return true;
    return !children.some(child => fileActive(child));
  }
  return !fileActive(file);
}

/**
 * 图集子文件是否全部到达终态（失败或完成）。
 *
 * 子文件只要还在待下载、下载或处理中就不算结束：此时释放纹理键会让下一次重试
 * 撞上 Phaser 的 `keyExists`，新的图片子文件被静默丢弃，图集永远差一个子文件。
 */
function fileGroupSettled(file: Phaser.Loader.File | undefined): boolean {
  if (!file) return true;
  const parent = loaderMultiFile(file);
  const children = parent?.files;
  if (parent && Array.isArray(children))
    return children.every(child => (loaderFileState(child) ?? FILE_PENDING) >= FILE_ERRORED);
  return (loaderFileState(file) ?? FILE_PENDING) >= FILE_ERRORED;
}

function finishWrite(ledger: TextureLedger, write: TextureWrite, retire: boolean): void {
  if (write.settled) return;
  write.settled = true;
  if (ledger.writes.get(write.key) === write) ledger.writes.delete(write.key);
  if (retire) retireUnclaimedTexture(ledger, write.key);
  write.resolve();
  write.round.touch();
}

function settleRound(ledger: TextureLedger, round: TextureWriteRound,
  kind: 'complete' | 'stalled' | 'destroy'): void {
  if (round.finished) return;
  round.finished = true;
  round.detach();
  let unsettled = 0;
  for (const write of round.writes) {
    if (write.settled) continue;
    unsettled++;
    if (kind !== 'complete') armLateWrite(ledger, write.key);
    finishWrite(ledger, write, true);
  }
  if (kind === 'stalled') recoverStalledLoader(round.scene);
  round.close();
  if (kind !== 'complete' && unsettled)
    globalThis.storyDiagnostics?.record(
      kind === 'stalled' ? 'texture-write-timeout' : 'texture-write-unobservable',
      { key: round.writes[0]!.key, keys: unsettled });
}

function ledgerFor(scene: Phaser.Scene): TextureLedger {
  let ledger = ledgers.get(scene.textures);
  if (ledger) return ledger;
  const textures = scene.textures, anims = scene.anims;
  const pool = new AssetPool(key => releaseTextureWhenUnused(textures, anims, key),
    key => cancelPendingTextureRemoval(textures, key));
  const created: TextureLedger = { textures, anims, pool, writes: new Map(), rounds: new Set(), late: new Map() };
  ledgers.set(textures, created);
  if (typeof textures.on === 'function') {
    const added = (key: string) => {
      const write = created.writes.get(key);
      if (write) { finishWrite(created, write, true); return; }
      const timer = created.late.get(key);
      if (!timer) return;
      clearTimeout(timer);
      created.late.delete(key);
      retireUnclaimedTexture(created, key);
    };
    textures.on('addtexture', added);
    created.detach = () => textures.off('addtexture', added);
  }
  return created;
}

function loaderCounts(scene: Phaser.Scene): Map<string, number> {
  let counts = activeLoaders.get(scene.textures);
  if (!counts) { counts = new Map(); activeLoaders.set(scene.textures, counts); }
  return counts;
}

function changeLoaders(scene: Phaser.Scene, keys: Iterable<string>, delta: 1 | -1): void {
  const counts = loaderCounts(scene);
  for (const key of keys) {
    const next = (counts.get(key) ?? 0) + delta;
    if (next > 0) counts.set(key, next); else counts.delete(key);
  }
}

/**
 * 已就绪的贴图再取一份租约，用于常驻资源与已生成的特效。
 *
 * 只接受**已经通过验收**的资源：缺纹理或缺帧时直接抛错。所有调用点都在加载完成之后，
 * 因此这里失败说明资源契约被破坏，应在加载期暴露，而不是等到播放动画时。
 */
export function retainLoadedSceneAssets(scene: Phaser.Scene,
  assets: Iterable<PendingAsset | string>): AssetLease {
  const keys: string[] = [];
  for (const asset of assets) {
    if (typeof asset === 'string') {
      if (!scene.textures.exists(asset)) throw new Error(`常驻资源尚未就绪：${asset}`);
      keys.push(asset);
      continue;
    }
    const gap = assetGap(scene, asset);
    if (gap) throw new Error(`常驻资源尚未就绪：${asset.key}（${gap === 'texture' ? '纹理未加载' : `缺少帧 ${gap.slice('frame:'.length)}`}）`);
    keys.push(asset.key);
  }
  return ledgerFor(scene).pool.acquire(keys);
}

async function inTextureQueue<T>(scene: Phaser.Scene, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const textures = scene.textures;
  const previous = textureQueues.get(textures) ?? Promise.resolve();
  let release!: () => void;
  const turn = new Promise<void>(resolve => { release = resolve; });
  textureQueues.set(textures, previous.then(() => turn));
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { abort(); return; }
      void previous.then(() => { signal.removeEventListener('abort', abort); resolve(); });
    });
    signal.throwIfAborted();
    return await work();
  } finally { release(); }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

function yieldBackgroundFrame(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (pageHidden()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let frameId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (frameId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      if (timerId !== undefined) clearTimeout(timerId);
      reject(signal.reason);
    };
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (typeof requestAnimationFrame === 'function') {
      frameId = requestAnimationFrame(() => finish());
    } else {
      timerId = setTimeout(finish, 0);
      unrefTimer(timerId);
    }
  });
}

type AssetGap = 'texture' | `frame:${string}`;

function assetGap(scene: Phaser.Scene, asset: PendingAsset): AssetGap | undefined {
  if (!scene.textures.exists(asset.key)) return 'texture';
  const texture = scene.textures.get(asset.key);
  if (asset.kind === 'atlas') {
    if (asset.frame && !texture.has(asset.frame)) return `frame:${asset.frame}`;
    for (const frame of asset.frames ?? []) if (!texture.has(frame)) return `frame:${frame}`;
    return undefined;
  }
  if (asset.kind !== 'spritesheet') return undefined;
  const end = asset.config.endFrame ?? -1;
  const count = end < 0 ? 1 : end - (asset.config.startFrame ?? 0) + 1;
  for (let frame = 0; frame < count; frame++) if (!texture.has(String(frame))) return `frame:${frame}`;
  return undefined;
}

/** 同一纹理键的图集页可能被不同动作引用不同帧；合并帧集合，其他字段必须一致。 */
export function mergePendingAsset(previous: PendingAsset, next: PendingAsset): PendingAsset {
  if (previous.kind === 'atlas' && next.kind === 'atlas' && previous.file === next.file && previous.atlas === next.atlas) {
    const frames = [...new Set([...(previous.frames ?? []), ...(next.frames ?? [])])].sort();
    return { ...previous, frames };
  }
  if (JSON.stringify(previous) !== JSON.stringify(next))
    throw new Error(`贴图键指向不同资源：${next.key}`);
  return previous;
}

/** 纹理和 spritesheet 帧都不缺才算已加载；用于静默重建前的 preflight。 */
export function missingSceneAssets(scene: Phaser.Scene, assets: readonly PendingAsset[]): PendingAsset[] {
  return assets.filter(asset => assetGap(scene, asset) !== undefined);
}

function removeTexture(anims: Phaser.Animations.AnimationManager, textures: Phaser.Textures.TextureManager, key: string): void {
  releaseEffectAnimations(anims, key);
  if (anims.exists(key)) anims.remove(key);
  if (textures.exists(key)) textures.remove(key);
}

function verifyAssets(scene: Phaser.Scene, assets: PendingAsset[]): void {
  const failures: string[] = [];
  for (const asset of assets) {
    const gap = assetGap(scene, asset);
    if (gap === 'texture') failures.push(`${asset.key} (${asset.file})：纹理未加载`);
    else if (gap) failures.push(`${asset.key} (${asset.file})：缺少帧 ${gap.slice('frame:'.length)}`);
  }
  if (failures.length) throw new Error('部分画面未能加载，请重试', { cause: new Error(failures.join('\n')) });
}

/**
 * 登记本批要下载的纹理键，并在文件落定、失败、场景关闭或兜底到期时结算。
 * 监听必须在 scene.load.start() 之前挂好：已完成的文件不会再补发事件。
 */
function registerTextureWrites(ledger: TextureLedger, scene: Phaser.Scene,
  assets: readonly PendingAsset[]): TextureWriteRound {
  let closeRound!: () => void;
  const round: TextureWriteRound = {
    scene,
    writes: [], byKey: new Map(), finished: false, detach: () => { }, touch: () => { },
    closed: new Promise<void>(resolve => { closeRound = resolve; }),
    close: () => closeRound(),
  };
  ledger.rounds.add(round);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  round.touch = () => {
    if (round.finished) return;
    if (deadline !== undefined) { clearTimeout(deadline); deadline = undefined; }
    if (pageHidden()) return;
    deadline = setTimeout(() => settleRound(ledger, round, 'stalled'), WRITE_DEADLINE_MS);
    unrefTimer(deadline);
  };
  /** 场景关闭后 Loader 不再发事件，只能看文件自己的状态：还在加载就继续等。 */
  const pollFiles = () => {
    if (round.finished) return;
    let open = 0;
    for (const write of round.writes) {
      if (write.settled) continue;
      if (fileFinished(write.file)) finishWrite(ledger, write, true);
      else open++;
    }
    if (open) return;
    round.finished = true;
    round.detach();
    round.close();
    globalThis.storyDiagnostics?.record('texture-write-unobservable',
      { key: round.writes[0]?.key, keys: round.writes.length });
  };
  const startPoll = () => {
    if (poll !== undefined) return;
    poll = setInterval(pollFiles, WRITE_POLL_MS);
    unrefTimer(poll);
  };
  for (const asset of assets) {
    let resolve!: () => void;
    const done = new Promise<void>(value => { resolve = value; });
    const write: TextureWrite = {
      key: asset.key, identity: downloadIdentity(asset), scene, round, settled: false, done, resolve
    };
    ledger.writes.set(asset.key, write);
    const late = ledger.late.get(asset.key);
    if (late) { clearTimeout(late); ledger.late.delete(asset.key); }
    round.writes.push(write);
    round.byKey.set(asset.key, write);
  }
  const load = scene.load;
  const settleKey = (key: string): void => {
    const write = round.byKey.get(key);
    if (write && !write.settled) finishWrite(ledger, write, true);
  };
  // Loader 只在真正接受文件时发 addfile；记下文件对象，场景关闭后靠它的 state 结算。
  const onAddFile = (key: string, _type: string, _loader: unknown, file: Phaser.Loader.File) => {
    const write = round.byKey.get(key);
    if (write && !write.settled) write.file = file;
  };
  const onProgress = () => {
    round.touch();
    kickLoader(load);
  };
  const onFileComplete = (key: string) => {
    settleKey(key);
    kickLoader(load);
  };
  const onLoadError = (file: Phaser.Loader.File | undefined) => {
    // 图集的图片和 JSON 是独立子文件：一个先报错时另一个可能仍在途。提前结算纹理键
    // 会让健康网络的重试撞上 Phaser 的 keyExists，丢掉新图片子文件，永远缺一半。
    if (file?.key && fileGroupSettled(file)) settleKey(file.key);
    kickLoader(load);
  };
  const onComplete = () => settleRound(ledger, round, 'complete');
  const onShutdown = () => startPoll();
  const onDestroy = () => settleRound(ledger, round, 'destroy');
  const onVisibility = () => {
    if (round.finished) return;
    if (pageHidden()) {
      if (deadline !== undefined) { clearTimeout(deadline); deadline = undefined; }
      return;
    }
    kickLoader(load);
    round.touch();
  };
  load.on('addfile', onAddFile);
  load.on('progress', onProgress);
  load.on('filecomplete', onFileComplete);
  load.on('loaderror', onLoadError);
  load.once('complete', onComplete);
  scene.events.once('shutdown', onShutdown);
  scene.events.once('destroy', onDestroy);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  round.touch();
  round.detach = () => {
    ledger.rounds.delete(round);
    load.off('addfile', onAddFile);
    load.off('progress', onProgress);
    load.off('filecomplete', onFileComplete);
    load.off('loaderror', onLoadError);
    load.off('complete', onComplete);
    scene.events.off('shutdown', onShutdown);
    scene.events.off('destroy', onDestroy);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    if (deadline !== undefined) { clearTimeout(deadline); deadline = undefined; }
    if (poll !== undefined) { clearInterval(poll); poll = undefined; }
  };
  return round;
}

async function waitForTextureWrites(ledger: TextureLedger, keys: readonly string[],
  signal: AbortSignal, report: (value: number) => void): Promise<void> {
  const writes = keys.map(key => ledger.writes.get(key))
    .filter((write): write is TextureWrite => write !== undefined && !write.settled);
  if (!writes.length) return;
  const sources = new Set<Phaser.Loader.LoaderPlugin>();
  const onProgress = (value: number) => report(value);
  for (const write of writes) {
    const load = write.scene?.load;
    if (!load || typeof load.on !== 'function' || sources.has(load)) continue;
    sources.add(load);
    load.on('progress', onProgress);
  }
  try {
    await abortable(Promise.all(writes.map(write => write.done)), signal);
  } finally {
    for (const load of sources) load.off('progress', onProgress);
  }
}

async function writeFreeAssets(ledger: TextureLedger, scene: Phaser.Scene, needed: readonly PendingAsset[],
  progress: (value: number) => void, signal: AbortSignal): Promise<string[]> {
  const free: PendingAsset[] = [];
  const blocked: string[] = [];
  for (const asset of needed) {
    const write = ledger.writes.get(asset.key);
    if (!write) { free.push(asset); continue; }
    if (write.identity !== downloadIdentity(asset))
      throw new Error(`贴图键指向不同资源：${asset.key}`);
    blocked.push(asset.key);
  }
  for (const asset of free) {
    if (assetGap(scene, asset) === 'texture') continue;
    const holders = ledger.pool.holders(asset.key);
    const loading = loaderCounts(scene).get(asset.key) ?? 0;
    if (holders !== 1 && holders !== loading)
      throw new Error(`贴图 ${asset.key} 仍被其他租约持有，无法补齐缺失帧`);
    removeTexture(scene.anims, scene.textures, asset.key);
  }
  if (!free.length) return blocked;
  const round = registerTextureWrites(ledger, scene, free);
  await new Promise<void>((resolve, reject) => {
    const clean = () => { scene.load.off('progress', progress); scene.load.off('complete', complete); signal.removeEventListener('abort', cancelled); };
    const cancelled = () => { clean(); reject(signal.reason); };
    const complete = () => { clean(); resolve(); };
    scene.load.on('progress', progress); scene.load.once('complete', complete); signal.addEventListener('abort', cancelled, { once: true });
    // Loader 在已经关闭时 start() 会静默 no-op，永远等不到 complete；写入结算时也要放行，
    // 后面的缺口复查会给出明确失败，而不是把整条纹理队列卡死。
    void round.closed.then(() => { clean(); resolve(); });
    try {
      for (const asset of free) {
        if (asset.kind === 'image') scene.load.image(asset.key, versionedAsset(asset.file));
        else if (asset.kind === 'spritesheet') scene.load.spritesheet(asset.key, versionedAsset(asset.file), asset.config);
        else scene.load.atlas(asset.key, versionedAsset(asset.file), versionedAsset(asset.atlas));
      }
      scene.load.start();
    } catch (error) {
      clean();
      settleRound(ledger, round, 'complete');
      throw error;
    }
  });
  settleRound(ledger, round, 'complete');
  return blocked;
}

export async function loadSceneAssets(scene: Phaser.Scene, assets: PendingAsset[], options: SceneAssetOptions = {}): Promise<AssetLease> {
  const { progress = () => { }, signal, lifetime = 'scene', background = false } = options;
  const retain = lifetime === 'manual';
  signal?.throwIfAborted();
  const ledger = ledgerFor(scene);
  const pool = ledger.pool;
  const byKey = new Map<string, PendingAsset>();
  for (const asset of assets) {
    const previous = byKey.get(asset.key);
    if (previous) { byKey.set(asset.key, mergePendingAsset(previous, asset)); continue; }
    byKey.set(asset.key, asset);
  }
  const unique = [...byKey.values()];
  const keys = unique.map(asset => asset.key);
  if (unique.every(asset => assetGap(scene, asset) === undefined)) {
    const ownership = pool.acquire(keys);
    const lease = { release: () => { scene.events.off('shutdown', lease.release); ownership.release(); } };
    let closed = false;
    const shutdown = () => { closed = true; };
    scene.events.once('shutdown', shutdown);
    try {
      progress(1);
      signal?.throwIfAborted();
      if (closed) throw new DOMException('场景已关闭', 'AbortError');
      if (!retain) scene.events.once('shutdown', lease.release);
      return lease;
    } catch (error) { lease.release(); throw error; }
    finally { scene.events.off('shutdown', shutdown); }
  }
  const host = textureLoaders.get(scene.textures);
  if (!host) throw new Error('图片加载场景尚未登记');
  changeLoaders(scene, keys, 1);
  const ownership = pool.acquire(keys);
  const lease = { release: () => { scene.events.off('shutdown', lease.release); ownership.release(); } };
  const controller = new AbortController();
  const shutdown = () => controller.abort(new DOMException('场景已关闭', 'AbortError'));
  scene.events.once('shutdown', shutdown);
  host.events.once('destroy', shutdown);
  if (host !== scene) host.events.once('shutdown', shutdown);
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  let reported = -1;
  const report = (value: number) => {
    if (!(value > reported)) return;
    reported = value;
    progress(value);
  };
  try {
    if (background) {
      let completed = unique.filter(asset => assetGap(scene, asset) === undefined).length;
      for (let index = 0; index < unique.length; index++) {
        const target = unique[index]!;
        if (assetGap(scene, target) === undefined) continue;
        const reportSlice = (value: number) => report((completed + value) / unique.length);
        for (let pass = 0; ; pass++) {
          const blocked = await inTextureQueue(scene, controller.signal, async () => {
            controller.signal.throwIfAborted();
            if (assetGap(scene, target) === undefined) return [];
            return writeFreeAssets(ledger, host, [target], reportSlice, controller.signal);
          });
          if (!blocked.length) break;
          if (pass >= 2) throw new Error(`贴图 ${blocked[0]} 仍在写入中`);
          await waitForTextureWrites(ledger, blocked, controller.signal, reportSlice);
        }
        completed += 1;
        report(completed / unique.length);
        if (unique.slice(index + 1).some(asset => assetGap(scene, asset) !== undefined)) {
          await yieldBackgroundFrame(controller.signal);
        }
      }
    } else {
      for (let pass = 0; ; pass++) {
        const blocked = await inTextureQueue(scene, controller.signal, async () => {
          controller.signal.throwIfAborted();
          const needed = unique.filter(asset => assetGap(scene, asset) !== undefined);
          if (!needed.length) return [];
          return writeFreeAssets(ledger, host, needed, report, controller.signal);
        });
        if (!blocked.length) break;
        if (pass >= 2) throw new Error(`贴图 ${blocked[0]} 仍在写入中`);
        await waitForTextureWrites(ledger, blocked, controller.signal, report);
      }
    }
    controller.signal.throwIfAborted();
    report(1);
    controller.signal.throwIfAborted();
    // Phaser 的图片解码失败不发 loaderror；complete 也不保证纹理和帧已入库。
    verifyAssets(scene, unique);
    scene.events.off('shutdown', shutdown);
    if (!retain) scene.events.once('shutdown', lease.release);
    return lease;
  } catch (error) {
    if (!controller.signal.aborted) globalThis.storyDiagnostics?.record('asset-load-error',
      { error, files: unique.map(asset => ({ key: asset.key, file: asset.file })) });
    scene.events.off('shutdown', shutdown); lease.release(); throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    host.events.off('destroy', shutdown);
    if (host !== scene) host.events.off('shutdown', shutdown);
    changeLoaders(scene, keys, -1);
  }
}
