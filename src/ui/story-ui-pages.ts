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
import { DebugPage } from './debug-page.ts';
import type { UiImage, UiNode, UiPointer } from './dom/node.ts';
import { CraftingPanel } from './panels/crafting-panel.ts';
import { ForgePanel, type ForgeTab } from './panels/forge-panel.ts';
import type { PlaceModal } from './panels/modal-placement.ts';
import { PartyPanel } from './panels/party-panel.ts';
import { QuestPanel } from './panels/quest-panel.ts';
import { ShopPanel } from './panels/shop-panel.ts';
import { SkillBookPanel } from './panels/skill-book-panel.ts';
import { PressureDebugPanel } from './pressure-debug-panel.ts';
import { SavePage } from './save-page.ts';
import { SettingsPage } from './settings-page.ts';
import { ShortcutEditor } from './shortcut-editor.ts';
import { SkillsPage } from './skills-page.ts';
import { StatusPage } from './status-page.ts';
import { CONTENT_ORIGIN, MENU_CHROME } from './menu-layout.ts';
import type { StoryMenuSceneInputHost } from './story-ui-input.ts';
import { MENU_TABS, type StoryUiOverlayController } from './story-ui-overlays.ts';
import type { StoryUiPageRegistry, StoryUiSurfaces } from './story-ui-registry.ts';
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
  sessionSignature: string;
  readonly scene?: StoryMenuSceneInputHost;
  readonly surfaces: StoryUiSurfaces;
  readonly pages: StoryUiPageRegistry;
  readonly overlays: StoryUiOverlayController;
  readonly session?: Session;
  readonly world?: WorldIndex;
  readonly content?: StoryInterface;
  readonly suppressDragClick: boolean;
  readonly placeModal: PlaceModal;
  drops: { object: UiNode | UiImage; entry?: string; slot?: EquipmentSlot; view?: InventoryView; cell?: number; craft?: boolean }[];
  keyboardFocus?: UiNode;
  updatePartyModal(): void;
  updateCraftingModal(): void;
  updateForgeModal(): void;
  completePendingStoryJump(): void;
  requestStoryJump(plan: QuestStartPlan): void;
  drawPartyColumn(v: UiSurface, nodes?: UiNode[]): void;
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
  const { pages, surfaces, overlays } = h;
  pages.savePage = new SavePage({
    app: h.app,
    session: () => h.session,
    world: () => h.world,
    contentAssets: () => h.content?.assets ?? {},
    uiScale: () => surfaces.surface?.root.getWorldTransformMatrix().scaleX ?? 1,
    render: () => h.render(),
    updateSaveRows: specs => {
      overlays.saveTextSpecs = overlays.saveTextSpecs
        .filter(spec => !spec.key.startsWith('save-slot-'))
        .concat(specs.map(spec => overlays.saveBoardText(spec)));
      surfaces.menuText?.renderPage(h.page);
    },
    updateSaveTitle: (key, title) => {
      const spec = overlays.saveTextSpecs.find(value => value.key === key);
      if (spec) spec.text = title;
      surfaces.menuText?.renderPage(h.page);
    },
    updateConfirmation: () => {
      overlays.clearModalScrolls();
      overlays.renderSaveConfirmations();
      if (!pages.savePage?.modalOpen) surfaces.menuText?.renderPage(h.page);
      h.sync();
    },
    sync: () => h.sync(),
    busy: () => h.busy,
    setItemNotice: message => { overlays.itemNotice = message; },
    updateNotice: () => overlays.updateItemNotice(),
    showInstant: message => h.app.ui.showInstant(message),
    afterManualSave: () => {
      h.app.checkpointAfterManualSave?.();
      h.completePendingStoryJump();
    },
    modal: () => surfaces.modal!,
    modalWriter: () => overlays.saveModalWriter(),
    beginModal: (width, height) => overlays.beginModal(width, height),
    scroll: (name, x, y, width, height, surface) => overlays.scroll(name, x, y, width, height, surface),
    finishScroll: (name, scroll, height) => overlays.finishScroll(name, scroll, height),
  });

  pages.debugPage = new DebugPage({
    app: h.app,
    get open() { return h.open; },
    get page() { return h.page; },
    get body() { return surfaces.body; },
    get description() { return surfaces.description; },
    get menuText() { return surfaces.menuText; },
    scrollOffsets: overlays.scrollOffsets,
    session: () => h.session,
    member: () => h.member(),
    classNames: () => h.classNames(),
    scroll: (name, x, y, width, height, surface) => overlays.scroll(name, x, y, width, height, surface),
    finishScroll: (name, scroll, height) => overlays.finishScroll(name, scroll, height),
    registerScroll: (name, scroll) => { overlays.scrollNames.set(name, scroll); },
    removeScroll: scroll => overlays.removeScroll(scroll),
    removeDescriptionScrolls: () => overlays.removeDescriptionScrolls(),
    close: () => h.close(),
    requestStoryJump: plan => h.requestStoryJump(plan),
    runAction: action => h.runBusyAction(action),
    commitSession: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
    sync: () => h.sync(),
  });

  pages.settingsPage?.destroy();
  pages.settingsPage = new SettingsPage(h.app, {
    get body() { return surfaces.body; },
    get menuText() { return surfaces.menuText; },
    scroll: (...args) => overlays.scroll(...args),
    finishScroll: (...args) => overlays.finishScroll(...args),
    openKeyBindingEditor: () => h.openKeyBindingEditor(),
    openControlEditor: () => h.openControlEditor(),
  });

  pages.systemPage = new SystemPage(h.app, {
    get body() { return surfaces.body!; },
    navigate: page => h.show(page),
    close: () => h.close(),
    scroll: (...args) => overlays.scroll(...args),
    finishScroll: (...args) => overlays.finishScroll(...args),
    refresh: () => surfaces.menuText?.renderPage('system'),
  });
}

