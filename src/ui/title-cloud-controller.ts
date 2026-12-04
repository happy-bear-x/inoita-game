import type { CloudSavePort } from '../application/cloud-save.ts';
import { backupLocalSaves, restoreCloudSaves, type CloudSyncResult } from '../application/cloud-save-sync.ts';
import type { MenuContext } from '../application/ports.ts';
import {
  CLOUD_NEW_PASSWORD_SAME_MESSAGE,
  CLOUD_PASSWORD_CHANGED_MESSAGE,
  CLOUD_SESSION_RENEW_WINDOW_MS,
  normalizeCloudAccount,
  validateCloudAccount,
  validateCloudPassword,
} from '../domain/cloud-save.ts';
import type { CredentialInputRect } from './cloud-credentials-input.ts';
import { CLOUD_PAGE, cloudStatusLine, summarizeCloudFailures, type CloudPageActions, type CloudPageState, type CloudPageStatus } from './cloud-save-layout.ts';
import type { MenuTextLayer, MenuTextSpec } from './dom/menu-text.ts';
import type { UiNode } from './dom/node.ts';
import { drawCloudSavePage, fitCloudStatusScroll } from './panels/cloud-save-panel.ts';
import { PasswordChangePrompt } from './password-change-prompt.ts';
import { frameRect } from './viewport.ts';
import { GOLD, type ScrollArea, type UiSurface } from './widgets.ts';

const SLOT_FRAME = '/assets/ui/title-menu/slot.png';
const CLOSE_IMAGE = '/assets/ui/menus/close.png';
const CLOSE_PRESSED = '/assets/ui/menus/close-pressed.png';

const COLOR_CHANNEL_MASK = 0xff;
const RED_CHANNEL_SHIFT = 16;
const GREEN_CHANNEL_SHIFT = 8;

function fadeColor(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return color;
  const value = parseInt(match[1], 16);
  return `rgba(${value >> RED_CHANNEL_SHIFT & COLOR_CHANNEL_MASK},${value >> GREEN_CHANNEL_SHIFT & COLOR_CHANNEL_MASK},${value & COLOR_CHANNEL_MASK},${Math.max(0, Math.min(1, alpha)).toFixed(2)})`;
}

export type CloudCredentialsView = {
  readonly focused: boolean;
  show(): void;
  hide(): void;
  blur(): void;
  setRects(account: CredentialInputRect, password: CredentialInputRect): void;
  setValues(account: string, password: string): void;
  destroy(): void;
};

export interface TitleCloudHost {
  readonly app: MenuContext;
  readonly surface?: UiSurface;
  readonly menuText?: MenuTextLayer;
  readonly page: string;
  isSceneActive(): boolean;
  hasConfirmAction(): boolean;
  isRenamingSlot(): boolean;
  setCloudPage(): void;
  render(): void;
  layout(): void;
  showConfirmation(): void;
  openSlots(): void;
  confirm(message: string): Promise<boolean>;
  resetChallengeClicks(): void;
  closeDialogs(): void;
  cancelSlotRequest(): void;
}

export class TitleCloudController {
  private request?: AbortController;
  private serial = 0;
  private busy = false;
  accountInput = '';
  password = '';
  private status?: CloudPageStatus;
  private count?: number;
  scroll?: ScrollArea;
  private renderedBranch?: string;
  private controls: UiNode[] = [];
  private passwordPrompt?: PasswordChangePrompt;
  private credentials?: CloudCredentialsView;
  private readonly host: TitleCloudHost;

  constructor(host: TitleCloudHost) {
    this.host = host;
  }

  get passwordActive(): boolean {
    return !!this.passwordPrompt?.active;
  }

  get credentialsFocused(): boolean {
    return !!this.credentials?.focused;
  }

  initViews(credentials?: CloudCredentialsView): void {
    this.passwordPrompt = new PasswordChangePrompt();
    this.credentials = credentials;
  }

  hideCredentials(): void {
    this.credentials?.hide();
  }

  closePasswordPrompt(): void {
    this.passwordPrompt?.close();
  }

