import type { BagPage } from './bag-page.ts';
import type { CharacterPreviewPort } from './character-preview-port.ts';
import type { DebugPage } from './debug-page.ts';
import type { DomLabel } from './dom/dom-ui.ts';
import type { MenuTextLayer } from './dom/menu-text.ts';
import type { UiNode } from './dom/node.ts';
import type { ControlLayoutEditor } from './panels/control-layout-editor.ts';
import type { CraftingPanel } from './panels/crafting-panel.ts';
import type { ForgePanel } from './panels/forge-panel.ts';
import type { KeyBindingEditor } from './panels/key-binding-editor.ts';
import type { PartyPanel } from './panels/party-panel.ts';
import type { QuestPanel } from './panels/quest-panel.ts';
import type { ShopPanel } from './panels/shop-panel.ts';
import type { SkillBookPanel } from './panels/skill-book-panel.ts';
import type { PressureDebugPanel } from './pressure-debug-panel.ts';
import type { SavePage } from './save-page.ts';
import type { SettingsPage } from './settings-page.ts';
import type { ShortcutEditor } from './shortcut-editor.ts';
import type { SkillsPage } from './skills-page.ts';
import type { StatusPage } from './status-page.ts';
import type { StoryMenuPage } from './story-ui-signature.ts';
import type { SystemPage } from './system-page.ts';
import type { UiSurface } from './widgets.ts';

/** 正式菜单挂载在场景上的绘制表面、遮罩与文字层容器。 */
export class StoryUiSurfaces {
  surface?: UiSurface;
  body?: UiSurface;
  hudButtons?: UiSurface;
  modal?: UiSurface;
  description?: UiSurface;
  menuText?: MenuTextLayer;
  popupMask?: UiNode;
  shortcutScreen?: UiSurface;
  shortcutPrompt?: DomLabel;
  backTab?: UiSurface;
  backdrop?: UiNode;
  bagPortrait?: CharacterPreviewPort;

  clearMenuBody(): void {
    this.body?.clear();
    this.description?.clear();
    if (this.surface && this.body) this.surface.clear(this.body.root);
  }

  hideMenuSurfaces(): void {
    for (const view of [this.surface, this.body, this.description, this.modal, this.shortcutScreen, this.backTab]) {
      view?.visible(false);
    }
    this.backdrop?.setVisible(false);
  }

  ownedRoots(): readonly (UiNode | undefined)[] {
    return [
      this.surface?.root,
      this.body?.root,
      this.description?.root,
      this.modal?.root,
      this.shortcutScreen?.root,
      this.backTab?.root,
      this.hudButtons?.root,
    ];
  }

  disposeTextLayers(): void {
    this.menuText?.destroy();
    this.menuText = undefined;
    this.shortcutPrompt?.remove();
    this.shortcutPrompt = undefined;
  }

  disposeSurfaces(): void {
    if (this.surface && this.body) this.surface.root.remove(this.body.root);
    this.surface?.destroy();
    this.body?.destroy();
    this.modal?.destroy();
    this.hudButtons?.destroy();
    this.description?.destroy();
    this.shortcutScreen?.destroy();
    this.backTab?.destroy();
    this.bagPortrait?.destroy();
    this.backdrop?.destroy();
    this.popupMask?.destroy();
    this.popupMask = undefined;
  }
}

/** 正式菜单全部页签、临时弹板与编辑器的集中注册表（组合模式）。 */
export class StoryUiPageRegistry {
  bagPage?: BagPage;
  statusPage?: StatusPage;
  skillsPage?: SkillsPage;
  debugPage?: DebugPage;
  savePage?: SavePage;
  settingsPage?: SettingsPage;
  systemPage?: SystemPage;
  shortcutEditor?: ShortcutEditor;
  questPanel?: QuestPanel;
  partyPanel?: PartyPanel;
  shopPanel?: ShopPanel;
  craftingPanel?: CraftingPanel;
  craftingActor?: string;
  forge?: ForgePanel;
  skillBook?: SkillBookPanel;
  pressureDebug?: PressureDebugPanel;
  controlEditor?: ControlLayoutEditor;
  keyBindingEditor?: KeyBindingEditor;

  isAnyBusy(hostBusy: boolean): boolean {
    return hostBusy
      || !!this.bagPage?.isBusy
      || !!this.statusPage?.isBusy
      || !!this.skillsPage?.isBusy
      || !!this.shortcutEditor?.isBusy
      || !!this.savePage?.isBusy;
  }

  isModalVisible(itemNotice?: string): boolean {
    return !!this.bagPage?.operationOpen
      || !!itemNotice
      || !!this.statusPage?.confirming
      || !!this.skillsPage?.confirming
      || !!this.savePage?.modalOpen
      || !!this.craftingPanel?.modalOpen
      || !!this.shopPanel?.modalOpen
      || !!this.partyPanel?.modalOpen
      || !!this.forge?.confirming;
  }

  isModalTextVisible(page: StoryMenuPage, itemNotice?: string): boolean {
    return !!this.savePage?.modalOpen
      || (page === 'status' && !!this.statusPage?.confirming)
      || (page === 'party' && !!this.partyPanel?.modalOpen)
      || (page === 'shop' && !!this.shopPanel?.modalOpen)
      || (page === 'crafting' && !!this.craftingPanel?.modalOpen)
      || (page === 'forge' && !!this.forge?.confirming)
      || !!this.skillsPage?.confirming
      || !!itemNotice
      || !!this.bagPage?.operationOpen;
  }

  isTextInputFocused(page: StoryMenuPage): boolean {
    return !!this.savePage?.renaming
      || !!this.shopPanel?.prompting
      || !!this.statusPage?.prompting
      || (page === 'debug' && !!this.debugPage?.searchFocused);
  }

  captureAllScrolls(): void {
    this.forge?.captureScroll();
    this.skillBook?.captureScroll();
    this.craftingPanel?.captureScroll();
    this.shopPanel?.captureScroll();
    this.questPanel?.captureScroll();
    this.partyPanel?.captureScroll();
  }

  closeTransientPanels(releasePartyPreview?: () => void): void {
    this.shopPanel?.destroy();
    this.shopPanel = undefined;
    this.craftingPanel = undefined;
    this.craftingActor = undefined;
    this.forge = undefined;
    this.skillBook = undefined;
    this.partyPanel?.destroyPreview();
    releasePartyPreview?.();
  }

  releaseSessionPages(): void {
    this.debugPage?.release();
    this.questPanel = undefined;
    this.partyPanel?.destroyPreview();
    this.partyPanel = undefined;
    this.bagPage?.destroy();
    this.bagPage = undefined;
    this.statusPage?.destroy();
    this.statusPage = undefined;
    this.skillsPage?.destroy();
    this.skillsPage = undefined;
    this.shortcutEditor?.close();
    this.shortcutEditor = undefined;
  }

  disposeEditors(): void {
    this.controlEditor?.destroy();
    this.controlEditor = undefined;
    this.keyBindingEditor?.destroy();
    this.keyBindingEditor = undefined;
  }
}
