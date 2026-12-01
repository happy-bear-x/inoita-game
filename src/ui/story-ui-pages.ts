import { displaySettings } from '../application/display-settings.ts';
import { fullscreenActive, fullscreenStatus } from '../application/fullscreen.ts';
import { controlSettings } from '../application/control-settings.ts';
import type { StoryUIContext } from '../application/ports.ts';
import type { Modifier } from '../domain/character-stats.ts';
import type { WorldIndex } from '../domain/content.ts';
import { EquipmentCrafting } from '../domain/crafting.ts';
import type { InventoryView } from '../domain/inventory.ts';
import type { EquipmentSlot } from '../domain/items.ts';
import type { CompanionMember } from '../domain/party.ts';
import { defaultPressureSettings } from '../domain/pressure-enemies.ts';
import type { Session } from '../domain/session.ts';
import { ShortcutBar, type ShortcutEntry } from '../domain/shortcut-bar.ts';
import { Storefront } from '../domain/shop.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { QuestStartPlan } from '../debug/quest-jump.ts';
import { BagPage } from './bag-page.ts';
import type { CharacterPreviewPort } from './character-preview-port.ts';
import { DebugPage } from './debug-page.ts';
import type { DomLabel } from './dom/dom-ui.ts';
import type { MenuTextLayer, MenuTextSpec, MenuTextWriter } from './dom/menu-text.ts';
import type { UiImage, UiNode, UiPointer } from './dom/node.ts';
import { CraftingPanel } from './panels/crafting-panel.ts';
import { ForgePanel, type ForgeTab } from './panels/forge-panel.ts';
import type { PlaceModal } from './panels/modal-placement.ts';
import { PartyPanel } from './panels/party-panel.ts';
import { QuestPanel } from './panels/quest-panel.ts';
import type { SaveBoardTextSpec } from './panels/save-board.ts';
import { ShopPanel } from './panels/shop-panel.ts';
import { SkillBookPanel } from './panels/skill-book-panel.ts';
import { PressureDebugPanel } from './pressure-debug-panel.ts';
import { SavePage } from './save-page.ts';
import { SettingsPage } from './settings-page.ts';
import { ShortcutEditor } from './shortcut-editor.ts';
import { SkillsPage } from './skills-page.ts';
import { StatusPage } from './status-page.ts';
import type { StoryMenuSceneInputHost } from './story-ui-input.ts';
import { CONTENT_ORIGIN, MENU_TABS, type StoryUiOverlayController } from './story-ui-overlays.ts';
import type { StoryMenuPage, StoryMenuViewModelSource } from './story-ui-signature.ts';
import { SystemPage } from './system-page.ts';
import type { ScrollArea, UiSurface } from './widgets.ts';

