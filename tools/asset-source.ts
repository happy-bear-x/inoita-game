import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_ASSETS = path.join(ROOT, 'asset-source');

export function sourceAssetPath(file: string): string {
  return path.join(SOURCE_ASSETS, file.replace(/^\/+/, ''));
}