export function bindSessionPages(h: StoryUiPagesHost, session: Session, world: WorldIndex, content: StoryInterface): void {
  const { pages, surfaces, overlays } = h;
  pages.bagPage = new BagPage(session, world, h.app, {
    get selectedMemberId() { return h.selectedMemberId; },
    get page() { return h.page; },
    get suppressClick() { return h.suppressDragClick; },
    get notice() { return overlays.notice; },
    set notice(value) { overlays.notice = value; },
    get itemNotice() { return overlays.itemNotice; },
    set itemNotice(value) { overlays.itemNotice = value; },
    active: () => h.session === session && h.open && h.page === 'bag' && !pages.shortcutEditor?.active,
    render: rebuild => {
      if (rebuild) {
        h.renderNow();
        const signature = h.sessionDataSignature();
        if (signature !== undefined) pages.bagPage?.rememberSignature(signature);
      } else h.render();
    },
    sync: () => h.sync(),
    cancelDrag: () => h.cancelDrag(),
    startDrag: (pointer, entry, scroll) => h.startDrag(pointer, entry, scroll!),
    view: {
      get body() { return surfaces.body; },
      get description() { return surfaces.description; },
      get modal() { return surfaces.modal; },
      get menuText() { return surfaces.menuText; },
      get scene() { return h.scene; },
      get bagPortrait() { return surfaces.bagPortrait; },
      get drops() { return h.drops; },
      set drops(value) { h.drops = value; },
      scroll: (name, x, y, w, hgt, surface, bleed, bar) => overlays.scroll(name, x, y, w, hgt, surface, bleed, bar),
      finishScroll: (name, scroll, height) => overlays.finishScroll(name, scroll, height),
      deleteScroll: name => overlays.scrollOffsets.delete('bag:' + name),
      removeScroll: name => overlays.scrollNames.delete(name),
      removeDescriptionScrolls: () => overlays.removeDescriptionScrolls(),
      drawPartyColumn: (v, nodes) => h.drawPartyColumn(v, nodes),
      beginModal: (w, hgt) => overlays.beginModal(w, hgt),
      renderTabsText: writer => overlays.renderTabsText(writer),
      renderNoticeText: writer => overlays.renderNoticeText(writer),
    },
    navigation: {
      openForge: entry => h.openForge(entry),
      openSkillBook: entry => h.openSkillBook(entry),
      openShortcutScreen: (kind, id) => h.openShortcutScreen(kind, id),
      clearShortcut: (kind, id) => h.clearShortcut(kind, id),
      shortcutBar: () => h.shortcutBar(),
      recruited: member => { h.page = 'party'; pages.partyPanel!.select(member); },
      closeMenu: () => h.close(),
    },
  }, content);

  pages.statusPage?.destroy();
  pages.statusPage = new StatusPage({
    app: h.app,
    session,
    world,
    get selectedMemberId() { return h.selectedMemberId; },
    get page() { return h.page; },
    get body() { return surfaces.body; },
    get modal() { return surfaces.modal; },
    get surface() { return surfaces.surface; },
    get menuText() { return surfaces.menuText; },
    get notice() { return overlays.notice; },
    set notice(value) { overlays.notice = value; },
    get keyboardFocus() { return h.keyboardFocus; },
    set keyboardFocus(value) { h.keyboardFocus = value; },
    drawPartyColumn: view => h.drawPartyColumn(view),
    modalTextSpec: spec => overlays.modalTextSpec(spec),
    beginModal: (w, hgt) => overlays.beginModal(w, hgt),
    sync: () => h.sync(),
    render: () => h.render(),
    isBusy: () => h.busy || !!pages.bagPage?.isBusy,
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
  });

  pages.skillsPage?.destroy();
  pages.skillsPage = new SkillsPage(h.app, session, world, {
    get selectedMemberId() { return h.selectedMemberId; },
    get active() { return h.session === session && h.open && h.page === 'skills'; },
    get body() { return surfaces.body; },
    get modal() { return surfaces.modal; },
    get menuText() { return surfaces.menuText; },
    get scrollNames() { return overlays.scrollNames; },
    get scrollOffsets() { return overlays.scrollOffsets; },
    get notice() { return overlays.notice; },
    set notice(value) { overlays.notice = value; },
    isBusy: () => h.busy || !!pages.bagPage?.isBusy || !!pages.statusPage?.isBusy,
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
    clearKeyboardFocus: () => { h.keyboardFocus = undefined; },
    drawPartyColumn: view => h.drawPartyColumn(view),
    scroll: (...args) => overlays.scroll(...args),
    finishScroll: (...args) => overlays.finishScroll(...args),
    beginModal: (...args) => overlays.beginModal(...args),
    sync: () => h.sync(),
    openShortcut: (kind, id) => h.openShortcutScreen(kind, id),
    clearShortcut: (kind, id) => h.clearShortcut(kind, id),
  });

  pages.shortcutEditor?.close();
  pages.shortcutEditor = new ShortcutEditor(h.app, session, {
    get selectedMemberId() { return h.selectedMemberId; },
    get screen() { return surfaces.shortcutScreen; },
    get prompt() { return surfaces.shortcutPrompt; },
    acknowledge: () => { h.sessionSignature = h.sessionDataSignature() ?? h.sessionSignature; },
  });

  pages.questPanel = new QuestPanel(
    session, world, h.app.menuPanels, () => h.render(),
    (view, name, x, y, width, height) => overlays.scroll(name, x, y, width, height, view),
    () => surfaces.menuText?.refresh(), () => surfaces.menuText?.renderPage('quests'),
  );

  pages.partyPanel?.close();
  pages.partyPanel?.destroyPreview();
  pages.partyPanel = new PartyPanel(
    session, world, h.app, () => h.render(), (id, page) => h.selectMember(id, page),
    (view, name, x, y, width, height) => overlays.scroll(name, x, y, width, height, view),
    () => surfaces.menuText?.refresh(), surfaces.bagPortrait, () => surfaces.menuText?.renderPage('party'),
    scroll => {
      overlays.removeScroll(scroll);
      scroll.destroy();
      const index = surfaces.body!.scrolls.indexOf(scroll);
      if (index >= 0) surfaces.body!.scrolls.splice(index, 1);
    },
    () => h.updatePartyModal(),
    action => h.runBusyAction(action),
  );
}