export interface StoryUiPagesHost {
  readonly app: StoryUIContext;
  readonly open: boolean;
  readonly prewarming: boolean;
  readonly menuBusy: boolean;
  readonly busy: boolean;
  page: StoryMenuPage;
  selectedMemberId: string;
  notice: string;
  itemNotice?: string;
  sessionSignature: string;
  readonly scene?: StoryMenuSceneInputHost;
  readonly surface?: UiSurface;
  readonly body?: UiSurface;
  readonly description?: UiSurface;
  readonly modal?: UiSurface;
  readonly shortcutScreen?: UiSurface;
  readonly shortcutPrompt?: DomLabel;
  readonly menuText?: MenuTextLayer;
  readonly session?: Session;
  readonly world?: WorldIndex;
  readonly content?: StoryInterface;
  readonly bagPortrait?: CharacterPreviewPort;
  readonly scrollOffsets: Map<string, number>;
  readonly scrollNames: Map<string, ScrollArea>;
  readonly suppressDragClick: boolean;
  readonly placeModal: PlaceModal;
  drops: { object: UiNode | UiImage; entry?: string; slot?: EquipmentSlot; view?: InventoryView; cell?: number; craft?: boolean }[];
  keyboardFocus?: UiNode;
  bagPage?: BagPage;
  statusPage?: StatusPage;
  skillsPage?: SkillsPage;
  savePage: SavePage;
  debugPage?: DebugPage;
  settingsPage?: SettingsPage;
  systemPage?: SystemPage;
  shortcutEditor?: ShortcutEditor;
  questPanel?: QuestPanel;
  partyPanel?: PartyPanel;
  shopPanel?: ShopPanel;
  craftingPanel?: CraftingPanel;
  readonly craftingActor?: string;
  forge?: ForgePanel;
  skillBook?: SkillBookPanel;
  saveTextSpecs(): MenuTextSpec[];
  setSaveTextSpecs(specs: MenuTextSpec[]): void;
  saveBoardText(spec: SaveBoardTextSpec): MenuTextSpec;
  saveModalWriter(): MenuTextWriter;
  clearModalScrolls(): void;
  renderSavePage(): void;
  renderSaveConfirmations(): void;
  updateItemNotice(): void;
  updatePartyModal(): void;
  updateCraftingModal(): void;
  updateForgeModal(): void;
  completePendingStoryJump(): void;
  requestStoryJump(plan: QuestStartPlan): void;
  beginModal(width: number, height: number): void;
  scroll(name: string, x: number, y: number, w: number, h: number, surface?: UiSurface, bleed?: number, bar?: Parameters<UiSurface['scroll']>[5]): ScrollArea;
  finishScroll(name: string, scroll: ScrollArea, height: number): void;
  removeDescriptionScrolls(): void;
  drawPartyColumn(v: UiSurface, nodes?: UiNode[]): void;
  renderTabsText(writer: MenuTextWriter): void;
  renderNoticeText(writer: MenuTextWriter, fullPage?: boolean): void;
  modalTextSpec(spec: MenuTextSpec): MenuTextSpec;
  cancelDrag(): void;
  startDrag(pointer: UiPointer, entry: string, scroll: ScrollArea): void;
  openForge(entry: string): void;
  closeForge(): void;
  openSkillBook(entry: string): void;
  closeSkillBook(message?: string): void;
  openShortcutScreen(kind: ShortcutEntry['kind'], id: string): void;
  clearShortcut(kind: ShortcutEntry['kind'], id: string): void;
  shortcutBar(): ShortcutBar;
  renderBackButton(): void;
  openKeyBindingEditor(): void;
  openControlEditor(): void;
  selectMember(id: string, page: StoryMenuPage): void;
  show(page: StoryMenuPage): void;
  close(): void;
  sync(): void;
  render(): void;
  renderNow(): void;
  sessionDataSignature(): string | undefined;
  runBusyAction<T>(action: () => T): T;
  member(): Session['hero'] | CompanionMember | undefined;
  classNames(): Record<string, string>;
}

