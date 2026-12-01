import { ShortcutEditor } from './shortcut-editor.ts';
import { PressureDebugPanel } from './pressure-debug-panel.ts';
import { SystemPage } from './system-page.ts';
import { SettingsPage } from './settings-page.ts';
import { SkillsPage } from './skills-page.ts';
import { StatusPage } from './status-page.ts';
import { BagPage } from './bag-page.ts';
import { MenuItemDrag } from './menu-item-drag.ts';
import { UiNode, UiImage, type UiPointer, type UiSceneHost } from './dom/node.ts';
import { CraftingPanel } from './panels/crafting-panel.ts';
import { ForgePanel } from './panels/forge-panel.ts';
import { ShortcutBar, type ShortcutEntry } from '../domain/shortcut-bar.ts';
import type { StoryUIContext } from '../application/ports.ts';
import type { Session } from '../domain/session.ts';
import type { WorldIndex } from '../domain/content.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { CompanionMember } from '../domain/party.ts';
import { ShopPanel } from './panels/shop-panel.ts';
import { QuestPanel } from './panels/quest-panel.ts';
import { PartyPanel } from './panels/party-panel.ts';
import { type InventoryView } from '../domain/inventory.ts';
import { type EquipmentSlot } from '../domain/items.ts';
import type { QuestStartPlan } from '../debug/quest-jump.ts';
import { controlViewport } from './viewport.ts';
import { ControlLayoutEditor } from './panels/control-layout-editor.ts';
import { KeyBindingEditor } from './panels/key-binding-editor.ts';
import { UiSurface, type ScrollArea } from './widgets.ts';
import { MenuTextLayer, type MenuTextSpec, type MenuTextWriter } from './dom/menu-text.ts';
import type { DomLabel } from './dom/dom-ui.ts';
import { SavePage } from './save-page.ts';
import { DebugPage } from './debug-page.ts';
import { SkillBookPanel } from './panels/skill-book-panel.ts';
import { MENU_CANVAS_HEIGHT, MENU_CANVAS_WIDTH } from './panels/modal-placement.ts';
import { tradeLayout } from './shop-layout.ts';
import type { CharacterPreviewFactory, CharacterPreviewPort, PreviewRect } from './character-preview-port.ts';
import { storyMenuSignature, type StoryMenuPage } from './story-ui-signature.ts';
import {
  CONTENT_ORIGIN,
  StoryUiOverlayController,
  placeModalSurface,
  type StoryUiOverlayHost,
} from './story-ui-overlays.ts';
import {
  attachPersistentPages,
  bindSessionPages,
  buildCraftingPanel,
  buildForgePanel,
  buildMenuSignatureSource,
  buildPressureDebugPanel,
  buildShopPanel,
  buildSkillBookPanel,
  renderMenuNow,
  type StoryUiPagesHost,
} from './story-ui-pages.ts';
import {
  bindMenuAttachListeners,
  bindMenuSurfaceGuards,
  handleStoryMenuKey,
  layoutStoryMenu,
  syncMenuVisibility,
  type StoryUiInputHost,
} from './story-ui-input.ts';

export interface StoryUiSceneHost extends UiSceneHost {
  readonly events: NonNullable<UiSceneHost['events']>;
  readonly scale: NonNullable<UiSceneHost['scale']> & {
    on(event: string, fn: () => void, context?: unknown): unknown;
    off(event: string, fn: () => void, context?: unknown): unknown;
  };
  readonly game: {
    readonly events: NonNullable<NonNullable<UiSceneHost['game']>['events']>;
  };
  readonly time: {
    delayedCall(delay: number, callback: () => void): { remove(): unknown };
  };
}

type Page = StoryMenuPage;

