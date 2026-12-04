import { UiNode, UiImage, type UiSceneHost } from './dom/node.ts';
import { notifyBootReady } from '../application/live-update.ts';
import { fullscreenActive, fullscreenStatus, onFullscreenChange, setFullscreen } from '../application/fullscreen.ts';
import type { MenuContext } from '../application/ports.ts';
import { TITLE_MESSAGE_ASSETS, titleMenuImages } from '../application/menu-images.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';
import { SceneUiAssets } from './ui-asset-host.ts';
import {
  SAVE_BOARD,
  SAVE_BOARD_LAYOUT,
  SaveBoardList,
  drawSaveBoardRow,
  newestFirstSlots,
  saveBoardOrigin,
  saveRowTitle,
  type SaveBoardControl,
  type SaveBoardTextSink,
  type SaveBoardTextSpec,
} from './panels/save-board.ts';
import {
  MenuTextLayer,
  type MenuTextClip,
  type MenuTextOcclude,
  type MenuTextPoint,
  type MenuTextSpec,
  type MenuTextWriter,
} from './dom/menu-text.ts';
import type { DomLabel, DomUi } from './dom/dom-ui.ts';
import { controlViewport, frameRect } from './viewport.ts';
import { drawNativeMessage, NATIVE_MESSAGE_EDGE, type NativeMessageBand } from './panels/native-message.ts';
import { bandOcclusionRect, centerModal, surfaceScreenPoint } from './panels/modal-placement.ts';
import { CHANGELOG_LAYOUT } from './changelog-layout.ts';
import { SaveSlotRename } from './save-slot-rename.ts';
import { CloudCredentialsInput } from './cloud-credentials-input.ts';
import { AUTO_SAVE_SLOT, MANUAL_SAVE_SLOT_COUNT, saveSlotLabel, type SaveSlotRef, type SlotSummaryReading } from '../domain/save-game.ts';
import { CLOUD_PAGE } from './cloud-save-layout.ts';
import { TitleChangelogView } from './title-changelog-view.ts';
import { TitleCloudController, type CloudCredentialsView } from './title-cloud-controller.ts';

export interface TitleMenuSceneHost extends UiSceneHost {
  readonly sys: { isActive(): boolean };
}

export interface TitleMenuViewFactory {
  createSurface?(width: number, height: number, depth?: number): UiSurface;
  createBackdrop?(file: string): UiImage;
  createPopupMask?(): UiNode;
  createCredentials?(options: { onAccount(value: string): void; onPassword(value: string): void }): CloudCredentialsView;
}

const art = (name: string) => `/assets/ui/title-menu/${name}.png`;
const GAME_VERSION = (globalThis as { __inoitaBuild?: { game?: string } }).__inoitaBuild?.game || 'v2.0.0';
const FAN_WORK_NOTICE = '同人作品 · 仅供个人学习研究 · 请支持官方正版';
const CLOSE_IMAGE = '/assets/ui/menus/close.png';
const CLOSE_PRESSED = '/assets/ui/menus/close-pressed.png';
const CHALLENGE_CLICKS_REQUIRED = 5;

interface ConfirmRequest {
  message: string;
  accept: () => void;
  /** 失败提示只有一个确认按钮；普通二次确认必须提供取消。 */
  cancel?: () => void;
}

export class TitleMenuController {
  private readonly scene: TitleMenuSceneHost;
  private readonly request = new AbortController();
  private disposed = false;
  private releaseFullscreen?: () => void;
  private releaseSaves?: () => void;
  readonly app: MenuContext;
  private unregisterInput?: () => void;
  private surface?: UiSurface;
  private modal?: UiSurface;
  private backdrop?: UiImage;
  private popupMask?: UiNode;
  private confirmBand?: NativeMessageBand;
  private readonly titleAssets: SceneUiAssets;
  private page: 'home' | 'slots' | 'settings' | 'cloud' = 'home';
  private slotRequest?: AbortController;
  private challengeClicks = 0;
  private slotBoard?: SaveBoardList;
  private readonly slotRename = new SaveSlotRename();
  private confirmAction?: ConfirmRequest;
  private confirmResolve?: (value: boolean) => void;
  private settingsScroll = 0;
  private menuText?: MenuTextLayer;
  private modalLabels: DomLabel[] = [];
  private resizeViewport = '';
  private domSpecs: MenuTextSpec[] = [];
  private slotsScroll?: ScrollArea;
  private settingsList?: ScrollArea;
  private settingsFullscreenButton?: UiNode;
  private readonly retry: () => void;
  private readonly views?: TitleMenuViewFactory;
  private readonly changelog: TitleChangelogView;
  private readonly cloudController: TitleCloudController;

