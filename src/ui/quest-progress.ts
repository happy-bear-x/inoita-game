import type { CampaignQuest } from '../domain/campaign.ts';
import type { QuestStatus } from '../domain/content.ts';

export interface QuestNoticeState {
  status: QuestStatus;
  goals?: Readonly<Record<string, number>>;
}

export interface QuestNotices {
  snapshot: Map<string, QuestNoticeState>;
  completions: string[];
  progress?: string;
}

export interface QuestView {
  readonly status: QuestStatus;
  readonly goals: Readonly<Record<string, number>>;
}

const sameGoals = (a: Readonly<Record<string, number>> | undefined, b: Readonly<Record<string, number>> | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => a[key] === b[key]);
};

const PROGRESS_LINE_BUDGET = 32;
const PROGRESS_LABEL_MAX = 20;
const PROGRESS_MAX_ITEMS = 3;

export function questNotices(
  previous: ReadonlyMap<string, QuestNoticeState>,
  quests: ReadonlyMap<string, QuestView>,
  definition: (id: string) => CampaignQuest | undefined,
): QuestNotices {
  const snapshot = new Map<string, QuestNoticeState>();
  const completions: string[] = [];
  const changes: string[] = [];

  for (const [id, state] of quests) {
    const quest = definition(id);
    if (!quest || quest.completion !== 'all' || quest.journal === false) continue;

    const tracked = state.status === 'active' || state.status === 'ready';
    const goals = tracked ? state.goals : undefined;
    const before = previous.get(id);
    const unchanged = before?.status === state.status && sameGoals(before.goals, goals);
    snapshot.set(id, unchanged ? before : { status: state.status, goals: goals ? { ...goals } : undefined });

    if (!before) continue;
    if (state.status === 'ready') {
      if (before.status !== 'ready') completions.push(`任务完成：${quest.title}`);
      continue;
    }
    if (state.status !== 'active' || before.status !== 'active' || !before.goals) continue;
    for (const goal of quest.goals) {
      const count = Math.min(goal.quantity, state.goals[goal.id] ?? 0);
      const old = Math.min(goal.quantity, before.goals[goal.id] ?? 0);
      if (count <= old) continue;
      const raw = goal.label ?? quest.guidance.counterLabel ?? goal.target;
      const label = raw.length > PROGRESS_LABEL_MAX ? `${raw.slice(0, PROGRESS_LABEL_MAX - 1)}…` : raw;
      changes.push(`${label} ${count}/${goal.quantity}`);
    }
  }

  if (!changes.length) return { snapshot, completions };
  const prefix = '任务进度：';
  const shown: string[] = [];
  let width = prefix.length;
  for (const change of changes) {
    if (shown.length >= PROGRESS_MAX_ITEMS) break;
    const addition = change.length + (shown.length ? 1 : 0);
    if (shown.length && width + addition + 1 > PROGRESS_LINE_BUDGET) break;
    shown.push(change);
    width += addition;
  }
  return {
    snapshot,
    completions,
    progress: `${prefix}${shown.join('、')}${shown.length < changes.length ? '…' : ''}`,
  };
}
