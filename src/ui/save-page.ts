import {
  AUTO_SAVE_SLOT, MANUAL_SAVE_SLOT_COUNT, saveSlotLabel,
  type SaveGame, type SaveSlotRef
} from '../domain/save-game.ts';
import type { Session } from '../domain/session.ts';
import type { WorldIndex } from '../domain/content.ts';
import type { StoryUIContext } from '../application/ports.ts';
import { captureSessionSave } from '../application/saved-game.ts';
import type { SaveWorldReason, StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import { SAVE_BOARD, SAVE_BOARD_LAYOUT, SaveBoardList, drawSaveBoardRow, newestFirstSlots, saveBoardOrigin, saveRowTitle, type SaveBoardRow, type SaveBoardTextSink, type SaveBoardTextSpec } from './panels/save-board.ts';
import { drawNativeMessage, type NativeMessageBand } from './panels/native-message.ts';
import { MENU_CANVAS_HEIGHT, MENU_CANVAS_WIDTH } from './panels/modal-placement.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';
import type { MenuTextWriter } from './dom/menu-text.ts';
import { SaveSlotRename } from './save-slot-rename.ts';

/** 存档结果与「不能存取」的提示文本，原版取文本表 35331／35332／35342 条。 */
const SAVE_DONE = '保存成功', SAVE_FAILED = '保存失败', SAVE_UNAVAILABLE = '在当前的地图中无法进行存档。';
const SAVE_UNAVAILABLE_PRESSURE = '压测模式不能存档。';
const SAVE_UNAVAILABLE_LOADING = '地图正在载入，请稍后再存档。';
const SAVE_UNAVAILABLE_NO_SURVIVORS = '队伍已经全员阵亡，无法存档。';
const saveUnavailableNotice = (reason: SaveWorldReason): string =>
  reason === 'pressure' ? SAVE_UNAVAILABLE_PRESSURE
    : reason === 'loading' ? SAVE_UNAVAILABLE_LOADING
      : reason === 'no-survivors' ? SAVE_UNAVAILABLE_NO_SURVIVORS : SAVE_UNAVAILABLE;

/**
 * 存档/读档页宿主要提供的能力。控制器只负责这一页的状态和操作，
 * 整页重绘、忙碌标记、弹层定位和滚动区位置仍由菜单统一管理。
 */
export interface SavePageHost {
  readonly app: Pick<
    StoryUIContext,
    | 'saves'
    | 'saveSlot'
    | 'menuPanels'
    | 'storyClasses'
    | 'captureSaveThumbnail'
    | 'latestSaveThumbnail'
    | 'captureSaveWorld'
    | 'promptText'
    | 'resumeSlot'
  >;
  session(): Session | undefined;
  world(): WorldIndex | undefined;
  /** 当前剧情界面的素材表，和菜单页共用同一份存档槽图。 */
  contentAssets(): Record<string, string>;
  /** 菜单画布的屏幕倍率；改名输入卡的按钮与同屏确认框同尺寸。 */
  uiScale?(): number;
  render(): void;
  updateConfirmation(): void;
  updateSaveTitle?(key: string, title: string): void;
  updateSaveRows?(specs: readonly SaveBoardTextSpec[]): void;
  sync(): void;
  busy(): boolean;
  setItemNotice(message: string): void;
  updateNotice?(): void;
  /** 菜单已关闭时用于展示手动存档落盘结果（成功/失败）的非阻塞即时提示。 */
  showInstant?(message: string): void;
  /** 手动存档成功写入后的交接；剧情跳转用它判断“已先存档”。 */
  afterManualSave?(ref: number): void;
  modal(): UiSurface;
  /** 弹层文字的 DOM 出口；确认框正文与按钮文字都从这里登记。 */
  modalWriter(): MenuTextWriter;
  beginModal(width: number, height: number): void;
  scroll(name: string, x: number, y: number, width: number, height: number, surface: UiSurface): ScrollArea;
  finishScroll(name: string, scroll: ScrollArea, height: number): void;
}

interface PendingManualSave {
  readonly ref: number;
  readonly record: SaveGame<StoryWorldViewSnapshot>;
  readonly session: Session | undefined;
  readonly startedAt: number;
  readonly fallbackScreenshot?: string;
  committed: boolean;
}

/**
 * 存档槽页：自动槽固定一行，十个手动槽按写入时间倒序。
 * 页面自己的确认框、改名输入和读档请求都在这里；菜单只负责路由和整页重绘。
 */
export class SavePage {
  /** 一次只处理一个保存请求：截图和落盘期间重复点击不能写两次。 */
  private saving = false;
  /** 已确认但仍在等下一帧截图的手动存档；关页或切后台时立即回退最近缩略图落盘。 */
  private pendingSave?: PendingManualSave;
  private loadRequest?: AbortController;
  get isSaving(): boolean { return this.saving || !!this.pendingSave; }
  get isBusy(): boolean { return this.isSaving || !!this.loadRequest; }
  get isLoading(): boolean { return !!this.loadRequest; }
  /** 界面挂载代次；关页或切页后旧回调不改当前界面，但绝不丢弃已确认的保存。 */
  private uiSerial = 0;
  private saveConfirm?: SaveSlotRef;
  private loadConfirm?: SaveSlotRef;
  private deleteConfirm?: SaveSlotRef;
  private board?: SaveBoardList;
  private messageBand?: NativeMessageBand;
  private readonly slotRename = new SaveSlotRename();
  private readonly host: SavePageHost;

  constructor(host: SavePageHost) { this.host = host; }

  /** 页面自身有确认框或改名输入时，底层按钮不再接收输入。 */
  get blocksPage(): boolean {
    return this.isBusy || this.saveConfirm !== undefined || this.loadConfirm !== undefined
      || this.deleteConfirm !== undefined || this.slotRename.active;
  }

  /** 确认框会盖在页面之上，走菜单公共弹层。 */
  get modalOpen(): boolean {
    return this.saveConfirm !== undefined || this.loadConfirm !== undefined || this.deleteConfirm !== undefined;
  }

  /** 确认横带的弹层本地上下边界；菜单用它裁剪底层页面文字。 */
  get band(): NativeMessageBand | undefined {
    return this.messageBand;
  }

  get renaming(): boolean {
    return this.slotRename.active;
  }

  render(view: UiSurface, loading: boolean, sink?: SaveBoardTextSink): void {
    const app = this.host.app;
    const title = loading ? '读取存档' : '存档槽';
    if (sink) sink.add({ key: 'title', text: title, x: 512, y: 16, size: 28, color: GOLD, anchorX: 0.5, anchorY: 0 });
    else view.text(title, 512, 16, 0, 28).setOrigin(.5, 0);
    const content = this.host.contentAssets();
    const assets = { frame: content['save-slot'], empty: content['save-empty'] };
    const origin = saveBoardOrigin(view.width);
    // 自动存档固定一行置顶：读档页可读，存档页只展示；永远没有改名与删除。
    drawSaveBoardRow(view, assets, origin, SAVE_BOARD_LAYOUT.autoTop, this.saveRow(AUTO_SAVE_SLOT, loading), undefined, sink);
    // 十个手动槽放进滚动区；按写入时间倒序，最新的排最前，空槽排在后面。
    const scroll = this.host.scroll('slots', origin.x, SAVE_BOARD_LAYOUT.listTop, SAVE_BOARD.panelWidth, SAVE_BOARD_LAYOUT.listHeight, view);
    this.board = new SaveBoardList(view, scroll, assets, slot => this.saveRow(slot, loading));
    const specs = this.board.render(newestFirstSlots(slot => app.saves.peek(slot)));
    if (sink) for (const spec of specs) sink.add(spec);
    this.host.finishScroll('slots', scroll, (MANUAL_SAVE_SLOT_COUNT - 1) * SAVE_BOARD.rowStep + SAVE_BOARD.frameHeight);
  }

  /** 确认框由菜单的公共弹层画；三个确认只按用户打开的顺序存在一个。 */
  renderConfirmations(): void {
    const app = this.host.app;
    this.messageBand = undefined;
    if (this.loadConfirm !== undefined) {
      const slot = this.loadConfirm;
      this.host.beginModal(MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT);
      this.messageBand = drawNativeMessage(this.host.modal(), app.menuPanels.assets, '读取存档将丢失当前未保存的进度，确定读取？',
        () => { this.loadConfirm = undefined; void this.loadFromSlot(slot); },
        () => { this.loadConfirm = undefined; this.host.updateConfirmation(); }, this.host.modalWriter(), this.messageScroll());
    }
    if (this.saveConfirm !== undefined) {
      const slot = this.saveConfirm;
      this.host.beginModal(MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT);
      this.messageBand = drawNativeMessage(this.host.modal(), app.menuPanels.assets, '这个存档槽里已经有存档，确定覆盖？',
        () => { this.saveConfirm = undefined; void this.saveToSlot(slot); },
        () => { this.saveConfirm = undefined; this.host.updateConfirmation(); }, this.host.modalWriter(), this.messageScroll());
    }
    if (this.deleteConfirm !== undefined) {
      const slot = this.deleteConfirm;
      this.host.beginModal(MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT);
      this.messageBand = drawNativeMessage(this.host.modal(), app.menuPanels.assets, '删除后无法恢复，确定删除这个存档？',
        () => this.deleteSlot(slot),
        () => { this.deleteConfirm = undefined; this.host.updateConfirmation(); }, this.host.modalWriter(), this.messageScroll());
    }
  }

  /** 确认框正文过长时在弹层里滚动；滚动区仍走菜单统一登记入口。 */
  private messageScroll(): { scroll(name: string, x: number, y: number, width: number, height: number): ScrollArea } {
    return { scroll: (name, x, y, width, height) => this.host.scroll(name, x, y, width, height, this.host.modal()) };
  }

  /** Escape 只关最上层的存档确认；返回 true 表示这次按键已处理。 */
  handleEscape(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape') return false;
    if (this.deleteConfirm !== undefined) {
      event.preventDefault(); this.deleteConfirm = undefined; this.host.updateConfirmation(); return true;
    }
    if (this.loadConfirm !== undefined) {
      event.preventDefault(); this.loadConfirm = undefined; this.host.updateConfirmation(); return true;
    }
    if (this.saveConfirm !== undefined) {
      event.preventDefault(); this.saveConfirm = undefined; this.host.updateConfirmation(); return true;
    }
    return false;
  }

  /** 切后台或关页前把仍在等截图的已确认手动存档立即回退最近缩略图落盘。 */
  flushPendingSave(): void {
    const pending = this.pendingSave;
    if (!pending || pending.committed) return;
    if (this.host.session() !== pending.session) {
      pending.committed = true;
      this.pendingSave = undefined;
      this.saving = false;
      globalThis.storyDiagnostics?.record('save-cancelled', {
        mode: 'manual',
        slot: pending.ref,
        reason: 'session-changed',
      }, false);
      return;
    }
    this.commitPendingSave(pending, false);
  }

  /** 切换页面或关闭菜单时清掉确认框和改名输入；已确认但仍在等截图的保存立即转入落盘，不再静默丢弃。 */
  cancelPending(options?: { discardPending?: boolean }): void {
    this.loadRequest?.abort(); this.loadRequest = undefined;
    this.uiSerial++;
    this.board = undefined;
    this.saveConfirm = undefined;
    this.loadConfirm = undefined;
    this.deleteConfirm = undefined;
    this.slotRename.cancel();
    const pending = this.pendingSave;
    if (pending && !pending.committed) {
      if (!options?.discardPending && this.host.session() === pending.session) {
        this.commitPendingSave(pending, true);
      } else {
        pending.committed = true;
        this.pendingSave = undefined;
        globalThis.storyDiagnostics?.record('save-cancelled', {
          mode: 'manual',
          slot: pending.ref,
          reason: options?.discardPending ? 'destroy' : 'session-changed',
        }, false);
      }
    }
    this.saving = false;
  }

  /** 页面挂起时只收起未提交的系统输入框，保留当前页码与已提交的改名落盘回调。 */
  closeInput(): void { this.slotRename.closePrompt(); }

  destroy(): void {
    this.cancelPending({ discardPending: true });
  }

  /** 一行存档的读数、动作与行内控件；自动槽在存档页没有动作。 */
  private saveRow(ref: SaveSlotRef, loading: boolean): SaveBoardRow {
    const app = this.host.app;
    const reading = app.saves.peek(ref), title = saveRowTitle(ref, reading), auto = ref === AUTO_SAVE_SLOT;
    const action = loading
      ? reading.kind === 'ok' && app.resumeSlot ? () => this.requestLoad(ref) : undefined
      : auto ? undefined : () => this.requestSave(ref);
    // 行内控件用固定的槽位名（改名后仍叫「存档槽 N 删除」），行本身的标题才用自定义名字。
    const slotLabel = saveSlotLabel(ref);
    const controls = !auto && reading.kind === 'ok' ? [
      { text: '改名', label: `${slotLabel} 改名`, action: () => this.renameSlot(ref) },
      { text: '删除', label: `${slotLabel} 删除`, action: () => this.requestDelete(ref) },
    ] : !auto && reading.kind === 'unreadable' ? [
      { text: '删除', label: `${slotLabel} 删除`, action: () => this.requestDelete(ref) },
    ] : undefined;
    return { reading, action, label: title, title, auto, ...(controls ? { controls } : {}) };
  }

  private requestLoad(ref: SaveSlotRef): void {
    if (this.isBusy || this.host.busy() || this.host.app.saves.peek(ref).kind !== 'ok') return;
    this.loadConfirm = ref; this.host.updateConfirmation();
  }

  private async loadFromSlot(ref: SaveSlotRef): Promise<void> {
    const load = this.host.app.resumeSlot;
    if (!load || this.isBusy || this.host.busy()) return;
    const request = new AbortController(), session = this.host.session();
    this.loadRequest = request; this.host.updateConfirmation();
    const stillCurrent = () => !request.signal.aborted && this.loadRequest === request && this.host.session() === session;
    try { await load(ref, request.signal); }
    catch (error) { if (stillCurrent()) this.host.setItemNotice(error instanceof Error ? error.message : String(error)); }
    finally {
      if (stillCurrent()) {
        this.loadRequest = undefined;
        if (this.host.updateNotice) this.host.updateNotice(); else this.host.render();
        this.host.sync();
      } else if (this.loadRequest === request) this.loadRequest = undefined;
    }
  }

  /** 点一个手动槽：空槽直接存，已有存档先问一次再覆盖（原版对不可逆操作用是／否确认）。 */
  private requestSave(ref: SaveSlotRef): void {
    if (ref === AUTO_SAVE_SLOT || this.isSaving) return;
    if (this.host.app.saves.peek(ref).kind === 'empty') { void this.saveToSlot(ref); return; }
    this.saveConfirm = ref; this.host.updateConfirmation();
  }

  private saveToSlot(ref: SaveSlotRef): void {
    if (ref === AUTO_SAVE_SLOT || this.isSaving) return;
    const captured = captureSessionSave(this.host.session(), this.host.world(), this.host.app);
    if (!captured.ok) {
      this.host.setItemNotice(saveUnavailableNotice(captured.reason));
      if (this.host.updateNotice) this.host.updateNotice(); else this.host.render();
      return;
    }
    const pending: PendingManualSave = {
      ref,
      record: captured.record,
      session: this.host.session(),
      startedAt: performance.now(),
      fallbackScreenshot: this.host.app.latestSaveThumbnail?.(),
      committed: false,
    };
    // 没有截图能力时保持同步写档；有截图能力时等下一帧截完再写，失败或提前离页时自动回退最近缩略图并照常落盘。
    if (!this.host.app.captureSaveThumbnail) {
      this.commitPendingSave(pending, false);
      return;
    }
    this.pendingSave = pending;
    this.saving = true;
    this.host.updateConfirmation();
    const screenshot = this.host.app.captureSaveThumbnail();
    void screenshot.then(
      url => { if (url) pending.record.summary.screenshot = url; },
      () => undefined,
    ).finally(() => {
      if (pending.committed) return;
      const detached = this.pendingSave !== pending;
      this.commitPendingSave(pending, detached);
    });
  }

  private commitPendingSave(pending: PendingManualSave, detached: boolean): void {
    if (pending.committed) return;
    pending.committed = true;
    if (this.pendingSave === pending) this.pendingSave = undefined;
    if (!pending.record.summary.screenshot && pending.fallbackScreenshot) {
      pending.record.summary.screenshot = pending.fallbackScreenshot;
    }
    this.writeSlot(pending, detached);
  }

  private writeSlot(pending: PendingManualSave, detached: boolean): void {
    const { ref, record } = pending;
    try {
      this.host.app.saves.write(ref, record);
    } catch (error) {
      console.warn('存档写入失败', error);
      if (!detached) this.saving = false;
      this.handleWriteFailure(pending, detached, 'write', error);
      return;
    }
    const flushing = this.host.app.saves.flush?.(ref);
    if (!flushing) {
      if (!detached) this.saving = false;
      this.handleWriteComplete(pending, detached);
      return;
    }
    const serial = detached ? -1 : this.uiSerial;
    if (!detached) {
      this.saving = true;
      this.host.updateConfirmation();
    }
    void flushing.then(
      () => {
        const isDetached = detached || serial !== this.uiSerial;
        if (!isDetached) this.saving = false;
        this.handleWriteComplete(pending, isDetached);
      },
      error => {
        console.warn('存档写入失败', error);
        const isDetached = detached || serial !== this.uiSerial;
        if (!isDetached) this.saving = false;
        this.handleWriteFailure(pending, isDetached, 'flush', error);
      },
    );
  }

  private handleWriteComplete(pending: PendingManualSave, detached: boolean): void {
    const { ref, record, session, startedAt } = pending;
    const sameSession = this.host.session() === session;
    if (sameSession) this.host.app.saveSlot = ref;
    globalThis.storyDiagnostics?.record('save', {
      mode: 'manual',
      slot: ref,
      map: record.summary.mapId,
      elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
      detached,
      hasScreenshot: !!record.summary.screenshot,
    }, false);
    if (detached) {
      this.host.showInstant?.(SAVE_DONE);
    } else {
      this.renderWriteNotice(ref, SAVE_DONE);
    }
    // 只有真正落盘才算“跳转前已存档”；写失败时调用方保留待办，让玩家换槽重试。
    if (sameSession) this.host.afterManualSave?.(ref);
  }

  private handleWriteFailure(
    pending: PendingManualSave,
    detached: boolean,
    phase: 'write' | 'flush',
    error: unknown,
  ): void {
    const { ref, record, session } = pending;
    globalThis.storyDiagnostics?.record('save-error', {
      mode: 'manual',
      slot: ref,
      map: record.summary.mapId,
      phase,
      detached,
      reason: error instanceof Error ? error.message : String(error),
    });
    if (detached) {
      if (!this.isSaving && this.board && this.host.session() === session) {
        this.renderWriteNotice(ref, SAVE_FAILED);
      } else {
        this.host.showInstant?.(SAVE_FAILED);
      }
      return;
    }
    this.renderWriteNotice(ref, SAVE_FAILED);
  }

  private renderWriteNotice(ref: number, message: string): void {
    this.host.setItemNotice(message);
    if (this.board && this.host.updateSaveRows && this.host.updateNotice) {
      this.host.updateSaveRows(this.board.update(ref, newestFirstSlots(slot => this.host.app.saves.peek(slot))));
      this.host.updateNotice();
    } else {
      this.host.render();
    }
  }

  /** 删除手动存档；删掉的正是当前槽时清空 `saveSlot`。 */
  private requestDelete(ref: SaveSlotRef): void {
    if (this.isSaving || ref === AUTO_SAVE_SLOT) return;
    if (this.host.app.saves.peek(ref).kind === 'empty') return;
    this.deleteConfirm = ref; this.host.updateConfirmation();
  }

  private deleteSlot(ref: SaveSlotRef): void {
    const session = this.host.session();
    const finishDelete = (deleted: boolean) => {
      if (deleted) {
        if (this.host.session() === session && this.host.app.saveSlot === ref) this.host.app.saveSlot = undefined;
      } else {
        this.host.setItemNotice(SAVE_FAILED);
      }
      this.deleteConfirm = undefined;
      if (deleted && this.board && this.host.updateSaveRows && typeof ref === 'number') {
        this.host.updateSaveRows(this.board.update(ref, newestFirstSlots(slot => this.host.app.saves.peek(slot))));
        this.host.updateConfirmation();
      } else {
        this.host.render();
      }
    };
    try {
      this.host.app.saves.erase(ref);
    } catch (error) {
      console.warn('删除存档失败', error);
      finishDelete(false);
      return;
    }
    const flushing = this.host.app.saves.flush?.(ref);
    if (!flushing) {
      finishDelete(true);
      return;
    }
    this.deleteConfirm = undefined;
    this.saving = true;
    this.host.updateConfirmation();
    const serial = this.uiSerial;
    void flushing.then(
      () => {
        if (this.host.session() === session && this.host.app.saveSlot === ref) this.host.app.saveSlot = undefined;
        if (serial !== this.uiSerial) return;
        this.saving = false;
        finishDelete(true);
      },
      error => {
        console.warn('删除存档失败', error);
        if (serial !== this.uiSerial) {
          if (!this.isSaving && this.board && this.host.session() === session) finishDelete(false);
          else this.host.showInstant?.(SAVE_FAILED);
          return;
        }
        this.saving = false;
        finishDelete(false);
      },
    );
  }

  /** 改名：手机系统键盘输入，只收中文、英文、数字；确认后只改摘要里的名字。 */
  private renameSlot(ref: SaveSlotRef): void {
    const session = this.host.session();
    this.slotRename.start(ref, this.host.app, {
      current: () => this.host.session() === session, scale: () => this.host.uiScale?.() ?? 1,
      opened: () => this.host.sync(),
      finished: (slot, submitted, failed) => {
        if (submitted || failed) {
          if (failed) this.host.setItemNotice(SAVE_FAILED);
          const title = saveRowTitle(slot, this.host.app.saves.peek(slot));
          if (this.board && this.host.updateSaveTitle) {
            this.board.updateTitle(slot, title); this.host.updateSaveTitle(`save-slot-${slot}-title`, title);
            if (failed) this.host.updateNotice?.();
          } else this.host.render();
        }
        this.host.sync();
      },
    });
  }

}