  constructor(
    scene: TitleMenuSceneHost,
    app: MenuContext,
    titleAssets: SceneUiAssets,
    retry: () => void = () => {},
    views?: TitleMenuViewFactory,
  ) {
    this.scene = scene;
    this.app = app;
    this.titleAssets = titleAssets;
    this.retry = retry;
    this.views = views;
    const ctrl = this;
    this.changelog = new TitleChangelogView({
      app,
      get page() { return ctrl.page; },
      get surface() { return ctrl.surface; },
      get modal() { return ctrl.modal; },
      get popupMask() { return ctrl.popupMask; },
      get menuText() { return ctrl.menuText; },
      isSceneActive: () => ctrl.scene.sys.isActive(),
      getDomSpecs: () => ctrl.domSpecs,
      menuTextPoint: (x, y) => ctrl.menuTextPoint(x, y),
      menuScrollTop: (page, scroll) => ctrl.menuScrollTop(page, scroll),
      layout: () => ctrl.layout(),
    });
    this.cloudController = new TitleCloudController({
      app,
      get surface() { return ctrl.surface; },
      get menuText() { return ctrl.menuText; },
      get page() { return ctrl.page; },
      isSceneActive: () => ctrl.scene.sys.isActive(),
      hasConfirmAction: () => ctrl.confirmAction !== undefined,
      isRenamingSlot: () => ctrl.slotRename.active,
      setCloudPage: () => { ctrl.page = 'cloud'; },
      render: () => ctrl.render(),
      layout: () => ctrl.layout(),
      showConfirmation: () => ctrl.showConfirmation(),
      openSlots: () => ctrl.openSlots(),
      confirm: message => ctrl.confirmCloud(message),
      resetChallengeClicks: () => ctrl.resetChallengeClicks(),
      closeDialogs: () => ctrl.closeDialogs(),
      cancelSlotRequest: () => ctrl.slotRequest?.abort(),
    });
  }

  renderOnResume(): void {
    if (this.surface && this.scene.sys.isActive()) this.render();
  }

  readonly hideCredentials = (): void => { this.cloudController.hideCredentials(); };

