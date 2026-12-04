import type { AudioCatalog } from './game-audio.ts';

/** 音频目录加载失败后的重试间隔；网络恢复后最多等这么久就会再次拉取。 */
export const AUDIO_CATALOG_RETRY_MS = 5000;

export interface AudioCatalogRecoveryPort {
  /** 读取当前缓存里的音频目录；首次加载失败时为空。 */
  cached(): AudioCatalog | undefined;
  /** 让场景加载器重新请求 content/audio.json；实现需先清掉可能存在的非法缓存项。 */
  request(): void;
  /** 延迟执行并返回取消函数。 */
  schedule(delayMs: number, run: () => void): () => void;
}

/**
 * content/audio.json 首次加载失败时，AudioScene 不能抛错把自己卡在 CREATING。
 * 这里在缓存不合法时按固定间隔重试；加载器每次结束后调用 loadSettled，
 * 目录可用后交给 accept 安装 GameAudio。
 */
export class AudioCatalogRecovery {
  private readonly port: AudioCatalogRecoveryPort;
  private readonly accept: (catalog: AudioCatalog) => void;
  private readonly isValid: (catalog: AudioCatalog) => boolean;
  private installed = false;
  private cancelTimer?: () => void;

  constructor(
    port: AudioCatalogRecoveryPort,
    accept: (catalog: AudioCatalog) => void,
    isValid: (catalog: AudioCatalog) => boolean,
  ) {
    this.port = port;
    this.accept = accept;
    this.isValid = isValid;
  }

  /** 缓存里已有合法目录就直接安装，否则发起第一次重新加载。 */
  start(): void {
    if (this.tryInstall()) return;
    this.port.request();
  }

  /** 每次加载器结束（成功或失败）后调用；目录仍不合法就安排下一次重试。 */
  loadSettled(): void {
    if (this.tryInstall()) return;
    this.scheduleRetry();
  }

  dispose(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
  }

  private tryInstall(): boolean {
    if (this.installed) return true;
    const catalog = this.port.cached();
    if (!catalog || !this.isValid(catalog)) return false;
    this.installed = true;
    this.dispose();
    this.accept(catalog);
    return true;
  }

  private scheduleRetry(): void {
    if (this.installed || this.cancelTimer) return;
    this.cancelTimer = this.port.schedule(AUDIO_CATALOG_RETRY_MS, () => {
      this.cancelTimer = undefined;
      if (!this.installed) this.port.request();
    });
  }
}
