import { deviceStorage, readJsonStorage, writeJsonStorage } from './device-storage.ts';

const STORAGE_KEY = 'inotia4.display.v1';

export type FrameRateLimit = 30 | 60;
export type TextureBatching = 'auto' | 'multi' | 'single';
export type RenderScale = 1 | 2 | 3;

interface DisplayPreferences {
  fps: boolean;
  criticalDecorations: boolean;
  weather: boolean;
  frameRateLimit: FrameRateLimit;
  textureBatching: TextureBatching;
  renderScale: RenderScale;
}

const DEFAULT_DISPLAY_PREFERENCES: DisplayPreferences = {
  fps: true,
  criticalDecorations: true,
  weather: true,
  frameRateLimit: 60,
  textureBatching: 'auto',
  renderScale: 1,
};

export function parallelTextureUnits(mode: TextureBatching, android: boolean, maxTextures: number): number {
  return mode === 'single' || (mode === 'auto' && android) ? 1 : Math.max(1, maxTextures);
}

function preferences(): DisplayPreferences {
  return readJsonStorage(deviceStorage(), STORAGE_KEY, raw => {
    const saved = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    return {
      fps: saved.fps !== false,
      criticalDecorations: saved.criticalDecorations !== false,
      weather: saved.weather !== false,
      frameRateLimit: saved.frameRateLimit === 30 ? 30 : 60,
      textureBatching: saved.textureBatching === 'multi' || saved.textureBatching === 'single' ? saved.textureBatching : 'auto',
      renderScale: saved.renderScale === 2 || saved.renderScale === 3 ? saved.renderScale : 1,
    };
  }, { ...DEFAULT_DISPLAY_PREFERENCES });
}

const settings = preferences();
const frameRateListeners = new Set<(limit: FrameRateLimit) => void>();
const textureBatchingListeners = new Set<(mode: TextureBatching) => void>();
const renderScaleListeners = new Set<(scale: RenderScale) => void>();
const weatherListeners = new Set<(enabled: boolean) => void>();

function persistSettings(): void {
  writeJsonStorage(deviceStorage(), STORAGE_KEY, settings);
}

export const displaySettings = {
  get fps(): boolean { return settings.fps; },
  get criticalDecorations(): boolean { return settings.criticalDecorations; },
  get weather(): boolean { return settings.weather; },
  get frameRateLimit(): FrameRateLimit { return settings.frameRateLimit; },
  get textureBatching(): TextureBatching { return settings.textureBatching; },
  get renderScale(): RenderScale { return settings.renderScale; },
  setRenderScale(scale: RenderScale): void {
    if (settings.renderScale === scale) return;
    settings.renderScale = scale;
    persistSettings();
    for (const listener of renderScaleListeners) listener(scale);
  },
  subscribeRenderScale(listener: (scale: RenderScale) => void): () => void {
    renderScaleListeners.add(listener);
    return () => { renderScaleListeners.delete(listener); };
  },
  setFrameRateLimit(limit: FrameRateLimit): void {
    if (settings.frameRateLimit === limit) return;
    settings.frameRateLimit = limit;
    persistSettings();
    for (const listener of frameRateListeners) listener(limit);
  },
  subscribeFrameRateLimit(listener: (limit: FrameRateLimit) => void): () => void {
    frameRateListeners.add(listener);
    return () => { frameRateListeners.delete(listener); };
  },
  setTextureBatching(mode: TextureBatching): void {
    if (settings.textureBatching === mode) return;
    settings.textureBatching = mode;
    persistSettings();
    for (const listener of textureBatchingListeners) listener(mode);
  },
  subscribeTextureBatching(listener: (mode: TextureBatching) => void): () => void {
    textureBatchingListeners.add(listener);
    return () => { textureBatchingListeners.delete(listener); };
  },
  setFps(enabled: boolean): void {
    settings.fps = enabled;
    persistSettings();
  },
  setCriticalDecorations(enabled: boolean): void {
    settings.criticalDecorations = enabled;
    persistSettings();
  },
  setWeather(enabled: boolean): void {
    if (settings.weather === enabled) return;
    settings.weather = enabled;
    persistSettings();
    for (const listener of weatherListeners) listener(enabled);
  },
  subscribeWeather(listener: (enabled: boolean) => void): () => void {
    weatherListeners.add(listener);
    return () => { weatherListeners.delete(listener); };
  },
};