export function attachPersistentPages(h: StoryUiPagesHost): void {
  h.savePage = new SavePage({
    app: h.app,
    session: () => h.session,
    world: () => h.world,
    contentAssets: () => h.content?.assets ?? {},
    uiScale: () => h.surface?.root.getWorldTransformMatrix().scaleX ?? 1,
    render: () => h.render(),
    updateSaveRows: specs => {
      h.setSaveTextSpecs(
        h.saveTextSpecs().filter(spec => !spec.key.startsWith('save-slot-')).concat(specs.map(spec => h.saveBoardText(spec))),
      );
      h.menuText?.renderPage(h.page);
    },
    updateSaveTitle: (key, title) => {
      const spec = h.saveTextSpecs().find(value => value.key === key);
      if (spec) spec.text = title;
      h.menuText?.renderPage(h.page);
    },
    updateConfirmation: () => {
      h.clearModalScrolls();
      h.renderSaveConfirmations();
      if (!h.savePage.modalOpen) h.menuText?.renderPage(h.page);
      h.sync();
    },
    sync: () => h.sync(),
    busy: () => h.busy,
    setItemNotice: message => { h.itemNotice = message; },
    updateNotice: () => h.updateItemNotice(),
    afterManualSave: () => {
      h.app.checkpointAfterManualSave?.();
      h.completePendingStoryJump();
    },
    modal: () => h.modal!,
    modalWriter: () => h.saveModalWriter(),
    beginModal: (width, height) => h.beginModal(width, height),
    scroll: (name, x, y, width, height, surface) => h.scroll(name, x, y, width, height, surface),
    finishScroll: (name, scroll, height) => h.finishScroll(name, scroll, height),
  });

  h.debugPage = new DebugPage({
    app: h.app,
    get open() { return h.open; },
    get page() { return h.page; },
    get body() { return h.body; },
    get description() { return h.description; },
    get menuText() { return h.menuText; },
    scrollOffsets: h.scrollOffsets,
    session: () => h.session,
    member: () => h.member(),
    classNames: () => h.classNames(),
    scroll: (name, x, y, width, height, surface) => h.scroll(name, x, y, width, height, surface),
    finishScroll: (name, scroll, height) => h.finishScroll(name, scroll, height),
    registerScroll: (name, scroll) => { h.scrollNames.set(name, scroll); },
    removeScroll: scroll => {
      for (const [name, value] of h.scrollNames) if (value === scroll) h.scrollNames.delete(name);
    },
    removeDescriptionScrolls: () => h.removeDescriptionScrolls(),
    close: () => h.close(),
    requestStoryJump: plan => h.requestStoryJump(plan),
    runAction: action => h.runBusyAction(action),
    commitSession: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
    sync: () => h.sync(),
  });

  h.settingsPage?.destroy();
  h.settingsPage = new SettingsPage(h.app, {
    get body() { return h.body; },
    get menuText() { return h.menuText; },
    scroll: (...args) => h.scroll(...args),
    finishScroll: (...args) => h.finishScroll(...args),
    openKeyBindingEditor: () => h.openKeyBindingEditor(),
    openControlEditor: () => h.openControlEditor(),
  });

  h.systemPage = new SystemPage(h.app, {
    get body() { return h.body!; },
    navigate: page => h.show(page),
    close: () => h.close(),
    scroll: (...args) => h.scroll(...args),
    finishScroll: (...args) => h.finishScroll(...args),
    refresh: () => h.menuText?.renderPage('system'),
  });
}

