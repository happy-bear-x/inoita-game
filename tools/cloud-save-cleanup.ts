import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseCloudSaveSlotId } from '../src/domain/cloud-save.ts';
import { SAVE_FORMAT } from '../src/domain/save-game.ts';

/** 用途未实现、已从内容表删除的两条卷轴。 */
export const REMOVED_ITEM_IDS = ['potential-boost-scroll', 'exp-amplification-scroll'] as const;
const removedItems = new Set<string>(REMOVED_ITEM_IDS);

const usage = `用法：node tools/cloud-save-cleanup.ts --dir <云存档数据目录> [--apply]

--dir    云存档数据根目录，下面应有 saves/<账号>/<槽位>.json。
--apply  真正覆写文件；不传时只读统计，不改任何文件。`;

export interface CloudSaveCleanupReport {
  /** 扫描到的槽位存档数。 */
  scanned: number;
  /** 结构不符、原样跳过的存档数。 */
  invalid: number;
  /** 需要改写（已 apply 时即已改写）的存档数。 */
  changed: number;
  /** 内容无需改动的存档数。 */
  unchanged: number;
  /** 从背包移除的废卷轴实例数。 */
  removedItems: number;
  /** 从格位、固定列表、装备槽或快捷栏清掉的废卷轴引用数。 */
  removedReferences: number;
  /** 从旧格式升到当前 SAVE_FORMAT 的存档数。 */
  upgraded: number;
  /** 是否真正写入文件。 */
  applied: boolean;
}

export interface CloudSaveCleanupOptions {
  dataDir: string;
  apply?: boolean;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 把数组里的废卷轴实例 id 清成空位；返回清掉的引用数。 */
function clearCells(cells: unknown[], removed: ReadonlySet<string>): number {
  let count = 0;
  for (let index = 0; index < cells.length; index++) {
    const value = cells[index];
    if (typeof value === 'string' && removed.has(value)) {
      cells[index] = null;
      count++;
    }
  }
  return count;
}

/** 固定列表（`pinnedItems`）不是格位，直接删掉废卷轴 id。 */
function dropListedIds(values: unknown[], removed: ReadonlySet<string>): number {
  let count = 0;
  for (let index = values.length - 1; index >= 0; index--) {
    const value = values[index];
    if (typeof value === 'string' && removed.has(value)) {
      values.splice(index, 1);
      count++;
    }
  }
  return count;
}

function dropEquipmentRefs(equipment: unknown, removed: ReadonlySet<string>): number {
  if (!isRecord(equipment)) return 0;
  let count = 0;
  for (const slot of Object.keys(equipment)) {
    const value = equipment[slot];
    if (typeof value === 'string' && removed.has(value)) {
      delete equipment[slot];
      count++;
    }
  }
  return count;
}

function cleanShortcutEntry(entry: unknown, removed: ReadonlySet<string>): boolean {
  return isRecord(entry) && entry.kind === 'item' && typeof entry.id === 'string' && removed.has(entry.id);
}

/**
 * 清掉一个存档里的两条废卷轴引用，并把版本号升到当前格式。
 * 只接受云存档外层 `StoredSave` 结构；异常结构原样跳过。
 */
function cleanSaveRecord(record: JsonRecord): { changed: boolean; removedItems: number; removedReferences: number; upgraded: boolean } | undefined {
  const game = record.game;
  if (record.version !== 1 || !isRecord(game)) return undefined;
  // 只处理当前格式和紧接着的上一版；更早的格式按空槽处理，升上来会被误读成新档。
  const format = game.format;
  if (typeof format !== 'number' || !Number.isSafeInteger(format)
    || (format !== SAVE_FORMAT && format !== SAVE_FORMAT - 1)) return undefined;

  let removedCount = 0, removedReferences = 0;
  const removedIds = new Set<string>();
  const session = isRecord(game.session) ? game.session : undefined;
  const bag = session && isRecord(session.bag) ? session.bag : undefined;
  if (bag) {
    const instances = asArray(bag.instances);
    for (let index = instances.length - 1; index >= 0; index--) {
      const instance = instances[index];
      if (isRecord(instance) && typeof instance.item === 'string' && removedItems.has(instance.item)) {
        if (typeof instance.id === 'string') removedIds.add(instance.id);
        instances.splice(index, 1);
        removedCount++;
      }
    }
    if (removedIds.size) {
      if (isRecord(bag.pouches))
        for (const cells of Object.values(bag.pouches)) if (Array.isArray(cells)) removedReferences += clearCells(cells, removedIds);
      if (Array.isArray(bag.allCells)) removedReferences += clearCells(bag.allCells, removedIds);
      if (isRecord(bag.pinnedItems))
        for (const values of Object.values(bag.pinnedItems)) if (Array.isArray(values)) removedReferences += dropListedIds(values, removedIds);
      removedReferences += dropEquipmentRefs(bag.worn, removedIds);
      for (const key of ['companionEquipment', 'retiredEquipment']) {
        for (const pair of asArray(bag[key])) {
          if (Array.isArray(pair) && pair.length >= 2) removedReferences += dropEquipmentRefs(pair[1], removedIds);
        }
      }
      for (const pair of asArray(bag.shortcuts)) {
        if (!Array.isArray(pair) || !Array.isArray(pair[1])) continue;
        const row = pair[1];
        for (let slot = 0; slot < row.length; slot++) {
          if (cleanShortcutEntry(row[slot], removedIds)) { row[slot] = null; removedReferences++; }
        }
      }
    }
  }

  const upgraded = format === SAVE_FORMAT - 1;
  if (upgraded) game.format = SAVE_FORMAT;
  return { changed: upgraded || removedCount > 0 || removedReferences > 0, removedItems: removedCount, removedReferences, upgraded };
}

function slotFiles(files: string[]): string[] {
  return files.filter(file => file.endsWith('.json') && parseCloudSaveSlotId(file.slice(0, -5)) !== undefined).sort();
}

async function atomicWrite(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    try { await unlink(temp); } catch { /* 临时文件可能还没创建 */ }
    throw error;
  }
}