  open(options: { page?: 'home' | 'slots' } = {}): Promise<void> {
    this.page = 'home';
    this.app.ui.setMode('menu');
    this.app.ui.loading('正在准备主菜单…');
    const controller = this.request;
    this.unregisterInput?.();
    this.unregisterInput = this.app.inputRouter.register('menu', this.routeKey, { exclusive: () => true });
    this.resizeViewport = JSON.stringify(controlViewport());
    this.releaseFullscreen?.();
    this.releaseFullscreen = onFullscreenChange(() => this.syncFullscreenSetting());
    this.releaseSaves?.();
    this.releaseSaves = this.app.saves.subscribe?.(() => {
      if (this.disposed || this.page !== 'slots' || !this.scene.sys.isActive()) return;
      if (this.confirmAction !== undefined || this.slotRename.active || this.changelog.openFlag) return;
      this.render();
    });
    return Promise.all([
      this.titleAssets.preloadResident(titleMenuImages, controller.signal, () => {}),
      this.app.saves.ready?.() ?? Promise.resolve(),
    ]).then(() => {
      if (controller.signal.aborted) return;
      this.backdrop = this.views?.createBackdrop?.(art('background'))
        ?? new UiImage(this.scene, undefined, art('background')).setOrigin(.5);
      this.popupMask = this.views?.createPopupMask?.()
        ?? new UiNode(this.scene).setSize(1, 1).setFillStyle(0, .65).setDepth(150).setVisible(false).setInteractive();
      this.surface = this.views?.createSurface?.(1200, 640, 0) ?? new UiSurface(this.scene, 1200, 640);
      this.modal = this.views?.createSurface?.(1024, 640, 200) ?? new UiSurface(this.scene, 1024, 640, 200);
      const domUi = this.domUi;
      if (domUi) {
        this.menuText = new MenuTextLayer(
          domUi,
          (x, y) => this.menuTextPoint(x, y),
          (page, scroll) => this.menuScrollTop(page, scroll),
          (x, y) => this.modalTextPoint(x, y),
        );
        for (const page of ['home', 'slots', 'settings', 'cloud'] as const) {
          this.menuText.register(page, writer => {
            const occlude = this.confirmAction ? this.confirmOcclusion() : undefined;
            for (const spec of this.domSpecs) writer.add(occlude ? { ...spec, dim: true, occlude } : spec);
          });
        }
        this.changelog.setupBackground(domUi);
        this.menuText.register('changelog', writer => {
          for (const spec of this.changelog.specs) writer.add(spec);
        });
      }
      const credentialsHandler = {
        onAccount: (value: string) => { this.cloudController.accountInput = value; },
        onPassword: (value: string) => { this.cloudController.password = value; },
      };
      this.cloudController.initViews(
        this.views?.createCredentials?.(credentialsHandler) ?? new CloudCredentialsInput(credentialsHandler),
      );
      this.modal.enabled = () =>
        this.app.ui.ready && !this.app.ui.suspended && this.scene.sys.isActive()
        && (this.confirmAction !== undefined || this.changelog.openFlag);
      this.app.ui.menuLoaded();
      if (options.page === 'slots') this.openSlots(); else this.render();
      this.app.syncLifecycle?.();
      notifyBootReady();
      this.app.prefetchCommon?.();
    }, error => {
      if (!controller.signal.aborted) this.app.ui.error(String(error), () => this.retry());
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseFullscreen?.();
    this.releaseFullscreen = undefined;
    this.releaseSaves?.();
    this.releaseSaves = undefined;
    this.slotRename.cancel();
    this.cloudController.dispose();
    this.slotBoard = undefined;
    this.resetChallengeClicks();
    this.unregisterInput?.();
    this.unregisterInput = undefined;
    this.request.abort();
    this.settleConfirm(false, false);
    this.slotRequest?.abort();
    this.changelog.dispose();
    this.clearModalLabels();
    this.menuText?.destroy();
    this.menuText = undefined;
    this.domSpecs = [];
    this.slotsScroll = undefined;
    this.settingsList = undefined;
    this.surface?.destroy();
    this.surface = undefined;
    this.modal?.destroy();
    this.modal = undefined;
    this.popupMask?.destroy();
    this.popupMask = undefined;
    this.backdrop?.destroy();
    this.backdrop = undefined;
  }

  private routeKey = (event: KeyboardEvent): boolean => {
    if (this.app.ui.suspended) return false;
    // 加载或报错遮罩期间吞掉标题页按键：读档中的 Esc 不能中断读档，也不能穿透到底层翻页。
    if (this.app.ui.ready === false) return true;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return true;
    if (this.slotRename.active || this.cloudController.passwordActive || this.cloudController.credentialsFocused) return true;
    if (event.key === 'Escape' && this.changelog.openFlag) { event.preventDefault(); this.changelog.close(); return true; }
    if (event.key === 'Escape' && this.confirmAction !== undefined) {
      event.preventDefault();
      (this.confirmAction.cancel ?? this.confirmAction.accept)();
      return true;
    }
    if (event.key === 'Escape' && this.page !== 'home') { event.preventDefault(); this.back(); return true; }
    if (this.confirmAction !== undefined || this.changelog.openFlag) return this.modal?.key(event) ?? false;
    return this.surface?.key(event) ?? false;
  };

  private countChallengeClick(): void {
    if (!this.app.ui.ready || this.app.ui.suspended || !this.scene.sys.isActive()) return;
    if (this.page !== 'home' || this.confirmAction !== undefined || this.changelog.openFlag
      || this.slotRename.active || this.cloudController.passwordActive || this.cloudController.credentialsFocused) {
      return;
    }
    this.challengeClicks++;
    globalThis.storyDiagnostics?.record('pressure-click', { clicks: this.challengeClicks });
    if (this.challengeClicks >= CHALLENGE_CLICKS_REQUIRED) {
      this.challengeClicks = 0;
      globalThis.storyDiagnostics?.record('pressure-enter', {});
      void this.app.startPressureTest?.();
    }
  }

  private resetChallengeClicks(): void {
    this.challengeClicks = 0;
  }

  private addVersion(view: UiSurface, texts: MenuTextSpec[]): void {
    texts.push({ key: 'version', text: GAME_VERSION, x: 1180, y: 612, style: { size: 36, anchorX: 1, anchorY: 1 } });
    texts.push({ key: 'notice', text: FAN_WORK_NOTICE, x: 1180, y: 632, style: { size: 14, color: '#b8ab92', anchorX: 1, anchorY: 1 } });
    const gm = this.app.gmMode;
    if (!gm || !this.menuText) return;
    const zone = view.rect(1055, 565, 125, 50, 0, 0).setInteractive();
    view.root.add(zone);
    zone.on('pointerdown', () => {
      if (!this.app.ui.ready || this.app.ui.suspended || !this.scene.sys.isActive()) return;
      gm.toggle();
      this.render();
    });
    if (gm.on) texts.push({ key: 'gm-on', text: '调试：开', x: 8, y: 610, style: { size: 18 } });
  }

  private get domUi(): DomUi | undefined {
    return (this.app as MenuContext & { readonly domUi?: DomUi }).domUi;
  }

  private menuTextPoint(x: number, y: number): MenuTextPoint {
    return this.surface ? surfaceScreenPoint(this.surface, x, y) : { x, y, scale: 1 };
  }

  private modalTextPoint(x: number, y: number): MenuTextPoint {
    return this.modal ? surfaceScreenPoint(this.modal, x, y) : this.menuTextPoint(x, y);
  }

  private confirmOcclusion(): MenuTextOcclude | undefined {
    const modal = this.modal;
    const surface = this.surface;
    const band = this.confirmBand;
    if (!modal || !surface || !band) return undefined;
    return bandOcclusionRect(modal, surface, band, NATIVE_MESSAGE_EDGE);
  }

  private syncFullscreenSetting(): void {
    if (this.page !== 'settings' || !this.surface || !this.scene.sys.isActive()) return;
    const value = fullscreenActive() ? '开' : '关';
    this.settingsFullscreenButton?.setData('label', `全屏：${value}`);
    const spec = this.domSpecs.find(item => item.key === 'settings-value-0');
    if (spec) spec.text = value;
    this.menuText?.setText('settings', 'settings-value-0', value);
  }

  private menuScrollTop(page: string, scroll: string): number | undefined {
    if (page === 'slots') return this.slotsScroll?.scrollTop;
    if (page === 'settings') return this.settingsList?.scrollTop;
    if (page === 'cloud') return this.cloudController.scroll?.scrollTop;
    if (page === 'changelog') return this.changelog.scrollTopByName(scroll);
    return undefined;
  }

  private saveBoardSpec(spec: SaveBoardTextSpec): MenuTextSpec {
    return {
      key: spec.key,
      text: spec.text,
      x: spec.x,
      y: spec.y,
      scroll: spec.scroll,
      clip: spec.clip,
      style: {
        size: spec.size,
        color: spec.color,
        anchorX: spec.anchorX,
        anchorY: spec.anchorY,
        width: spec.width,
        wrap: spec.width ? 'word' : undefined,
      },
    };
  }

  private render(): void {
    if (!this.surface || !this.scene.sys.isActive()) return;
    if (this.cloudController.tryIncrementalUpdate(this.domSpecs)) return;
    const view = this.surface;
    view.clear();
    this.modal?.clear();
    view.layout();
    const guard = () =>
      this.app.ui.ready && !this.app.ui.suspended && this.scene.sys.isActive()
      && this.confirmAction === undefined && !this.slotRename.active && !this.changelog.openFlag;
    view.enabled = guard;
    const texts: MenuTextSpec[] = [];
    if (this.page === 'home') {
      this.renderHome(view, texts, guard);
    } else if (this.page === 'cloud') {
      texts.push(...this.cloudController.drawPage(view));
    } else {
      view.button('', 28, 21, 67, 67, () => this.showHome(), { image: CLOSE_IMAGE, pressed: CLOSE_PRESSED, guard }).setData('label', '返回主菜单');
      if (this.page === 'slots') this.renderSlots(view, texts, guard);
      else this.renderSettings(view, texts, guard);
    }
    this.domSpecs = texts;
    const modalOpen = this.confirmAction !== undefined || this.changelog.openFlag;
    const textVisible = this.app.ui.ready && !this.app.ui.suspended;
    this.popupMask?.setVisible(modalOpen && textVisible);
    if (!textVisible) for (const label of this.modalLabels) label.setVisible(false);
    this.clearModalLabels();
    this.confirmBand = undefined;
    if (this.confirmAction) {
      const action = this.confirmAction;
      const modal = this.modal!;
      centerModal(modal, view, 1024, 640);
      const cancel = action.cancel;
      this.confirmBand = drawNativeMessage(modal, TITLE_MESSAGE_ASSETS, action.message, () => action.accept(), cancel ? () => cancel() : undefined, this.modalTextWriter());
    }
    if (this.changelog.openFlag && this.modal) {
      centerModal(this.modal, view, CHANGELOG_LAYOUT.canvas.width, CHANGELOG_LAYOUT.canvas.height);
      this.changelog.drawModal(this.modal);
    }
    this.changelog.syncRenderedState(textVisible);
    this.menuText?.renderPage(this.changelog.openFlag ? 'changelog' : this.page);
    this.menuText?.setVisible(textVisible);
    this.layout();
  }

  private renderHome(view: UiSurface, texts: MenuTextSpec[], guard: () => boolean): void {
    const buttonText = (key: string, label: string, x: number, y: number, width: number, height: number, size: number,
      color = GOLD, scroll?: string, clip?: MenuTextClip): void => {
      texts.push({ key, text: label, x: x + width / 2, y: y + height / 2, style: { size, color, anchorX: .5, anchorY: .5 }, ...(scroll ? { scroll, clip } : {}) });
    };
    view.image(art('logo'), 291, 52, 617, 353);
    view.image(art('subtitle-left'), 305, 385, undefined, 122);
    view.image(art('subtitle-right'), 601, 385, undefined, 122);
    const menuButton = (key: string, label: string, x: number, y: number, width: number, height: number, action: () => void, disabled = false, fontSize = 36): UiNode => {
      const button = view.button('', x, y, width, height, action, { fontSize, disabled, guard }).setData('label', label);
      buttonText(key, label, x, y, width, height, fontSize, disabled ? 'rgba(243,222,176,.4)' : GOLD);
      return button;
    };
    menuButton('home-start', '开始游戏', 416, 457, 369, 124, () => this.openSlots());
    menuButton('home-settings', '环境设置', 65, 472, 300, 92, () => { this.resetChallengeClicks(); this.page = 'settings'; this.render(); });
    const challenge = menuButton('home-challenge', '挑战模式', 835, 472, 300, 92, () => {}, true);
    const challengeElement = (challenge as { element?: HTMLElement }).element;
    if (challengeElement) {
      challengeElement.style.pointerEvents = 'auto';
      challengeElement.addEventListener('pointerdown', () => this.countChallengeClick());
    }
    const challengeZone = view.rect(835, 472, 300, 92, 0, 0).setInteractive();
    view.root.add(challengeZone);
    challengeZone.on('pointerdown', () => this.countChallengeClick());
    menuButton('home-changelog', '更新日志', 982, 8, 210, 64, () => this.changelog.open(), false, 28);
    this.addVersion(view, texts);
  }

  private renderSlots(view: UiSurface, texts: MenuTextSpec[], guard: () => boolean): void {
    this.slotBoard = undefined;
    texts.push({ key: 'slots-title', text: '存档槽', x: 600, y: 20, style: { size: 49, anchorX: .5, anchorY: 0 } });
    view.button('', CLOUD_PAGE.entry.x, CLOUD_PAGE.entry.y, CLOUD_PAGE.entry.width, CLOUD_PAGE.entry.height, () => this.cloudController.open(), { fontSize: 26, guard }).setData('label', '云存档');
    texts.push({
      key: 'cloud-entry',
      text: '云存档',
      x: CLOUD_PAGE.entry.x + CLOUD_PAGE.entry.width / 2,
      y: CLOUD_PAGE.entry.y + CLOUD_PAGE.entry.height / 2,
      style: { size: 26, color: GOLD, anchorX: .5, anchorY: .5 },
    });
    const assets = { frame: art('slot'), empty: art('slot-empty') };
    const origin = saveBoardOrigin(view.width);
    const sink: SaveBoardTextSink = { add: spec => texts.push(this.saveBoardSpec(spec)) };
    const auto = this.app.saves.peek(AUTO_SAVE_SLOT);
    const autoTitle = saveRowTitle(AUTO_SAVE_SLOT, auto);
    drawSaveBoardRow(view, assets, origin, SAVE_BOARD_LAYOUT.autoTop,
      { reading: auto, action: auto.kind === 'ok' ? () => this.resume(AUTO_SAVE_SLOT) : undefined, label: autoTitle, title: autoTitle, auto: true }, undefined, sink);
    const scroll = view.scroll(origin.x, SAVE_BOARD_LAYOUT.listTop, SAVE_BOARD.panelWidth, SAVE_BOARD_LAYOUT.listHeight);
    this.slotsScroll = scroll;
    scroll.onScroll = () => this.menuText?.refresh();
    this.slotBoard = new SaveBoardList(view, scroll, assets, slot => {
      const ref = slot;
      const reading = this.app.saves.peek(ref);
      const title = saveRowTitle(ref, reading);
      return {
        reading,
        label: title,
        title,
        action: reading.kind === 'ok' ? () => this.resume(ref) : reading.kind === 'empty' ? () => { void this.app.enterGame?.(slot); } : undefined,
        ...this.slotControls(ref, reading),
      };
    });
    for (const spec of this.slotBoard.render(newestFirstSlots(slot => this.app.saves.peek(slot)))) sink.add(spec);
    scroll.setHeight((MANUAL_SAVE_SLOT_COUNT - 1) * SAVE_BOARD.rowStep + SAVE_BOARD.frameHeight);
  }

  private renderSettings(view: UiSurface, texts: MenuTextSpec[], guard: () => boolean): void {
    texts.push({ key: 'settings-title', text: '环境设置', x: 600, y: 20, style: { size: 49, anchorX: .5, anchorY: 0 } });
    const panel = { x: 200, y: 126, width: 800, height: 425 };
    view.image(art('slot'), panel.x, panel.y, panel.width, panel.height);
    const list = view.scroll(panel.x + 40, panel.y + 64, panel.width - 80, panel.height - 128);
    const content = list.content;
    this.settingsList = list;
    const clip = { top: list.y, bottom: list.y + list.height };
    const rowText = (key: string, value: string, x: number, y: number, size: number, color = GOLD, anchorX = 0, anchorY = 0): void => {
      texts.push({ key, text: value, x: list.x + x, y: list.y + y, style: { size, color, anchorX, anchorY }, scroll: 'settings', clip });
    };
    let rowTop = 20;
    for (const [channel, label] of ([['music', '背景音乐'], ['effects', '音效']] as const)) {
      rowText(`settings-label-${channel}`, label, 38, rowTop + 12, 34);
      view.slider(channel, 270, rowTop + 33, 380, this.app.audio?.settings[channel] ?? 1, value => this.app.audio?.setVolume(channel, value), content);
      rowTop += 100;
    }
    const rows: { label: string; value: string; action: () => void; disabled?: boolean }[] = [];
    const fullscreen = fullscreenStatus();
    if (fullscreen === 'available') {
      rows.push({ label: '全屏', value: fullscreenActive() ? '开' : '关', action: () => setFullscreen(!fullscreenActive()) });
    } else {
      rows.push({ label: '全屏', value: fullscreen === 'packaged' ? '已全屏' : '不支持', action: () => {}, disabled: true });
    }
    rows.forEach((row, index) => {
      const top = rowTop + index * 100;
      const size = row.value.length > 2 ? 30 : 34;
      rowText(`settings-label-${index}`, row.label, 38, top + 12, 34);
      const button = view.button('', 270, top, 190, 67, row.action, { fontSize: size, guard, parent: content })
        .setData('label', `${row.label}：${row.value}`);
      if (row.label === '全屏') this.settingsFullscreenButton = button;
      rowText(`settings-value-${index}`, row.value, 270 + 95, top + 33.5, size, GOLD, .5, .5);
    });
    list.setHeight(20 + (2 + rows.length - 1) * 100 + 67 + 20);
    list.onScroll = () => { this.settingsScroll = list.scrollTop; this.menuText?.refresh(); };
    list.scrollTop = this.settingsScroll;
  }

  private clearModalLabels(): void {
    for (const label of this.modalLabels) label.remove();
    this.modalLabels.length = 0;
  }

  private modalTextWriter(): MenuTextWriter {
    const domUi = this.domUi;
    if (!domUi) return { add: () => {} };
    return {
      add: spec => {
        const point = this.modalTextPoint(spec.x, spec.y);
        const scale = point.scale;
        const anchorX = spec.style.anchorX ?? 0;
        const anchorY = spec.style.anchorY ?? 0;
        const label = domUi.label('screen', 'dom-label dom-native-message', { x: anchorX, y: anchorY });
        const maxHeight = spec.clip ? Math.max(0, (spec.clip.bottom - spec.clip.top) * scale) : undefined;
        label.setText(spec.text).setPosition(point.x, point.y).setStyle({
          fontSize: `${spec.style.size * scale}px`,
          color: spec.style.color ?? '#ffffff',
          textAlign: spec.style.align ?? 'center',
          width: spec.style.width === undefined ? undefined : `${spec.style.width * scale}px`,
          lineHeight: `${(spec.style.lineHeight ?? spec.style.size + 5) * scale}px`,
          whiteSpace: 'pre-wrap',
          maxHeight: maxHeight === undefined ? undefined : `${maxHeight.toFixed(2)}px`,
          overflow: maxHeight === undefined ? undefined : 'hidden',
          zIndex: '2',
        });
        this.modalLabels.push(label);
      },
    };
  }

  private slotControls(ref: SaveSlotRef, reading: SlotSummaryReading): { controls?: SaveBoardControl[] } {
    if (ref === AUTO_SAVE_SLOT) return {};
    const slotLabel = saveSlotLabel(ref);
    if (reading.kind === 'ok') {
      return {
        controls: [
          { text: '改名', label: `${slotLabel} 改名`, action: () => this.renameSlot(ref) },
          { text: '删除', label: `${slotLabel} 删除`, action: () => this.requestDelete(ref) },
        ],
      };
    }
    if (reading.kind === 'unreadable') return { controls: [{ text: '删除', label: `${slotLabel} 删除`, action: () => this.requestDelete(ref) }] };
    return {};
  }

  private requestDelete(ref: SaveSlotRef): void {
    if (ref === AUTO_SAVE_SLOT || this.app.saves.peek(ref).kind === 'empty') return;
    let deleting = false;
    const action: ConfirmRequest = {
      message: '删除后无法恢复，确定删除这个存档？',
      accept: () => { if (deleting) return; deleting = true; this.deleteSlot(ref, action); },
      cancel: () => { if (deleting) return; this.settleConfirm(false); },
    };
    this.confirmAction = action;
    this.showConfirmation();
  }

  private deleteSlot(ref: SaveSlotRef, action?: ConfirmRequest): void {
    const finishDelete = (deleted: boolean) => {
      if (this.disposed) return;
      const matchesConfirm = !action || this.confirmAction === action;
      if (!this.scene.sys.isActive()) {
        if (matchesConfirm) this.settleConfirm(deleted, false);
        return;
      }
      if (deleted && this.page === 'slots' && this.slotBoard && typeof ref === 'number') {
        const specs = this.slotBoard.update(ref, newestFirstSlots(slot => this.app.saves.peek(slot)));
        this.domSpecs = this.domSpecs.filter(spec => !spec.key.startsWith('save-slot-')).concat(specs.map(spec => this.saveBoardSpec(spec)));
        if (matchesConfirm) this.settleConfirm(true);
        return;
      }
      if (matchesConfirm) this.settleConfirm(deleted, false);
      if (this.page === 'slots') {
        this.render();
        if (!deleted && matchesConfirm) this.showFailure('删除存档失败，请稍后重试。');
      }
    };
    try { this.app.saves.erase(ref); }
    catch (error) { console.warn('删除存档失败', error); finishDelete(false); return; }
    const flushing = this.app.saves.flush?.(ref);
    if (!flushing) { finishDelete(true); return; }
    void flushing.then(
      () => finishDelete(true),
      error => { console.warn('删除存档失败', error); finishDelete(false); },
    );
  }

  private updateSlotTitle(ref: SaveSlotRef): void {
    if (!this.slotBoard || typeof ref !== 'number') { this.render(); return; }
    const title = saveRowTitle(ref, this.app.saves.peek(ref));
    const spec = this.domSpecs.find(value => value.key === `save-slot-${ref}-title`);
    this.slotBoard.updateTitle(ref, title);
    if (spec) spec.text = title;
    this.menuText?.renderPage('slots');
    this.layout();
  }

  private renameSlot(ref: SaveSlotRef): void {
    this.slotRename.start(ref, this.app, {
      current: () => !this.disposed && this.page === 'slots' && this.scene.sys.isActive(),
      scale: () => this.surface?.root.getWorldTransformMatrix().scaleX ?? 1,
      opened: () => { if (!this.app.promptText) this.layout(); },
      finished: (slot, submitted, failed) => {
        if (submitted || failed) this.updateSlotTitle(slot); else this.layout();
        if (failed) this.showFailure('存档改名失败，请稍后重试。');
      },
    });
  }

  private showConfirmation(): void {
    const view = this.surface;
    const modal = this.modal;
    const action = this.confirmAction;
    if (!view || !modal || !action || !this.scene.sys.isActive()) return;
    modal.clear();
    this.clearModalLabels();
    centerModal(modal, view, 1024, 640);
    const cancel = action.cancel;
    this.confirmBand = drawNativeMessage(modal, TITLE_MESSAGE_ASSETS, action.message, () => action.accept(), cancel ? () => cancel() : undefined, this.modalTextWriter());
    this.popupMask?.setVisible(this.app.ui.ready && !this.app.ui.suspended);
    this.menuText?.renderPage(this.page);
    this.layout();
  }

  /** 写盘失败沿用标题页的阻塞提示：只给一个确认按钮，避免玩家以为操作成功。 */
  private showFailure(message: string): void {
    if (this.disposed || !this.scene.sys.isActive()) return;
    this.confirmAction = { message, accept: () => this.settleConfirm(false) };
    this.showConfirmation();
  }

  private settleConfirm(value: boolean, render = true): void {
    const resolve = this.confirmResolve;
    this.confirmResolve = undefined;
    this.confirmAction = undefined;
    if (render && this.surface && this.scene.sys.isActive()) {
      this.modal?.clear();
      this.confirmBand = undefined;
      this.clearModalLabels();
      this.popupMask?.setVisible(false);
      this.menuText?.renderPage(this.page);
      this.layout();
    }
    resolve?.(value);
  }

  private confirmCloud(message: string): Promise<boolean> {
    if (this.confirmResolve) {
      const previous = this.confirmResolve;
      this.confirmResolve = undefined;
      previous(false);
    }
    return new Promise<boolean>(resolve => {
      this.confirmResolve = resolve;
      this.confirmAction = {
        message,
        accept: () => this.settleConfirm(true),
        cancel: () => this.settleConfirm(false),
      };
      this.showConfirmation();
    });
  }

  private openSlots(): void {
    this.resetChallengeClicks();
    this.slotRequest?.abort();
    this.cloudController.cancelRequest();
    this.closeDialogs();
    const request = new AbortController();
    this.slotRequest = request;
    this.page = 'slots';
    this.render();
    const subscribed = !!this.releaseSaves;
    void this.app.saves.refresh?.().then(changed => {
      if (subscribed || !changed || this.disposed || this.page !== 'slots' || this.slotRequest !== request) return;
      if (!this.scene.sys.isActive() || this.confirmAction !== undefined || this.slotRename.active || this.changelog.openFlag) return;
      this.render();
    }, () => undefined);
  }

  private resume(slot: SaveSlotRef): void {
    const resume = this.app.resumeSlot;
    if (!resume) return;
    const request = this.slotRequest;
    void resume(slot, request?.signal).catch(error => {
      if (!this.scene.sys.isActive() || this.slotRequest !== request || request?.signal.aborted
        || error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      console.error(error);
      this.app.ui.error(error instanceof Error ? error.message : String(error), () => {
        this.app.ui.menuLoaded();
        this.openSlots();
      });
    });
  }

  private back(): void {
    if (this.page === 'cloud') this.openSlots(); else this.showHome();
  }

  private showHome(): void {
    this.cloudController.cancelRequest();
    this.closeDialogs();
    this.slotRequest?.abort();
    this.page = 'home';
    this.render();
  }

  private closeDialogs(): void {
    this.settleConfirm(false, false);
    this.slotRename.cancel();
    this.cloudController.closePasswordPrompt();
  }

  resize(): void {
    const viewport = JSON.stringify(controlViewport());
    const changed = viewport !== this.resizeViewport;
    this.resizeViewport = viewport;
    this.layout();
    if (changed && (this.confirmAction || this.changelog.openFlag)) this.render();
  }

  private layout(): void {
    const { width, height } = frameRect();
    if (this.backdrop) this.backdrop.setPosition(0, 0).setOrigin(0).setScale(1).setDisplaySize(width, height).fitting();
    this.popupMask?.setSize(width, height);
    this.surface?.layout();
    if (this.surface && this.modal && (this.confirmAction !== undefined || this.changelog.openFlag)) {
      const size = this.changelog.openFlag ? CHANGELOG_LAYOUT.canvas : { width: 1024, height: 640 };
      centerModal(this.modal, this.surface, size.width, size.height);
    }
    this.modal?.relayoutOverlay();
    this.modal?.scrolls.forEach(scroll => scroll.layout());
    this.cloudController.syncCredentials();
    this.menuText?.refresh();
    this.changelog.refreshBackgroundLayout();
  }
}