  clearBranch(): void {
    this.renderedBranch = undefined;
    this.controls = [];
  }

  dispose(): void {
    this.clearBranch();
    this.cancelRequest();
    this.passwordPrompt?.close();
    this.credentials?.destroy();
    this.credentials = undefined;
    this.scroll = undefined;
  }

  cancelRequest(): void {
    this.request?.abort();
    this.request = undefined;
    this.serial += 1;
    this.busy = false;
    this.password = '';
    this.status = undefined;
  }

  open(): void {
    const h = this.host;
    h.resetChallengeClicks();
    h.closeDialogs();
    h.cancelSlotRequest();
    this.cancelRequest();
    const request = new AbortController();
    this.request = request;
    const serial = ++this.serial;
    h.setCloudPage();
    this.count = undefined;
    h.render();
    const cloud = h.app.cloud;
    if (!cloud) {
      this.status = { kind: 'error', text: '云存档暂不可用，本机存档不受影响。' };
      h.render();
      return;
    }
    if (cloud.account) this.accountInput = cloud.account;
    if (!cloud.loggedIn) { h.render(); return; }
    void this.refreshCloud(request, serial);
  }

  tryIncrementalUpdate(domSpecs: MenuTextSpec[]): boolean {
    const branch = this.host.page === 'cloud' ? `${!!this.host.app.cloud?.loggedIn}:${!!this.host.app.cloud}` : undefined;
    if (branch && branch === this.renderedBranch) {
      if (this.host.hasConfirmAction()) this.host.showConfirmation();
      else this.updatePage(domSpecs);
      return true;
    }
    this.renderedBranch = branch;
    return false;
  }

  drawPage(view: UiSurface): MenuTextSpec[] {
    const { texts, controls, scroll } = drawCloudSavePage(
      view,
      this.state(),
      this.actions(),
      { frame: SLOT_FRAME, close: CLOSE_IMAGE, closePressed: CLOSE_PRESSED },
      true,
    );
    this.controls = controls;
    this.scroll = scroll;
    if (scroll) scroll.onScroll = () => this.host.menuText?.refresh();
    return texts;
  }

  syncCredentials(): void {
    const credentials = this.credentials;
    if (!credentials) return;
    if (!this.credentialsVisible()) { credentials.hide(); return; }
    const rects = this.credentialRects();
    if (!rects) { credentials.hide(); return; }
    credentials.setRects(rects.account, rects.password);
    credentials.setValues(this.accountInput, this.password);
    credentials.show();
  }

  private state(): CloudPageState {
    return {
      available: !!this.host.app.cloud,
      account: this.accountInput,
      loggedIn: !!this.host.app.cloud?.loggedIn,
      busy: this.busy,
      cloudCount: this.count,
      status: this.status,
    };
  }

  private actions(): CloudPageActions {
    return {
      back: () => this.host.openSlots(),
      login: () => { void this.submitCloud('login'); },
      register: () => { void this.submitCloud('register'); },
      upload: () => { void this.backupCloud(); },
      download: () => { void this.restoreCloud(); },
      changePassword: () => this.changePassword(),
      logout: () => { void this.logoutCloud(); },
    };
  }

  private updatePage(domSpecs: MenuTextSpec[]): void {
    const view = this.host.surface;
    if (!view || this.host.page !== 'cloud') return;
    const state = this.state();
    const disabled = state.busy || !state.available;
    const labels = state.loggedIn ? ['修改密码', '上传云存档', '下载云存档', '退出登录'] : ['登录', '注册'];
    for (const button of this.controls) {
      if (!labels.includes(String(button.getData('label')))) continue;
      const setEnabled = button.getData('setEnabled') as ((enabled: boolean) => void) | undefined;
      setEnabled?.(!disabled);
    }
    const replace = (key: string, value: string, color?: string) => {
      const spec = domSpecs.find(item => item.key === key);
      if (spec) {
        spec.text = value;
        if (color) spec.style.color = color;
      }
    };
    if (state.loggedIn) {
      replace('cloud-account', `已登录：${state.account}`);
      replace('cloud-count', state.cloudCount === undefined ? '云端存档：正在读取…' : `云端存档：${state.cloudCount} 个`);
    }
    for (const label of labels) {
      const spec = domSpecs.find(item => item.key === `cloud-button-${label}`);
      if (spec) spec.style.color = disabled ? fadeColor(GOLD, .4) : GOLD;
    }
    const line = cloudStatusLine(state);
    const statusSpec = domSpecs.find(item => item.key === 'cloud-status');
    const previousStatus = statusSpec?.text;
    replace('cloud-status', line.text, line.color);
    if (statusSpec && previousStatus !== line.text && this.scroll) {
      fitCloudStatusScroll(view, this.scroll, line.text);
    }
    this.host.menuText?.renderPage('cloud');
    this.host.layout();
  }

