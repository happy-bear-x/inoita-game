import assert from 'node:assert/strict';
import test from 'node:test';
import type Phaser from 'phaser';
import { SaveThumbnails, thumbnailSize } from '../src/ui/phaser/game-thumbnail.ts';

test('存档缩略图等比缩进最大尺寸，不放大也不变形', () => {
  assert.deepEqual(thumbnailSize(1280, 720), { width: 360, height: 203 });
  assert.deepEqual(thumbnailSize(960, 640), { width: 305, height: 203 });
  assert.deepEqual(thumbnailSize(360, 203), { width: 360, height: 203 });
  // 小于上限的图保持原尺寸，避免把小画面放大后变糊。
  assert.deepEqual(thumbnailSize(200, 100), { width: 200, height: 100 });
  // 极端宽窄比例也必须至少留 1 像素。
  assert.deepEqual(thumbnailSize(10000, 10), { width: 360, height: 1 });
  assert.deepEqual(thumbnailSize(0, 100), { width: 0, height: 0 });
  assert.deepEqual(thumbnailSize(Number.NaN, 100), { width: 0, height: 0 });
});

test('换局后摘除未执行的 postrender 监听并丢弃在途异步编码结果，后台保存只读取本局最近画面', async t => {
  const listeners = new Set<() => void>();
  let createdCanvases = 0;
  let drawnSize: { width: number; height: number } | undefined;
  let pendingBlobCallback: ((blob: Blob | null) => void) | undefined;
  let useAsyncBlob = false;
  let currentUrl = 'data:image/jpeg;base64,AQ==';

  class FakeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob & { dataUrl?: string }): void {
      queueMicrotask(() => {
        this.result = blob.dataUrl ?? currentUrl;
        this.onload?.();
      });
    }
  }

  const document = {
    createElement: () => {
      createdCanvases += 1;
      const scratch = {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: (_source: unknown, _x: number, _y: number, width: number, height: number) => {
            drawnSize = { width, height };
          },
        }),
        toDataURL: () => currentUrl,
        toBlob: (callback: (blob: Blob | null) => void) => {
          if (useAsyncBlob) {
            pendingBlobCallback = callback;
            return;
          }
          callback(Object.assign(new Blob(['jpg'], { type: 'image/jpeg' }), { dataUrl: currentUrl }));
        },
      };
      return scratch;
    },
  };

  for (const [key, value] of Object.entries({ document, FileReader: FakeFileReader })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }

  const renderer = {
    once(event: string, listener: () => void) {
      assert.equal(event, 'postrender');
      listeners.add(listener);
    },
    off(event: string, listener: () => void) {
      assert.equal(event, 'postrender');
      listeners.delete(listener);
    },
  };
  const emitPostRender = (): void => {
    for (const listener of [...listeners]) {
      listeners.delete(listener);
      listener();
    }
  };
  const game = { renderer, canvas: { width: 1704, height: 786 } } as unknown as Phaser.Game;
  const photos = new SaveThumbnails();

  const first = photos.capture(game);
  assert.equal(listeners.size, 1, '截图请求只挂一次 postrender 监听，不走整屏 snapshot');
  emitPostRender();
  assert.equal(await first, 'data:image/jpeg;base64,AQ==');
  assert.deepEqual(drawnSize, { width: 360, height: 166 }, '直接硬件缩放到缩略图尺寸');
  assert.equal(listeners.size, 0);

  const abortedBeforeRender = photos.capture(game);
  assert.equal(listeners.size, 1);
  photos.reset();
  assert.equal(listeners.size, 0, '换局时立即摘除未执行的 postrender 监听');
  assert.equal(await abortedBeforeRender, undefined);
  assert.equal(photos.latest, undefined);

  // 在途 toBlob 后台编码期间发生换局 reset：迟到的旧局编码结果必须丢弃。
  useAsyncBlob = true;
  currentUrl = 'data:image/jpeg;base64,OLD==';
  const abortedMidEncode = photos.capture(game);
  emitPostRender();
  assert.equal(typeof pendingBlobCallback, 'function');
  const staleBlobCallback = pendingBlobCallback!;
  pendingBlobCallback = undefined;
  photos.reset();

  useAsyncBlob = false;
  currentUrl = 'data:image/jpeg;base64,Ag==';
  const next = photos.capture(game);
  assert.equal(photos.capture(game), next, '同一局并发请求复用正在等待的截图');
  staleBlobCallback(Object.assign(new Blob(['old'], { type: 'image/jpeg' }), { dataUrl: 'data:image/jpeg;base64,OLD==' }));
  assert.equal(photos.latest, undefined, '旧局迟到的 toBlob 回调不得污染新局');
  emitPostRender();
  assert.equal(await abortedMidEncode, undefined);
  assert.equal(await next, 'data:image/jpeg;base64,Ag==');
  assert.equal(photos.latest, 'data:image/jpeg;base64,Ag==');
  assert.equal(createdCanvases, 1, '全程复用同一个离屏缩放画布，不重复创建 DOM 节点');

  const delayed = photos.capture(game, 0);
  assert.equal(await delayed, undefined);
  assert.equal(listeners.size, 0, '超时取消后同步摘除 postrender 监听');
  assert.equal(photos.latest, 'data:image/jpeg;base64,Ag==');
});
