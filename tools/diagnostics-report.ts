#!/usr/bin/env node
/**
 * 诊断日志查看器：把 `.diagnostics` 里的两个 JSONL 流按会话汇总。
 *
 *   npm run diag:list                 最近 20 个会话
 *   npm run diag:session -- <会话 id> 一个会话的时间线
 *   npm run diag:list -- --limit 50   指定列表数量
 *   npm run diag:list -- --dir <目录> 换一个诊断目录
 *
 * 只读文件，不修改日志；重复上传的相同 id 先按第一次出现去重。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { isErrorEntry } from './diagnostic-collector.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = path.join(path.dirname(HERE), '.diagnostics');
/** GM 面板和安卓壳的记录没有网页会话 id，单独归为一组显示，不能被过滤掉。 */
export const NO_SESSION = '(无会话)';

export interface DiagnosticBuildInfo {
  game?: string;
  contentVersion?: string;
}

export interface DiagnosticEntry {
  id: string;
  kind: string;
  time?: string;
  seq?: number;
  session?: string;
  sinceStartMs?: number;
  repeats?: number;
  build?: DiagnosticBuildInfo | null;
  state?: { location?: { map?: string } };
  metrics?: {
    frames?: { fps?: number; avgFps?: number; minFps?: number; longFrames?: number; samples?: number };
    heap?: { usedBytes: number };
  };
  details?: Record<string, unknown>;
}

export interface DiagnosticSessionSummary {
  session: string;
  start: string | null;
  end: string | null;
  durationMs: number;
  entries: number;
  errors: number;
  warnings: number;
  lowFps: number;
  maps: string[];
  build: DiagnosticBuildInfo | null;
  lastKind: string | null;
  ended: boolean;
}

function sessionOf(entry: DiagnosticEntry): string {
  return typeof entry.session === 'string' ? entry.session : NO_SESSION;
}

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1]! : fallback;
}

async function readStream(directory: string, base: string): Promise<DiagnosticEntry[]> {
  let names: string[] = [];
  try { names = await fs.readdir(directory); } catch { return []; }
  const files = names.filter(name => name === base || name.startsWith(base.replace('.jsonl', '.')))
    .sort((a, b) => b.localeCompare(a));
  const entries: DiagnosticEntry[] = [];
  for (const name of files) {
    let text = '';
    try { text = await fs.readFile(path.join(directory, name), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as Partial<DiagnosticEntry> | null;
        if (entry && typeof entry.id === 'string') entries.push(entry as DiagnosticEntry);
      } catch { /* 半行或损坏的记录跳过。 */ }
    }
  }
  return entries;
}

export async function loadEntries(directory = DEFAULT_DIR): Promise<DiagnosticEntry[]> {
  const [errors, session] = await Promise.all([
    readStream(directory, 'client-errors.jsonl'),
    readStream(directory, 'client-session.jsonl'),
  ]);
  const seen = new Set<string>();
  const entries: DiagnosticEntry[] = [];
  for (const entry of [...errors, ...session]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  entries.sort((a, b) => (Date.parse(a.time ?? '') || 0) - (Date.parse(b.time ?? '') || 0)
    || (a.seq ?? 0) - (b.seq ?? 0));
  return entries;
}

function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '?';
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const seconds = total % 60;
  if (hours) return `${hours}h${minutes}m`;
  if (minutes) return `${minutes}m${seconds}s`;
  return `${seconds}s`;
}

