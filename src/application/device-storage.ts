export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function deviceStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function removeStorageKey(storage: StorageLike | null, key: string): void {
  try {
    storage?.removeItem?.(key);
  } catch {
    // 隐私模式或存储受限时跳过清理
  }
}

export function readJsonStorage<T>(
  storage: StorageLike | null,
  key: string,
  parse: (saved: unknown) => T,
  fallback: T,
): T {
  try {
    const raw = storage?.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    return parse(JSON.parse(raw));
  } catch {
    return fallback;
  }
}

export function writeJsonStorage(storage: StorageLike | null, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // 隐私模式或存储配额受限时保留内存态生效
  }
}
