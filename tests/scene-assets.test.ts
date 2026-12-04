import test from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type Phaser from 'phaser';
import { installTextureLoader, loadSceneAssets, missingSceneAssets, retainLoadedSceneAssets } from '../src/rendering/scene-assets.ts';
import type { PendingAsset } from '../src/rendering/scene-assets.ts';

const asset: PendingAsset = { kind: 'spritesheet', key: 'skill-effect', file: 'assets/effect.png', config: { frameWidth: 8, frameHeight: 8, endFrame: 2 } };
const diagnostic = (pattern: RegExp) => (error: unknown) => error instanceof Error && pattern.test(String(error.cause));

function setup() {
  const events = new EventEmitter();
  const textureEvents = new EventEmitter();
  const frames = new Map<string, Set<string | number>>();
  const textureObjects = new Map<string, { has(frame: string): boolean }>();
  const removed: string[] = [];
  /** 模拟 Phaser.Loader.File：state 10 未开始、11 加载中、17 完成、16 失败。 */
  const files = new Map<string, { key: string; state: number }>();
  /** 与 Phaser 一致：同一个键第二次写入只报错、不覆盖、不发 addtexture。 */
  const duplicateWrites: string[] = [];
  const queued: (PendingAsset & { dropImage?: boolean })[] = [];
  let starts = 0;
  let outcome: 'success' | 'decode-error' | 'network-error' | 'missing-frame' | 'pending' | 'atlas-json-error' = 'success';
  /** 图集的图片子文件仍在 Phaser 下载队列里；重试提交同键图集时会被 keyExists 丢掉。 */
  const atlasImages = new Map<string, { key: string; type: string; state: number }>();
  const imageInFlight = new Set<string>();
  const textureFor = (key: string) => {
    let texture = textureObjects.get(key);
    if (!texture) {
      texture = { has: (frame: string) => {
        const values = frames.get(key)!;
        return values.has(frame) || values.has(Number(frame));
      } };
      textureObjects.set(key, texture);
    }
    return texture;
  };
  const addTexture = (key: string, values: Set<string | number> = new Set([0, 1, 2])): boolean => {
    if (frames.has(key)) { duplicateWrites.push(key); return false; }
    frames.set(key, values);
    textureFor(key);
    textureEvents.emit('addtexture', key);
    return true;
  };
  const load = Object.assign(new EventEmitter(), {
    spritesheet: (key: string, file: string, config: Phaser.Types.Loader.FileTypes.ImageFrameConfig) =>
      queued.push({ kind: 'spritesheet', key, file, config }),
    image: (key: string, file: string) => queued.push({ kind: 'image', key, file }),
    atlas: (key: string, file: string, atlas: string) =>
      queued.push({ kind: 'atlas', key, file, atlas, dropImage: imageInFlight.has(key) }),
    start: () => {
      starts++;
      const batch = queued.splice(0).map(asset => {
        // 图集是 MultiFile：Loader 实际接受的是图片和 JSON 两个子文件，父对象自己一直是 FILE_PENDING。
        const image = { key: asset.key, type: 'image', state: 11 };
        const json = { key: asset.key, type: 'json', state: 11 };
        const dropImage = asset.kind === 'atlas' && asset.dropImage === true;
        // Phaser 的 keyExists 按「类型 + 键」判重：旧图片仍在途时，新图集的图片子文件会被静默丢弃。
        const added = asset.kind === 'atlas'
          ? (dropImage ? [json] : [image, json])
          : [{ key: asset.key, type: asset.kind, state: 11 }];
        const parent = asset.kind === 'atlas' ? { key: asset.key, state: 10, files: [image, json] } : undefined;
        for (const child of added) (child as { multiFile?: unknown }).multiFile = parent;
        const file = added[added.length - 1]!;
        files.set(asset.key, file);
        // Loader 接受文件时发 addfile；场景关闭后实现靠这些对象的状态判断是否还在路上。
        for (const child of added) load.emit('addfile', child.key, asset.kind, load, child);
        if (asset.kind === 'atlas' && !dropImage) {
          atlasImages.set(asset.key, image);
          imageInFlight.add(asset.key);
        }
        return { asset, file, added, image, json, parent, dropImage };
      });
      queueMicrotask(() => {
        if (outcome === 'pending') return;
        for (const item of batch) {
          const { asset, file, added, json, parent, dropImage } = item;
          if (asset.kind === 'atlas' && !dropImage && outcome === 'atlas-json-error') {
            // JSON 先失败，图片子文件仍在下载：Loader 不会给图集发 filecomplete。
            json.state = 16;
            load.emit('loaderror', json);
            continue;
          }
          if (outcome === 'network-error') {
            for (const child of added) child.state = 16;
            atlasImages.delete(asset.key); imageInFlight.delete(asset.key);
            load.emit('loaderror', file); continue;
          }
          if (outcome === 'decode-error') {
            for (const child of added) child.state = 16;
            atlasImages.delete(asset.key); imageInFlight.delete(asset.key);
            continue;
          }
          for (const child of added) child.state = 17; // FILE_COMPLETE
          if (dropImage) continue; // 图片子文件被丢弃，图集差一半，不会写入纹理库
          if (parent) parent.state = 20; // FILE_PENDING_DESTROY
          atlasImages.delete(asset.key); imageInFlight.delete(asset.key);
          if (asset.kind === 'atlas') addTexture(asset.key, new Set(outcome === 'success' ? ['frame-a', 'frame-b'] : ['frame-a']));
          else addTexture(asset.key, new Set(outcome === 'success' ? [0, 1, 2] : [0, 2]));
          // Phaser 在写进纹理库之后才发 filecomplete。
          load.emit('filecomplete', asset.key, asset.kind);
        }
        // 图片子文件仍在下载时 Loader 不会结束，等测试手动完成它。
        if (imageInFlight.size > 0) return;
        // Phaser's decode failure reaches complete without loaderror or a failed count.
        load.emit('complete', load, 0, 0);
      });
    }
  });
  const scene = {
    events, load,
    textures: {
      on: textureEvents.on.bind(textureEvents),
      off: textureEvents.off.bind(textureEvents),
      exists: (key: string) => frames.has(key),
      get: textureFor,
      remove: (key: string) => { removed.push(key); frames.delete(key); textureObjects.delete(key); }
    },
    anims: { exists: () => false, remove: () => {} }
  } as unknown as Phaser.Scene;
  const detach = installTextureLoader(scene);
  /** 完成图集里仍在下载的图片子文件：Loader 至此才结束，且不会补发 filecomplete。 */
  const completeAtlasImage = (key: string): boolean => {
    const image = atlasImages.get(key);
    if (!image) return false;
    atlasImages.delete(key);
    imageInFlight.delete(key);
    image.state = 17;
    load.emit('complete', load, 0, 0);
    return true;
  };
  return { scene, events, load, frames, detach, textureEvents, files, removed, duplicateWrites, queued, starts: () => starts,
    outcome: (next: typeof outcome) => { outcome = next; }, addTexture, completeAtlasImage };
}

