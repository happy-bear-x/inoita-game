import { MenuItemDrag } from './menu-item-drag.ts';
import { UiNode, UiImage, type UiPointer, type UiSceneHost } from './dom/node.ts';
import { ShortcutBar, type ShortcutEntry } from '../domain/shortcut-bar.ts';
import type { StoryUIContext } from '../application/ports.ts';
import type { Session } from '../domain/session.ts';
import type { WorldIndex } from '../domain/content.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { CompanionMember } from '../domain/party.ts';
import { type InventoryView } from '../domain/inventory.ts';
import { type EquipmentSlot } from '../domain/items.ts';
import type { QuestStartPlan } from '../debug/quest-jump.ts';
import { controlViewport } from './viewport.ts';
import { ControlLayoutEditor } from './panels/control-layout-editor.ts';
import { KeyBindingEditor } from './panels/key-binding-editor.ts';
import { UiSurface, type ScrollArea } from './widgets.ts';
import { MenuTextLayer } from './dom/menu-text.ts';
import {
  CONTENT_ORIGIN,
  MENU_BODY_HEIGHT,
  MENU_BODY_WIDTH,
  MENU_CANVAS_HEIGHT,
  MENU_CANVAS_WIDTH,
} from './menu-layout.ts';
import { tradeLayout } from './shop-layout.ts';
import type { CharacterPreviewFactory, PreviewRect } from './character-preview-port.ts';
import { storyMenuSignature, type StoryMenuPage } from './story-ui-signature.ts';
import { StoryUiOverlayController, type StoryUiOverlayHost } from './story-ui-overlays.ts';
import { StoryUiPageRegistry, StoryUiSurfaces } from './story-ui-registry.ts';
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

export class StoryUI {
  private readonly app: StoryUIContext;
  private readonly pages = new StoryUiPageRegistry();
  private readonly surfaces = new StoryUiSurfaces();
  private readonly overlays: StoryUiOverlayController;
  private readonly hostBridge: StoryUiOverlayHost & StoryUiPagesHost & StoryUiInputHost;
  private get menuBusy(): boolean { return this.pages.isAnyBusy(this.busy); }
  private minimapHeight = 132;
  private scene?: StoryUiSceneHost;
  private session?: Session;
  private world?: WorldIndex;
  private content?: StoryInterface;
  private unsubscribe?: () => void;
  private unsubscribeFullscreen?: () => void;
  private unsubscribeSaves?: () => void;
  private unregisterKeyboard?: () => void;
  get menuOpen(): boolean { return this.open; }
  private page: Page = 'bag';
  private open = false;
  private loadReturnToDefeat = false;
  private selectedMemberId = 'player';
  private busy = false;
  private request = new AbortController();
  private pendingStoryJump?: QuestStartPlan;
  private sessionSignature = '';
  /** 商店装备表异步加载的请求序号：任何菜单打开或新请求都会让旧加载作废。 */
  private shopRequest = 0;
  private prewarming = false;
  private resizeViewport = '';
  private readonly placeModal = (width: number, height: number): void => this.overlays.beginModal(width, height);
  private keyboardFocus?: UiNode;
  private readonly itemDrag = new MenuItemDrag({
    delay: (ms, callback) => this.scene!.time.delayedCall(ms, callback),
    movementThreshold: () => 8 * this.surfaces.surface!.root.scaleX,
    suspended: () => this.app.ui.suspended,
  });
  private drops: { object: UiNode | UiImage; entry?: string; slot?: EquipmentSlot; view?: InventoryView; cell?: number; craft?: boolean }[] = [];

