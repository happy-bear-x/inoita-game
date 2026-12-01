import { onFullscreenChange } from '../application/fullscreen.ts';
import { UI_EVENTS } from '../application/ui-events.ts';
import type { StoryUIContext } from '../application/ports.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { Session } from '../domain/session.ts';
import type { BagPage } from './bag-page.ts';
import type { CharacterPreviewPort } from './character-preview-port.ts';
import { HUD_SIDE_BUTTON_SIZE } from './control-layout.ts';
import type { DebugPage } from './debug-page.ts';
import type { DomLabel } from './dom/dom-ui.ts';
import type { MenuTextLayer } from './dom/menu-text.ts';
import { uiPointer, type UiImage, type UiNode, type UiPointer, type UiSceneHost } from './dom/node.ts';
import { controlPlacement } from './hud/action-controls.ts';
import type { ControlLayoutEditor } from './panels/control-layout-editor.ts';
import type { CraftingPanel } from './panels/crafting-panel.ts';
import type { ForgePanel } from './panels/forge-panel.ts';
import type { KeyBindingEditor } from './panels/key-binding-editor.ts';
import { CONTENT_ORIGIN, placeModalSurface } from './story-ui-overlays.ts';
import type { PartyPanel } from './panels/party-panel.ts';
import type { ShopPanel } from './panels/shop-panel.ts';
import type { SkillBookPanel } from './panels/skill-book-panel.ts';
import type { PressureDebugPanel } from './pressure-debug-panel.ts';
import type { SavePage } from './save-page.ts';
import type { SettingsPage } from './settings-page.ts';
import type { ShortcutEditor } from './shortcut-editor.ts';
import type { SkillsPage } from './skills-page.ts';
import type { StatusPage } from './status-page.ts';
import type { StoryMenuPage } from './story-ui-signature.ts';
import { controlViewport, frameRect, readSafeArea, uiUnitScale } from './viewport.ts';
import type { UiSurface } from './widgets.ts';

