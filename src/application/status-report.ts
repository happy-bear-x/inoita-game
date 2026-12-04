import type { Campaign } from '../domain/campaign.ts';
import type { Session } from '../domain/session.ts';
import type { StoryDirector } from '../domain/story-director.ts';
import { DIAGNOSTICS_REPORT_PATH, diagnosticsReportUrl } from './endpoints.ts';

export type StatusReportKind = 'player-state' | 'gm-state';

export interface StatusReportResult {
  ok: boolean;
  reason?: string;
}

export interface StatusDigestInput {
  readonly session: Session;
  readonly campaign: Campaign;
  readonly director?: StoryDirector;
  readonly status?: () => Record<string, unknown>;
  readonly ui?: () => unknown;
  readonly gmActions?: readonly unknown[];
}

export interface SendStatusReportOptions {
  readonly kind: StatusReportKind;
  readonly digest: Record<string, unknown>;
  readonly send?: (payload: unknown) => Promise<boolean>;
}

export const STATUS_DIGEST_ENTRY_BUDGET = 11000;
export const STATUS_REPORT_TIMEOUT_MS = 8000;
const DIAGNOSTIC_PAYLOAD_VERSION = 1;

const memberOf = (session: Session, id: string) => (id === 'player' ? session.hero : session.party?.get(id));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function questDigest(session: Session, campaign: Campaign) {
  const counts: Record<string, number> = {};
  const active: { id: string; title: string }[] = [];
  const ready: { id: string; title: string }[] = [];
  for (const [id, state] of session.quests) {
    counts[state.status] = (counts[state.status] ?? 0) + 1;
    if (state.status === 'active') active.push({ id, title: campaign.quests.find(quest => quest.id === id)?.title ?? id });
    if (state.status === 'ready') ready.push({ id, title: campaign.quests.find(quest => quest.id === id)?.title ?? id });
  }
  return { counts, active, ready, current: session.currentQuest()?.id };
}

function worldDigest(session: Session) {
  const state = session.storyWorld.captureState();
  return {
    flags: [...session.storyWorld.flagIds].sort(),
    choices: state.choices,
    entities: state.entities.map(entity => ({ id: entity.id, map: entity.map, actor: entity.actor, x: entity.x, y: entity.y })),
    encounters: session.storyWorld.activeEncounters.map(encounter => ({ id: encounter.id, map: encounter.map, status: encounter.status })),
  };
}

function storyDigest(director?: StoryDirector) {
  const snapshot = director?.runtime.snapshot();
  return {
    completedEvents: snapshot?.completedEvents.length ?? 0,
    lastCompleted: snapshot?.completedEvents.slice(-8) ?? [],
    pendingOccurrences: snapshot?.pendingOccurrences.length ?? 0,
    runs: snapshot?.runs.filter(run => run.status !== 'completed').map(run => ({
      id: run.id,
      event: run.eventId,
      script: run.cursor.script,
      node: run.cursor.node,
      source: run.occurrenceSource,
      status: run.status,
      ...(run.waiting ? { waiting: run.waiting.encounter } : {}),
    })) ?? [],
    busy: director?.busy ?? false,
  };
}

function playerDigest(member: { player: { level: number; health: number; maxHealth: number; mana: number; maxMana: number } } | undefined) {
  return member
    ? {
      level: member.player.level,
      health: member.player.health,
      maxHealth: member.player.maxHealth,
      mana: member.player.mana,
      maxMana: member.player.maxMana,
    }
    : null;
}

export function buildStatusDigest(input: StatusDigestInput): Record<string, unknown> {
  const { session, campaign, director, status, ui, gmActions } = input;
  const location = session.storyWorld.currentLocation;
  const party = session.party;
  return {
    at: new Date().toISOString(),
    runtime: status?.() ?? {},
    location: location ? { ...location, visit: session.storyWorld.visit } : null,
    player: { classId: session.hero?.classId ?? null, ...playerDigest(session.hero) },
    party: party
      ? {
        controlled: party.controlledId,
        active: party.activeIds,
        members: party.activeIds.map(id => ({ id, ...playerDigest(memberOf(session, id)), alive: party.alive(id) })),
      }
      : null,
    money: session.money,
    quests: questDigest(session, campaign),
    world: worldDigest(session),
    story: storyDigest(director),
    ui: ui?.() ?? null,
    ...(gmActions !== undefined ? { gm: { actions: gmActions } } : {}),
  };
}

export function fitStatusDigest(entry: Record<string, unknown>): { entry: Record<string, unknown>; trimmed: boolean } {
  const size = (value: unknown) => JSON.stringify(value).length;
  if (size(entry) <= STATUS_DIGEST_ENTRY_BUDGET) return { entry, trimmed: false };
  const candidates: Record<string, unknown>[] = [];
  const clone = structuredClone(entry);
  if (isRecord(clone.gm) && Array.isArray(clone.gm.actions)) {
    clone.gm.actions = clone.gm.actions.slice(-8);
    candidates.push(structuredClone(clone));
  }
  if (isRecord(clone.world) && Array.isArray(clone.world.entities)) {
    clone.world.entities = clone.world.entities.length;
    candidates.push(structuredClone(clone));
  }
  if (isRecord(clone.world)) {
    let changed = false;
    if (Array.isArray(clone.world.flags)) { clone.world.flags = clone.world.flags.length; changed = true; }
    if (Array.isArray(clone.world.choices)) { clone.world.choices = clone.world.choices.length; changed = true; }
    if (changed) candidates.push(structuredClone(clone));
  }
  if (isRecord(clone.quests)) {
    let changed = false;
    if (Array.isArray(clone.quests.active)) { clone.quests.active = clone.quests.active.length; changed = true; }
    if (Array.isArray(clone.quests.ready)) { clone.quests.ready = clone.quests.ready.length; changed = true; }
    if (changed) candidates.push(structuredClone(clone));
  }
  if (isRecord(clone.story) && Array.isArray(clone.story.lastCompleted)) {
    clone.story.lastCompleted = clone.story.lastCompleted.length;
    candidates.push(structuredClone(clone));
  }
  const fit = candidates.find(candidate => size(candidate) <= STATUS_DIGEST_ENTRY_BUDGET);
  return { entry: fit ?? candidates.at(-1) ?? clone, trimmed: true };
}

function isUnconfiguredOfflineShellEndpoint(endpoint: string): boolean {
  return typeof location !== 'undefined'
    && location.hostname === 'appassets.androidplatform.net'
    && endpoint === DIAGNOSTICS_REPORT_PATH;
}

export async function defaultStatusReportSend(payload: unknown, timeoutMs = STATUS_REPORT_TIMEOUT_MS): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const endpoint = diagnosticsReportUrl();
  if (isUnconfiguredOfflineShellEndpoint(endpoint)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return response.ok;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('上报超时');
    throw new Error(`网络错误：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function sendStatusReport(options: SendStatusReportOptions): Promise<StatusReportResult> {
  try {
    const { entry, trimmed } = fitStatusDigest(options.digest);
    const prefix = options.kind === 'gm-state' ? 'gm' : 'player';
    const payload = {
      version: DIAGNOSTIC_PAYLOAD_VERSION,
      entries: [{ id: `${prefix}:${Date.now()}`, kind: options.kind, time: new Date().toISOString(), digest: entry }],
    };
    const sent = await (options.send ?? defaultStatusReportSend)(payload);
    return sent
      ? { ok: true, ...(trimmed ? { reason: '已裁剪到上报上限' } : {}) }
      : { ok: false, reason: '上报端点不可用' };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