/** 正式菜单视图协调器：管理主菜单页签、弹层与子面板生命周期。 */
export class StoryUI {
  private readonly app: StoryUIContext;
  private bagPage?: BagPage;
  private statusPage?: StatusPage;
  private skillsPage?: SkillsPage;
  private debugPage?: DebugPage;
  private get menuBusy(): boolean {
    return this.busy || !!this.bagPage?.isBusy || !!this.statusPage?.isBusy
      || !!this.skillsPage?.isBusy || !!this.shortcutEditor?.isBusy || !!this.savePage?.isBusy;
  }
  private minimapHeight = 132;
  private scene?: StoryUiSceneHost;
  private surface?: UiSurface;
  private body?: UiSurface;
  private hudButtons?: UiSurface;
  private modal?: UiSurface;
  private description?: UiSurface;
  private menuText?: MenuTextLayer;
  private popupMask?: UiNode;
  private shortcutScreen?: UiSurface;
  private shortcutPrompt?: DomLabel;
  private controlEditor?: ControlLayoutEditor;
  private keyBindingEditor?: KeyBindingEditor;
  private backTab?: UiSurface;
  private shortcutEditor?: ShortcutEditor;
  private backdrop?: UiNode;
  private session?: Session;
  private world?: WorldIndex;
  private content?: StoryInterface;
  private unsubscribe?: () => void;
  private unsubscribeFullscreen?: () => void;
  private unregisterKeyboard?: () => void;
  private pressureDebug?: PressureDebugPanel;
  get menuOpen(): boolean { return this.open; }
  private page: Page = 'bag';
  private open = false;
  private loadReturnToDefeat = false;
  private selectedMemberId = 'player';
  private questPanel?: QuestPanel;
  private itemNotice?: string;
  private busy = false;
  private request = new AbortController();
  private pendingStoryJump?: QuestStartPlan;
  private sessionSignature = '';
  private prewarming = false;
  private modalBox = { width: tradeLayout.quantity.width, height: tradeLayout.quantity.height };
  private modalActive = false;
  private resizeViewport = '';
  private readonly placeModal = (width: number, height: number): void => this.beginModal(width, height);
  private savePage!: SavePage;
  private craftingPanel?: CraftingPanel;
  private craftingActor?: string;
  private forge?: ForgePanel;
  private skillBook?: SkillBookPanel;
  private shopPanel?: ShopPanel;
  private partyPanel?: PartyPanel;
  private notice = '';
  private keyboardFocus?: UiNode;
  private bagPortrait?: CharacterPreviewPort;
  private settingsPage?: SettingsPage;
  private systemPage?: SystemPage;
  private scrollOffsets = new Map<string, number>();
  private scrollNames = new Map<string, ScrollArea>();
  private readonly itemDrag = new MenuItemDrag({
    delay: (ms, callback) => this.scene!.time.delayedCall(ms, callback),
    movementThreshold: () => 8 * this.surface!.root.scaleX,
    suspended: () => this.app.ui.suspended,
  });
  private drops: { object: UiNode | UiImage; entry?: string; slot?: EquipmentSlot; view?: InventoryView; cell?: number; craft?: boolean }[] = [];
  private readonly overlays: StoryUiOverlayController;
  private readonly hostBridge: StoryUiOverlayHost & StoryUiPagesHost & StoryUiInputHost;

