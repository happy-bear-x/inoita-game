import type Phaser from 'phaser';

/**
 * 存档缩略图：在 Phaser 渲染器完成当帧绘制后（`postrender`），直接将主画布硬件缩放到
 * 复用的小画布并通过 `toBlob` 交给后台线程编码小 JPEG，避免 `gl.readPixels` 整屏回读与同步压缩卡帧。
 *
 * 存档页是 DOM 层，Phaser 画布上仍是游戏世界；只拷画布像素不会带入菜单和文字。
 * 回调在下一帧渲染与异步编码完成后到达；超时或环境不支持时返回 `undefined`，保存照常进行。
 */
const SAVE_THUMBNAIL_MAX_WIDTH = 360;
const SAVE_THUMBNAIL_MAX_HEIGHT = 203;
const SAVE_THUMBNAIL_QUALITY = 0.7;
const POST_RENDER_EVENT = 'postrender';
const SNAPSHOT_TIMEOUT_MS = 1200;

/** 等比缩到最大宽高内，不放大。 */
export function thumbnailSize(width: number, height: number,
  maxWidth = SAVE_THUMBNAIL_MAX_WIDTH, maxHeight = SAVE_THUMBNAIL_MAX_HEIGHT): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    return { width: 0, height: 0 };
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function blobToDataUrl(blob: Blob): Promise<string | undefined> {
  if (typeof FileReader === 'undefined') return Promise.resolve(undefined);
  return new Promise<string | undefined>(resolve => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' && reader.result.startsWith('data:image/')
        ? reader.result
        : undefined;
      resolve(result);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(blob);
  });
}

function encodeScratchCanvas(canvas: HTMLCanvasElement): Promise<string | undefined> {
  if (typeof canvas.toBlob === 'function' && typeof FileReader !== 'undefined') {
    return new Promise<string | undefined>(resolve => {
      canvas.toBlob(
        blob => {
          if (!blob) { resolve(undefined); return; }
          void blobToDataUrl(blob).then(resolve, () => resolve(undefined));
        },
        'image/jpeg',
        SAVE_THUMBNAIL_QUALITY,
      );
    });
  }
  if (typeof canvas.toDataURL === 'function') {
    const url = canvas.toDataURL('image/jpeg', SAVE_THUMBNAIL_QUALITY);
    return Promise.resolve(url.startsWith('data:image/') ? url : undefined);
  }
  return Promise.resolve(undefined);
}

interface PostRenderEmitter {
  once(event: string, listener: () => void): unknown;
  off(event: string, listener: () => void): unknown;
}

/** 同一局的手动和自动存档共享正在等的画面，以及最近一次成功的截图。 */
export class SaveThumbnails {
  private pending?: { promise: Promise<string | undefined>; cancel(): void };
  private screenshot?: string;
  private scratch?: HTMLCanvasElement;
  /** 已排定、还没到渲染后回调的监听器；换局时立即摘除，防止回读旧局画面。 */
  private queued?: {
    renderer: PostRenderEmitter;
    listener: () => void;
  };

  get latest(): string | undefined { return this.screenshot; }

  reset(): void {
    this.pending?.cancel();
    this.screenshot = undefined;
  }

  /** 清掉还在等下一帧的 `postrender` 监听，避免换局后仍截取旧画布画面。 */
  private releaseQueuedSnapshot(): void {
    const queued = this.queued;
    this.queued = undefined;
    if (!queued) return;
    queued.renderer.off(POST_RENDER_EVENT, queued.listener);
  }

  capture(game: Phaser.Game | undefined, timeoutMs = SNAPSHOT_TIMEOUT_MS): Promise<string | undefined> {
    const renderer = game?.renderer as unknown as PostRenderEmitter | undefined;
    const source = game?.canvas;
    if (!renderer || !source || typeof renderer.once !== 'function' || typeof renderer.off !== 'function') {
      return Promise.resolve(undefined);
    }
    if (this.pending) return this.pending.promise;

    let resolve!: (value?: string) => void;
    const promise = new Promise<string | undefined>(done => { resolve = done; });
    const finish = (value?: string): void => {
      if (this.pending?.promise !== promise) return;
      this.pending = undefined;
      clearTimeout(timer);
      if (value) this.screenshot = value;
      this.releaseQueuedSnapshot();
      resolve(value);
    };
    const cancel = () => finish();
    const timer = setTimeout(cancel, timeoutMs);
    this.pending = { promise, cancel };
    const listener = (): void => {
      this.queued = undefined;
      if (this.pending?.promise !== promise) return;
      try {
        if (typeof document === 'undefined') { cancel(); return; }
        const { width, height } = thumbnailSize(source.width, source.height);
        if (!width || !height) { cancel(); return; }
        const canvas = (this.scratch ??= document.createElement('canvas'));
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) { cancel(); return; }
        context.drawImage(source, 0, 0, width, height);
        void encodeScratchCanvas(canvas).then(value => finish(value), () => cancel());
      } catch {
        cancel();
      }
    };
    this.queued = { renderer, listener };
    try {
      renderer.once(POST_RENDER_EVENT, listener);
    } catch {
      cancel();
    }
    return promise;
  }
}
