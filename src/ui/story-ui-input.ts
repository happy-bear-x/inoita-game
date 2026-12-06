import { onFullscreenChange } from '../application/fullscreen.ts';
import { UI_EVENTS } from '../application/ui-events.ts';
import type { StoryUIContext } from '../application/ports.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { Session } from '../domain/session.ts';
import { HUD_SIDE_BUTTON_SIZE } from './control-layout.ts';
import { uiPointer, type UiImage, type UiNode, type UiPointer, type UiSceneHost } from './dom/node.ts';
import { controlPlacement } from './hud/action-controls.ts';
import { CONTENT_ORIGIN, MENU_VIEWPORT_PADDING } from './menu-layout.ts';
import type { SkillBookPanel } from './panels/skill-book-panel.ts';
import { placeModalSurface, type StoryUiOverlayController } from './story-ui-overlays.ts';
import type { StoryUiPageRegistry, StoryUiSurfaces } from './story-ui-registry.ts';
import type { StoryMenuPage } from './story-ui-signature.ts';
import { controlViewport, frameRect, readSafeArea, uiUnitScale } from './viewport.ts';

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
  readonly surfaces: StoryUiSurfaces;
  readonly pages: StoryUiPageRegistry;
  readonly overlays: StoryUiOverlayController;
  keyboardFocus?: UiNode;
  readonly scene?: StoryMenuSceneInputHost;
  readonly session?: Session;
  readonly content?: StoryInterface;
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
  closeForge(): void;
  closeSkillBook(message?: string): void;
  closeShortcutScreen(): void;
}

export function isMenuModalVisibleState(h: StoryUiInputHost): boolean {
  return h.pages.isModalVisible(h.overlays.itemNotice);
}

export function isMenuModalTextState(h: StoryUiInputHost): boolean {
  return h.pages.isModalTextVisible(h.page, h.overlays.itemNotice);
}

export function bindMenuSurfaceGuards(h: StoryUiInputHost): void {
  const { surfaces, pages } = h;
  surfaces.shortcutScreen!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy && !!pages.shortcutEditor?.active;
  surfaces.backTab!.enabled = () => surfaces.shortcutScreen!.enabled();
  surfaces.surface!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy
    && !h.app.ui.controlLayoutEditing && !h.app.ui.keyBindingEditing && !pages.shortcutEditor?.active
    && !isMenuModalVisibleState(h) && !pages.savePage?.blocksPage;
  surfaces.body!.enabled = () => surfaces.surface!.enabled();
  surfaces.description!.enabled = () => surfaces.body!.enabled();
  surfaces.modal!.enabled = () => h.open && !h.app.ui.suspended && !h.menuBusy && isMenuModalVisibleState(h);
  surfaces.hudButtons!.enabled = () =>
    h.app.ui.mode === 'game' && h.app.ui.ready && !h.app.ui.locked && !h.app.ui.suspended;
}

export function syncMenuVisibility(h: StoryUiInputHost): void {
  const { surfaces, pages, overlays } = h;
  if (h.app.ui.suspended) {
    h.cancelDrag();
    pages.savePage?.closeInput();
  }
  const active = h.app.ui.mode === 'game' && h.app.ui.ready && !!h.session;
  if (!active && pages.pressureDebug) h.closePressureDebug(false);
  pages.pressureDebug?.setVisible(!h.app.ui.suspended);
  if (!active && h.open && !((h.busy || pages.savePage?.isBusy) && h.app.ui.mode === 'game' && h.session)) {
    pages.statusPage?.discardAllocation();
    h.close();
  }
  if (h.app.ui.mode !== 'game') surfaces.hudButtons?.clear();
  surfaces.hudButtons?.visible(active && (!h.app.ui.locked || h.app.ui.controlLayoutEditing) && !h.app.ui.suspended);
  if (active && surfaces.hudButtons && surfaces.hudButtons.root.list.every(child => child === surfaces.hudButtons!.staticRoot)) {
    const v = surfaces.hudButtons;
    v.button('', 0, 0, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.show('save'), { image: h.content!.assets.save }).setData('label', '存档');
    v.button('', 0, HUD_SIDE_BUTTON_SIZE + 8, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.show('bag'), { image: h.content!.assets.menu }).setData('label', '菜单');
    if (h.app.pressureMode) {
      v.button('调试', 0, 0, HUD_SIDE_BUTTON_SIZE, HUD_SIDE_BUTTON_SIZE, () => h.openPressureDebug(), { fontSize: 18 }).setData('label', '调试');
    }
  }
  const menu = h.open && h.app.ui.ready && !h.app.ui.suspended
    && !pages.shortcutEditor?.active && !h.app.ui.controlLayoutEditing && !h.app.ui.keyBindingEditing;
  surfaces.surface?.visible(menu);
  surfaces.body?.visible(menu);
  surfaces.description?.visible(menu && !pages.forge);
  const modal = menu && isMenuModalVisibleState(h);
  if (modal && !overlays.modalActive) h.app.ui.resetInput();
  overlays.modalActive = modal;
  surfaces.modal?.visible(modal);
  const textModal = isMenuModalTextState(h);
  surfaces.menuText?.setVisible(menu && (!modal || !!textModal));
  const shortcutActive = h.open && !h.app.ui.suspended && !!pages.shortcutEditor?.active;
  surfaces.shortcutScreen?.visible(shortcutActive);
  surfaces.backTab?.visible(shortcutActive);
  surfaces.shortcutPrompt?.setVisible(shortcutActive);
  surfaces.backdrop?.setVisible(h.open && !h.app.ui.suspended);
  surfaces.popupMask?.setVisible(menu && modal);
  surfaces.bagPortrait?.visible(menu);
  pages.controlEditor?.visible(h.open && h.app.ui.controlLayoutEditing && !h.app.ui.suspended);
  pages.keyBindingEditor?.visible(h.open && h.app.ui.keyBindingEditing && !h.app.ui.suspended);
  h.layout();
}