function clock(entry: DiagnosticEntry): string {
  if (typeof entry.sinceStartMs === 'number') {
    const total = Math.round(entry.sinceStartMs / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }
  const date = new Date(entry.time ?? '');
  return Number.isNaN(date.getTime()) ? '?' : date.toISOString().slice(11, 19);
}

function buildText(entry: DiagnosticEntry | undefined): string {
  const build = entry?.build;
  if (!build || typeof build !== 'object') return '';
  return [build.game, build.contentVersion].filter(Boolean).join(' / ');
}

function mapOf(entry: DiagnosticEntry): string | null {
  const details = entry.details && typeof entry.details === 'object' ? entry.details : {};
  const loc = details.location as { map?: string } | undefined;
  return (typeof details.map === 'string' ? details.map : undefined)
    ?? (typeof loc?.map === 'string' ? loc.map : undefined)
    ?? entry.state?.location?.map ?? null;
}

function summarize(session: string, entries: DiagnosticEntry[]): DiagnosticSessionSummary {
  const first = entries[0];
  const last = entries.at(-1);
  const ended = entries.some(entry => entry.kind === 'session-end');
  const maps = new Set<string>();
  for (const entry of entries) {
    const map = mapOf(entry);
    if (map) maps.add(map);
  }
  return {
    session,
    start: first?.time ?? null,
    end: last?.time ?? null,
    durationMs: first && last ? (Date.parse(last.time ?? '') || 0) - (Date.parse(first.time ?? '') || 0) : 0,
    entries: entries.length,
    errors: entries.filter(entry => isErrorEntry(entry) && entry.kind !== 'console-warn').length,
    warnings: entries.filter(entry => entry.kind === 'console-warn').length,
    lowFps: entries.filter(entry => entry.kind === 'performance-low-fps').length,
    maps: [...maps],
    build: first?.build ?? null,
    lastKind: last?.kind ?? null,
    ended,
  };
}

export function groupSessions(entries: DiagnosticEntry[]): (Omit<DiagnosticSessionSummary, 'entries'> & { entries: DiagnosticEntry[] })[] {
  const groups = new Map<string, DiagnosticEntry[]>();
  for (const entry of entries) {
    const key = sessionOf(entry);
    let group = groups.get(key);
    if (!group) { group = []; groups.set(key, group); }
    group.push(entry);
  }
  return [...groups].map(([session, list]) => ({ ...summarize(session, list), entries: list }))
    .sort((a, b) => (Date.parse(b.start ?? '') || 0) - (Date.parse(a.start ?? '') || 0));
}

function short(value: unknown, limit = 140): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function detailLine(entry: DiagnosticEntry): string {
  const details = entry.details && typeof entry.details === 'object' ? entry.details : {};
  switch (entry.kind) {
    case 'heartbeat': {
      const frames = entry.metrics?.frames;
      const heap = entry.metrics?.heap;
      const player = details.player as { health?: number } | undefined;
      return [`map=${String(details.map ?? '?')}`, `hp=${String(player?.health ?? '?')}`,
        `fps=${frames?.fps ?? '?'}/${frames?.avgFps ?? '?'}/${frames?.minFps ?? '?'}`,
        `long=${frames?.longFrames ?? '?'}`,
        `heap=${heap ? Math.round(heap.usedBytes / 1048576) : '?'}MB`,
        `locked=${details.locked ? 'yes' : 'no'}`, `quest=${String(details.quest ?? '-')}`].join(' ');
    }
    case 'performance-low-fps': {
      const frames = entry.metrics?.frames;
      return [`target=${String(details.target)}`, `avg=${String(details.avgFps)}`, `min=${String(details.minFps)}`,
        `long=${String(details.longFrames)}`, `p95=${String(details.p95FrameMs)}ms`, `samples=${frames?.samples ?? '?'}`].join(' ');
    }
    case 'combat-tick':
      return [`enemies=${String(details.enemies)}`, `party=${String(details.aliveParty)}`,
        `hits=${String(details.hits)}`, `dealt=${String(details.damageDealt)}`, `taken=${String(details.damageTaken)}`].join(' ');
    case 'combat-end':
      return [`ms=${String(details.durationMs)}`, `hits=${String(details.hits)}`,
        `dealt=${String(details.damageDealt)}`, `taken=${String(details.damageTaken)}`, `enemies=${String(details.enemies)}`].join(' ');
    case 'window-error':
    case 'console-error':
    case 'console-warn':
    case 'unhandled-rejection':
    case 'content-load-error':
    case 'load-error':
    case 'save-error':
    case 'asset-load-error': {
      const errObj = details.error as { message?: unknown } | undefined;
      const reasonObj = details.reason as { message?: unknown } | undefined;
      return short(details.message ?? errObj?.message ?? reasonObj?.message ?? details.error ?? details, 220);
    }
    case 'session-start':
      return short({ build: entry.build, navigation: details.navigation }, 220);
    case 'session-recovered':
      return `previous=${String(details.previousSession)} last=${String(details.previousKind)} at=${String(details.previousTime)}`;
    default: {
      const { state: _state, ...rest } = details;
      return short(rest, 180);
    }
  }
}

async function list(directory: string, limit: number): Promise<void> {
  const entries = await loadEntries(directory);
  if (!entries.length) {
    console.log(`没有诊断日志：${directory}`);
    return;
  }
  const sessions = groupSessions(entries).slice(0, limit);
  console.log(`最近 ${sessions.length} 个会话（共 ${new Set(entries.map(sessionOf)).size} 个）\n`);
  for (const session of sessions) {
    const build = session.build ? [session.build.game, session.build.contentVersion].filter(Boolean).join('/') : '?';
    console.log(`${session.session}  ${session.start ?? '?'}  时长 ${duration(session.durationMs)}  ${session.ended ? '正常结束' : '未正常结束'}`);
    console.log(`  版本 ${build || '?'}  记录 ${session.entries.length}  错误 ${session.errors}  警告 ${session.warnings}  掉帧 ${session.lowFps}`);
    console.log(`  地图 ${session.maps.length ? session.maps.join(', ') : '-'}  最后 ${session.lastKind ?? '-'}`);
    console.log('');
  }
  console.log('查看单个会话：npm run diag:session -- <会话 id>');
}

async function showSession(directory: string, sessionId: string): Promise<void> {
  const entries = await loadEntries(directory);
  const session = entries.filter(entry => sessionOf(entry) === sessionId);
  if (!session.length) {
    console.error(`找不到会话：${sessionId}`);
    process.exitCode = 1;
    return;
  }
  const summary = summarize(sessionId, session);
  console.log(`会话 ${sessionId}`);
  console.log(`开始 ${summary.start}  结束 ${summary.end ?? '-'}  时长 ${duration(summary.durationMs)}  ${summary.ended ? '正常结束' : '未正常结束'}`);
  console.log(`版本 ${buildText(session[0]) || '?'}  地图 ${summary.maps.join(', ') || '-'}`);
  console.log(`记录 ${summary.entries}  错误 ${summary.errors}  警告 ${summary.warnings}  掉帧 ${summary.lowFps}\n`);
  for (const entry of session) {
    const marker = entry.kind === 'console-warn' ? 'w' : isErrorEntry(entry) ? '!' : ' ';
    const repeats = entry.repeats ? `  (重复 ${entry.repeats} 次)` : '';
    console.log(`${marker} ${clock(entry).padStart(7)}  ${String(entry.kind).padEnd(24)} ${detailLine(entry)}${repeats}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = path.resolve(argument('--dir', DEFAULT_DIR));
  const sessionId = argument('--session', '');
  if (sessionId) await showSession(directory, sessionId);
  else await list(directory, Number(argument('--limit', '20')) || 20);
}
