import type { AssetLease } from '../application/assets.ts';
import { domAssets } from './dom/assets.ts';
import { loadUiImages, uiImageFileNames } from './widgets.ts';

export interface UiAssetHost {
  preloadFiles(files: string[], signal: AbortSignal, progress: (value: number) => void): Promise<void>;
  preloadResident(files: string[], signal: AbortSignal, progress: (value: number) => void): Promise<void>;
  releaseContent(): void;
  releaseResident(): void;
}

export class SceneUiAssets implements UiAssetHost {
  private readonly content: AssetLease[] = [];
  private readonly resident: AssetLease[] = [];
  private readonly residentFiles = new Map<string, Set<AbortSignal>>();

  async preloadFiles(files: string[], signal: AbortSignal, progress: (value: number) => void): Promise<void> {
    signal.throwIfAborted();
    const lease = await loadUiImages(files, value => { if (!signal.aborted) progress(value); }, signal);
    if (signal.aborted) { lease.release(); signal.throwIfAborted(); }
    this.content.push(lease);
  }

  async preloadResident(files: string[], signal: AbortSignal, progress: (value: number) => void): Promise<void> {
    signal.throwIfAborted();
    const names = uiImageFileNames(files);
    const key = (file: string): string => file.replace(/^\//, '');
    const missing = names.filter(name => !this.residentFiles.get(key(name))?.has(signal));
    if (!missing.length) { progress(1); return; }
    const lease = await domAssets.preloadFiles(missing, signal, value => { if (!signal.aborted) progress(value); });
    if (signal.aborted) { lease.release(); signal.throwIfAborted(); }
    for (const name of missing) {
      const owners = this.residentFiles.get(key(name)) ?? new Set<AbortSignal>();
      owners.add(signal);
      this.residentFiles.set(key(name), owners);
    }
    const retained: AssetLease = {
      release: () => {
        signal.removeEventListener('abort', retained.release);
        const index = this.resident.indexOf(retained);
        if (index < 0) return;
        this.resident.splice(index, 1);
        for (const name of missing) {
          const owners = this.residentFiles.get(key(name));
          owners?.delete(signal);
          if (!owners?.size) this.residentFiles.delete(key(name));
        }
        lease.release();
      },
    };
    this.resident.push(retained);
    signal.addEventListener('abort', retained.release, { once: true });
  }

  retain(lease: AssetLease): void { this.content.push(lease); }

  releaseContent(): void { this.content.splice(0).forEach(lease => lease.release()); }

  releaseResident(): void {
    while (this.resident.length) this.resident[0]!.release();
    this.residentFiles.clear();
  }
}
