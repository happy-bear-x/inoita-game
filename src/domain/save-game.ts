import type { Session, SessionState } from './session.ts';

export const MANUAL_SAVE_SLOT_COUNT = 10;
/** 开发阶段保持 1：演员仍必须带 ref/placement，形状由候选读档校验把关，版本号只区分新旧。 */
export const SAVE_FORMAT = 1;
export function isReadableSaveFormat(format: unknown): format is number {
  return format === SAVE_FORMAT;
}

type SaveFormatStatus = 'ok' | 'future' | 'obsolete' | 'unknown';
export function saveFormatStatus(format: unknown): SaveFormatStatus {
  if (typeof format !== 'number' || !Number.isSafeInteger(format)) return 'unknown';
  if (isReadableSaveFormat(format)) return 'ok';
  return format > SAVE_FORMAT ? 'future' : 'obsolete';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readSaveRecord<World>(value: unknown): { kind: 'ok'; game: SaveGame<World> } | Exclude<SaveRawReading, { kind: 'empty' | 'ok' }> {
  if (!isRecord(value)) return { kind: 'unreadable', reason: '存档内容不是对象' };
  switch (saveFormatStatus(value.format)) {
    case 'obsolete': return { kind: 'obsolete', reason: `存档版本 ${value.format} 过旧` };
    case 'future': return { kind: 'future', reason: `存档版本 ${value.format} 比当前游戏新` };
    case 'unknown': return { kind: 'unreadable', reason: '存档缺少有效版本' };
  }
  if (!isRecord(value.session) || !isRecord(value.world)) return { kind: 'unreadable', reason: '存档缺少会话或世界状态' };
  const summary = value.summary;
  if (!isRecord(summary) || typeof summary.classId !== 'string' || typeof summary.mapId !== 'string' || !Number.isFinite(summary.level))
    return { kind: 'unreadable', reason: '存档摘要无效' };
  return { kind: 'ok', game: value as unknown as SaveGame<World> };
}

export type SaveSlotRef = number | typeof AUTO_SAVE_SLOT;
export const AUTO_SAVE_SLOT = 'auto';
export function saveSlotLabel(ref: SaveSlotRef): string {
  return ref === AUTO_SAVE_SLOT ? '自动存档' : `存档槽 ${ref + 1}`;
}

export interface SaveSummary {
  classId: string; className: string; portrait: string;
  level: number;
  mapId: string; mapName: string;
  name?: string;
  savedAt?: number;
  screenshot?: string;
}

export interface SaveGame<World = unknown> {
  format: number;
  summary: SaveSummary;
  session: SessionState;
  world: World;
}

type SlotReading<World = unknown> =
  | { kind: 'empty' }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'ok'; game: SaveGame<World> };

export type SlotSummaryReading =
  | { kind: 'empty' }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'ok'; summary: SaveSummary };

export type SaveRawReading =
  | { kind: 'ok'; raw: string; summary: SaveSummary; format: number }
  | { kind: 'empty' }
  | { kind: 'future'; reason: string }
  | { kind: 'obsolete'; reason: string }
  | { kind: 'unreadable'; reason: string };

export interface SaveStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  ready?(): Promise<void>;
  flush?(key?: string): Promise<void> | void;
  refresh?(): Promise<boolean>;
  subscribe?(listener: () => void): () => void;
}

export const SAVE_NAME_MAX_LENGTH = 12;

export function sanitizeSaveName(value: string): string {
  const kept = [...value].filter(character => /[㐀-䶿一-鿿豈-﫿A-Za-z0-9]/.test(character)).join('');
  return kept.slice(0, SAVE_NAME_MAX_LENGTH);
}

export function sessionClassId(session: Session): string | undefined {
  return session.character?.classId ?? session.hero?.classId;
}