export function bindMenuAttachListeners(
  h: StoryUiInputHost,
  scene: StoryMenuSceneInputHost,
  menuKey: (event: KeyboardEvent) => boolean,
): void {
  const { pages } = h;
  const onResize = () => h.resize();
  const onMinimap = (height: number) => h.onMinimap(height);
  const onCancelInput = () => h.cancelDrag();
  scene.scale.on('resize', onResize);
  h.unregisterKeyboard?.();
  h.unregisterKeyboard = h.app.inputRouter.register('menu', menuKey, {
    exclusive: () => !!pages.pressureDebug || h.open || h.app.ui.keyBindingEditing || h.app.ui.controlLayoutEditing,
  });
  h.unsubscribeFullscreen?.();
  h.unsubscribeFullscreen = onFullscreenChange(() => {
    if (!h.open || h.page !== 'settings') return;
    pages.settingsPage?.syncFullscreen();
  });
  const nativeInput = new AbortController();
  window.addEventListener('pointermove', event => h.moveDrag(uiPointer(scene, event)), { signal: nativeInput.signal, capture: true });
  window.addEventListener('pointerup', event => { h.endDrag(uiPointer(scene, event)); }, { signal: nativeInput.signal, capture: true });
  window.addEventListener('pointercancel', event => { uiPointer(scene, event); pages.statusPage?.cancelPress(); h.cancelDrag(); }, { signal: nativeInput.signal, capture: true });
  window.addEventListener('blur', () => { pages.statusPage?.cancelPress(); h.cancelDrag(); }, { signal: nativeInput.signal });
  scene.events.once('shutdown', () => nativeInput.abort());
  scene.game.events.on(UI_EVENTS.minimapLayout, onMinimap);
  scene.game.events.on(UI_EVENTS.cancelInput, onCancelInput);
  scene.events.once('shutdown', () => {
    disposeAttachedMenuViews(h);
    pages.debugPage = undefined;
    h.unregisterKeyboard = undefined;
    scene.scale.off('resize', onResize);
    scene.game.events.off(UI_EVENTS.minimapLayout, onMinimap);
    scene.game.events.off(UI_EVENTS.cancelInput, onCancelInput);
  });
}

