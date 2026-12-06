import {
  AUTO_SAVE_SLOT, MANUAL_SAVE_SLOT_COUNT, saveSlotLabel,
  type SaveGame, type SaveSlotRef
} from '../domain/save-game.ts';
import type { Session } from '../domain/session.ts';
import type { WorldIndex } from '../domain/content.ts';
import type { StoryUIContext } from '../application/ports.ts';
import { captureSessionSave } from '../application/saved-game.ts';
import type { SaveWorldReason, StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import { SAVE_BOARD, SaveBoardList, drawSaveBoardRow, newestFirstSlots, saveBoardOrigin, saveRowTitle, type SaveBoardLayout, type SaveBoardRow, type SaveBoardTextSink, type SaveBoardTextSpec } from './panels/save-board.ts';
import { drawNativeMessage, type NativeMessageBand } from './panels/native-message.ts';
import { MENU_CANVAS_HEIGHT, MENU_CANVAS_WIDTH } from './menu-layout.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';
import type { MenuTextWriter } from './dom/menu-text.ts';
import { SaveSlotRename } from './save-slot-rename.ts';

const IN_GAME_SAVE_BOARD_LAYOUT: SaveBoardLayout = {
  autoTop: 44,
  listTop: 44 + SAVE_BOARD.rowStep,
  listHeight: 384,
};

const SAVE_DONE = '保存成功', SAVE_FAILED = '保存失败', SAVE_UNAVAILABLE = '在当前的地图中无法进行存档。';
const SAVE_UNAVAILABLE_PRESSURE = '压测模式不能存档。';
const SAVE_UNAVAILABLE_LOADING = '地图正在载入，请稍后再存档。';
const SAVE_UNAVAILABLE_NO_SURVIVORS = '队伍已经全员阵亡，无法存档。';
const saveUnavailableNotice = (reason: SaveWorldReason): string =>
  reason === 'pressure' ? SAVE_UNAVAILABLE_PRESSURE
    : reason === 'loading' ? SAVE_UNAVAILABLE_LOADING
      : reason === 'no-survivors' ? SAVE_UNAVAILABLE_NO_SURVIVORS : SAVE_UNAVAILABLE;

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
  contentAssets(): Record<string, string>;
  uiScale?(): number;
  render(): void;
  updateConfirmation(): void;
  updateSaveTitle?(key: string, title: string): void;
  updateSaveRows?(specs: readonly SaveBoardTextSpec[]): void;
  sync(): void;
  busy(): boolean;
  setItemNotice(message: string): void;
  updateNotice?(): void;
  showInstant?(message: string): void;
  afterManualSave?(ref: number): void;
  modal(): UiSurface;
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

export class SavePage {
  private saving = false;
  private pendingSave?: PendingManualSave;
  private loadRequest?: AbortController;
  get isSaving(): boolean { return this.saving || !!this.pendingSave; }
  get isBusy(): boolean { return this.isSaving || !!this.loadRequest; }
  get isLoading(): boolean { return !!this.loadRequest; }
  private uiSerial = 0;
  private saveConfirm?: SaveSlotRef;
  private loadConfirm?: SaveSlotRef;
  private deleteConfirm?: SaveSlotRef;
  private board?: SaveBoardList;
  private messageBand?: NativeMessageBand;
  private readonly slotRename = new SaveSlotRename();
  private readonly host: SavePageHost;

  constructor(host: SavePageHost) { this.host = host; }

  get blocksPage(): boolean {
    return this.isBusy || this.saveConfirm !== undefined || this.loadConfirm !== undefined
      || this.deleteConfirm !== undefined || this.slotRename.active;
  }

  get modalOpen(): boolean {
    return this.saveConfirm !== undefined || this.loadConfirm !== undefined || this.deleteConfirm !== undefined;
  }

  get band(): NativeMessageBand | undefined {
    return this.messageBand;
  }

  get renaming(): boolean {
    return this.slotRename.active;
  }

  render(view: UiSurface, loading: boolean, sink?: SaveBoardTextSink): void {
    const app = this.host.app;
    const title = loading ? '读取存档' : '存档槽';
    if (sink) sink.add({ key: 'title', text: title, x: MENU_CANVAS_WIDTH / 2, y: 10, size: 28, color: GOLD, anchorX: 0.5, anchorY: 0 });
    else view.text(title, MENU_CANVAS_WIDTH / 2, 10, 0, 28).setOrigin(.5, 0);
    const content = this.host.contentAssets();
    const assets = { frame: content['save-slot'], empty: content['save-empty'] };
    const origin = saveBoardOrigin(view.width, IN_GAME_SAVE_BOARD_LAYOUT);
    drawSaveBoardRow(view, assets, origin, IN_GAME_SAVE_BOARD_LAYOUT.autoTop, this.saveRow(AUTO_SAVE_SLOT, loading), undefined, sink, IN_GAME_SAVE_BOARD_LAYOUT);
    const scroll = this.host.scroll('slots', origin.x, IN_GAME_SAVE_BOARD_LAYOUT.listTop, SAVE_BOARD.panelWidth, IN_GAME_SAVE_BOARD_LAYOUT.listHeight, view);
    this.board = new SaveBoardList(view, scroll, assets, slot => this.saveRow(slot, loading), IN_GAME_SAVE_BOARD_LAYOUT);
    const specs = this.board.render(newestFirstSlots(slot => app.saves.peek(slot)));
    if (sink) for (const spec of specs) sink.add(spec);
    this.host.finishScroll('slots', scroll, (MANUAL_SAVE_SLOT_COUNT - 1) * SAVE_BOARD.rowStep + SAVE_BOARD.frameHeight);
  }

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

  private messageScroll(): { scroll(name: string, x: number, y: number, width: number, height: number): ScrollArea } {
    return { scroll: (name, x, y, width, height) => this.host.scroll(name, x, y, width, height, this.host.modal()) };
  }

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

  closeInput(): void { this.slotRename.closePrompt(); }

  destroy(): void {
    this.cancelPending({ discardPending: true });
  }

  private saveRow(ref: SaveSlotRef, loading: boolean): SaveBoardRow {
    const app = this.host.app;
    const reading = app.saves.peek(ref), title = saveRowTitle(ref, reading), auto = ref === AUTO_SAVE_SLOT;
    const action = loading
      ? reading.kind === 'ok' && app.resumeSlot ? () => this.requestLoad(ref) : undefined
      : auto ? undefined : () => this.requestSave(ref);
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
