import { AUTO_SAVE_SLOT, saveSlotLabel, type SaveSlotRef } from '../domain/save-game.ts';
import { TEXT_COLORS } from './text-style.ts';

/** 云页状态行在滚动内容里的纵坐标，以及自身的字号和底部留白。 */
export const CLOUD_STATUS_Y = 72;
export const CLOUD_STATUS_SIZE = 22;
const CLOUD_STATUS_PADDING = 8;

const PANEL = { x: 200, y: 80, width: 800, height: 520 } as const;
const CONTENT = {
  left: PANEL.x + 72,
  top: PANEL.y + 84,
  width: PANEL.width - 72 - 72,
  bottom: PANEL.y + PANEL.height - 72,
} as const;

export const CLOUD_PAGE = {
  entry: { x: 1010, y: 21, width: 160, height: 67 },
  panel: PANEL,
  titleY: 20,
  content: CONTENT,
  accountLabel: { x: CONTENT.left, y: CONTENT.top },
  passwordLabel: { x: CONTENT.left, y: CONTENT.top + 74 },
  accountInput: { x: CONTENT.left + 90, y: CONTENT.top - 6, width: CONTENT.width - 90, height: 48, fontSize: 24 },
  passwordInput: { x: CONTENT.left + 90, y: CONTENT.top + 68, width: CONTENT.width - 90, height: 48, fontSize: 24 },
  login: { x: CONTENT.left + 100, y: CONTENT.top + 150, width: 200, height: 72 },
  register: { x: CONTENT.left + 360, y: CONTENT.top + 150, width: 200, height: 72 },
  note: { x: CONTENT.left, y: CONTENT.top + 236, width: CONTENT.width, height: CONTENT.bottom - (CONTENT.top + 236) },
  loggedInNote: { x: CONTENT.left, y: CONTENT.top + 226, width: CONTENT.width, height: CONTENT.bottom - (CONTENT.top + 226) },
  changePassword: { x: CONTENT.left + CONTENT.width - 160, y: CONTENT.top - 14, width: 160, height: 56 },
  actions: { x: CONTENT.left, y: CONTENT.top + 100, width: 200, height: 72, step: 220 },
} as const;

type CloudPageStatusKind = 'info' | 'success' | 'error';

export interface CloudPageStatus {
  kind: CloudPageStatusKind;
  text: string;
}

export interface CloudPageState {
  available: boolean;
  account: string;
  loggedIn: boolean;
  busy: boolean;
  cloudCount?: number;
  status?: CloudPageStatus;
}

export interface CloudPageActions {
  back(): void;
  login(): void;
  register(): void;
  upload(): void;
  download(): void;
  changePassword(): void;
  logout(): void;
}

export function cloudStatusColor(kind: CloudPageStatusKind): string {
  if (kind === 'success') return TEXT_COLORS.success;
  if (kind === 'error') return TEXT_COLORS.dangerSoft;
  return TEXT_COLORS.primary;
}

export function cloudStatusText(state: CloudPageState): string | undefined {
  if (state.busy) return state.status?.text ?? '正在连接云端…';
  return state.status?.text;
}

export function cloudStatusKind(state: CloudPageState): CloudPageStatusKind {
  return state.busy ? 'info' : state.status?.kind ?? 'info';
}

/** 状态行文字与颜色只在这里判断，面板和增量更新共用同一份结果。 */
export function cloudStatusLine(state: CloudPageState): { text: string; color: string } {
  const status = cloudStatusText(state);
  return {
    text: status ?? (!state.available ? '云存档暂不可用，本机存档不受影响。' : ''),
    color: !state.available && !status ? TEXT_COLORS.dangerSoft : cloudStatusColor(cloudStatusKind(state)),
  };
}

/**
 * 状态行比视口高时，把可滚动范围撑到能放下整段文字，并滚到刚好让状态行完整可见的位置。
 * `top` 在这里夹紧，不依赖 ScrollArea setter，测试替身与线上行为一致。
 */
export function cloudStatusScroll(viewport: number, statusHeight: number): { extent: number; top: number } {
  const extent = Math.max(viewport, CLOUD_STATUS_Y + statusHeight + CLOUD_STATUS_PADDING);
  return { extent, top: Math.min(CLOUD_STATUS_Y, Math.max(0, extent - viewport)) };
}

interface CloudFailureSummary {
  slot: SaveSlotRef;
  reason: string;
}

/**
 * 把同原因的失败槽位合并成一段，连续数字槽压成区间。
 * 逐槽罗列会把状态行撑到十几行，既读不完也会被滚动区裁断。
 */
export function summarizeCloudFailures(failures: readonly CloudFailureSummary[]): string {
  const reasons = new Map<string, SaveSlotRef[]>();
  for (const failure of failures) {
    const slots = reasons.get(failure.reason);
    if (slots) slots.push(failure.slot);
    else reasons.set(failure.reason, [failure.slot]);
  }
  return [...reasons].map(([reason, slots]) => `${slotRanges(slots)}：${reason}`).join('；');
}

function slotRanges(slots: readonly SaveSlotRef[]): string {
  const numbers = [...new Set(slots.filter((slot): slot is number => typeof slot === 'number'))]
    .sort((left, right) => left - right);
  const labels = slots.includes(AUTO_SAVE_SLOT) ? [saveSlotLabel(AUTO_SAVE_SLOT)] : [];
  for (let index = 0; index < numbers.length; index += 1) {
    const start = index;
    while (index + 1 < numbers.length && numbers[index + 1] === numbers[index] + 1) index += 1;
    if (index - start >= 2) labels.push(`存档槽 ${numbers[start] + 1}–${numbers[index] + 1}`);
    else for (let cursor = start; cursor <= index; cursor += 1) labels.push(saveSlotLabel(numbers[cursor]));
  }
  return labels.join('、');
}