  private renderIfCloud(): void {
    if (this.host.page === 'cloud' && this.host.isSceneActive()) this.host.render();
  }

  private async refreshCloud(request: AbortController, serial: number): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud) return;
    const account = cloud.account;
    this.busy = true;
    this.status = { kind: 'info', text: '正在检查登录…' };
    this.host.render();
    if (!await this.renewCloudIfNeeded(cloud, request, serial)) {
      if (request.signal.aborted || serial !== this.serial) return;
      this.busy = false;
      this.renderIfCloud();
      return;
    }
    if (request.signal.aborted || serial !== this.serial) return;
    this.status = { kind: 'info', text: '正在读取云端存档…' };
    this.host.render();
    const result = await cloud.list(request.signal);
    if (request.signal.aborted || serial !== this.serial) return;
    this.busy = false;
    if (result.ok) {
      this.count = result.value.length;
      this.status = undefined;
    } else {
      if (result.error.code === 'unauthorized') {
        if (account) this.accountInput = account;
        this.count = undefined;
        if (!cloud.loggedIn) cloud.forget();
      }
      this.status = { kind: 'error', text: result.error.message };
    }
    this.renderIfCloud();
  }

  private async renewCloudIfNeeded(cloud: CloudSavePort, request: AbortController, serial: number): Promise<boolean> {
    const expiresAt = cloud.expiresAt;
    if (expiresAt === undefined) return true;
    if (expiresAt - Date.now() > CLOUD_SESSION_RENEW_WINDOW_MS) return true;
    const absoluteExpiresAt = cloud.absoluteExpiresAt;
    if (absoluteExpiresAt !== undefined && absoluteExpiresAt <= expiresAt) return true;
    this.status = { kind: 'info', text: '登录即将过期，正在续期…' };
    this.renderIfCloud();
    const result = await cloud.refresh(request.signal);
    if (request.signal.aborted || serial !== this.serial) return false;
    if (result.ok) return true;
    if (result.error.code === 'unauthorized') {
      this.accountInput = cloud.account ?? this.accountInput;
      this.count = undefined;
      if (!cloud.loggedIn) cloud.forget();
      this.status = { kind: 'error', text: '登录已到期，请重新登录。' };
      this.renderIfCloud();
      return false;
    }
    return true;
  }

  private changePassword(): void {
    const cloud = this.host.app.cloud;
    if (!cloud || this.busy) return;
    if (this.host.app.promptPasswordChange) {
      void this.host.app.promptPasswordChange().then(values => {
        if (values) void this.submitPasswordChange(values.currentPassword, values.newPassword);
      }, () => {});
      return;
    }
    this.passwordPrompt?.show({
      scale: () => this.host.surface?.root.getWorldTransformMatrix().scaleX ?? 1,
      onConfirm: (currentPassword, newPassword) => { void this.submitPasswordChange(currentPassword, newPassword); },
      onCancel: () => {},
    });
  }

  private async submitPasswordChange(currentPassword: string, newPassword: string): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud || this.busy) return;
    if (!currentPassword) { this.status = { kind: 'error', text: '请输入当前密码。' }; this.host.render(); return; }
    const problem = validateCloudPassword(newPassword);
    if (problem) { this.status = { kind: 'error', text: problem }; this.host.render(); return; }
    if (newPassword === currentPassword) {
      this.status = { kind: 'error', text: CLOUD_NEW_PASSWORD_SAME_MESSAGE };
      this.host.render();
      return;
    }
    const request = this.request ?? (this.request = new AbortController());
    const serial = ++this.serial;
    this.busy = true;
    this.status = { kind: 'info', text: '正在修改密码…' };
    this.host.render();
    const result = await cloud.changePassword(currentPassword, newPassword, request.signal);
    if (request.signal.aborted || serial !== this.serial) return;
    this.busy = false;
    if (!result.ok) {
      if (result.error.code === 'unauthorized') this.accountInput = cloud.account ?? this.accountInput;
      this.status = { kind: 'error', text: result.error.message };
      this.renderIfCloud();
      return;
    }
    this.accountInput = result.value.account;
    this.status = { kind: 'success', text: CLOUD_PASSWORD_CHANGED_MESSAGE };
    this.renderIfCloud();
  }

  private async submitCloud(mode: 'login' | 'register'): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud || this.busy) return;
    this.credentials?.blur();
    const account = normalizeCloudAccount(this.accountInput);
    const problem = validateCloudAccount(account) ?? validateCloudPassword(this.password);
    if (problem) {
      this.status = { kind: 'error', text: problem };
      this.host.render();
      return;
    }
    this.accountInput = account;
    const request = this.request ?? (this.request = new AbortController());
    const serial = ++this.serial;
    this.busy = true;
    this.status = { kind: 'info', text: mode === 'login' ? '正在登录…' : '正在注册…' };
    this.host.render();
    const result = mode === 'login'
      ? await cloud.login(account, this.password, request.signal)
      : await cloud.register(account, this.password, request.signal);
    if (request.signal.aborted || serial !== this.serial) return;
    this.busy = false;
    if (!result.ok) {
      this.status = { kind: 'error', text: result.error.message };
      if (result.error.code === 'unauthorized') this.accountInput = account;
      this.renderIfCloud();
      return;
    }
    this.password = '';
    this.accountInput = result.value.account;
    this.status = { kind: 'success', text: mode === 'login' ? '登录成功。' : '注册成功，已登录。' };
    this.renderIfCloud();
    await this.refreshCloud(request, serial);
    if (serial === this.serial && this.host.page === 'cloud' && this.host.isSceneActive()
      && this.status === undefined && this.host.app.cloud?.loggedIn) {
      this.status = { kind: 'success', text: mode === 'login' ? '登录成功，云端存档已读取。' : '注册成功，已登录。' };
      this.host.render();
    }
  }

  private async logoutCloud(): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud || this.busy) return;
    const request = this.request ?? (this.request = new AbortController());
    const serial = ++this.serial;
    const account = cloud.account;
    this.busy = true;
    this.status = { kind: 'info', text: '正在退出登录…' };
    this.host.render();
    await cloud.logout(request.signal);
    if (request.signal.aborted || serial !== this.serial) return;
    this.busy = false;
    this.password = '';
    this.count = undefined;
    if (account) this.accountInput = account;
    this.status = { kind: 'info', text: '已退出登录。' };
    this.renderIfCloud();
  }

  private async runSyncOperation(
    initialMessage: string,
    verb: string,
    execute: (
      cloud: CloudSavePort,
      request: AbortController,
      progress: (message: string) => void,
    ) => Promise<CloudSyncResult>,
    onDone: (result: CloudSyncResult, request: AbortController, serial: number) => void,
  ): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud || this.busy) return;
    const request = this.request ?? (this.request = new AbortController());
    const serial = ++this.serial;
    this.busy = true;
    this.status = { kind: 'info', text: initialMessage };
    this.host.render();
    let result: CloudSyncResult;
    try {
      result = await execute(cloud, request, message => {
        if (serial !== this.serial) return;
        this.status = { kind: 'info', text: message };
        this.renderIfCloud();
      });
    } catch (error) {
      if (request.signal.aborted || serial !== this.serial) return;
      this.busy = false;
      this.status = { kind: 'error', text: error instanceof Error ? error.message : '云存档操作失败。' };
      this.renderIfCloud();
      return;
    }
    if (request.signal.aborted || serial !== this.serial) return;
    this.busy = false;
    this.status = { kind: this.syncStatusKind(result), text: this.syncMessage(result, verb) };
    this.renderIfCloud();
    onDone(result, request, serial);
  }

  private backupCloud(): Promise<void> {
    return this.runSyncOperation(
      '正在读取本机存档…',
      '上传',
      (cloud, request, progress) => backupLocalSaves({
        cloud,
        saves: this.host.app.saves,
        confirm: message => this.host.confirm(message),
        progress,
        signal: request.signal,
      }),
      (result, request, serial) => {
        // 上传途中被 401 顶下线时不要再发无令牌查询，否则会用通用掉线文案盖掉精确汇总。
        if ((result.ok || result.completed > 0) && this.host.app.cloud?.loggedIn) void this.refreshCloudCount(request, serial);
      },
    );
  }

  private restoreCloud(): Promise<void> {
    return this.runSyncOperation(
      '正在读取云端存档…',
      '恢复',
      (cloud, request, progress) => restoreCloudSaves({
        cloud,
        validate: this.host.app.validateCloudSave,
        saves: this.host.app.saves,
        confirm: message => this.host.confirm(message),
        progress,
        signal: request.signal,
      }),
      result => {
        if (result.ok && result.completed > 0 && this.host.isSceneActive()) this.host.openSlots();
      },
    );
  }

  private async refreshCloudCount(request: AbortController, serial: number): Promise<void> {
    const cloud = this.host.app.cloud;
    if (!cloud) return;
    const result = await cloud.list(request.signal);
    if (request.signal.aborted || serial !== this.serial) return;
    if (result.ok) {
      this.count = result.value.length;
      this.renderIfCloud();
    } else if (result.error.code === 'unauthorized') {
      this.count = undefined;
      // 客户端比对过存储，只有它确认当前登录态失效时才清；别的标签页刚登录的令牌要保留。
      if (!cloud.loggedIn) cloud.forget();
      this.status = { kind: 'error', text: result.error.message };
      this.renderIfCloud();
    }
  }

  private syncStatusKind(result: CloudSyncResult): CloudPageStatus['kind'] {
    if (result.ok) return 'success';
    return result.cancelled || result.aborted ? 'info' : 'error';
  }

  private syncMessage(result: CloudSyncResult, verb: string): string {
    if (result.cancelled) return '已取消。';
    if (result.aborted) return '操作已取消。';
    if (result.error) return result.error;
    if (result.total === 0) return '没有可处理的存档。';
    const details = summarizeCloudFailures(result.failures);
    const summary = `${verb}成功 ${result.completed} 个`;
    return details ? `${summary}，${result.failures.length} 个失败（${details}）` : `${summary}。`;
  }

  private credentialsVisible(): boolean {
    const h = this.host;
    return h.page === 'cloud'
      && !!h.surface
      && !!h.app.cloud
      && !h.app.cloud.loggedIn
      && h.app.ui.ready
      && !h.app.ui.suspended
      && h.isSceneActive()
      && !h.hasConfirmAction()
      && !h.isRenamingSlot()
      && !this.passwordPrompt?.active;
  }

  private credentialRects(): { account: CredentialInputRect; password: CredentialInputRect } | undefined {
    const surface = this.host.surface;
    if (!surface) return;
    const frame = frameRect();
    if (!frame.width || !frame.height) return;
    const matrix = surface.root.getWorldTransformMatrix();
    const map = (local: { x: number; y: number; width: number; height: number; fontSize: number }): CredentialInputRect => {
      const point = matrix.transformPoint(local.x, local.y);
      return {
        left: point.x,
        top: point.y,
        width: local.width * matrix.scaleX,
        height: local.height * matrix.scaleY,
        fontSize: local.fontSize * matrix.scaleY,
      };
    };
    return { account: map(CLOUD_PAGE.accountInput), password: map(CLOUD_PAGE.passwordInput) };
  }
}