export function bindSessionPages(h: StoryUiPagesHost, session: Session, world: WorldIndex, content: StoryInterface): void {
  h.bagPage = new BagPage(session, world, h.app, {
    get selectedMemberId() { return h.selectedMemberId; },
    get page() { return h.page; },
    get suppressClick() { return h.suppressDragClick; },
    get notice() { return h.notice; },
    set notice(value) { h.notice = value; },
    get itemNotice() { return h.itemNotice; },
    set itemNotice(value) { h.itemNotice = value; },
    active: () => h.session === session && h.open && h.page === 'bag' && !h.shortcutEditor?.active,
    render: rebuild => {
      if (rebuild) {
        h.renderNow();
        const signature = h.sessionDataSignature();
        if (signature !== undefined) h.bagPage?.rememberSignature(signature);
      } else h.render();
    },
    sync: () => h.sync(),
    cancelDrag: () => h.cancelDrag(),
    startDrag: (pointer, entry, scroll) => h.startDrag(pointer, entry, scroll!),
    view: {
      get body() { return h.body; },
      get description() { return h.description; },
      get modal() { return h.modal; },
      get menuText() { return h.menuText; },
      get scene() { return h.scene; },
      get bagPortrait() { return h.bagPortrait; },
      get drops() { return h.drops; },
      set drops(value) { h.drops = value; },
      scroll: (name, x, y, w, hgt, surface, bleed, bar) => h.scroll(name, x, y, w, hgt, surface, bleed, bar),
      finishScroll: (name, scroll, height) => h.finishScroll(name, scroll, height),
      deleteScroll: name => h.scrollOffsets.delete('bag:' + name),
      removeScroll: name => h.scrollNames.delete(name),
      removeDescriptionScrolls: () => h.removeDescriptionScrolls(),
      drawPartyColumn: (v, nodes) => h.drawPartyColumn(v, nodes),
      beginModal: (w, hgt) => h.beginModal(w, hgt),
      renderTabsText: writer => h.renderTabsText(writer),
      renderNoticeText: writer => h.renderNoticeText(writer),
    },
    navigation: {
      openForge: entry => h.openForge(entry),
      openSkillBook: entry => h.openSkillBook(entry),
      openShortcutScreen: (kind, id) => h.openShortcutScreen(kind, id),
      clearShortcut: (kind, id) => h.clearShortcut(kind, id),
      shortcutBar: () => h.shortcutBar(),
      recruited: member => { h.page = 'party'; h.partyPanel!.select(member); },
      closeMenu: () => h.close(),
    },
  }, content);

  h.statusPage?.destroy();
  h.statusPage = new StatusPage({
    app: h.app,
    session,
    world,
    get selectedMemberId() { return h.selectedMemberId; },
    get page() { return h.page; },
    get body() { return h.body; },
    get modal() { return h.modal; },
    get surface() { return h.surface; },
    get menuText() { return h.menuText; },
    get notice() { return h.notice; },
    set notice(value) { h.notice = value; },
    get keyboardFocus() { return h.keyboardFocus; },
    set keyboardFocus(value) { h.keyboardFocus = value; },
    drawPartyColumn: view => h.drawPartyColumn(view),
    modalTextSpec: spec => h.modalTextSpec(spec),
    beginModal: (w, hgt) => h.beginModal(w, hgt),
    sync: () => h.sync(),
    render: () => h.render(),
    isBusy: () => h.busy || !!h.bagPage?.isBusy,
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
  });

  h.skillsPage?.destroy();
  h.skillsPage = new SkillsPage(h.app, session, world, {
    get selectedMemberId() { return h.selectedMemberId; },
    get active() { return h.session === session && h.open && h.page === 'skills'; },
    get body() { return h.body; },
    get modal() { return h.modal; },
    get menuText() { return h.menuText; },
    get scrollNames() { return h.scrollNames; },
    get scrollOffsets() { return h.scrollOffsets; },
    get notice() { return h.notice; },
    set notice(value) { h.notice = value; },
    isBusy: () => h.busy || !!h.bagPage?.isBusy || !!h.statusPage?.isBusy,
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
    clearKeyboardFocus: () => { h.keyboardFocus = undefined; },
    drawPartyColumn: view => h.drawPartyColumn(view),
    scroll: (...args) => h.scroll(...args),
    finishScroll: (...args) => h.finishScroll(...args),
    beginModal: (...args) => h.beginModal(...args),
    sync: () => h.sync(),
    openShortcut: (kind, id) => h.openShortcutScreen(kind, id),
    clearShortcut: (kind, id) => h.clearShortcut(kind, id),
  });

  h.shortcutEditor?.close();
  h.shortcutEditor = new ShortcutEditor(h.app, session, {
    get selectedMemberId() { return h.selectedMemberId; },
    get screen() { return h.shortcutScreen; },
    get prompt() { return h.shortcutPrompt; },
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
  });

  h.questPanel = new QuestPanel(
    session, world, h.app.menuPanels, () => h.render(),
    (view, name, x, y, width, height) => h.scroll(name, x, y, width, height, view),
    () => h.menuText?.refresh(), () => h.menuText?.renderPage('quests'),
  );

  h.partyPanel?.close();
  h.partyPanel?.destroyPreview();
  h.partyPanel = new PartyPanel(
    session, world, h.app, () => h.render(), (id, page) => h.selectMember(id, page),
    (view, name, x, y, width, height) => h.scroll(name, x, y, width, height, view),
    () => h.menuText?.refresh(), h.bagPortrait, () => h.menuText?.renderPage('party'),
    scroll => {
      for (const [name, value] of h.scrollNames) if (value === scroll) h.scrollNames.delete(name);
      scroll.destroy();
      const index = h.body!.scrolls.indexOf(scroll);
      if (index >= 0) h.body!.scrolls.splice(index, 1);
    },
    () => h.updatePartyModal(),
    action => h.runBusyAction(action),
  );
}