test('decode failure rejects with the asset key and path, then retry can acquire and release it', async () => {
  const run = setup(); run.outcome('decode-error');
  await assert.rejects(loadSceneAssets(run.scene, [asset], { progress: () => {} }), diagnostic(/skill-effect.*assets\/effect\.png/));
  assert.equal(run.events.listenerCount('shutdown'), 0);
  assert.deepEqual(run.load.eventNames(), []);
  run.outcome('success');
  const lease = await loadSceneAssets(run.scene, [asset], { progress: () => {} });
  lease.release(); lease.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('missing middle frames reject both fresh and cached sprite sheets', async () => {
  for (const cached of [false, true]) {
    const run = setup(); run.outcome('missing-frame');
    if (cached) run.frames.set(asset.key, new Set([0, 2]));
    await assert.rejects(loadSceneAssets(run.scene, [asset], { progress: () => {} }), diagnostic(/skill-effect.*帧 1/));
    assert.equal(run.starts(), 1, '预检判缺时必须真的进入 loader');
    assert.equal(run.frames.size, 0);
    assert.equal(run.events.listenerCount('shutdown'), 0);
  }
});

test('cached sprite sheet with missing frames is rebuilt instead of skipped', async () => {
  const run = setup();
  run.frames.set(asset.key, new Set([0, 2]));
  assert.equal(missingSceneAssets(run.scene, [asset]).length, 1, '预检按帧判断');
  const lease = await loadSceneAssets(run.scene, [asset], { progress: () => {} });
  assert.equal(run.starts(), 1, '残帧缓存必须重新加载');
  assert.deepEqual([...run.frames.get(asset.key)!], [0, 1, 2]);
  assert.equal(missingSceneAssets(run.scene, [asset]).length, 0);
  lease.release();
  assert.deepEqual(run.removed, [asset.key, asset.key], '重建时删旧纹理，租约释放时删新纹理');
});

test('a residual texture held by another lease is not rebuilt', async () => {
  const run = setup();
  const held = await loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual' });
  run.frames.set(asset.key, new Set([0, 2]));
  await assert.rejects(loadSceneAssets(run.scene, [asset], { progress: () => {} }), /仍被其他租约持有/);
  assert.deepEqual([...run.frames.get(asset.key)!], [0, 2], '共享纹理不能删');
  assert.equal(run.removed.includes(asset.key), false);
  held.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('valid cached assets stay alive until the last lease is released', async () => {
  const run = setup();
  const first = await loadSceneAssets(run.scene, [asset, asset], { progress: () => {} });
  const second = await loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual' });
  assert.equal(run.queued.length, 0);
  run.events.emit('shutdown');
  assert.equal(run.frames.size, 1);
  first.release(); second.release(); second.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('simultaneous requests on one scene share a loader batch and retain independent leases', async () => {
  const run = setup();
  const [first, second] = await Promise.all([
    loadSceneAssets(run.scene, [asset], { progress: () => {} }),
    loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual' })
  ]);
  assert.equal(run.starts(), 1);
  first.release();
  assert.equal(run.frames.size, 1);
  second.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('scenes sharing one texture manager register a key only once', async () => {
  const run = setup();
  let otherStarts = 0;
  const otherLoad = Object.assign(new EventEmitter(), {
    image() {}, spritesheet() {}, start() { otherStarts++; }
  });
  const otherScene = { ...run.scene, events: new EventEmitter(), load: otherLoad } as unknown as Phaser.Scene;
  const [first, second] = await Promise.all([
    loadSceneAssets(run.scene, [asset], { progress: () => {} }),
    loadSceneAssets(otherScene, [asset], { progress: () => {} })
  ]);
  assert.equal(run.starts(), 1);
  assert.equal(otherStarts, 0, '同一纹理库已有加载在排队，另一个场景不应再启动 loader');
  assert.deepEqual(run.duplicateWrites, [], '同一个纹理键只允许写一次');
  first.release(); second.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('network failure and shutdown clean up loading listeners and ownership', async () => {
  const network = setup(); network.outcome('network-error');
  await assert.rejects(loadSceneAssets(network.scene, [asset], { progress: () => {} }), diagnostic(/skill-effect/));
  assert.deepEqual(network.load.eventNames(), []);
  const cancelled = setup(); cancelled.outcome('pending');
  const pending = loadSceneAssets(cancelled.scene, [asset], { progress: () => {} });
  cancelled.events.emit('shutdown');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cancelled.events.listenerCount('shutdown'), 0);
  cancelled.load.emit('complete', cancelled.load, 0, 0);
  assert.deepEqual(cancelled.load.eventNames(), []);
});

test('an explicit prefetch cancellation releases late textures without stopping the host scene', async () => {
  const run = setup(); run.outcome('pending');
  const controller = new AbortController();
  const pending = loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual', signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(run.addTexture(asset.key), true);
  assert.equal(run.frames.has(asset.key), false);
  assert.deepEqual(run.duplicateWrites, []);
});

test('cancelling a queued request does not wait for another download', async () => {
  const run = setup(); run.outcome('pending');
  const firstController = new AbortController();
  const first = loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual', signal: firstController.signal });
  await new Promise(resolve => setImmediate(resolve));
  const secondController = new AbortController();
  const second = loadSceneAssets(run.scene, [{ kind: 'image', key: 'other', file: 'other.png' }], { progress: () => {}, lifetime: 'manual', signal: secondController.signal });
  secondController.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(run.starts(), 1);
  firstController.abort();
  await assert.rejects(first, { name: 'AbortError' });
});

test('cancelled loading removes a texture that arrives after the lease is released', async () => {
  const run = setup(); run.outcome('pending');
  const pending = loadSceneAssets(run.scene, [asset], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(run.addTexture(asset.key), true);
  assert.equal(run.frames.has(asset.key), false, '迟到纹理没有新租约时应立即删除');
  assert.ok(run.removed.includes(asset.key));
  assert.deepEqual(run.duplicateWrites, []);
  run.outcome('success');
  const lease = await loadSceneAssets(run.scene, [asset], { progress: () => {} });
  assert.equal(run.starts(), 2);
  assert.equal(run.frames.has(asset.key), true);
  lease.release();
  assert.equal(run.frames.has(asset.key), false);
});

test('a request for a key already being written waits and adopts that write', async () => {
  const run = setup(); run.outcome('pending');
  const pending = loadSceneAssets(run.scene, [asset], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(pending, { name: 'AbortError' });
  run.outcome('success');
  let settled = false;
  const waiting = loadSceneAssets(run.scene, [asset], { progress: () => {} }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '旧文件还没落定时，新请求不能自己再开一次下载');
  assert.equal(run.starts(), 1, '同一个纹理键不新开写入代');
  assert.equal(run.addTexture(asset.key), true);
  const lease = await waiting;
  assert.equal(run.duplicateWrites.length, 0, '同一个纹理键只允许写一次');
  assert.equal(run.frames.has(asset.key), true, '新租约接管的是这次写入的纹理');
  lease.release();
  assert.equal(run.frames.has(asset.key), false);
});

test('atlas assets load with string frames and verify their sentinel frame', async () => {
  const atlas: PendingAsset = { kind: 'atlas', key: 'props-atlas:0', file: 'assets/props/atlas/props-0.png',
    atlas: 'assets/props/atlas/props-0.json', frame: 'frame-a' };
  const run = setup();
  assert.equal(missingSceneAssets(run.scene, [atlas]).length, 1);
  run.frames.set(atlas.key, new Set(['frame-b']));
  assert.equal(missingSceneAssets(run.scene, [atlas]).length, 1, '哨兵帧缺失必须重新加载');
  const lease = await loadSceneAssets(run.scene, [atlas], { progress: () => {} });
  assert.equal(missingSceneAssets(run.scene, [atlas]).length, 0);
  assert.equal(run.queued.length, 0);
  lease.release();
  assert.deepEqual(run.removed, [atlas.key, atlas.key], '哨兵帧缺失时先删旧纹理，释放时再删新纹理');
});

test('concurrent loaders can repair one damaged atlas texture without one failing', async () => {
  const atlas: PendingAsset = { kind: 'atlas', key: 'props-atlas:0', file: 'assets/props/atlas/props-0.png',
    atlas: 'assets/props/atlas/props-0.json', frame: 'frame-a' };
  const run = setup();
  run.frames.set(atlas.key, new Set(['frame-b']));
  const [first, second] = await Promise.all([
    loadSceneAssets(run.scene, [atlas], { progress: () => {} }),
    loadSceneAssets(run.scene, [atlas], { progress: () => {} })
  ]);
  assert.equal(missingSceneAssets(run.scene, [atlas]).length, 0);
  first.release(); second.release();
  assert.deepEqual(run.removed, [atlas.key, atlas.key], '只删一次旧缓存，最后释放一次新纹理');
});

test('retaining assets verifies textures and frames before taking a lease', () => {
  const run = setup();
  assert.throws(() => retainLoadedSceneAssets(run.scene, [asset]), /常驻资源尚未就绪：skill-effect/);
  run.frames.set(asset.key, new Set([0, 2]));
  assert.throws(() => retainLoadedSceneAssets(run.scene, [asset]), /缺少帧 1/);
  run.frames.set(asset.key, new Set([0, 1, 2]));
  const lease = retainLoadedSceneAssets(run.scene, [asset]);
  lease.release();
  assert.deepEqual(run.removed, [asset.key]);
});

test('ready and empty asset requests finish while an unrelated download is still pending', async () => {
  const run = setup(); run.outcome('pending');
  const unrelated = { kind: 'image' as const, key: 'far-map', file: 'far-map.png' };
  const downloading = loadSceneAssets(run.scene, [unrelated], { progress: () => {}, lifetime: 'manual' });
  await new Promise(resolve => setImmediate(resolve));
  run.frames.set(asset.key, new Set([0, 1, 2]));
  const otherScene = { ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene;
  let ready = false, empty = false;
  const cached = loadSceneAssets(otherScene, [asset], { progress: () => {}, lifetime: 'manual' }).then(lease => { ready = true; return lease; });
  const noAssets = loadSceneAssets(otherScene, [], { progress: () => {} }).then(lease => { empty = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, true, '已经齐全的贴图不等远图下载'); assert.equal(empty, true);
  assert.equal(run.starts(), 1);
  run.frames.set(unrelated.key, new Set([0])); run.load.emit('complete');
  const leases = await Promise.all([downloading, cached, noAssets]);
  for (const lease of leases) lease.release();
  assert.equal(run.frames.size, 0);
});

test('missing frames still wait for the writer queue before repairing the texture', async () => {
  const run = setup(); run.outcome('pending');
  const unrelated = { kind: 'image' as const, key: 'far-map', file: 'far-map.png' };
  const downloading = loadSceneAssets(run.scene, [unrelated], { progress: () => {}, lifetime: 'manual' });
  await new Promise(resolve => setImmediate(resolve));
  run.frames.set(asset.key, new Set([0, 2]));
  let repaired = false;
  const repairing = loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual' }).then(lease => { repaired = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(repaired, false); assert.equal(run.starts(), 1); assert.deepEqual([...run.frames.get(asset.key)!], [0, 2]);
  run.frames.set(unrelated.key, new Set([0])); run.outcome('success'); run.load.emit('complete');
  const leases = await Promise.all([downloading, repairing]);
  assert.equal(repaired, true); assert.equal(run.starts(), 2);
  for (const lease of leases) lease.release();
});

test('a late texture still drawn by a visible scene is retired after the reference disappears', async () => {
  const run = setup();
  const drawn = { type: 'Sprite', visible: true, frame: { texture: { key: asset.key } } };
  const frameEvents = new EventEmitter();
  const visible = { sys: { isVisible: () => true, settings: { key: 'world' } }, children: { list: [drawn] } };
  (run.scene.textures as unknown as { game: unknown }).game = { scene: { scenes: [visible] }, events: frameEvents };
  run.outcome('pending');
  const controller = new AbortController();
  const pending = loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual', signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(run.addTexture(asset.key), true);
  assert.equal(run.frames.has(asset.key), true, '画面还在引用时不能删');
  visible.children.list = [];
  frameEvents.emit('postrender');
  assert.equal(run.frames.has(asset.key), false, '引用消失后在帧后检查里补删');
});

test('a different file for a key already being written is rejected without a second download', async () => {
  const run = setup(); run.outcome('pending');
  const controller = new AbortController();
  const first = loadSceneAssets(run.scene, [asset], { progress: () => {}, lifetime: 'manual', signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  const other = { ...asset, file: 'assets/other.png' };
  await assert.rejects(loadSceneAssets(run.scene, [other], { progress: () => {} }), /贴图键指向不同资源/);
  assert.equal(run.starts(), 1, '冲突时不能启动第二次下载');
  run.addTexture(asset.key);
  assert.equal(run.frames.has(asset.key), false);
});

test('shutdown keeps the key blocked while the file is still in flight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = setup(); run.outcome('pending');
  const first = loadSceneAssets(run.scene, [asset], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(first, { name: 'AbortError' });
  run.outcome('success');
  let settled = false;
  const waiting = loadSceneAssets(run.scene, [asset], { progress: () => {} }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '文件还在路上时，5 秒不能放行第二次写入');
  assert.equal(run.starts(), 1, '同一个键始终只有一个写入代');
  run.files.get(asset.key)!.state = 16;
  t.mock.timers.tick(200);
  await new Promise(resolve => setImmediate(resolve));
  const lease = await waiting;
  assert.equal(run.starts(), 2, '旧文件结束后新请求正常下载');
  lease.release();
});

test('shutdown keeps an atlas key blocked until all of its child files finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const atlas: PendingAsset = { kind: 'atlas', key: 'props-atlas:0', file: 'assets/props/atlas/props-0.png',
    atlas: 'assets/props/atlas/props-0.json', frame: 'frame-a' };
  const run = setup(); run.outcome('pending');
  const first = loadSceneAssets(run.scene, [atlas], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(first, { name: 'AbortError' });
  run.outcome('success');
  let settled = false;
  const waiting = loadSceneAssets(run.scene, [atlas], { progress: () => {} }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  const file = run.files.get(atlas.key) as unknown as { multiFile: { state: number; files: { state: number }[] } };
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '图集还有子文件在路上时不能放行');
  file.multiFile.files[0]!.state = 17;
  t.mock.timers.tick(200);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '只完成一个子文件仍不算结束');
  file.multiFile.files[1]!.state = 17;
  file.multiFile.state = 20;
  run.addTexture(atlas.key, new Set(['frame-a', 'frame-b']));
  const lease = await waiting;
  assert.equal(settled, true);
  lease.release();
});

test('an atlas keeps its key reserved until the other child file finishes, so a retry loads both', async () => {
  const atlas: PendingAsset = { kind: 'atlas', key: 'props-atlas:0', file: 'assets/props/atlas/props-0.png',
    atlas: 'assets/props/atlas/props-0.json', frame: 'frame-a' };
  const run = setup(); run.outcome('atlas-json-error');
  const controller = new AbortController();
  const first = loadSceneAssets(run.scene, [atlas], { lifetime: 'manual', signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  run.outcome('success');
  let settled = false;
  const retry = loadSceneAssets(run.scene, [atlas], { lifetime: 'manual' }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '旧 webp 仍在途时新请求不能重复提交图集');
  assert.equal(run.starts(), 1, '健康网络重试必须等旧图片子文件结束');

  assert.equal(run.completeAtlasImage(atlas.key), true);
  const lease = await retry;
  assert.equal(run.starts(), 2, '旧 webp 结束后才提交新图集');
  assert.equal(missingSceneAssets(run.scene, [atlas]).length, 0);
  assert.deepEqual(run.duplicateWrites, []);
  lease.release();
  assert.equal(run.frames.has(atlas.key), false);
});

test('a texture that lands after the write timed out is retired', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = setup(); run.outcome('pending');
  const pending = loadSceneAssets(run.scene, [asset], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(pending, { name: 'AbortError' });
  t.mock.timers.tick(35000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.addTexture(asset.key), true);
  assert.equal(run.frames.has(asset.key), false, '停摆后落地的旧文件没有租约，应被迟到登记回收');
});

test('a write that never settles stops blocking the key after the fallback deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = setup(); run.outcome('pending');
  const first = loadSceneAssets(run.scene, [asset], { progress: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  run.events.emit('shutdown');
  await assert.rejects(first, { name: 'AbortError' });
  run.outcome('success');
  let settled = false;
  const waiting = loadSceneAssets(run.scene, [asset], { progress: () => {} }).then(lease => { settled = true; return lease; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, '兜底到期前一直等这次写入');
  t.mock.timers.tick(35000);
  const lease = await waiting;
  assert.equal(settled, true);
  assert.equal(run.starts(), 2, '到期后允许重新下载');
  assert.deepEqual(run.duplicateWrites, [], '旧文件没有落地，不存在重复写入');
  lease.release();
});

test('a fixed host survives consumer shutdown and hands the existing write to another consumer', async () => {
  const run = setup(); run.outcome('pending');
  const consumer = () => ({ ...run.scene, events: new EventEmitter(),
    load: { start() { throw new Error('consumer loader must stay unused'); } } } as unknown as Phaser.Scene);
  const firstConsumer = consumer(), nextConsumer = consumer();
  const first = loadSceneAssets(firstConsumer, [asset]);
  await new Promise(resolve => setImmediate(resolve));
  firstConsumer.events.emit('shutdown');
  await assert.rejects(first, { name: 'AbortError' });
  const next = loadSceneAssets(nextConsumer, [asset]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.starts(), 1);
  assert.equal(run.events.listenerCount('shutdown') > 0, true, '宿主仍观察在途文件');
  run.files.get(asset.key)!.state = 17;
  run.addTexture(asset.key);
  run.load.emit('complete');
  const lease = await next;
  assert.equal(run.frames.has(asset.key), true);
  assert.deepEqual(run.duplicateWrites, []);
  nextConsumer.events.emit('shutdown');
  assert.equal(run.frames.has(asset.key), false);
  lease.release();
});

test('a fixed host retires a late result after its only consumer cancels', async () => {
  const run = setup(); run.outcome('pending');
  const consumer = { ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene;
  const controller = new AbortController();
  const pending = loadSceneAssets(consumer, [asset], { lifetime: 'manual', signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(run.addTexture(asset.key), true);
  run.load.emit('complete');
  assert.equal(run.frames.has(asset.key), false);
  assert.deepEqual(run.load.eventNames(), []);
  assert.equal(run.events.listenerCount('shutdown'), 0);
});

test('cancelling from the final progress callback rejects both cached and downloaded leases', async () => {
  for (const cached of [false, true]) {
    const run = setup();
    if (cached) run.addTexture(asset.key);
    const controller = new AbortController();
    await assert.rejects(loadSceneAssets(run.scene, [asset], { lifetime: 'manual', signal: controller.signal,
      progress: value => { if (value === 1) controller.abort(); } }), { name: 'AbortError' });
    assert.equal(run.frames.has(asset.key), false, '未交付的使用权必须归还');
    assert.equal(run.events.listenerCount('shutdown'), 0);
  }
});

test('stopping the fixed host cancels its consumers and releases write listeners', async () => {
  const run = setup(); run.outcome('pending');
  const consumer = { ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene;
  const pending = loadSceneAssets(consumer, [asset]);
  await new Promise(resolve => setImmediate(resolve));
  run.events.once('shutdown', run.detach);
  run.events.emit('shutdown');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(run.load.eventNames(), []);
  assert.equal(run.textureEvents.listenerCount('addtexture'), 0);
  assert.equal(consumer.events.listenerCount('shutdown'), 0);
});


test('game destruction without shutdown cancels requests and detaches the actual loader scene', async () => {
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'phaser' ? { url: 'data:text/javascript,export default {Scene:class{}}', shortCircuit: true } : next(specifier, context);
  } });
  let Loader: typeof import('../src/scenes/texture-loader-scene.ts').TextureLoaderScene;
  try { ({ TextureLoaderScene: Loader } = await import('../src/scenes/texture-loader-scene.ts')); }
  finally { hook.deregister(); }
  const run = setup(); run.detach(); run.outcome('pending');
  const host = Object.assign(new Loader(), run.scene);
  host.create();
  const consumer = { ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene;
  const pending = loadSceneAssets(consumer, [asset]);
  await new Promise(resolve => setImmediate(resolve));
  host.events.emit('destroy');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(run.load.eventNames(), []);
  assert.deepEqual(host.events.eventNames(), []);
  assert.equal(run.textureEvents.listenerCount('addtexture'), 0);
  assert.equal(consumer.events.listenerCount('shutdown'), 0);
  await assert.rejects(loadSceneAssets(consumer, [asset]), /图片加载场景尚未登记/);
});

test('loader queue advances on file completion without waiting for animation frame updates', async () => {
  const run = setup();
  const batch: PendingAsset[] = Array.from({ length: 8 }, (_, index) => ({
    kind: 'image',
    key: `icon-${index}`,
    file: `assets/icon-${index}.png`,
  }));
  const pending: PendingAsset[] = [];
  let loading = false;
  let updateCalls = 0;
  const maxParallel = 2;
  const inflight = new Set<PendingAsset>();

  const drain = () => {
    while (loading && pending.length > 0 && inflight.size < maxParallel) {
      const next = pending.shift()!;
      inflight.add(next);
      queueMicrotask(() => {
        inflight.delete(next);
        run.addTexture(next.key, new Set([0]));
        run.load.emit('progress', 1 - (pending.length + inflight.size) / batch.length);
        run.load.emit('filecomplete', next.key, 'image');
        if (pending.length === 0 && inflight.size === 0) {
          loading = false;
          run.load.emit('complete', run.load, 0, 0);
        }
      });
    }
  };

  Object.assign(run.load, {
    image: (key: string, file: string) => pending.push({ kind: 'image', key, file }),
    isLoading: () => loading,
    update: () => { updateCalls++; drain(); },
    start: () => { loading = true; drain(); },
  });

  const lease = await loadSceneAssets(run.scene, batch, { lifetime: 'manual' });
  assert.equal(updateCalls, 3, '每批并发完成的多次同步 progress/filecomplete 事件应合并为单次微任务推进');
  assert.equal(run.frames.size, batch.length);
  assert.deepEqual(run.load.eventNames(), []);
  lease.release();
});

test('hidden page pauses the write stall deadline and resumes loading on return to foreground', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const prevDoc = globalThis.document;
  const docEvents = new EventEmitter();
  let visibilityState: 'visible' | 'hidden' = 'hidden';
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibilityState; },
      addEventListener: (event: string, listener: () => void) => docEvents.on(event, listener),
      removeEventListener: (event: string, listener: () => void) => docEvents.off(event, listener),
    },
  });
  try {
    const run = setup();
    run.outcome('pending');
    let updateCalls = 0;
    Object.assign(run.load, {
      isLoading: () => true,
      update: () => { updateCalls++; },
    });
    let rejected = false;
    const loading = loadSceneAssets(run.scene, [asset], { lifetime: 'manual' }).catch(error => {
      rejected = true;
      throw error;
    });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rejected, false, '页面隐藏期间不应误判纹理写入停摆');

    visibilityState = 'visible';
    docEvents.emit('visibilitychange');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(updateCalls, 1, '切回前台应补推一次 load.update()');
    run.addTexture(asset.key);
    run.load.emit('filecomplete', asset.key, 'spritesheet');
    run.load.emit('complete', run.load, 0, 0);
    const lease = await loading;
    assert.equal(docEvents.listenerCount('visibilitychange'), 0);
    lease.release();
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: Document }).document;
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
  }
});

test('a genuine foreground stall resets a stuck loader so the next load can start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = setup();
  let loading = false;
  let resets = 0;
  const originalStart = run.load.start;
  Object.assign(run.load, {
    isLoading: () => loading,
    update: () => {},
    reset: () => { resets++; loading = false; },
    start: () => {
      if (loading) return;
      loading = true;
      originalStart();
    },
  });
  run.outcome('pending');
  const first = loadSceneAssets(run.scene, [asset], { lifetime: 'manual' });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(35_000);
  await assert.rejects(first, /部分画面未能加载/);
  assert.equal(resets, 1, '前台真正停摆后必须重置仍停在加载态的 Loader');

  run.outcome('success');
  const lease = await loadSceneAssets(run.scene, [asset], { lifetime: 'manual' });
  assert.equal(run.frames.has(asset.key), true);
  lease.release();
});

test('background asset loading uploads one asset per animation frame and yields texture queue between frames', async t => {
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextFrameId = 1;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
  });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      rafQueue.set(id, cb);
      return id;
    },
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (id: number) => { rafQueue.delete(id); },
  });
  t.after(() => {
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
    if (prevRaf === undefined) Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    else Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: prevRaf });
    if (prevCancelRaf === undefined) Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
    else Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: prevCancelRaf });
  });

  const run = setup();
  const batch: PendingAsset[] = [
    { kind: 'image', key: 'bg-1', file: 'assets/bg-1.png' },
    { kind: 'image', key: 'bg-2', file: 'assets/bg-2.png' },
    { kind: 'image', key: 'bg-3', file: 'assets/bg-3.png' },
  ];
  const bgPromise = loadSceneAssets(run.scene, batch, { lifetime: 'manual', background: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.frames.has('bg-1'), true, '第一帧只提交第一张后台贴图');
  assert.equal(run.frames.has('bg-2'), false, '第二张贴图等待下一帧再上传');
  assert.equal(rafQueue.size, 1);

  const urgent: PendingAsset = { kind: 'image', key: 'fg-urgent', file: 'assets/fg-urgent.png' };
  const fgLease = await loadSceneAssets(run.scene, [urgent], { lifetime: 'manual' });
  assert.equal(run.frames.has('fg-urgent'), true, '前台请求在让帧间隙立即插队完成');

  for (let step = 0; step < 2; step++) {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(step * 16);
    await new Promise(resolve => setImmediate(resolve));
  }
  const bgLease = await bgPromise;
  assert.equal(run.frames.has('bg-2'), true);
  assert.equal(run.frames.has('bg-3'), true);
  fgLease.release();
  bgLease.release();

  const controller = new AbortController();
  const cancelBatch: PendingAsset[] = [
    { kind: 'image', key: 'cancel-1', file: 'assets/c1.png' },
    { kind: 'image', key: 'cancel-2', file: 'assets/c2.png' },
  ];
  const cancelled = loadSceneAssets(run.scene, cancelBatch, { lifetime: 'manual', background: true, signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rafQueue.size, 1);
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(rafQueue.size, 0, '取消后立即摘除挂起的 rAF 回调');
});