  constructor(app: StoryUIContext) {
    this.app = app;
    const ui = this;
    this.hostBridge = {
      app,
      pages: this.pages,
      surfaces: this.surfaces,
      get overlays() { return ui.overlays; },
      get open() { return ui.open; },
      get prewarming() { return ui.prewarming; },
      get menuBusy() { return ui.menuBusy; },
      get busy() { return ui.busy; },
      get page() { return ui.page; }, set page(v) { ui.page = v; },
      get selectedMemberId() { return ui.selectedMemberId; }, set selectedMemberId(v) { ui.selectedMemberId = v; },
      get minimapHeight() { return ui.minimapHeight; },
      get scene() { return ui.scene; },
      get session() { return ui.session; },
      get world() { return ui.world; },
      get content() { return ui.content; },
      get sessionSignature() { return ui.sessionSignature; }, set sessionSignature(v) { ui.sessionSignature = v; },
      get suppressDragClick() { return ui.itemDrag.suppressClick; },
      get placeModal() { return ui.placeModal; },
      get drops() { return ui.drops; }, set drops(v) { ui.drops = v; },
      get keyboardFocus() { return ui.keyboardFocus; }, set keyboardFocus(v) { ui.keyboardFocus = v; },
      get unsubscribe() { return ui.unsubscribe; }, set unsubscribe(v) { ui.unsubscribe = v; },
      get unsubscribeFullscreen() { return ui.unsubscribeFullscreen; }, set unsubscribeFullscreen(v) { ui.unsubscribeFullscreen = v; },
      get unregisterKeyboard() { return ui.unregisterKeyboard; }, set unregisterKeyboard(v) { ui.unregisterKeyboard = v; },
      updatePartyModal: () => ui.updatePartyModal(),
      updateCraftingModal: () => ui.updateCraftingModal(),
      updateForgeModal: () => ui.updateForgeModal(),
      completePendingStoryJump: () => ui.completePendingStoryJump(),
      requestStoryJump: plan => ui.requestStoryJump(plan),
      drawPartyColumn: (v, nodes) => ui.drawPartyColumn(v, nodes),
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
    const s = this.surfaces;
    this.resizeViewport = JSON.stringify(controlViewport());
    this.scene = scene;
    s.surface = new UiSurface(scene, MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT, 100);
    s.body = new UiSurface(scene, MENU_BODY_WIDTH, MENU_BODY_HEIGHT, 200);
    s.surface.root.add(s.body.root);
    s.body.root.setPosition(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
    s.modal = new UiSurface(scene, tradeLayout.quantity.width, tradeLayout.quantity.height, 400);
    s.modal.root.setPosition(
      (MENU_CANVAS_WIDTH - tradeLayout.quantity.width) / 2,
      (MENU_CANVAS_HEIGHT - tradeLayout.quantity.height) / 2,
    );
    attachPersistentPages(this.hostBridge);
    s.description = new UiSurface(scene, MENU_BODY_WIDTH, MENU_BODY_HEIGHT, 300);
    s.shortcutScreen = new UiSurface(scene, 960, 640, 150);
    s.backTab = new UiSurface(scene, 960, 640, 160);
    if (this.app.domUi) {
      s.menuText = new MenuTextLayer(
        this.app.domUi,
        (x, y) => this.overlays.menuTextPoint(x, y),
        (_page, name) => this.overlays.scrollNames.get(name)?.scrollTop,
      );
      s.shortcutPrompt = this.app.domUi.label('screen', 'dom-shortcut-prompt', { x: .5, y: 0 }).setVisible(false);
      this.overlays.registerMenuPages(s.menuText);
    }
    s.hudButtons = new UiSurface(scene, 960, 640, 50);
    s.backdrop = new UiNode(scene).setSize(1, 1).setFillStyle(0, .65).setDepth(99).setInteractive();
    this.overlays.destroyBackdropPieces();
    s.bagPortrait = createPreview ? createPreview(rect => this.setBackdropHole(rect), .65) : undefined;
    s.popupMask = new UiNode(scene).setSize(1, 1).setFillStyle(0, .65).setDepth(399).setVisible(false);
    bindMenuSurfaceGuards(this.hostBridge);
    bindMenuAttachListeners(this.hostBridge, scene, this.key);
    this.unsubscribeSaves?.();
    const unsubscribeSaves = this.app.saves.subscribe?.(() => {
      if (!this.open || (this.page !== 'save' && this.page !== 'load')) return;
      if (this.menuBusy || this.pages.savePage?.blocksPage || this.overlays.itemNotice) return;
      this.render();
    });
    this.unsubscribeSaves = unsubscribeSaves;
    scene.events.once('shutdown', () => {
      unsubscribeSaves?.();
      if (this.unsubscribeSaves === unsubscribeSaves) this.unsubscribeSaves = undefined;
    });
    this.sync();
  }

  private openPressureDebug(): void {
    if (!this.scene || !this.app.pressureMode || this.pages.pressureDebug) return;
    this.app.ui.resetInput();
    this.app.ui.lock(true, 'pressure-debug');
    this.app.pausePressure?.(true);
    this.pages.pressureDebug = buildPressureDebugPanel(
      this.hostBridge,
      () => this.closePressureDebug(),
      classId => { this.closePressureDebug(false); void this.app.changePressureClass?.(classId); },
    );
    this.sync();
  }

  private closePressureDebug(resume = true): void {
    if (!this.pages.pressureDebug) return;
    this.pages.pressureDebug.destroy();
    this.pages.pressureDebug = undefined;
    this.app.ui.lock(false, 'pressure-debug');
    if (resume) this.app.pausePressure?.(false);
    this.sync();
  }

  bind(session: Session, world: WorldIndex, content: StoryInterface): void {
    this.shopRequest++;
    this.pages.statusPage?.discardAllocation();
    this.loadReturnToDefeat = false;
    this.pendingStoryJump = undefined;
    this.close();
    this.discardBagPage();
    this.surfaces.hudButtons?.clear();
    this.unsubscribe?.();
    this.pages.bagPage?.destroy();
    this.session = session;
    this.world = world;
    this.content = content;
    this.page = 'bag';
    this.selectedMemberId = 'player';
    this.overlays.scrollOffsets.clear();
    this.sessionSignature = '';
    bindSessionPages(this.hostBridge, session, world, content);
    this.unsubscribe = session.subscribe(() => {
      if (!this.open || this.pages.shortcutEditor?.active || this.app.ui.controlLayoutEditing || this.page === 'forge' || this.page === 'learn') return;
      const signature = this.sessionDataSignature();
      if (this.page === 'bag') { this.pages.bagPage?.refresh(signature ?? '', false); return; }
      if (this.menuBusy) return;
      if (signature === undefined || signature !== this.sessionSignature) {
        if (this.page === 'debug') this.pages.debugPage?.update(); else this.render();
      }
    });
    this.sync();
  }

  sync(): void { syncMenuVisibility(this.hostBridge); }

  flushPendingSave(): void { this.pages.savePage?.flushPendingSave(); }

  openDefeatLoad(): boolean {
    if (!this.session || !this.app.ui.ready || this.app.ui.mode !== 'game' || this.app.ui.suspended) return false;
    this.loadReturnToDefeat = true;
    this.show('load');
    if (!this.open || this.page !== 'load') { this.loadReturnToDefeat = false; return false; }
    return true;
  }

  show(page: Page): void {
    const { pages, overlays } = this;
    if (!this.session || !this.app.ui.ready || this.app.ui.mode !== 'game' || this.app.ui.suspended || (!this.open && this.app.ui.locked)) return;
    if (this.page !== page && pages.statusPage?.requestAllocationExit(() => this.show(page))) return;
    this.shopRequest++;
    if (page === 'quests' && (!this.open || this.page !== page)) pages.questPanel?.reset();
    const reopening = !this.open;
    if (!this.open) { this.open = true; this.app.ui.lock(true, 'story-menu'); }
    const signature = this.sessionDataSignature();
    const reuseBag = reopening && page === 'bag' && pages.bagPage?.cached && signature !== undefined && signature === pages.bagPage?.signature;
    const previousPage = this.page;
    if (this.page !== page) {
      if (this.page === 'party') this.app.releasePartyPreview?.();
      if (this.page === 'debug') pages.debugPage?.release();
      if (this.page === 'bag') pages.bagPage?.clearBagTransientState();
      pages.statusPage?.closePrompt();
      pages.bagPage?.clearResult();
      this.cancelOperation();
      overlays.notice = '';
    }
    this.page = page;
    if (page === 'bag' && (reopening || previousPage !== 'bag')) {
      overlays.scrollOffsets.delete('bag:inventory');
      if (reuseBag) pages.bagPage?.resetScroll();
    }
    if (reopening || previousPage !== page) globalThis.storyDiagnostics?.record('menu-page', { page, open: true }, false);
    if (reuseBag) { this.sync(); return; }
    this.render();
    if (page === 'save' || page === 'load') {
      const refreshSession = this.session;
      const subscribed = !!this.unsubscribeSaves;
      void this.app.saves.refresh?.().then(changed => {
        if (subscribed || !changed || !this.open || this.session !== refreshSession) return;
        if (this.page !== 'save' && this.page !== 'load') return;
        if (this.menuBusy || this.pages.savePage?.blocksPage || this.overlays.itemNotice) return;
        this.render();
      }, () => undefined);
    }
  }

  prewarmBag(): void {
    if (this.open || !this.session || !this.surfaces.surface || !this.surfaces.body) return;
    const signature = this.sessionDataSignature();
    if (this.pages.bagPage?.cached && signature !== undefined && signature === this.pages.bagPage?.signature) return;
    this.prewarming = true;
    try { this.page = 'bag'; this.renderNow(); }
    catch (error) { globalThis.storyDiagnostics?.record('bag-prewarm-error', { error }); }
    finally { this.prewarming = false; }
    const next = this.sessionDataSignature();
    if (next !== undefined) this.pages.bagPage?.rememberSignature(next);
  }

  openCrafting(actorId: string): void {
    if (!this.session || !this.app.crafting || this.world?.actors[actorId]?.service !== 'fusion-machine' || this.app.ui.mode !== 'game') return;
    if (this.pages.statusPage?.requestAllocationExit(() => this.openCrafting(actorId))) return;
    this.close();
    this.pages.craftingActor = actorId;
    this.pages.craftingPanel = buildCraftingPanel(this.hostBridge);
    this.show('crafting');
  }

  openShop(shopId: string, mapId: string): void | Promise<void> {
    if (!this.session || !this.app.shops.shops[shopId] || this.app.ui.mode !== 'game') return;
    if (this.pages.statusPage?.requestAllocationExit(() => { void this.openShop(shopId, mapId); })) return;
    if (Object.keys(this.app.shops.equipment).length) { this.showShop(shopId, mapId); return; }
    const request = ++this.shopRequest;
    const session = this.session;
    const world = this.world;
    const map = this.shopMap(session, mapId);
    this.app.ui.showInstant('正在准备商店…');
    return this.ensureShopEquipment().then(() => {
      if (!this.shopRequestStillCurrent(request, session, world, map)) return;
      this.showShop(shopId, mapId);
    }).catch(error => {
      if (request !== this.shopRequest || this.session !== session) return;
      this.app.ui.showInstant('商店准备失败');
      globalThis.storyDiagnostics?.record('shop-equipment-load-error', { error });
    });
  }

  /** 商店异步加载完成时，只有会话、地图和界面都没有被接管才允许打开。 */
  private shopRequestStillCurrent(request: number, session: Session, world: WorldIndex | undefined, map: string): boolean {
    return request === this.shopRequest
      && this.session === session
      && this.world === world
      && this.shopMap(session, map) === map
      && this.app.ui.mode === 'game'
      && this.app.ui.ready
      && !this.app.ui.suspended
      && !this.app.ui.locked
      && !this.open;
  }

  private shopMap(session: Session, fallback: string): string {
    return session.storyWorld.currentLocation?.map ?? fallback;
  }

  private showShop(shopId: string, mapId: string): void {
    this.close();
    this.pages.shopPanel = buildShopPanel(this.hostBridge, shopId, mapId);
    this.show('shop');
    if (this.open && this.page === 'shop') return;
    this.pages.shopPanel.destroy();
    this.pages.shopPanel = undefined;
  }

  private async ensureShopEquipment(): Promise<void> {
    if (Object.keys(this.app.shops.equipment).length) return;
    this.app.shops.equipment = await this.app.content.shopEquipment();
  }

  debugDescribe(entry: string, side: 'left' | 'right' = 'left'): void {
    if (!this.session?.bag.get(entry)) return;
    this.pages.bagPage?.clearSelection();
    this.pages.forge = undefined;
    this.show('bag');
    this.pages.bagPage?.selectItem(entry, side);
  }

  debugUse(entry: string, kind: 'use' | 'discard' = 'use'): void {
    if (!this.session?.bag.get(entry)) return;
    this.pages.forge = undefined;
    this.show('bag');
    this.pages.bagPage?.beginOperation(entry, kind);
  }

  debugShop(shopId: string, step: 'browse' | 'description' | 'quantity' = 'browse', kind: 'buy' | 'sell' = 'buy', mapId = ''): void | Promise<void> {
    const opened = this.openShop(shopId, mapId);
    const apply = () => { if (step !== 'browse') this.pages.shopPanel?.debugTrade(step, kind); };
    if (opened) return opened.then(apply);
    apply();
  }

  close(): void {
    const { pages, surfaces, overlays } = this;
    if (this.open && pages.statusPage?.requestAllocationExit(() => this.close())) return;
    if (this.open) globalThis.storyDiagnostics?.record('menu-page', { page: this.page, open: false }, false);
    if (!this.open) {
      pages.closeTransientPanels(this.app.releasePartyPreview);
      return;
    }
    if (this.page === 'debug') pages.debugPage?.release();
    pages.controlEditor?.close(); this.app.ui.setControlLayoutEditing(false);
    pages.keyBindingEditor?.close(); this.app.ui.setKeyBindingEditing(false);
    this.cancelOperation(); pages.statusPage?.closePrompt();
    overlays.modalActive = false; pages.shortcutEditor?.close(); surfaces.backTab?.clear();
    const hadBagDetail = this.page === 'bag' && (pages.bagPage?.hasSelection || pages.bagPage?.hasResult);
    if (this.page === 'bag') pages.bagPage?.clearBagTransientState();
    const keepBag = this.page === 'bag' && pages.bagPage?.cached && !hadBagDetail;
    pages.closeTransientPanels(this.app.releasePartyPreview);
    this.open = false;
    if (keepBag) surfaces.bagPortrait?.visible(false); else surfaces.bagPortrait?.destroy();
    if (keepBag) pages.bagPage?.resetScroll();
    overlays.saveScrollOffsets(this.page);
    if (!keepBag) {
      overlays.scrollNames.clear();
      surfaces.clearMenuBody();
      pages.bagPage?.resetView();
    }
    this.keyboardFocus = undefined;
    surfaces.hideMenuSurfaces();
    this.app.ui.resetInput(); this.app.ui.lock(false, 'story-menu');
    if (this.loadReturnToDefeat) { this.loadReturnToDefeat = false; if (this.app.ui.defeated) this.app.ui.revealDefeat(); }
    this.app.director?.resumeAutomaticTriggers();
  }

  private requestStoryJump(plan: QuestStartPlan): void {
    this.show('save');
    if (this.page !== 'save') return;
    this.pendingStoryJump = plan;
    this.overlays.notice = '先保存当前进度；保存成功后自动开始剧情跳转。';
    this.render();
  }

  private completePendingStoryJump(): void {
    const pending = this.pendingStoryJump;
    if (!pending) return;
    this.pendingStoryJump = undefined;
    const gm = this.app.gm;
    if (!gm) { this.overlays.notice = '剧情跳转不可用'; this.render(); return; }
    void gm.startStoryJump(pending).then(result => {
      if (result.ok || this.app.gm !== gm) return;
      const message = `跳转失败：${result.reason ?? '原因未记录'}`;
      if (this.open && this.page === 'save') { this.overlays.notice = message; this.render(); }
      else this.app.ui.showInstant(message);
    });
  }

  releaseSession(expected: Session | undefined): void {
    if (this.session !== expected) return;
    this.closePressureDebug(false); this.pages.statusPage?.discardAllocation();
    this.close(); this.discardBagPage();
    this.unsubscribe?.(); this.unsubscribe = undefined;
    this.pages.releaseSessionPages();
    this.drops = [];
    this.overlays.destroyBackdropPieces();
    this.session = undefined; this.world = undefined; this.content = undefined;
  }

  private discardBagPage(): void {
    if (!this.pages.bagPage?.cached) return;
    this.pages.bagPage.resetView();
    this.overlays.scrollNames.clear();
    this.surfaces.bagPortrait?.detach();
    this.surfaces.clearMenuBody();
  }

  private cancelOperation(): void {
    const { pages, surfaces, overlays } = this;
    this.cancelDrag(); this.request.abort(); this.request = new AbortController(); this.busy = false;
    if (this.page === 'bag') pages.bagPage?.cancel();
    if (this.page === 'save' || this.page === 'load') { pages.savePage?.cancelPending(); this.pendingStoryJump = undefined; }
    if (this.page === 'party') pages.partyPanel?.close();
    if (this.page === 'crafting') pages.craftingPanel?.close();
    if (this.page === 'forge') pages.forge = undefined;
    if (this.page === 'learn') pages.skillBook = undefined;
    overlays.itemNotice = undefined; pages.skillsPage?.cancel();
    surfaces.modal?.clear(); surfaces.modal?.visible(false);
  }

  private key = (event: KeyboardEvent): boolean => handleStoryMenuKey(this.hostBridge, event);
  private onMinimap(height: number): void { this.minimapHeight = height; this.layout(); }

  private resize(): void {
    const viewport = JSON.stringify(controlViewport());
    const changed = viewport !== this.resizeViewport;
    this.resizeViewport = viewport;
    this.layout();
    if (changed && this.open && this.overlays.modalActive) this.render();
    if (this.open && this.pages.shortcutEditor?.active) { this.pages.shortcutEditor.render(); this.renderBackButton(); }
  }

  private layout(): void { layoutStoryMenu(this.hostBridge); }

  private runBusyAction<T>(action: () => T): T {
    this.busy = true;
    try { return action(); }
    finally { this.busy = false; this.sessionSignature = this.sessionDataSignature() ?? this.sessionSignature; }
  }

  private member() { return this.selectedMemberId === 'player' ? this.session!.hero : this.session!.party?.get(this.selectedMemberId); }
  private classNames() { return Object.fromEntries(this.app.storyClasses.classes.map(value => [value.id, value.name])); }
  private drawPartyColumn(v: UiSurface, nodes?: UiNode[]): void { this.overlays.drawPartyColumn(v, (id, page) => this.selectMember(id, page), nodes); }
  private configuration() { return this.selectedMemberId === 'player' ? this.session!.skills : (this.member() as CompanionMember).skills; }

  private render(): void {
    if (this.page === 'bag' && this.pages.bagPage?.cached && this.pages.bagPage?.hasGrid && !this.bagOverlayOpen()) {
      this.pages.bagPage.updateBagPage();
      const signature = this.sessionDataSignature();
      if (signature !== undefined) this.pages.bagPage.rememberSignature(signature);
      return;
    }
    this.renderNow();
    const signature = this.sessionDataSignature();
    if (signature !== undefined) {
      if (this.page === 'bag') this.pages.bagPage?.rememberSignature(signature); else this.sessionSignature = signature;
    }
  }

  private bagOverlayOpen(): boolean {
    return !!this.pages.bagPage?.operationOpen || !!this.overlays.itemNotice || !!this.pages.statusPage?.confirming
      || !!this.pages.skillsPage?.confirming || !!this.pages.shortcutEditor?.active || this.app.ui.controlLayoutEditing;
  }

  private sessionDataSignature(): string | undefined {
    return this.session ? storyMenuSignature(buildMenuSignatureSource(this.hostBridge, this.session)) : undefined;
  }

  diagnosticState(): Record<string, unknown> { return this.overlays.diagnosticState(this.scene, this.open, this.page); }
  private renderNow(): void { renderMenuNow(this.hostBridge, this.overlays); }

  private openControlEditor(): void {
    if (!this.scene || !this.content || !this.open) return;
    this.cancelDrag();
    this.pages.controlEditor ??= new ControlLayoutEditor(
      this.scene, this.app.controlLayout, this.app.controlSkin, this.app.menuPanels.assets,
      () => this.closeControlEditor(), this.app.domUi,
    );
    this.pages.controlEditor.open(this.app.captureControlPreview?.() ?? []);
    this.app.ui.setControlLayoutEditing(true); this.render();
  }

  private closeControlEditor(): void {
    this.pages.controlEditor?.close(); this.page = 'settings'; this.app.ui.setControlLayoutEditing(false); this.render();
  }

  private openKeyBindingEditor(): void {
    if (!this.scene || !this.content || !this.open) return;
    this.cancelDrag();
    this.pages.keyBindingEditor ??= new KeyBindingEditor(
      this.scene, this.app.keyBindings, this.app.menuPanels.assets,
      () => this.closeKeyBindingEditor(), this.app.domUi,
    );
    this.pages.keyBindingEditor.open();
    this.app.ui.setKeyBindingEditing(true); this.render();
  }

  private closeKeyBindingEditor(): void {
    this.pages.keyBindingEditor?.close(); this.page = 'settings'; this.app.ui.setKeyBindingEditing(false); this.render();
  }

  private updateForgeModal(): void { this.overlays.refreshPanelModal('forge', modal => this.pages.forge?.renderModal(modal, this.placeModal)); }
  private updatePartyModal(): void { this.overlays.refreshPanelModal('party', modal => this.pages.partyPanel?.renderModal(modal)); }
  private updateCraftingModal(): void { this.overlays.refreshPanelModal('crafting', modal => this.pages.craftingPanel?.renderModal(modal, this.placeModal)); }

  private shortcutBar(): ShortcutBar {
    const bag = this.session!.bag;
    return ShortcutBar.for(
      bag, this.selectedMemberId, this.configuration().activeSkills(this.app.battleCatalog, this.member()!.classId),
      this.selectedMemberId === 'player' ? bag.catalog.startingShortcut : undefined,
    );
  }

  private openShortcutScreen(kind: ShortcutEntry['kind'], id: string): void {
    this.cancelDrag(); if (this.page === 'bag') this.pages.bagPage?.cancel();
    this.pages.shortcutEditor?.open(kind, id); this.render();
  }

  private closeShortcutScreen(): void { this.pages.shortcutEditor?.close(); this.surfaces.backTab?.clear(); this.render(); }

  private clearShortcut(kind: ShortcutEntry['kind'], id: string): void {
    this.shortcutBar().clearObject(kind, id);
    if (this.page === 'skills') this.pages.skillsPage?.refreshSkillAside(false); else this.render();
  }

  private renderBackButton(): void {
    const back = this.surfaces.backTab; const assets = this.app.menuPanels.assets;
    if (!back) return;
    back.clear();
    back.button('', 12, 12, 67, 67, () => { if (this.pages.shortcutEditor?.active) this.closeShortcutScreen(); },
      { image: assets.close, pressed: assets['close-pressed'] }).setData('label', '返回');
  }

  private openForge(targetId: string): void {
    const forge = buildForgePanel(this.hostBridge, targetId);
    if (!forge) return;
    this.pages.forge = forge; this.page = 'forge'; this.render();
  }

  private closeForge(): void {
    const targetId = this.pages.forge?.targetId;
    this.pages.forge = undefined; this.page = 'bag'; this.pages.bagPage?.resume(targetId); this.render();
  }

  private openSkillBook(entry: string): void {
    const panel = buildSkillBookPanel(this.hostBridge, entry);
    if (!panel) return;
    this.pages.skillBook = panel; this.page = 'learn'; this.render();
  }

  private closeSkillBook(message?: string): void {
    this.pages.skillBook = undefined; this.page = 'bag'; this.pages.bagPage?.clearSelection(); this.overlays.notice = message ?? ''; this.render();
  }

  private startDrag(pointer: UiPointer, entry: string, scroll: ScrollArea): void {
    if (this.menuBusy || this.pages.bagPage?.operationOpen || this.overlays.itemNotice) return;
    this.itemDrag.start(pointer, {
      entry,
      scroll,
      activate: () => {
        this.pages.bagPage?.clearSelection(); this.pages.bagPage?.clearResult(); this.render();
        const instance = this.session?.bag.get(entry);
        if (!instance) return;
        const item = this.session!.bag.catalog.items[instance.item];
        return new UiImage(this.scene!, undefined, item.icon)
          .setPosition(pointer.x, pointer.y)
          .setDisplaySize(72 * this.surfaces.surface!.root.scaleX, 72 * this.surfaces.surface!.root.scaleY)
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
      && (drop.slot || drop.craft || this.surfaces.body!.scrolls.some(scroll => scroll.contains(pointer))));
    if (!target) return;
    if (target.craft && this.pages.craftingPanel) this.pages.craftingPanel.select(entryId);
    else if (this.page === 'bag') this.pages.bagPage?.handleDrop(entryId, target);
  }

  private selectMember(id: string, page: Page): void {
    const { pages } = this;
    if (pages.statusPage?.requestAllocationExit(() => this.selectMember(id, page))) return;
    if (this.open && page === 'bag' && this.page === 'bag') {
      pages.bagPage?.selectMember(id, value => { this.selectedMemberId = value; });
      pages.bagPage?.rememberSignature(this.sessionDataSignature() ?? '');
      return;
    }
    const updateStatus = this.open && page === 'status' && this.page === 'status' && !!pages.statusPage?.mounted;
    const updateSkills = this.open && page === 'skills' && this.page === 'skills' && !!pages.skillsPage?.mounted;
    this.cancelOperation(); this.selectedMemberId = id; pages.skillsPage?.resetMember();
    if (updateStatus || updateSkills) {
      if (updateStatus) pages.statusPage?.updateStatusMember(); else pages.skillsPage?.updateSkillsMember();
      this.sessionSignature = this.sessionDataSignature() ?? this.sessionSignature;
    } else this.show(page);
    const signal = this.request.signal;
    void this.app.preparePartyMember?.(id, signal).catch(error => {
      if (!signal.aborted && this.open && this.selectedMemberId === id) {
        this.overlays.notice = (error as Error).message; this.surfaces.menuText?.renderPage(this.page);
      }
    });
  }

  private setBackdropHole(rect?: PreviewRect): void { this.overlays.setBackdropHole(this.scene, rect); }
}