export async function cleanupCloudSaves(options: CloudSaveCleanupOptions): Promise<CloudSaveCleanupReport> {
  const apply = options.apply === true;
  const savesRoot = path.join(options.dataDir, 'saves');
  const report: CloudSaveCleanupReport = {
    scanned: 0, invalid: 0, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: apply,
  };
  let accounts: string[];
  try { accounts = await readdir(savesRoot); } catch { return report; }

  for (const account of accounts.sort()) {
    let files: string[];
    try { files = await readdir(path.join(savesRoot, account)); } catch { continue; }
    for (const file of slotFiles(files)) {
      const target = path.join(savesRoot, account, file);
      let record: JsonRecord;
      try { record = JSON.parse(await readFile(target, 'utf8')) as JsonRecord; }
      catch { report.invalid++; continue; }
      if (!isRecord(record)) { report.invalid++; continue; }
      const result = cleanSaveRecord(record);
      if (!result) { report.invalid++; continue; }
      report.scanned++;
      report.removedItems += result.removedItems;
      report.removedReferences += result.removedReferences;
      if (!result.changed) { report.unchanged++; continue; }
      report.changed++;
      if (result.upgraded) report.upgraded++;
      if (!apply) continue;
      record.format = SAVE_FORMAT;
      record.bytes = Buffer.byteLength(JSON.stringify(record.game), 'utf8');
      await atomicWrite(target, JSON.stringify(record));
    }
  }
  return report;
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dataDir = option('--dir');
  if (!dataDir) {
    console.error(usage);
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  try {
    const report = await cleanupCloudSaves({ dataDir: path.resolve(dataDir), apply });
    const verb = apply ? '已清洗' : '待清洗（未写入，加 --apply 才会改文件）';
    console.log(`[cloud-save-cleanup] 扫描 ${report.scanned} 个存档，${verb} ${report.changed} 个，跳过异常 ${report.invalid} 个`);
    console.log(`[cloud-save-cleanup] 移除废卷轴 ${report.removedItems} 件、引用 ${report.removedReferences} 处，升级版本 ${report.upgraded} 个`);
  } catch (error) {
    console.error(`[cloud-save-cleanup] 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