  constructor(app: StoryUIContext) {
    this.app = app;
    const ui = this;
    this.hostBridge = {
      app,
      get open() { return ui.open; },
      get prewarming() { return ui.prewarming; },
      get menuBusy() { return ui.menuBusy; },
      get busy() { return ui.busy; },
      get page() { return ui.page; }, set page(v) { ui.page = v; },
      get selectedMemberId() { return ui.selectedMemberId; }, set selectedMemberId(v) { ui.selectedMemberId = v; },
      get minimapHeight() { return ui.minimapHeight; },
      get scene() { return ui.scene; },
      get surface() { return ui.surface; },
      get body() { return ui.body; },
      get description() { return ui.description; },
      get modal() { return ui.modal; },
      get shortcutScreen() { return ui.shortcutScreen; },
      get shortcutPrompt() { return ui.shortcutPrompt; }, set shortcutPrompt(v) { ui.shortcutPrompt = v; },
      get backTab() { return ui.backTab; },
      get hudButtons() { return ui.hudButtons; },
      get backdrop() { return ui.backdrop; },
      get popupMask() { return ui.popupMask; }, set popupMask(v) { ui.popupMask = v; },
      get bagPortrait() { return ui.bagPortrait; },
      get menuText() { return ui.menuText; }, set menuText(v) { ui.menuText = v; },
      get pressureDebug() { return ui.pressureDebug; },
      get keyBindingEditor() { return ui.keyBindingEditor; }, set keyBindingEditor(v) { ui.keyBindingEditor = v; },
      get controlEditor() { return ui.controlEditor; }, set controlEditor(v) { ui.controlEditor = v; },
      get scrollOffsets() { return ui.scrollOffsets; },
      get scrollNames() { return ui.scrollNames; },
      get session() { return ui.session; },
      get world() { return ui.world; },
      get content() { return ui.content; },
      get sessionSignature() { return ui.sessionSignature; }, set sessionSignature(v) { ui.sessionSignature = v; },
      get suppressDragClick() { return ui.itemDrag.suppressClick; },
      get placeModal() { return ui.placeModal; },
      get drops() { return ui.drops; }, set drops(v) { ui.drops = v; },
      get keyboardFocus() { return ui.keyboardFocus; }, set keyboardFocus(v) { ui.keyboardFocus = v; },
      get modalActive() { return ui.modalActive; }, set modalActive(v) { ui.modalActive = v; },
      get bagPage() { return ui.bagPage; }, set bagPage(v) { ui.bagPage = v; },
      get statusPage() { return ui.statusPage; }, set statusPage(v) { ui.statusPage = v; },
      get skillsPage() { return ui.skillsPage; }, set skillsPage(v) { ui.skillsPage = v; },
      get savePage() { return ui.savePage; }, set savePage(v) { ui.savePage = v; },
      get settingsPage() { return ui.settingsPage; }, set settingsPage(v) { ui.settingsPage = v; },
      get systemPage() { return ui.systemPage; }, set systemPage(v) { ui.systemPage = v; },
      get debugPage() { return ui.debugPage; }, set debugPage(v) { ui.debugPage = v; },
      get shortcutEditor() { return ui.shortcutEditor; }, set shortcutEditor(v) { ui.shortcutEditor = v; },
      get questPanel() { return ui.questPanel; }, set questPanel(v) { ui.questPanel = v; },
      get partyPanel() { return ui.partyPanel; }, set partyPanel(v) { ui.partyPanel = v; },
      get shopPanel() { return ui.shopPanel; }, set shopPanel(v) { ui.shopPanel = v; },
      get craftingPanel() { return ui.craftingPanel; }, set craftingPanel(v) { ui.craftingPanel = v; },
      get craftingActor() { return ui.craftingActor; },
      get forge() { return ui.forge; }, set forge(v) { ui.forge = v; },
      get skillBook() { return ui.skillBook; }, set skillBook(v) { ui.skillBook = v; },
      get notice() { return ui.notice; }, set notice(v) { ui.notice = v; },
      get itemNotice() { return ui.itemNotice; }, set itemNotice(v) { ui.itemNotice = v; },
      get modalBox() { return ui.modalBox; },
      get unsubscribe() { return ui.unsubscribe; }, set unsubscribe(v) { ui.unsubscribe = v; },
      get unsubscribeFullscreen() { return ui.unsubscribeFullscreen; }, set unsubscribeFullscreen(v) { ui.unsubscribeFullscreen = v; },
      get unregisterKeyboard() { return ui.unregisterKeyboard; }, set unregisterKeyboard(v) { ui.unregisterKeyboard = v; },
      saveTextSpecs: () => ui.overlays.saveTextSpecs,
      setSaveTextSpecs: specs => { ui.overlays.saveTextSpecs = specs; },
      saveBoardText: spec => ui.overlays.saveBoardText(spec),
      saveModalWriter: () => ui.saveModalWriter(),
      clearModalScrolls: () => ui.overlays.clearModalScrolls(),
      renderSavePage: () => ui.overlays.renderSavePage(),
      renderSaveConfirmations: () => ui.renderSaveConfirmations(),
      updateItemNotice: () => ui.updateItemNotice(),
      updatePartyModal: () => ui.updatePartyModal(),
      updateCraftingModal: () => ui.updateCraftingModal(),
      updateForgeModal: () => ui.updateForgeModal(),
      completePendingStoryJump: () => ui.completePendingStoryJump(),
      requestStoryJump: plan => ui.requestStoryJump(plan),
      beginModal: (w, h) => ui.beginModal(w, h),
      scroll: (name, x, y, w, h, s?, b?, bar?) => ui.scroll(name, x, y, w, h, s, b, bar),
      finishScroll: (name, scroll, height) => ui.finishScroll(name, scroll, height),
      removeDescriptionScrolls: () => ui.removeDescriptionScrolls(),
      drawPartyColumn: (v, nodes) => ui.drawPartyColumn(v, nodes),
      renderTabsText: writer => ui.renderTabsText(writer),
      renderNoticeText: (writer, fullPage) => ui.renderNoticeText(writer, fullPage),
      modalTextSpec: spec => ui.modalTextSpec(spec),
      cancelDrag: () => ui.cancelDrag(),
      moveDrag: pointer => ui.moveDrag(pointer),
      endDrag: pointer => ui.endDrag(pointer),
      cancelOperation: () => ui.cancelOperation(),
      onMinimap: height => ui.onMinimap(height),
      resize: () => ui.resize(),
      startDrag: (pointer, entry, scroll) => ui.startDrag(pointer, entry, scroll),
      openForge: entry => ui.openForge(entry),
      closeForge: () => ui.closeForge(),
      openSkillBook: entry => ui.openSkillBook(entry),
      closeSkillBook: message => ui.closeSkillBook(message),
      openShortcutScreen: (kind, id) => ui.openShortcutScreen(kind, id),
      clearShortcut: (kind, id) => ui.clearShortcut(kind, id),
      shortcutBar: () => ui.shortcutBar(),
      renderBackButton: () => ui.renderBackButton(),
      openKeyBindingEditor: () => ui.openKeyBindingEditor(),
      openControlEditor: () => ui.openControlEditor(),
      openPressureDebug: () => ui.openPressureDebug(),
      closePressureDebug: resume => ui.closePressureDebug(resume),
      closeControlEditor: () => ui.closeControlEditor(),
      closeShortcutScreen: () => ui.closeShortcutScreen(),
      selectMember: (id, page) => ui.selectMember(id, page),
      show: page => ui.show(page),
      close: () => ui.close(),
      sync: () => ui.sync(),
      layout: () => ui.layout(),
      render: () => ui.render(),
      renderNow: () => ui.renderNow(),
      sessionDataSignature: () => ui.sessionDataSignature(),
      runBusyAction: action => ui.runBusyAction(action),
      member: () => ui.member(),
      classNames: () => ui.classNames(),
    };
    this.overlays = new StoryUiOverlayController(this.hostBridge);
  }

  refreshMenuAssets(): void {
    if (this.open) this.render();
  }