export function renderMenuNow(h: StoryUiPagesHost, overlays: StoryUiOverlayController): void {
  if ((!h.open && !h.prewarming) || !h.surface || !h.body || !h.session) return;
  h.bagPage?.resetView();
  h.forge?.captureScroll();
  h.skillBook?.captureScroll();
  h.craftingPanel?.captureScroll();
  h.shopPanel?.captureScroll();
  h.questPanel?.captureScroll();
  h.partyPanel?.captureScroll();
  h.scrollNames.forEach((scroll, name) => h.scrollOffsets.set(`${h.page}:${name}`, scroll.scrollTop));
  h.scrollNames.clear();
  h.surface.clear(h.body.root);
  h.bagPortrait?.detach();
  h.partyPanel?.detachPreview();
  h.body.clear();
  h.description?.clear();
  h.modal!.clear();
  h.drops = [];
  h.keyboardFocus = undefined;
  if (!h.member()) { h.statusPage?.discardAllocation(); h.selectedMemberId = 'player'; }
  const v = h.surface;
  h.body.root.setPosition(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
  if (h.app.ui.controlLayoutEditing) { h.surface.clearStatic(); h.body.clearStatic(); h.sync(); return; }
  if (h.shortcutEditor?.active) { h.surface.clearStatic(); h.body.clearStatic(); h.shortcutEditor?.render(); h.renderBackButton(); h.sync(); return; }
  if (!['bag', 'shop', 'crafting', 'forge', 'learn'].includes(h.page)) h.body.clearStatic();
  const commonTabs = !['shop', 'crafting', 'forge', 'learn', 'save', 'load'].includes(h.page);
  const chromeKey = commonTabs ? 'chrome:tabs' : `chrome:${h.page}${h.page === 'crafting' ? `:${h.craftingActor}` : ''}`;
  v.staticLayer(chromeKey, () => {
    if (commonTabs) {
      MENU_TABS.forEach(([page, label], index) => {
        const button = v.button('', 35 + index * 149, 25, 102, 116, () => h.show(page), { bare: true, parent: v.staticRoot })
          .setData('label', label).setData('menuTab', page);
        v.image(h.content!.assets[`tab-${page}`], 12, 0, 78, 78, button);
      });
    }
    v.button('', 947, 24, 51, 51, () => h.page === 'forge' ? h.closeForge() : h.page === 'learn' ? h.closeSkillBook() : h.close(), {
      image: h.content!.assets.close,
      pressed: h.content!.assets['close-pressed'],
      parent: v.staticRoot,
    }).setData('label', h.page === 'forge' ? '关闭强化' : h.page === 'learn' ? '关闭技能书' : '关闭菜单');
  });
  if (commonTabs) {
    for (const button of v.staticRoot.list) {
      const page = button.getData('menuTab') as StoryMenuPage | undefined;
      if (page) button.setAlpha(h.page === page || (['settings', 'debug'] as StoryMenuPage[]).includes(h.page) && page === 'system' ? 1 : .65);
    }
  }
  renderActiveMenuPage(h);
  if (h.bagPage?.operationOpen) h.bagPage?.renderOperation();
  if (h.statusPage?.confirming) h.statusPage?.renderAllocationConfirmation();
  if (h.skillsPage?.confirming) h.skillsPage?.renderSkillResetConfirmation();
  overlays.noticeBand = undefined;
  if (h.itemNotice) overlays.drawItemNotice();
  if (h.page === 'save' || h.page === 'load') h.renderSaveConfirmations();
  else h.savePage.renderConfirmations();
  if (h.bagPage?.operationOpen) h.menuText?.renderPage('operation-notice');
  else if (h.itemNotice) h.menuText?.renderPage('native-notice');
  else if (h.page === 'bag' || h.page === 'status' || h.page === 'party' || h.page === 'quests'
    || h.page === 'skills' || h.page === 'learn' || h.page === 'shop'
    || h.page === 'crafting' || h.page === 'forge' || h.page === 'debug') {
    h.menuText?.renderPage(h.page);
  }
  if (h.page === 'bag') h.bagPage?.markCached();
  h.sync();
}

export function renderActiveMenuPage(h: StoryUiPagesHost): void {
  const textScroll = (name: string, x: number, y: number, width: number, height: number, surface?: UiSurface) =>
    h.scroll(name, x, y, width, height, surface ?? h.body!);
  const refreshText = () => h.menuText?.refresh();
  const runCommit = (action: () => void) => h.runBusyAction(action);
  if (h.page === 'bag') h.bagPage?.renderBag();
  if (h.page === 'status') h.statusPage?.renderStatus();
  if (h.page === 'skills') h.skillsPage?.renderSkills();
  if (h.page === 'party') h.partyPanel?.render(h.body!, h.modal!, h.placeModal);
  if (h.page === 'quests') h.questPanel?.render(h.body!);
  if (h.page === 'shop') {
    h.shopPanel?.render(h.body!, h.modal!, h.placeModal, h.description!, {
      scroll: textScroll,
      refresh: refreshText,
      setText: (key, text) => h.menuText?.setText('shop', key, text),
      updatePage: () => h.menuText?.renderPage('shop'),
      runTrade: runCommit,
      updateDescription: draw => { h.description?.clear(); h.removeDescriptionScrolls(); draw(); h.menuText?.renderPage('shop'); },
      updateModal: draw => { h.clearModalScrolls(); draw(); h.menuText?.renderPage('shop'); h.sync(); },
    });
  }
  if (h.page === 'crafting' && h.craftingPanel) {
    h.craftingPanel.render(h.body!, h.modal!, h.placeModal, (pointer, entry, scroll) => h.startDrag(pointer, entry, scroll), {
      scroll: textScroll,
      refresh: refreshText,
      updatePage: () => h.menuText?.renderPage('crafting'),
      runCommit,
      removeScroll: scroll => { for (const [name, value] of h.scrollNames) if (value === scroll) h.scrollNames.delete(name); },
    });
    h.drops = h.craftingPanel.drops;
  }
  if (h.page === 'forge' && h.forge) {
    h.forge.render(h.body!, h.modal!, h.placeModal, {
      scroll: textScroll, refresh: refreshText, updatePage: () => h.menuText?.renderPage('forge'),
    });
  }
  if (h.page === 'learn' && h.skillBook) h.skillBook.render(h.body!);
  if (h.page === 'system') h.systemPage?.render();
  if (h.page === 'debug') h.debugPage?.render(h.body!);
  if (h.page === 'save' || h.page === 'load') h.renderSavePage();
  if (h.page === 'settings') h.settingsPage?.render();
}

export function buildMenuSignatureSource(h: StoryUiPagesHost, session: Session): StoryMenuViewModelSource {
  return {
    page: h.page,
    selectedMemberId: h.selectedMemberId,
    session,
    slotReading: ref => h.app.saves.peek(ref),
    settings: () => ({
      music: h.app.audio?.settings.music ?? 0,
      effects: h.app.audio?.settings.effects ?? 0,
      fps: displaySettings.fps,
      frameRateLimit: displaySettings.frameRateLimit,
      renderScale: displaySettings.renderScale,
      textureBatching: displaySettings.textureBatching,
      criticalDecorations: displaySettings.criticalDecorations,
      weather: displaySettings.weather,
      fullscreen: fullscreenStatus(),
      fullscreenActive: fullscreenActive(),
      controlMode: controlSettings.mode,
    }),
    learn: () => h.skillBook?.viewModel ?? { entryId: '', message: '' },
    forge: () => h.forge?.viewModel ?? { tab: 'enchant', confirming: false },
    debug: () => ({ noclip: h.app.gm?.isNoclip() ?? false, doubleSpeed: h.app.gm?.isDoubleSpeed() ?? false }),
  };
}

export function buildPressureDebugPanel(h: StoryUiPagesHost, onClose: () => void, onConfirm: (classId: string) => void): PressureDebugPanel {
  const currentClassId = h.session?.hero?.classId ?? h.app.storyClasses.defaultClass;
  const closeAssets = h.content ? { close: h.content.assets.close, closePressed: h.content.assets['close-pressed'] } : undefined;
  return new PressureDebugPanel({
    scene: h.scene!,
    catalog: h.app.storyClasses,
    classes: h.app.storyClasses.classes,
    currentClassId,
    settings: h.app.pressureSettings ?? defaultPressureSettings(),
    getLiveEnemyCount: () => h.app.pressureEnemyCount?.() ?? 0,
    closeAssets,
    enabled: () => !h.app.ui.suspended,
    onClose,
    onConfirmClass: onConfirm,
    onUpdateSettings: patch => h.app.updatePressureSettings?.(patch),
  });
}

export function buildCraftingPanel(h: StoryUiPagesHost): CraftingPanel {
  return new CraftingPanel(
    new EquipmentCrafting(h.session!, h.app.crafting!),
    h.app.menuPanels, () => h.render(), () => h.app.audio?.ui('craft'),
    h.app.shops.grades, () => h.updateCraftingModal(),
  );
}

export function buildShopPanel(h: StoryUiPagesHost, shopId: string, mapId: string): ShopPanel {
  const store = new Storefront(h.app.shops, h.session!.bag.catalog, h.app.characterStats, h.session!, shopId, mapId);
  return new ShopPanel(
    store, h.session!, h.app.shops, h.app.menuPanels.assets,
    () => h.render(), () => h.member(), h.classNames(), message => h.app.ui.showInstant(message),
  );
}

export function buildForgePanel(h: StoryUiPagesHost, targetId: string): ForgePanel | undefined {
  const bag = h.session?.bag;
  const target = bag?.get(targetId);
  const equipment = target && bag ? bag.catalog.items[target.item].equipment : undefined;
  if (!bag || !target || !equipment || h.menuBusy) return undefined;
  h.cancelDrag();
  h.bagPage?.cancel();
  h.itemNotice = undefined;
  h.notice = '';
  h.bagPage?.prepareChild(targetId);
  const sockets = target.numbers?.sockets ?? equipment.socketCapacity;
  const tab: ForgeTab = equipment.enchantable ? 'enchant' : sockets > 0 ? 'socket' : target.numbers?.chaos ? 'purify' : 'enchant';
  const member = h.member();
  const preview = (id: string, modifiers: Modifier[]) => member?.previewGemChange(id, modifiers);
  const forge = new ForgePanel(
    bag, h.app.menuPanels, h.app.characterStats, () => h.render(),
    () => h.app.audio?.ui('enchant'), message => h.app.ui.showInstant(message), preview, () => h.updateForgeModal(),
  );
  forge.open(targetId, tab);
  return forge;
}

export function buildSkillBookPanel(h: StoryUiPagesHost, entry: string): SkillBookPanel | undefined {
  const bag = h.session?.bag;
  const instance = bag?.get(entry);
  if (!bag || !instance || h.menuBusy) return undefined;
  h.cancelDrag();
  h.bagPage?.cancel();
  h.itemNotice = undefined;
  h.notice = '';
  const panel = new SkillBookPanel(
    bag, h.session!.skills, h.app.battleCatalog, h.app.menuPanels, entry,
    () => h.render(), () => h.app.audio?.ui('select'), message => h.closeSkillBook(message),
    (view, name, x, y, width, height) => h.scroll(name, x, y, width, height, view),
    () => h.menuText?.refresh(), () => h.menuText?.renderPage('learn'),
    scroll => { for (const [name, value] of h.scrollNames) if (value === scroll) h.scrollNames.delete(name); },
    h.selectedMemberId === 'player' ? undefined : h.session!.party?.get(h.selectedMemberId),
  );
  panel.open();
  return panel;
}