export function saveSummary(session: Session, map: { id: string; name: string },
  storyClass: { name: string; portrait: string }, screenshot?: string): SaveSummary {
  const classId = sessionClassId(session);
  if (!classId) throw new Error('存档缺少职业');
  return {
    classId, className: storyClass.name, portrait: storyClass.portrait,
    level: session.player?.level ?? 1, mapId: map.id, mapName: map.name,
    ...(screenshot ? { screenshot } : {})
  };
}

export function captureSaveGame<World>(session: Session, world: World, summary: SaveSummary): SaveGame<World> {
  return { format: SAVE_FORMAT, summary: { ...summary, savedAt: Date.now() }, session: session.capturePersistentState(), world };
}

export function restoreSaveGame<World>(session: Session, game: SaveGame<World>): World {
  session.restoreState(game.session);
  session.repairSupersededWaitingEncounters();
  return game.world;
}

export class SaveSlots<World = unknown> {
  private readonly storage: SaveStorage;
  private readonly prefix: string;
  private readonly summaryCache = new Map<string, { raw: string; reading: SlotSummaryReading }>();
  private readonly changeListeners = new Set<() => void>();
  private unsubscribeStorage?: () => void;
  constructor(storage?: SaveStorage, prefix = 'inotia4.story.v1') {
    this.storage = storage ?? noStorage;
    this.prefix = prefix;
  }
  ready(): Promise<void> {
    return this.storage.ready?.() ?? Promise.resolve();
  }
  async refresh(): Promise<boolean> {
    if (!this.storage.refresh) return false;
    const changed = await this.storage.refresh();
    if (changed) {
      this.summaryCache.clear();
      if (!this.storage.subscribe) {
        for (const next of [...this.changeListeners]) next();
      }
    }
    return changed;
  }
  subscribe(listener: () => void): () => void {
    this.changeListeners.add(listener);
    if (!this.unsubscribeStorage && this.storage.subscribe) {
      this.unsubscribeStorage = this.storage.subscribe(() => {
        this.summaryCache.clear();
        for (const next of [...this.changeListeners]) next();
      });
    }
    return () => {
      this.changeListeners.delete(listener);
      if (!this.changeListeners.size) {
        this.unsubscribeStorage?.();
        this.unsubscribeStorage = undefined;
      }
    };
  }
  flush(ref?: SaveSlotRef): Promise<void> | undefined {
    const targetKey = ref === undefined ? undefined : this.key(ref);
    const pending = this.storage.flush?.(targetKey);
    if (!pending) return undefined;
    return pending.catch(error => {
      if (targetKey !== undefined) this.summaryCache.delete(targetKey);
      else this.summaryCache.clear();
      throw error;
    });
  }
  private key(ref: SaveSlotRef): string {
    if (ref === AUTO_SAVE_SLOT) return `${this.prefix}.auto`;
    const slot = ref;
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= MANUAL_SAVE_SLOT_COUNT) throw new Error('存档槽编号无效');
    return `${this.prefix}.slot${slot}`;
  }
  private manualKey(ref: SaveSlotRef): string {
    if (ref === AUTO_SAVE_SLOT) throw new Error('自动存档不能删除或改名');
    return this.key(ref);
  }
  peek(ref: SaveSlotRef): SlotSummaryReading {
    const key = this.key(ref);
    let raw: string | null;
    try { raw = this.storage.getItem(key); }
    catch { return { kind: 'unreadable', reason: '无法读取本地存档' }; }
    if (raw === null) { this.summaryCache.delete(key); return { kind: 'empty' }; }
    const cached = this.summaryCache.get(key);
    if (cached && cached.raw === raw) return cached.reading;
    const reading = this.summaryOf(raw);
    this.summaryCache.set(key, { raw, reading });
    return reading;
  }
  private summaryOf(raw: string): SlotSummaryReading {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { return { kind: 'unreadable', reason: '存档内容不是有效 JSON' }; }
    return this.summaryReadingOf(parsed as Partial<SaveGame<World>>);
  }
  private summaryReadingOf(record: unknown): SlotSummaryReading {
    const reading = readSaveRecord<World>(record);
    if (reading.kind === 'ok') return { kind: 'ok', summary: reading.game.summary };
    if (reading.kind === 'obsolete') return { kind: 'empty' };
    return { kind: 'unreadable', reason: reading.reason };
  }
  inspect(ref: SaveSlotRef): SlotReading<World> {
    const key = this.key(ref);
    let raw: string | null;
    try { raw = this.storage.getItem(key); }
    catch { return { kind: 'unreadable', reason: '无法读取本地存档' }; }
    if (raw === null) return { kind: 'empty' };
    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { return { kind: 'unreadable', reason: '存档内容不是有效 JSON' }; }
    const record = parsed as Partial<SaveGame<World>>;
    const reading = this.summaryReadingOf(record);
    return reading.kind === 'ok' ? { kind: 'ok', game: record as SaveGame<World> } : reading;
  }
  readRaw(ref: SaveSlotRef): SaveRawReading {
    const key = this.key(ref);
    let raw: string | null;
    try { raw = this.storage.getItem(key); }
    catch { return { kind: 'unreadable', reason: '无法读取本地存档' }; }
    if (raw === null) return { kind: 'empty' };
    return this.rawOf(raw);
  }
  private rawOf(raw: string): SaveRawReading {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { return { kind: 'unreadable', reason: '存档内容不是有效 JSON' }; }
    const reading = readSaveRecord<World>(parsed);
    if (reading.kind !== 'ok') return reading;
    return { kind: 'ok', raw, summary: reading.game.summary, format: reading.game.format };
  }
  writeRaw(ref: SaveSlotRef, raw: string): void {
    const reading = this.rawOf(raw);
    if (reading.kind !== 'ok') {
      const reason = reading.kind === 'future' ? '云端存档版本比当前游戏新，请先更新游戏'
        : reading.kind === 'obsolete' ? '云端存档版本过旧，无法恢复'
          : reading.kind === 'unreadable' ? reading.reason
            : '云端存档为空';
      throw new Error(reason);
    }
    const key = this.key(ref); this.storage.setItem(key, raw); this.summaryCache.delete(key);
  }
  write(ref: SaveSlotRef, game: SaveGame<World>): void {
    let record = game;
    if (ref !== AUTO_SAVE_SLOT && game.summary.name === undefined) {
      const existing = this.peek(ref);
      if (existing.kind === 'ok' && existing.summary.name !== undefined)
        record = { ...game, summary: { ...game.summary, name: existing.summary.name } };
    }
    const key = this.key(ref), raw = JSON.stringify(record);
    this.storage.setItem(key, raw);
    // 摘要浅拷贝后再缓存，防止调用方后续改动 summary 污染缓存。
    if (this.readableRecord(record)) this.summaryCache.set(key, { raw, reading: { kind: 'ok', summary: { ...record.summary } } });
    else this.summaryCache.delete(key);
  }
  private readableRecord(record: SaveGame<World>): boolean {
    return this.summaryReadingOf(record).kind === 'ok';
  }
  erase(ref: SaveSlotRef): void { const key = this.manualKey(ref); this.storage.removeItem(key); this.summaryCache.delete(key); }
  rename(ref: SaveSlotRef, name: string): string | undefined {
    this.manualKey(ref);
    const reading = this.inspect(ref);
    if (reading.kind !== 'ok') throw new Error('这个存档槽里没有可以改名的存档');
    const applied = sanitizeSaveName(name) || undefined;
    const summary = { ...reading.game.summary };
    if (applied === undefined) delete summary.name; else summary.name = applied;
    const key = this.key(ref); this.storage.setItem(key, JSON.stringify({ ...reading.game, summary })); this.summaryCache.delete(key);
    return applied;
  }
}

const noStorage: SaveStorage = {
  getItem: () => null,
  setItem: () => { throw new Error('当前环境不支持本地存档'); },
  removeItem: () => { throw new Error('当前环境不支持本地存档'); }
};