  attach(scene: StoryUiSceneHost, createPreview?: CharacterPreviewFactory): void {
    this.resizeViewport = JSON.stringify(controlViewport());
    this.scene = scene;
    this.surface = new UiSurface(scene, MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT, 100);
    this.body = new UiSurface(scene, 960, 431, 200);
    this.surface.root.add(this.body.root);
    this.body.root.setPosition(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
    this.modal = new UiSurface(scene, tradeLayout.quantity.width, tradeLayout.quantity.height, 400);
    this.modal.root.setPosition(
      (MENU_CANVAS_WIDTH - tradeLayout.quantity.width) / 2,
      (MENU_CANVAS_HEIGHT - tradeLayout.quantity.height) / 2,
    );
    attachPersistentPages(this.hostBridge);
    this.description = new UiSurface(scene, 960, 431, 300);
    this.shortcutScreen = new UiSurface(scene, 960, 640, 150);
    this.backTab = new UiSurface(scene, 960, 640, 160);
    if (this.app.domUi) {
      this.menuText = new MenuTextLayer(
        this.app.domUi,
        (x, y) => this.menuTextPoint(x, y),
        (_page, name) => this.scrollNames.get(name)?.scrollTop,
      );
      this.shortcutPrompt = this.app.domUi.label('screen', 'dom-shortcut-prompt', { x: .5, y: 0 }).setVisible(false);
      this.overlays.registerMenuPages(this.menuText);
    }
    this.hudButtons = new UiSurface(scene, 960, 640, 50);
    this.backdrop = new UiNode(scene).setSize(1, 1).setFillStyle(0, .65).setDepth(99).setInteractive();
    this.overlays.destroyBackdropPieces();
    this.bagPortrait = createPreview ? createPreview(rect => this.setBackdropHole(rect), .65) : undefined;
    this.popupMask = new UiNode(scene).setSize(1, 1).setFillStyle(0, .65).setDepth(399).setVisible(false);
    bindMenuSurfaceGuards(this.hostBridge);
    bindMenuAttachListeners(this.hostBridge, scene, this.key);
    this.sync();
  }

  private openPressureDebug(): void {
    if (!this.scene || !this.app.pressureMode || this.pressureDebug) return;
    this.app.ui.resetInput();
    this.app.ui.lock(true, 'pressure-debug');
    this.app.pausePressure?.(true);
    this.pressureDebug = buildPressureDebugPanel(
      this.hostBridge,
      () => this.closePressureDebug(),
      classId => { this.closePressureDebug(false); void this.app.changePressureClass?.(classId); },
    );
    this.sync();
  }

  private closePressureDebug(resume = true): void {
    if (!this.pressureDebug) return;
    this.pressureDebug.destroy();
    this.pressureDebug = undefined;
    this.app.ui.lock(false, 'pressure-debug');
    if (resume) this.app.pausePressure?.(false);
    this.sync();
  }

  bind(session: Session, world: WorldIndex, content: StoryInterface): void {
    this.statusPage?.discardAllocation();
    this.loadReturnToDefeat = false;
    this.pendingStoryJump = undefined;
    this.close();
    this.discardBagPage();
    this.hudButtons?.clear();
    this.unsubscribe?.();
    this.bagPage?.destroy();
    this.session = session;
    this.world = world;
    this.content = content;
    this.page = 'bag';
    this.selectedMemberId = 'player';
    this.scrollOffsets.clear();
    this.sessionSignature = '';
    bindSessionPages(this.hostBridge, session, world, content);
    this.unsubscribe = session.subscribe(() => {
      if (!this.open || this.shortcutEditor?.active || this.app.ui.controlLayoutEditing || this.page === 'forge' || this.page === 'learn') return;
      const signature = this.sessionDataSignature();
      if (this.page === 'bag') { this.bagPage?.refresh(signature ?? '', false); return; }
      if (this.menuBusy) return;
      if (signature === undefined || signature !== this.sessionSignature) {
        if (this.page === 'debug') this.debugPage?.update(); else this.render();
      }
    });
    this.sync();
  }

  sync(): void { syncMenuVisibility(this.hostBridge); }

  openDefeatLoad(): boolean {
    if (!this.session || !this.app.ui.ready || this.app.ui.mode !== 'game' || this.app.ui.suspended) return false;
    this.loadReturnToDefeat = true;
    this.show('load');
    if (!this.open || this.page !== 'load') { this.loadReturnToDefeat = false; return false; }
    return true;
  }

  show(page: Page): void {
    if (!this.session || !this.app.ui.ready || this.app.ui.mode !== 'game' || this.app.ui.suspended || (!this.open && this.app.ui.locked)) return;
    if (this.page !== page && this.statusPage?.requestAllocationExit(() => this.show(page))) return;
    if (page === 'quests' && (!this.open || this.page !== page)) this.questPanel?.reset();
    const reopening = !this.open;
    if (!this.open) { this.open = true; this.app.ui.lock(true, 'story-menu'); }
    const signature = this.sessionDataSignature();
    const reuseBag = reopening && page === 'bag' && this.bagPage?.cached && signature !== undefined && signature === this.bagPage?.signature;
    const previousPage = this.page;
    if (this.page !== page) {
      if (this.page === 'party') this.app.releasePartyPreview?.();
      if (this.page === 'debug') this.debugPage?.release();
      if (this.page === 'bag') this.bagPage?.clearBagTransientState();
      this.statusPage?.closePrompt();
      this.bagPage?.clearResult();
      this.cancelOperation();
      this.notice = '';
    }
    this.page = page;
    if (page === 'bag' && (reopening || previousPage !== 'bag')) {
      this.scrollOffsets.delete('bag:inventory');
      if (reuseBag) this.bagPage?.resetScroll();
    }
    if (reopening || previousPage !== page) globalThis.storyDiagnostics?.record('menu-page', { page, open: true }, false);
    if (reuseBag) { this.sync(); return; }
    this.render();
  }

  prewarmBag(): void {
    if (this.open || !this.session || !this.surface || !this.body) return;
    const signature = this.sessionDataSignature();
    if (this.bagPage?.cached && signature !== undefined && signature === this.bagPage?.signature) return;
    this.prewarming = true;
    try { this.page = 'bag'; this.renderNow(); }
    catch (error) { globalThis.storyDiagnostics?.record('bag-prewarm-error', { error }); }
    finally { this.prewarming = false; }
    const next = this.sessionDataSignature();
    if (next !== undefined) this.bagPage?.rememberSignature(next);
  }

  openCrafting(actorId: string): void {
    if (!this.session || !this.app.crafting || this.world?.actors[actorId]?.service !== 'fusion-machine' || this.app.ui.mode !== 'game') return;
    if (this.statusPage?.requestAllocationExit(() => this.openCrafting(actorId))) return;
    this.close();
    this.craftingActor = actorId;
    this.craftingPanel = buildCraftingPanel(this.hostBridge);
    this.show('crafting');
  }

  openShop(shopId: string, mapId: string): void | Promise<void> {
    if (!this.session || !this.app.shops.shops[shopId] || this.app.ui.mode !== 'game') return;
    if (this.statusPage?.requestAllocationExit(() => { void this.openShop(shopId, mapId); })) return;
    if (Object.keys(this.app.shops.equipment).length) { this.showShop(shopId, mapId); return; }
    this.app.ui.showInstant('正在准备商店…');
    return this.ensureShopEquipment().then(() => {
      if (!this.session || this.app.ui.mode !== 'game') return;
      this.showShop(shopId, mapId);
    }).catch(error => {
      if (this.session && this.app.ui.mode === 'game') this.app.ui.showInstant('商店准备失败');
      globalThis.storyDiagnostics?.record('shop-equipment-load-error', { error });
    });
  }

  private showShop(shopId: string, mapId: string): void {
    this.close();
    this.shopPanel = buildShopPanel(this.hostBridge, shopId, mapId);
    this.show('shop');
  }

  private async ensureShopEquipment(): Promise<void> {
    if (Object.keys(this.app.shops.equipment).length) return;
    this.app.shops.equipment = await this.app.content.shopEquipment();
  }

  debugDescribe(entry: string, side: 'left' | 'right' = 'left'): void {
    if (!this.session?.bag.get(entry)) return;
    this.bagPage?.clearSelection();
    this.forge = undefined;
    this.show('bag');
    this.bagPage?.selectItem(entry, side);
  }

  debugUse(entry: string, kind: 'use' | 'discard' = 'use'): void {
    if (!this.session?.bag.get(entry)) return;
    this.forge = undefined;
    this.show('bag');
    this.bagPage?.beginOperation(entry, kind);
  }

  debugShop(shopId: string, step: 'browse' | 'description' | 'quantity' = 'browse', kind: 'buy' | 'sell' = 'buy', mapId = ''): void | Promise<void> {
    const opened = this.openShop(shopId, mapId);
    const apply = () => { if (step !== 'browse') this.shopPanel?.debugTrade(step, kind); };
    if (opened) return opened.then(apply);
    apply();
  }

  close(): void {
    if (this.open && this.statusPage?.requestAllocationExit(() => this.close())) return;
    if (this.open) globalThis.storyDiagnostics?.record('menu-page', { page: this.page, open: false }, false);
    if (!this.open) {
      this.shopPanel?.destroy(); this.shopPanel = undefined;
      this.craftingPanel = undefined; this.craftingActor = undefined;
      this.forge = undefined; this.skillBook = undefined;
      this.partyPanel?.destroyPreview(); this.app.releasePartyPreview?.();
      return;
    }
    if (this.page === 'debug') this.debugPage?.release();
    this.controlEditor?.close(); this.app.ui.setControlLayoutEditing(false);
    this.keyBindingEditor?.close(); this.app.ui.setKeyBindingEditing(false);
    this.cancelOperation(); this.statusPage?.closePrompt();
    this.modalActive = false; this.shortcutEditor?.close(); this.backTab?.clear();
    const hadBagDetail = this.page === 'bag' && (this.bagPage?.hasSelection || this.bagPage?.hasResult);
    if (this.page === 'bag') this.bagPage?.clearBagTransientState();
    const keepBag = this.page === 'bag' && this.bagPage?.cached && !hadBagDetail;
    this.shopPanel?.destroy(); this.shopPanel = undefined;
    this.partyPanel?.destroyPreview(); this.app.releasePartyPreview?.();
    this.craftingPanel = undefined; this.craftingActor = undefined;
    this.forge = undefined; this.skillBook = undefined; this.open = false;
    if (keepBag) this.bagPortrait?.visible(false); else this.bagPortrait?.destroy();
    if (keepBag) this.bagPage?.resetScroll();
    this.scrollNames.forEach((scroll, name) => this.scrollOffsets.set(`${this.page}:${name}`, scroll.scrollTop));
    if (!keepBag) {
      this.scrollNames.clear(); this.body?.clear(); this.description?.clear();
      if (this.surface && this.body) this.surface.clear(this.body.root);
      this.bagPage?.resetView();
    }
    this.keyboardFocus = undefined;
    for (const view of [this.surface, this.body, this.description, this.modal, this.shortcutScreen, this.backTab]) view?.visible(false);
    this.backdrop?.setVisible(false);
    this.app.ui.resetInput(); this.app.ui.lock(false, 'story-menu');
    if (this.loadReturnToDefeat) { this.loadReturnToDefeat = false; if (this.app.ui.defeated) this.app.ui.revealDefeat(); }
  }

  private requestStoryJump(plan: QuestStartPlan): void {
    this.show('save');
    if (this.page !== 'save') return;
    this.pendingStoryJump = plan;
    this.notice = '先保存当前进度；保存成功后自动开始剧情跳转。';
    this.render();
  }

  private completePendingStoryJump(): void {
    const pending = this.pendingStoryJump;
    if (!pending) return;
    this.pendingStoryJump = undefined;
    const gm = this.app.gm;
    if (!gm) { this.notice = '剧情跳转不可用'; this.render(); return; }
    void gm.startStoryJump(pending).then(result => {
      if (result.ok || this.app.gm !== gm) return;
      const message = `跳转失败：${result.reason ?? '原因未记录'}`;
      if (this.open && this.page === 'save') { this.notice = message; this.render(); }
      else this.app.ui.showInstant(message);
    });
  }

  releaseSession(expected: Session | undefined): void {
    if (this.session !== expected) return;
    this.closePressureDebug(false); this.statusPage?.discardAllocation();
    this.close(); this.discardBagPage(); this.debugPage?.release();
    this.unsubscribe?.(); this.unsubscribe = undefined; this.questPanel = undefined;
    this.partyPanel?.destroyPreview(); this.partyPanel = undefined;
    this.bagPage?.destroy(); this.bagPage = undefined; this.drops = [];
    this.overlays.destroyBackdropPieces();
    this.statusPage?.destroy(); this.statusPage = undefined;
    this.skillsPage?.destroy(); this.skillsPage = undefined;
    this.shortcutEditor?.close(); this.shortcutEditor = undefined;
    this.session = undefined; this.world = undefined; this.content = undefined;
  }

  private discardBagPage(): void {
    if (!this.bagPage?.cached) return;
    this.bagPage?.resetView(); this.scrollNames.clear(); this.bagPortrait?.detach();
    this.body?.clear(); this.description?.clear();
    if (this.surface && this.body) this.surface.clear(this.body.root);
  }

  private cancelOperation(): void {
    this.cancelDrag(); this.request.abort(); this.request = new AbortController(); this.busy = false;
    if (this.page === 'bag') this.bagPage?.cancel();
    if (this.page === 'save' || this.page === 'load') { this.savePage?.cancelPending(); this.pendingStoryJump = undefined; }
    if (this.page === 'party') this.partyPanel?.close();
    if (this.page === 'crafting') this.craftingPanel?.close();
    if (this.page === 'forge') this.forge = undefined;
    if (this.page === 'learn') this.skillBook = undefined;
    this.itemNotice = undefined; this.skillsPage?.cancel();
    this.modal?.clear(); this.modal?.visible(false);
  }

  private key = (event: KeyboardEvent): boolean => handleStoryMenuKey(this.hostBridge, event);
  private onMinimap(height: number): void { this.minimapHeight = height; this.layout(); }

  private resize(): void {
    const viewport = JSON.stringify(controlViewport());
    const changed = viewport !== this.resizeViewport;
    this.resizeViewport = viewport;
    this.layout();
    if (changed && this.open && this.modalActive) this.render();
    if (this.open && this.shortcutEditor?.active) { this.shortcutEditor?.render(); this.renderBackButton(); }
  }

  private beginModal(width: number, height: number): void {
    this.modalBox = { width, height };
    placeModalSurface(this.surface, this.modal, width, height);
  }

  private layout(): void { layoutStoryMenu(this.hostBridge); }

  private runBusyAction<T>(action: () => T): T {
    this.busy = true;
    try { return action(); }
    finally { this.busy = false; this.sessionSignature = this.sessionDataSignature() ?? this.sessionSignature; }
  }

  private menuTextPoint(x: number, y: number): { x: number; y: number; scale: number } { return this.overlays.menuTextPoint(x, y); }
  private renderTabsText(writer: MenuTextWriter): void { this.overlays.renderTabsText(writer); }
  private renderNoticeText(writer: MenuTextWriter, fullPage = false): void { this.overlays.renderNoticeText(writer, fullPage); }
  private modalTextSpec(spec: MenuTextSpec): MenuTextSpec { return this.overlays.modalTextSpec(spec); }
  private member() { return this.selectedMemberId === 'player' ? this.session!.hero : this.session!.party?.get(this.selectedMemberId); }
  private classNames() { return Object.fromEntries(this.app.storyClasses.classes.map(value => [value.id, value.name])); }
  private drawPartyColumn(v: UiSurface, nodes?: UiNode[]): void { this.overlays.drawPartyColumn(v, (id, page) => this.selectMember(id, page), nodes); }
  private configuration() { return this.selectedMemberId === 'player' ? this.session!.skills : (this.member() as CompanionMember).skills; }

  private scroll(name: string, x: number, y: number, w: number, h: number, surface = this.body!, bleed = 0, bar?: Parameters<UiSurface['scroll']>[5]): ScrollArea {
    const scroll = surface.scroll(x, y, w, h, bleed, bar);
    this.scrollNames.set(name, scroll);
    scroll.onScroll = () => this.menuText?.refresh();
    return scroll;
  }

  private finishScroll(name: string, scroll: ScrollArea, height: number): void {
    scroll.setHeight(height);
    scroll.scrollTop = this.scrollOffsets.get(`${this.page}:${name}`) ?? 0;
  }

  private render(): void {
    if (this.page === 'bag' && this.bagPage?.cached && this.bagPage?.hasGrid && !this.bagOverlayOpen()) {
      this.bagPage?.updateBagPage();
      const signature = this.sessionDataSignature();
      if (signature !== undefined) this.bagPage?.rememberSignature(signature);
      return;
    }
    this.renderNow();
    const signature = this.sessionDataSignature();
    if (signature !== undefined) {
      if (this.page === 'bag') this.bagPage?.rememberSignature(signature); else this.sessionSignature = signature;
    }
  }

  private bagOverlayOpen(): boolean {
    return !!this.bagPage?.operationOpen || !!this.itemNotice || !!this.statusPage?.confirming
      || !!this.skillsPage?.confirming || !!this.shortcutEditor?.active || this.app.ui.controlLayoutEditing;
  }

  private sessionDataSignature(): string | undefined {
    return this.session ? storyMenuSignature(buildMenuSignatureSource(this.hostBridge, this.session)) : undefined;
  }

  diagnosticState(): Record<string, unknown> { return this.overlays.diagnosticState(this.scene, this.open, this.page); }
  private renderNow(): void { renderMenuNow(this.hostBridge, this.overlays); }

  private openControlEditor(): void {
    if (!this.scene || !this.content || !this.open) return;
    this.cancelDrag();
    this.controlEditor ??= new ControlLayoutEditor(
      this.scene, this.app.controlLayout, this.app.controlSkin, this.app.menuPanels.assets,
      () => this.closeControlEditor(), this.app.domUi,
    );
    this.controlEditor.open(this.app.captureControlPreview?.() ?? []);
    this.app.ui.setControlLayoutEditing(true); this.render();
  }

  private closeControlEditor(): void {
    this.controlEditor?.close(); this.page = 'settings'; this.app.ui.setControlLayoutEditing(false); this.render();
  }

  private openKeyBindingEditor(): void {
    if (!this.scene || !this.content || !this.open) return;
    this.cancelDrag();
    this.keyBindingEditor ??= new KeyBindingEditor(
      this.scene, this.app.keyBindings, this.app.menuPanels.assets,
      () => this.closeKeyBindingEditor(), this.app.domUi,
    );
    this.keyBindingEditor.open();
    this.app.ui.setKeyBindingEditing(true); this.render();
  }

  private closeKeyBindingEditor(): void {
    this.keyBindingEditor?.close(); this.page = 'settings'; this.app.ui.setKeyBindingEditing(false); this.render();
  }

  private updateForgeModal(): void { this.overlays.refreshPanelModal('forge', modal => this.forge?.renderModal(modal, this.placeModal)); }
  private updateItemNotice(): void { this.overlays.updateItemNotice(); }
  private updatePartyModal(): void { this.overlays.refreshPanelModal('party', modal => this.partyPanel?.renderModal(modal)); }
  private updateCraftingModal(): void { this.overlays.refreshPanelModal('crafting', modal => this.craftingPanel?.renderModal(modal, this.placeModal)); }
  private renderSaveConfirmations(): void { this.overlays.renderSaveConfirmations(); }
  private saveModalWriter(): MenuTextWriter { return this.overlays.saveModalWriter(); }

  private shortcutBar(): ShortcutBar {
    const bag = this.session!.bag;
    return ShortcutBar.for(
      bag, this.selectedMemberId, this.configuration().activeSkills(this.app.battleCatalog, this.member()!.classId),
      this.selectedMemberId === 'player' ? bag.catalog.startingShortcut : undefined,
    );
  }

  private openShortcutScreen(kind: ShortcutEntry['kind'], id: string): void {
    this.cancelDrag(); if (this.page === 'bag') this.bagPage?.cancel();
    this.shortcutEditor?.open(kind, id); this.render();
  }

  private closeShortcutScreen(): void { this.shortcutEditor?.close(); this.backTab?.clear(); this.render(); }

  private clearShortcut(kind: ShortcutEntry['kind'], id: string): void {
    this.shortcutBar().clearObject(kind, id);
    if (this.page === 'skills') this.skillsPage?.refreshSkillAside(false); else this.render();
  }

  private renderBackButton(): void {
    const back = this.backTab; const assets = this.app.menuPanels.assets;
    if (!back) return;
    back.clear();
    back.button('', 12, 12, 67, 67, () => { if (this.shortcutEditor?.active) this.closeShortcutScreen(); },
      { image: assets.close, pressed: assets['close-pressed'] }).setData('label', '返回');
  }

  private removeDescriptionScrolls(): void {
    for (const [name, scroll] of this.scrollNames) if (scroll.surface === this.description) this.scrollNames.delete(name);
  }

  private openForge(targetId: string): void {
    const forge = buildForgePanel(this.hostBridge, targetId);
    if (!forge) return;
    this.forge = forge; this.page = 'forge'; this.render();
  }

  private closeForge(): void {
    const targetId = this.forge?.targetId;
    this.forge = undefined; this.page = 'bag'; this.bagPage?.resume(targetId); this.render();
  }

  private openSkillBook(entry: string): void {
    const panel = buildSkillBookPanel(this.hostBridge, entry);
    if (!panel) return;
    this.skillBook = panel; this.page = 'learn'; this.render();
  }

  private closeSkillBook(message?: string): void {
    this.skillBook = undefined; this.page = 'bag'; this.bagPage?.clearSelection(); this.notice = message ?? ''; this.render();
  }

  private startDrag(pointer: UiPointer, entry: string, scroll: ScrollArea): void {
    if (this.menuBusy || this.bagPage?.operationOpen || this.itemNotice) return;
    this.itemDrag.start(pointer, {
      entry,
      scroll,
      activate: () => {
        this.bagPage?.clearSelection(); this.bagPage?.clearResult(); this.render();
        const instance = this.session?.bag.get(entry);
        if (!instance) return;
        const item = this.session!.bag.catalog.items[instance.item];
        return new UiImage(this.scene!, undefined, item.icon)
          .setPosition(pointer.x, pointer.y)
          .setDisplaySize(72 * this.surface!.root.scaleX, 72 * this.surface!.root.scaleY)
          .setAlpha(.8).setDepth(800);
      },
      drop: (dropEntry, dropPointer) => this.handleItemDrop(dropEntry, dropPointer),
    });
  }

  private moveDrag(pointer: UiPointer): void { this.itemDrag.move(pointer); }
  private endDrag(pointer: UiPointer): void { this.itemDrag.end(pointer); }
  private cancelDrag(): void { this.itemDrag.cancel(); }

  private handleItemDrop(entryId: string, pointer: UiPointer): void {
    const target = this.drops.find(drop =>
      drop.object.getBounds().contains(pointer.x, pointer.y) && drop.entry !== entryId
      && (drop.slot || drop.craft || this.body!.scrolls.some(scroll => scroll.contains(pointer))));
    if (!target) return;
    if (target.craft && this.craftingPanel) this.craftingPanel.select(entryId);
    else if (this.page === 'bag') this.bagPage?.handleDrop(entryId, target);
  }

  private selectMember(id: string, page: Page): void {
    if (this.statusPage?.requestAllocationExit(() => this.selectMember(id, page))) return;
    if (this.open && page === 'bag' && this.page === 'bag') {
      this.bagPage?.selectMember(id, value => { this.selectedMemberId = value; });
      this.bagPage?.rememberSignature(this.sessionDataSignature() ?? '');
      return;
    }
    const updateStatus = this.open && page === 'status' && this.page === 'status' && !!this.statusPage?.mounted;
    const updateSkills = this.open && page === 'skills' && this.page === 'skills' && !!this.skillsPage?.mounted;
    this.cancelOperation(); this.selectedMemberId = id; this.skillsPage?.resetMember();
    if (updateStatus || updateSkills) {
      if (updateStatus) this.statusPage?.updateStatusMember(); else this.skillsPage?.updateSkillsMember();
      this.sessionSignature = this.sessionDataSignature() ?? this.sessionSignature;
    } else this.show(page);
    const signal = this.request.signal;
    void this.app.preparePartyMember?.(id, signal).catch(error => {
      if (!signal.aborted && this.open && this.selectedMemberId === id) {
        this.notice = (error as Error).message; this.menuText?.renderPage(this.page);
      }
    });
  }

  private setBackdropHole(rect?: PreviewRect): void { this.overlays.setBackdropHole(this.scene, rect); }
}