export interface StoryMenuSceneInputHost extends UiSceneHost {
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

export interface StoryUiInputHost {
  readonly app: StoryUIContext;
  readonly open: boolean;
  readonly menuBusy: boolean;
  readonly busy: boolean;
  readonly page: StoryMenuPage;
  readonly minimapHeight: number;
  readonly loadPending?: boolean;
  itemNotice?: string;
  keyboardFocus?: UiNode;
  readonly modalBox: { width: number; height: number };
  modalActive: boolean;
  readonly scene?: StoryMenuSceneInputHost;
  readonly session?: Session;
  readonly content?: StoryInterface;
  readonly surface?: UiSurface;
  readonly body?: UiSurface;
  readonly description?: UiSurface;
  readonly modal?: UiSurface;
  readonly shortcutScreen?: UiSurface;
  shortcutPrompt?: DomLabel;
  readonly backTab?: UiSurface;
  readonly hudButtons?: UiSurface;
  readonly backdrop?: UiNode;
  popupMask?: UiNode;
  readonly bagPortrait?: CharacterPreviewPort;
  menuText?: MenuTextLayer;
  readonly pressureDebug?: PressureDebugPanel;
  keyBindingEditor?: KeyBindingEditor;
  controlEditor?: ControlLayoutEditor;
  readonly shortcutEditor?: ShortcutEditor;
  readonly bagPage?: BagPage;
  readonly statusPage?: StatusPage;
  readonly skillsPage?: SkillsPage;
  readonly savePage: SavePage;
  readonly settingsPage?: SettingsPage;
  readonly craftingPanel?: CraftingPanel;
  readonly shopPanel?: ShopPanel;
  readonly partyPanel?: PartyPanel;
  readonly forge?: ForgePanel;
  debugPage?: DebugPage;
  unsubscribe?: () => void;
  unsubscribeFullscreen?: () => void;
  unregisterKeyboard?: () => void;
  show(page: StoryMenuPage): void;
  close(): void;
  render(): void;
  layout(): void;
  cancelDrag(): void;
  moveDrag(pointer: UiPointer): void;
  endDrag(pointer: UiPointer): void;
  cancelOperation(): void;
  onMinimap(height: number): void;
  resize(): void;
  openPressureDebug(): void;
  closePressureDebug(resume?: boolean): void;
  closeControlEditor(): void;
  updateItemNotice(): void;
  closeForge(): void;
  closeSkillBook(message?: string): void;
  closeShortcutScreen(): void;
}

export function isMenuModalVisibleState(h: StoryUiInputHost): boolean {
  return !!h.bagPage?.operationOpen || !!h.itemNotice || !!h.statusPage?.confirming
    || !!h.skillsPage?.confirming || h.savePage?.modalOpen || !!h.craftingPanel?.modalOpen
    || !!h.shopPanel?.modalOpen || !!h.partyPanel?.modalOpen || !!h.forge?.confirming;
}

export function isMenuModalTextState(h: StoryUiInputHost): boolean {
  return h.savePage?.modalOpen || (h.page === 'status' && !!h.statusPage?.confirming)
    || (h.page === 'party' && !!h.partyPanel?.modalOpen) || (h.page === 'shop' && !!h.shopPanel?.modalOpen)
    || (h.page === 'crafting' && !!h.craftingPanel?.modalOpen) || (h.page === 'forge' && !!h.forge?.confirming)
    || !!h.skillsPage?.confirming || !!h.itemNotice || !!h.bagPage?.operationOpen;
}

export function bindMenuSurfaceGuards(h: StoryUiInputHost): void {
  h.shortcutScreen!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy && !!h.shortcutEditor?.active;
  h.backTab!.enabled = () => h.shortcutScreen!.enabled();
  h.surface!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy
    && !h.app.ui.controlLayoutEditing && !h.app.ui.keyBindingEditing && !h.shortcutEditor?.active
    && !isMenuModalVisibleState(h) && !h.savePage.blocksPage;
  h.body!.enabled = () => h.surface!.enabled();
  h.description!.enabled = () => h.body!.enabled();
  h.modal!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy && isMenuModalVisibleState(h);
  h.hudButtons!.enabled = () =>
    h.app.ui.mode === 'game' && h.app.ui.ready && !h.app.ui.locked && !h.app.ui.suspended;
}

export function syncMenuVisibility(h: StoryUiInputHost): void {
  if (h.app.ui.suspended) {
    h.cancelDrag();
    h.savePage?.closeInput();
  }
  const active = h.app.ui.mode === 'game' && h.app.ui.ready && !!h.session;
  if (!active && h.pressureDebug) h.closePressureDebug(false);
  h.pressureDebug?.setVisible(!h.app.ui.suspended);
  if (!active && h.open && !((h.busy || h.savePage?.isLoading) && h.app.ui.mode === 'game' && h.session)) {
    h.statusPage?.discardAllocation();
    h.close();
  }
  if (h.app.ui.mode !== 'game') h.hudButtons?.clear();
  h.hudButtons?.visible(active && (!h.app.ui.locked || h.app.ui.controlLayoutEditing) && !h.app.ui.suspended);
  if (active && h.hudButtons && h.hudButtons.root.list.every(child => child === h.hudButtons!.staticRoot)) {
    const v = h.hudButtons;
    v.button('', 0, 0, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.show('save'), { image: h.content!.assets.save }).setData('label', '存档');
    v.button('', 0, HUD_SIDE_BUTTON_SIZE + 8, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.show('bag'), { image: h.content!.assets.menu }).setData('label', '菜单');
    if (h.app.pressureMode) {
      v.button('调试', 0, 0, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.openPressureDebug(), { fontSize: 18 }).setData('label', '调试');
    }
  }
  const menu = h.open && h.app.ui.ready && !h.app.ui.suspended
    && !h.shortcutEditor?.active && !h.app.ui.controlLayoutEditing && !h.app.ui.keyBindingEditing;
  h.surface?.visible(menu);
  h.body?.visible(menu);
  h.description?.visible(menu && !h.forge);
  const modal = menu && isMenuModalVisibleState(h);
  if (modal && !h.modalActive) h.app.ui.resetInput();
  h.modalActive = modal;
  h.modal?.visible(modal);
  const textModal = isMenuModalTextState(h);
  h.menuText?.setVisible(menu && (!modal || !!textModal));
  const shortcutActive = h.open && !h.app.ui.suspended && !!h.shortcutEditor?.active;
  h.shortcutScreen?.visible(shortcutActive);
  h.backTab?.visible(shortcutActive);
  h.shortcutPrompt?.setVisible(shortcutActive);
  h.backdrop?.setVisible(h.open && !h.app.ui.suspended);
  h.popupMask?.setVisible(menu && modal);
  h.bagPortrait?.visible(menu);
  h.controlEditor?.visible(h.open && h.app.ui.controlLayoutEditing && !h.app.ui.suspended);
  h.keyBindingEditor?.visible(h.open && h.app.ui.keyBindingEditing && !h.app.ui.suspended);
  h.layout();
}

export function bindMenuAttachListeners(
  h: StoryUiInputHost,
  scene: StoryMenuSceneInputHost,
  menuKey: (event: KeyboardEvent) => boolean,
): void {
  const onResize = () => h.resize();
  const onMinimap = (height: number) => h.onMinimap(height);
  const onCancelInput = () => h.cancelDrag();
  scene.scale.on('resize', onResize);
  h.unregisterKeyboard?.();
  h.unregisterKeyboard = h.app.inputRouter.register('menu', menuKey, {
    exclusive: () => !!h.pressureDebug || h.open || h.app.ui.keyBindingEditing || h.app.ui.controlLayoutEditing,
  });
  h.unsubscribeFullscreen?.();
  h.unsubscribeFullscreen = onFullscreenChange(() => {
    if (!h.open || h.page !== 'settings') return;
    h.settingsPage?.syncFullscreen();
  });
  const nativeInput = new AbortController();
  window.addEventListener('pointermove', event => h.moveDrag(uiPointer(scene, event)), { signal: nativeInput.signal, capture: true });
  window.addEventListener('pointerup', event => { h.endDrag(uiPointer(scene, event)); }, { signal: nativeInput.signal, capture: true });
  window.addEventListener('pointercancel', event => { uiPointer(scene, event); h.statusPage?.cancelPress(); h.cancelDrag(); }, { signal: nativeInput.signal, capture: true });
  window.addEventListener('blur', () => { h.statusPage?.cancelPress(); h.cancelDrag(); }, { signal: nativeInput.signal });
  scene.events.once('shutdown', () => nativeInput.abort());
  scene.game.events.on(UI_EVENTS.minimapLayout, onMinimap);
  scene.game.events.on(UI_EVENTS.cancelInput, onCancelInput);
  scene.events.once('shutdown', () => {
    disposeAttachedMenuViews(h);
    h.debugPage = undefined;
    h.unregisterKeyboard = undefined;
    h.menuText = undefined;
    h.shortcutPrompt = undefined;
    scene.scale.off('resize', onResize);
    scene.game.events.off(UI_EVENTS.minimapLayout, onMinimap);
    scene.game.events.off(UI_EVENTS.cancelInput, onCancelInput);
    h.popupMask = undefined;
    h.controlEditor = undefined;
    h.keyBindingEditor = undefined;
  });
}

export function handleStoryMenuKey(h: StoryUiInputHost, event: KeyboardEvent): boolean {
  if (h.app.ui.suspended) return false;
  if (h.pressureDebug) {
    if (h.pressureDebug.prompting) return true;
    if (event.key === 'Escape') { event.preventDefault(); h.closePressureDebug(); return true; }
    h.pressureDebug.key(event);
    return true;
  }
  if (h.app.ui.keyBindingEditing) { h.keyBindingEditor?.key(event); return true; }
  if (!h.open) {
    if (!event.repeat && h.session && h.app.ui.mode === 'game' && h.app.ui.ready
      && !h.app.ui.locked && h.app.keyBindings.matches('menu', event)) {
      event.preventDefault();
      h.show('bag');
      return true;
    }
    return false;
  }
  if (h.savePage.renaming || h.shopPanel?.prompting || h.statusPage?.prompting
    || (h.page === 'debug' && !!h.debugPage?.searchFocused)) {
    return true;
  }
  if (h.app.ui.controlLayoutEditing) {
    if (event.key === 'Escape') { event.preventDefault(); h.closeControlEditor(); }
    else h.controlEditor?.key(event);
    return true;
  }
  if (event.key === 'Escape' && h.itemNotice) {
    event.preventDefault();
    h.itemNotice = undefined;
    h.updateItemNotice();
    return true;
  }
  if (h.savePage.handleEscape(event)) return true;
  if (event.key === 'Escape' && h.statusPage?.confirming) {
    event.preventDefault();
    h.statusPage?.finishAllocation(false);
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    handleStoryMenuEscape(h);
    return true;
  }
  const surfaces = isMenuModalVisibleState(h)
    ? [h.modal!]
    : h.shortcutEditor?.active ? [h.shortcutScreen!, h.backTab!] : [h.surface!, h.body!, h.description!];
  const buttons = surfaces.flatMap(surface => surface.focusables());
  if (h.keyboardFocus && !buttons.includes(h.keyboardFocus)) h.keyboardFocus = undefined;
  if (event.key === 'Tab' && buttons.length) {
    event.preventDefault();
    const current = h.keyboardFocus ? buttons.indexOf(h.keyboardFocus) : -1;
    const index = current < 0 ? (event.shiftKey ? buttons.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
    h.keyboardFocus = buttons[index];
    surfaces.forEach(surface => surface.focus(h.keyboardFocus!));
    h.menuText?.refresh();
    return true;
  }
  if ((event.key === 'Enter' || event.key === ' ') && h.keyboardFocus && buttons.includes(h.keyboardFocus)) {
    event.preventDefault();
    h.scene!.game.events.emit(UI_EVENTS.select);
    h.keyboardFocus.getData('action')?.();
    return true;
  }
  return false;
}

function handleStoryMenuEscape(h: StoryUiInputHost): void {
  if (h.menuBusy) { h.close(); return; }
  if (h.page === 'forge') {
    if (h.forge?.confirming) h.forge.cancelConfirmation(); else h.closeForge();
    return;
  }
  if (h.page === 'learn') { h.closeSkillBook(); return; }
  if (h.shortcutEditor?.active) { h.closeShortcutScreen(); return; }
  if (h.skillsPage?.confirming) h.skillsPage?.closeConfirmation();
  else if (h.craftingPanel?.modalOpen) h.craftingPanel.cancel();
  else if (h.shopPanel?.active) h.shopPanel.cancel();
  else if (h.partyPanel?.modalOpen) h.partyPanel.cancel();
  else if (h.bagPage?.operationOpen) h.bagPage?.closeOperation();
  else if (h.page === 'bag' && h.bagPage?.hasSelection) { h.bagPage?.clearSelection(); h.render(); }
  else h.close();
}

export function layoutStoryMenu(h: StoryUiInputHost): void {
  const frame = frameRect();
  h.controlEditor?.layout();
  h.keyBindingEditor?.layout();
  h.pressureDebug?.layout();
  h.surface?.layout(12);
  placeModalSurface(h.surface, h.modal, h.modalBox.width, h.modalBox.height);
  h.modal?.relayoutOverlay();
  if (h.open && h.page === 'debug' && h.body) h.debugPage?.layout(h.body);
  if (h.surface && h.description) {
    const matrix = h.surface.root.getWorldTransformMatrix();
    const position = matrix.transformPoint(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
    h.description.root.setPosition(position.x, position.y).setScale(matrix.scaleX, matrix.scaleY);
  }
  if (h.scene && h.shortcutScreen && h.backTab) {
    const { scale } = controlPlacement();
    const safe = readSafeArea();
    h.shortcutScreen.root.setPosition(0, 0).setScale(scale).setSize(frame.width / scale, frame.height / scale);
    h.backTab.root.setPosition(safe.left, safe.top).setScale(scale);
  }
  h.body?.scrolls.forEach(scroll => scroll.layout());
  h.description?.scrolls.forEach(scroll => scroll.layout());
  h.modal?.scrolls.forEach(scroll => scroll.layout());
  if (h.hudButtons && h.scene) {
    const v = h.hudButtons;
    const viewport = controlViewport();
    const scale = uiUnitScale(viewport.width, viewport.height);
    v.root.setScale(scale).setPosition(viewport.insets.left + 12, viewport.insets.top);
    let index = 0;
    for (const button of v.root.list) {
      if (button === v.staticRoot) continue;
      button.setPosition(0, h.minimapHeight + 12 + index++ * (HUD_SIDE_BUTTON_SIZE + 8));
    }
  }
  h.backdrop?.setSize(frame.width, frame.height);
  h.bagPortrait?.layout();
  h.popupMask?.setSize(frame.width, frame.height);
  h.menuText?.refresh();
  if (h.shortcutEditor?.active) h.shortcutEditor?.placePrompt();
}

function disposeAttachedMenuViews(h: StoryUiInputHost): void {
  h.closePressureDebug();
  h.debugPage?.release();
  h.partyPanel?.close();
  h.partyPanel?.destroyPreview();
  h.unregisterKeyboard?.();
  h.unsubscribe?.();
  h.unsubscribeFullscreen?.();
  h.statusPage?.destroy();
  h.skillsPage?.destroy();
  h.settingsPage?.destroy();
  h.menuText?.destroy();
  h.shortcutPrompt?.remove();
  h.cancelOperation();
  h.bagPage?.destroy();
  h.savePage.destroy();
  if (h.surface && h.body) h.surface.root.remove(h.body.root);
  h.surface?.destroy();
  h.body?.destroy();
  h.modal?.destroy();
  h.hudButtons?.destroy();
  h.description?.destroy();
  h.shortcutScreen?.destroy();
  h.backTab?.destroy();
  h.bagPortrait?.destroy();
  h.backdrop?.destroy();
  h.popupMask?.destroy();
  h.controlEditor?.destroy();
  h.keyBindingEditor?.destroy();
}

export type { UiImage, SkillBookPanel };
