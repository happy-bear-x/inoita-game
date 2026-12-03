import { TEXT_COLORS } from './text-style.ts';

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