export function handleStoryMenuKey(h: StoryUiInputHost, event: KeyboardEvent): boolean {
  const { pages, surfaces, overlays } = h;
  if (h.app.ui.suspended) return false;
  if (pages.pressureDebug) {
    if (pages.pressureDebug.prompting) return true;
    if (event.key === 'Escape') { event.preventDefault(); h.closePressureDebug(); return true; }
    pages.pressureDebug.key(event);
    return true;
  }
  if (h.app.ui.keyBindingEditing) { pages.keyBindingEditor?.key(event); return true; }
  if (!h.open) {
    if (!event.repeat && h.session && h.app.ui.mode === 'game' && h.app.ui.ready
      && !h.app.ui.locked && h.app.keyBindings.matches('menu', event)) {
      event.preventDefault();
      h.show('bag');
      return true;
    }
    return false;
  }
  if (pages.isTextInputFocused(h.page)) return true;
  if (h.app.ui.controlLayoutEditing) {
    if (event.key === 'Escape') { event.preventDefault(); h.closeControlEditor(); }
    else pages.controlEditor?.key(event);
    return true;
  }
  if (event.key === 'Escape' && overlays.itemNotice) {
    event.preventDefault();
    overlays.itemNotice = undefined;
    overlays.updateItemNotice();
    return true;
  }
  if (pages.savePage?.handleEscape(event)) return true;
  if (event.key === 'Escape' && pages.statusPage?.confirming) {
    event.preventDefault();
    pages.statusPage?.finishAllocation(false);
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    handleStoryMenuEscape(h);
    return true;
  }
  const focusSurfaces = isMenuModalVisibleState(h)
    ? [surfaces.modal!]
    : pages.shortcutEditor?.active ? [surfaces.shortcutScreen!, surfaces.backTab!] : [surfaces.surface!, surfaces.body!, surfaces.description!];
  const buttons = focusSurfaces.flatMap(surface => surface.focusables());
  if (h.keyboardFocus && !buttons.includes(h.keyboardFocus)) h.keyboardFocus = undefined;
  if (event.key === 'Tab' && buttons.length) {
    event.preventDefault();
    const current = h.keyboardFocus ? buttons.indexOf(h.keyboardFocus) : -1;
    const index = current < 0 ? (event.shiftKey ? buttons.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
    h.keyboardFocus = buttons[index];
    focusSurfaces.forEach(surface => surface.focus(h.keyboardFocus!));
    surfaces.menuText?.refresh();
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
  const { pages } = h;
  if (pages.savePage?.isSaving) return;
  if (h.menuBusy) { h.close(); return; }
  if (h.page === 'forge') {
    if (pages.forge?.confirming) pages.forge.cancelConfirmation(); else h.closeForge();
    return;
  }
  if (h.page === 'learn') { h.closeSkillBook(); return; }
  if (pages.shortcutEditor?.active) { h.closeShortcutScreen(); return; }
  if (pages.skillsPage?.confirming) pages.skillsPage?.closeConfirmation();
  else if (pages.craftingPanel?.modalOpen) pages.craftingPanel.cancel();
  else if (pages.shopPanel?.active) pages.shopPanel.cancel();
  else if (pages.partyPanel?.modalOpen) pages.partyPanel.cancel();
  else if (pages.bagPage?.operationOpen) pages.bagPage?.closeOperation();
  else if (h.page === 'bag' && pages.bagPage?.hasSelection) { pages.bagPage?.clearSelection(); h.render(); }
  else h.close();
}

export function layoutStoryMenu(h: StoryUiInputHost): void {
  const { pages, surfaces, overlays } = h;
  const frame = frameRect();
  pages.controlEditor?.layout();
  pages.keyBindingEditor?.layout();
  pages.pressureDebug?.layout();
  surfaces.surface?.layout(MENU_VIEWPORT_PADDING);
  placeModalSurface(surfaces.surface, surfaces.modal, overlays.modalBox.width, overlays.modalBox.height);
  surfaces.modal?.relayoutOverlay();
  if (h.open && h.page === 'debug' && surfaces.body) pages.debugPage?.layout(surfaces.body);
  if (surfaces.surface && surfaces.description) {
    const matrix = surfaces.surface.root.getWorldTransformMatrix();
    const position = matrix.transformPoint(CONTENT_ORIGIN.x, CONTENT_ORIGIN.y);
    surfaces.description.root.setPosition(position.x, position.y).setScale(matrix.scaleX, matrix.scaleY);
  }
  if (h.scene && surfaces.shortcutScreen && surfaces.backTab) {
    const { scale } = controlPlacement();
    const safe = readSafeArea();
    surfaces.shortcutScreen.root.setPosition(0, 0).setScale(scale).setSize(frame.width / scale, frame.height / scale);
    surfaces.backTab.root.setPosition(safe.left, safe.top).setScale(scale);
  }
  surfaces.body?.scrolls.forEach(scroll => scroll.layout());
  surfaces.description?.scrolls.forEach(scroll => scroll.layout());
  surfaces.modal?.scrolls.forEach(scroll => scroll.layout());
  if (surfaces.hudButtons && h.scene) {
    const v = surfaces.hudButtons;
    const viewport = controlViewport();
    const scale = uiUnitScale(viewport.width, viewport.height);
    v.root.setScale(scale).setPosition(viewport.insets.left + 12, viewport.insets.top);
    let index = 0;
    for (const button of v.root.list) {
      if (button === v.staticRoot) continue;
      // 小地图下方还有地图名标签（15px 字号、1.2 行高），侧边按钮从标签下方开始排。
      button.setPosition(0, h.minimapHeight + 30 + index++ * (HUD_SIDE_BUTTON_SIZE + 8));
    }
  }
  surfaces.backdrop?.setSize(frame.width, frame.height);
  surfaces.bagPortrait?.layout();
  surfaces.popupMask?.setSize(frame.width, frame.height);
  surfaces.menuText?.refresh();
  if (pages.shortcutEditor?.active) pages.shortcutEditor?.placePrompt();
}

function disposeAttachedMenuViews(h: StoryUiInputHost): void {
  const { pages, surfaces } = h;
  h.closePressureDebug();
  pages.debugPage?.release();
  pages.partyPanel?.close();
  pages.partyPanel?.destroyPreview();
  h.unregisterKeyboard?.();
  h.unsubscribe?.();
  h.unsubscribeFullscreen?.();
  pages.statusPage?.destroy();
  pages.skillsPage?.destroy();
  pages.settingsPage?.destroy();
  surfaces.disposeTextLayers();
  h.cancelOperation();
  pages.bagPage?.destroy();
  pages.savePage?.destroy();
  surfaces.disposeSurfaces();
  pages.disposeEditors();
}

export type { UiImage, SkillBookPanel };