export function renderMenuNow(h: StoryUiPagesHost, overlays: StoryUiOverlayController): void {
  const { pages, surfaces } = h;
  if ((!h.open && !h.prewarming) || !surfaces.surface || !surfaces.body || !h.session) return;
  pages.bagPage?.resetView();
  pages.captureAllScrolls();
  overlays.saveScrollOffsets(h.page);
  overlays.scrollNames.clear();
  surfaces.surface.clear(surfaces.body.root);
  surfaces.bagPortrait?.detach();
  pages.partyPanel?.detachPreview();
  surfaces.body.clear();
  surfaces.description?.clear();
  surfaces.modal!.clear();
  h.drops = [];
  h.keyboardFocus = undefined;
  if (!h.member()) { pages.statusPage?.discardAllocation(); h.selectedMemberId = 'player'; }
  const v = surfaces.surface;
  surfaces.body.root.setPosition(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
  if (h.app.ui.controlLayoutEditing) { surfaces.surface.clearStatic(); surfaces.body.clearStatic(); h.sync(); return; }
  if (pages.shortcutEditor?.active) { surfaces.surface.clearStatic(); surfaces.body.clearStatic(); pages.shortcutEditor?.render(); h.renderBackButton(); h.sync(); return; }
  if (!['bag', 'shop', 'crafting', 'forge', 'learn'].includes(h.page)) surfaces.body.clearStatic();
  const commonTabs = !['shop', 'crafting', 'forge', 'learn', 'save', 'load'].includes(h.page);
  const chromeKey = commonTabs ? 'chrome:tabs' : `chrome:${h.page}${h.page === 'crafting' ? `:${pages.craftingActor}` : ''}`;
  v.staticLayer(chromeKey, () => {
    if (commonTabs) {
      MENU_TABS.forEach(([page, label], index) => {
        const button = v.button(
          '',
          MENU_CHROME.tabStartX + index * MENU_CHROME.tabStrideX,
          MENU_CHROME.tabY,
          MENU_CHROME.tabWidth,
          MENU_CHROME.tabHeight,
          () => h.show(page),
          { bare: true, parent: v.staticRoot },
        ).setData('label', label).setData('menuTab', page);
        v.image(
          h.content!.assets[`tab-${page}`],
          MENU_CHROME.tabIconOffsetX,
          0,
          MENU_CHROME.tabIconSize,
          MENU_CHROME.tabIconSize,
          button,
        );
      });
    }
    v.button(
      '',
      MENU_CHROME.close.x,
      MENU_CHROME.close.y,
      MENU_CHROME.close.size,
      MENU_CHROME.close.size,
      () => h.page === 'forge' ? h.closeForge() : h.page === 'learn' ? h.closeSkillBook() : h.close(),
      {
        image: h.content!.assets.close,
        pressed: h.content!.assets['close-pressed'],
        parent: v.staticRoot,
      },
    ).setData('label', h.page === 'forge' ? '关闭强化' : h.page === 'learn' ? '关闭技能书' : '关闭菜单');
  });
  if (commonTabs) {
    for (const button of v.staticRoot.list) {
      const page = button.getData('menuTab') as StoryMenuPage | undefined;
      if (page) button.setAlpha(h.page === page || (['settings', 'debug'] as StoryMenuPage[]).includes(h.page) && page === 'system' ? 1 : .65);
    }
  }
  renderActiveMenuPage(h);
  if (pages.bagPage?.operationOpen) pages.bagPage?.renderOperation();
  if (pages.statusPage?.confirming) pages.statusPage?.renderAllocationConfirmation();
  if (pages.skillsPage?.confirming) pages.skillsPage?.renderSkillResetConfirmation();
  overlays.noticeBand = undefined;
  if (overlays.itemNotice) overlays.drawItemNotice();
  if (h.page === 'save' || h.page === 'load') overlays.renderSaveConfirmations();
  else pages.savePage?.renderConfirmations();
  if (pages.bagPage?.operationOpen) surfaces.menuText?.renderPage('operation-notice');
  else if (overlays.itemNotice) surfaces.menuText?.renderPage('native-notice');
  else if (h.page === 'bag' || h.page === 'status' || h.page === 'party' || h.page === 'quests'
    || h.page === 'skills' || h.page === 'learn' || h.page === 'shop'
    || h.page === 'crafting' || h.page === 'forge' || h.page === 'debug') {
    surfaces.menuText?.renderPage(h.page);
  }
  if (h.page === 'bag') pages.bagPage?.markCached();
  h.sync();
}

export function renderActiveMenuPage(h: StoryUiPagesHost): void {
  const { pages, surfaces, overlays } = h;
  const textScroll = (name: string, x: number, y: number, width: number, height: number, surface?: UiSurface) =>
    overlays.scroll(name, x, y, width, height, surface ?? surfaces.body!);
  const refreshText = () => surfaces.menuText?.refresh();
  const runCommit = (action: () => void) => h.runBusyAction(action);
  if (h.page === 'bag') pages.bagPage?.renderBag();
  if (h.page === 'status') pages.statusPage?.renderStatus();
  if (h.page === 'skills') pages.skillsPage?.renderSkills();
  if (h.page === 'party') pages.partyPanel?.render(surfaces.body!, surfaces.modal!, h.placeModal);
  if (h.page === 'quests') pages.questPanel?.render(surfaces.body!);
  if (h.page === 'shop') {
    pages.shopPanel?.render(surfaces.body!, surfaces.modal!, h.placeModal, surfaces.description!, {
      scroll: textScroll,
      refresh: refreshText,
      setText: (key, text) => surfaces.menuText?.setText('shop', key, text),
      updatePage: () => surfaces.menuText?.renderPage('shop'),
      runTrade: runCommit,
      updateDescription: draw => { surfaces.description?.clear(); overlays.removeDescriptionScrolls(); draw(); surfaces.menuText?.renderPage('shop'); },
      updateModal: draw => { overlays.clearModalScrolls(); draw(); surfaces.menuText?.renderPage('shop'); h.sync(); },
    });
  }
  if (h.page === 'crafting' && pages.craftingPanel) {
    pages.craftingPanel.render(surfaces.body!, surfaces.modal!, h.placeModal, (pointer, entry, scroll) => h.startDrag(pointer, entry, scroll), {
      scroll: textScroll,
      refresh: refreshText,
      updatePage: () => surfaces.menuText?.renderPage('crafting'),
      runCommit,
      removeScroll: scroll => overlays.removeScroll(scroll),
    });
    h.drops = pages.craftingPanel.drops;
  }
  if (h.page === 'forge' && pages.forge) {
    pages.forge.render(surfaces.body!, surfaces.modal!, h.placeModal, {
      scroll: textScroll, refresh: refreshText, updatePage: () => surfaces.menuText?.renderPage('forge'),
    });
  }
  if (h.page === 'learn' && pages.skillBook) pages.skillBook.render(surfaces.body!);
  if (h.page === 'system') pages.systemPage?.render();
  if (h.page === 'debug') pages.debugPage?.render(surfaces.body!);
  if (h.page === 'save' || h.page === 'load') overlays.renderSavePage();
  if (h.page === 'settings') pages.settingsPage?.render();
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
    learn: () => h.pages.skillBook?.viewModel ?? { entryId: '', message: '' },
    forge: () => h.pages.forge?.viewModel ?? { tab: 'enchant', confirming: false },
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
  const { pages, overlays } = h;
  const bag = h.session?.bag;
  const target = bag?.get(targetId);
  const equipment = target && bag ? bag.catalog.items[target.item].equipment : undefined;
  if (!bag || !target || !equipment || h.menuBusy) return undefined;
  h.cancelDrag();
  pages.bagPage?.cancel();
  overlays.itemNotice = undefined;
  overlays.notice = '';
  pages.bagPage?.prepareChild(targetId);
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
  const { pages, surfaces, overlays } = h;
  const bag = h.session?.bag;
  const instance = bag?.get(entry);
  if (!bag || !instance || h.menuBusy) return undefined;
  h.cancelDrag();
  pages.bagPage?.cancel();
  overlays.itemNotice = undefined;
  overlays.notice = '';
  const panel = new SkillBookPanel(
    bag, h.session!.skills, h.app.battleCatalog, h.app.menuPanels, entry,
    () => h.render(), () => h.app.audio?.ui('select'), message => h.closeSkillBook(message),
    (view, name, x, y, width, height) => overlays.scroll(name, x, y, width, height, view),
    () => surfaces.menuText?.refresh(), () => surfaces.menuText?.renderPage('learn'),
    scroll => overlays.removeScroll(scroll),
    h.selectedMemberId === 'player' ? undefined : h.session!.party?.get(h.selectedMemberId),
  );
  panel.open();
  return panel;
}
