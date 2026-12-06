import type { StoryUIContext } from '../application/ports.ts';
import type { WorldIndex } from '../domain/content.ts';
import { memberArt as memberArtwork } from '../domain/menu-panels.ts';
import type { CompanionMember } from '../domain/party.ts';
import { ACTIVE_PARTY_SLOT_COUNT } from '../domain/party-slots.ts';
import type { Session } from '../domain/session.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { PreviewRect } from './character-preview-port.ts';
import type { DomLabel } from './dom/dom-ui.ts';
import { MenuTextLayer, type MenuTextOcclude, type MenuTextSpec, type MenuTextWriter } from './dom/menu-text.ts';
import { UiNode } from './dom/node.ts';
import {
  CONTENT_ORIGIN,
  MENU_BODY_HEIGHT,
  MENU_CANVAS_HEIGHT,
  MENU_CANVAS_WIDTH,
  MENU_CHROME,
} from './menu-layout.ts';
import {
  bandOcclusionRect,
  centerModal,
  modalOcclusionRect,
  surfaceScreenPoint,
  transformModalTextSpec,
} from './panels/modal-placement.ts';
import { drawNativeMessage, NATIVE_MESSAGE_EDGE, type NativeMessageBand } from './panels/native-message.ts';
import type { SaveBoardTextSpec } from './panels/save-board.ts';
import { POPUP_FRAME, tradeLayout } from './shop-layout.ts';
import type { StoryUiPageRegistry, StoryUiSurfaces } from './story-ui-registry.ts';
import type { StoryMenuPage } from './story-ui-signature.ts';
import { frameRect } from './viewport.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';

export const MENU_TABS: readonly [StoryMenuPage, string][] = [
  ['status', '人物'],
  ['bag', '背包'],
  ['skills', '技能'],
  ['party', '队伍'],
  ['quests', '任务'],
  ['system', '系统'],
];

export { CONTENT_ORIGIN };

export interface StoryUiOverlayHost {
  readonly app: StoryUIContext;
  readonly page: StoryMenuPage;
  readonly selectedMemberId: string;
  readonly surfaces: StoryUiSurfaces;
  readonly pages: StoryUiPageRegistry;
  readonly session?: Session;
  readonly world?: WorldIndex;
  readonly content?: StoryInterface;
  sync(): void;
}

export class StoryUiOverlayController {
  modalBox: { width: number; height: number } = { width: tradeLayout.quantity.width, height: tradeLayout.quantity.height };
  modalActive = false;
  notice = '';
  itemNotice?: string;
  readonly scrollOffsets = new Map<string, number>();
  readonly scrollNames = new Map<string, ScrollArea>();
  saveTextSpecs: MenuTextSpec[] = [];
  saveModalTextSpecs: MenuTextSpec[] = [];
  noticeTextSpecs: MenuTextSpec[] = [];
  noticeBand?: NativeMessageBand;
  private backdropPieces: UiNode[] = [];
  private readonly host: StoryUiOverlayHost;

  constructor(host: StoryUiOverlayHost) {
    this.host = host;
  }

  beginModal(width: number, height: number): void {
    this.modalBox = { width, height };
    placeModalSurface(this.host.surfaces.surface, this.host.surfaces.modal, width, height);
  }

  scroll(
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    surface = this.host.surfaces.body!,
    bleed = 0,
    bar?: Parameters<UiSurface['scroll']>[5],
  ): ScrollArea {
    const scroll = surface.scroll(x, y, w, h, bleed, bar);
    this.scrollNames.set(name, scroll);
    scroll.onScroll = () => this.host.surfaces.menuText?.refresh();
    return scroll;
  }

  finishScroll(name: string, scroll: ScrollArea, height: number): void {
    scroll.setHeight(height);
    scroll.scrollTop = this.scrollOffsets.get(`${this.host.page}:${name}`) ?? 0;
  }

  saveScrollOffsets(page: StoryMenuPage): void {
    this.scrollNames.forEach((scroll, name) => this.scrollOffsets.set(`${page}:${name}`, scroll.scrollTop));
  }

  removeScroll(scroll: ScrollArea): void {
    for (const [name, value] of this.scrollNames) if (value === scroll) this.scrollNames.delete(name);
  }

  removeDescriptionScrolls(): void {
    const description = this.host.surfaces.description;
    for (const [name, scroll] of this.scrollNames) if (scroll.surface === description) this.scrollNames.delete(name);
  }

  registerMenuPages(menuText: MenuTextLayer): void {
    const h = this.host;
    const pages = h.pages;
    menuText.register('settings', writer => {
      this.renderTabsText(writer);
      pages.settingsPage?.renderText(writer);
      this.renderNoticeText(writer);
    });
    menuText.register('system', writer => this.renderSystemText(writer));
    menuText.register('save', writer => this.renderSaveText(writer));
    menuText.register('load', writer => this.renderSaveText(writer));
    menuText.register('status', writer => {
      const page = pages.statusPage?.confirming ? this.dimPage(writer, this.modalOcclusion()) : writer;
      this.renderTabsText(page);
      pages.statusPage?.renderStatusText(page);
      this.renderNoticeText(page);
      if (pages.statusPage?.confirming) pages.statusPage?.renderStatusModalText(writer);
    });
    menuText.register('party', writer => {
      const panel = pages.partyPanel;
      if (!panel) return;
      const page = panel.modalOpen ? this.dimPage(writer, this.modalOcclusion()) : writer;
      this.renderTabsText(page);
      panel.renderText(page);
      this.renderNoticeText(page);
      if (panel.modalOpen) panel.renderModalText({ add: spec => writer.add(this.modalTextSpec(spec)) });
    });
    menuText.register('quests', writer => {
      this.renderTabsText(writer);
      pages.questPanel?.renderText(writer);
      this.renderNoticeText(writer);
    });
    menuText.register('skills', writer => {
      const page = pages.skillsPage?.confirming ? this.dimPage(writer, this.modalOcclusion()) : writer;
      this.renderTabsText(page);
      for (const spec of pages.skillsPage?.textSpecs ?? []) page.add(spec);
      this.renderNoticeText(page);
      if (pages.skillsPage?.confirming) {
        for (const spec of pages.skillsPage?.confirmationTextSpecs ?? []) writer.add(this.modalTextSpec(spec));
      }
    });
    menuText.register('bag', writer => pages.bagPage?.renderBagText(writer));
    menuText.register('learn', writer => {
      writer.add({
        key: 'learn-title',
        text: pages.skillBook?.title ?? '使用技能书',
        x: MENU_CANVAS_WIDTH / 2 - CONTENT_ORIGIN.x,
        y: MENU_CHROME.subpageTitleY - CONTENT_ORIGIN.y,
        style: { size: 28, color: GOLD, anchorX: .5, anchorY: 0 },
      });
      pages.skillBook?.renderText(writer);
    });
    menuText.register('shop', writer => {
      const panel = pages.shopPanel;
      if (!panel) return;
      const page = panel.modalOpen ? this.dimPage(writer, this.modalOcclusion(POPUP_FRAME.corner.outer)) : writer;
      panel.renderText(page);
      if (panel.modalOpen) panel.renderModalText({ add: spec => writer.add(this.modalTextSpec(spec)) });
    });
    menuText.register('crafting', writer => {
      const actor = pages.craftingActor ? h.world?.actors[pages.craftingActor] : undefined;
      const panel = pages.craftingPanel;
      const band = panel?.modalOpen ? panel.messageBand : undefined;
      const page = panel?.modalOpen ? this.dimPage(writer, this.bandOcclusion(band)) : writer;
      if (actor) {
        page.add({
          key: 'crafting-title',
          text: actor.name,
          x: MENU_CANVAS_WIDTH / 2 - CONTENT_ORIGIN.x,
          y: MENU_CHROME.craftingTitleY - CONTENT_ORIGIN.y,
          style: { size: 28, color: GOLD, anchorX: .5, anchorY: 0 },
        });
      }
      if (!panel) return;
      panel.renderText(page);
      if (panel.modalOpen) panel.renderModalText({ add: spec => writer.add(this.modalTextSpec(spec)) });
    });
    menuText.register('forge', writer => {
      const panel = pages.forge;
      const band = panel?.confirming ? panel.messageBand : undefined;
      const page = panel?.confirming ? this.dimPage(writer, this.bandOcclusion(band)) : writer;
      page.add({
        key: 'forge-title',
        text: '装备强化',
        x: MENU_CANVAS_WIDTH / 2 - CONTENT_ORIGIN.x,
        y: MENU_CHROME.subpageTitleY - CONTENT_ORIGIN.y,
        style: { size: 28, color: GOLD, anchorX: .5, anchorY: 0 },
      });
      if (!panel) return;
      panel.renderText(page);
      if (panel.confirming) panel.renderModalText({ add: spec => writer.add(this.modalTextSpec(spec)) });
    });
    menuText.register('debug', writer => {
      this.renderTabsText(writer);
      pages.debugPage?.renderText(writer);
      this.renderNoticeText(writer);
    });
    menuText.register('native-notice', writer => {
      const occlude = this.bandSurfaceOcclusion(this.noticeBand);
      if (h.page === 'bag') {
        pages.bagPage?.renderBagText(writer, { dim: true, occlude: this.bandOcclusion(this.noticeBand) });
      } else if (h.page === 'save' || h.page === 'load') {
        for (const spec of this.saveTextSpecs) writer.add({ ...spec, dim: true, occlude });
        this.renderNoticeText({ add: spec => writer.add({ ...spec, dim: true, occlude }) }, true);
      }
      for (const spec of this.noticeTextSpecs) writer.add(spec);
    });
    menuText.register('operation-notice', writer => {
      if (h.page === 'bag') {
        pages.bagPage?.renderBagText(writer, { dim: true, occlude: this.modalOcclusion(POPUP_FRAME.corner.outer) });
      }
      for (const spec of pages.bagPage!.operationTexts) writer.add(this.modalTextSpec(spec));
    });
  }

  menuTextPoint(x: number, y: number): { x: number; y: number; scale: number } {
    const fullPage = this.host.page === 'system' || this.host.page === 'save' || this.host.page === 'load';
    const target = fullPage ? this.host.surfaces.surface : this.host.surfaces.body;
    return target ? surfaceScreenPoint(target, x, y) : { x, y, scale: 1 };
  }

  renderTabsText(writer: MenuTextWriter): void {
    MENU_TABS.forEach(([, label], index) => writer.add({
      key: `tab-${index}`,
      text: label,
      x: MENU_CHROME.tabStartX + index * MENU_CHROME.tabStrideX + MENU_CHROME.tabWidth / 2 - CONTENT_ORIGIN.x,
      y: MENU_CHROME.tabY + MENU_CHROME.tabLabelOffsetY - CONTENT_ORIGIN.y,
      style: { size: MENU_CHROME.tabLabelSize, color: GOLD, anchorX: .5, anchorY: 0, width: 90, align: 'center' },
    }));
  }

  modalOcclusion(pad = 0): MenuTextOcclude | undefined {
    const { modal, body } = this.host.surfaces;
    if (!modal || !body) return undefined;
    return modalOcclusionRect(modal, body, this.modalBox.width, this.modalBox.height, pad);
  }

  bandOcclusion(band?: NativeMessageBand): MenuTextOcclude | undefined {
    const { modal, body } = this.host.surfaces;
    if (!modal || !body || !band) return undefined;
    return bandOcclusionRect(modal, body, band, NATIVE_MESSAGE_EDGE);
  }

  modalSurfaceOcclusion(): MenuTextOcclude | undefined {
    const { modal, surface } = this.host.surfaces;
    if (!modal || !surface) return undefined;
    return modalOcclusionRect(modal, surface, this.modalBox.width, this.modalBox.height);
  }

  bandSurfaceOcclusion(band?: NativeMessageBand): MenuTextOcclude | undefined {
    const { modal, surface } = this.host.surfaces;
    if (!modal || !surface || !band) return undefined;
    return bandOcclusionRect(modal, surface, band, NATIVE_MESSAGE_EDGE);
  }

  dimPage(writer: MenuTextWriter, occlude?: MenuTextOcclude): MenuTextWriter {
    return { add: spec => writer.add({ ...spec, dim: true, occlude }) };
  }

  renderNoticeText(writer: MenuTextWriter, fullPage = false): void {
    if (!this.notice) return;
    writer.add({
      key: 'notice',
      text: this.notice,
      x: fullPage ? MENU_CANVAS_WIDTH / 2 : MENU_CANVAS_WIDTH / 2 - CONTENT_ORIGIN.x,
      y: fullPage ? MENU_CHROME.noticeY : MENU_CHROME.noticeY - CONTENT_ORIGIN.y,
      style: { size: 18, color: GOLD, anchorX: .5, anchorY: 0, width: 880, align: 'center' },
    });
  }

  modalTextSpec(spec: MenuTextSpec): MenuTextSpec {
    const { modal, body } = this.host.surfaces;
    if (!modal || !body) return spec;
    return transformModalTextSpec(spec, modal, body);
  }

  modalSurfaceTextSpec(spec: MenuTextSpec): MenuTextSpec {
    const { modal, surface } = this.host.surfaces;
    if (!modal || !surface) return spec;
    return transformModalTextSpec(spec, modal, surface);
  }

  saveBoardText(spec: SaveBoardTextSpec): MenuTextSpec {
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

  renderSystemText(writer: MenuTextWriter): void {
    MENU_TABS.forEach(([, label], index) => writer.add({
      key: `tab-${index}`,
      text: label,
      x: MENU_CHROME.tabStartX + index * MENU_CHROME.tabStrideX + MENU_CHROME.tabWidth / 2,
      y: MENU_CHROME.tabY + MENU_CHROME.tabLabelOffsetY,
      style: { size: MENU_CHROME.tabLabelSize, color: GOLD, anchorX: .5, anchorY: 0 },
    }));
    this.host.pages.systemPage?.renderText(writer);
    this.renderNoticeText(writer, true);
  }

  renderSaveText(writer: MenuTextWriter): void {
    const savePage = this.host.pages.savePage;
    if (savePage?.modalOpen) {
      const occlude = this.bandSurfaceOcclusion(savePage.band) ?? this.modalSurfaceOcclusion();
      for (const spec of this.saveTextSpecs) writer.add({ ...spec, dim: true, occlude });
      this.renderNoticeText({ add: spec => writer.add({ ...spec, dim: true, occlude }) }, true);
      for (const spec of this.saveModalTextSpecs) writer.add(spec);
      return;
    }
    for (const spec of this.saveTextSpecs) writer.add(spec);
    this.renderNoticeText(writer, true);
  }

  renderSavePage(): void {
    const surface = this.host.surfaces.surface!;
    const savePage = this.host.pages.savePage;
    if (!savePage) return;
    const specs: MenuTextSpec[] = [];
    this.saveTextSpecs = specs;
    this.saveModalTextSpecs = [];
    savePage.render(surface, this.host.page === 'load', {
      add: spec => specs.push(this.saveBoardText(spec)),
    });
    if (!savePage.modalOpen) this.host.surfaces.menuText?.renderPage(this.host.page);
  }

  renderSaveConfirmations(): void {
    const savePage = this.host.pages.savePage;
    if (!savePage) return;
    if (!savePage.modalOpen) {
      savePage.renderConfirmations();
      return;
    }
    this.saveModalTextSpecs = [];
    savePage.renderConfirmations();
    this.host.surfaces.menuText?.renderPage(this.host.page);
  }

  saveModalWriter(): MenuTextWriter {
    return { add: spec => this.saveModalTextSpecs.push(this.modalSurfaceTextSpec(spec)) };
  }

  clearModalScrolls(): void {
    const modal = this.host.surfaces.modal;
    modal?.clear();
    for (const [name, scroll] of this.scrollNames) {
      if (scroll.surface === modal) this.scrollNames.delete(name);
    }
  }

  refreshPanelModal(page: StoryMenuPage, draw: (modal: UiSurface) => void): void {
    const modal = this.host.surfaces.modal;
    if (!modal || this.host.page !== page) return;
    this.clearModalScrolls();
    draw(modal);
    this.host.surfaces.menuText?.renderPage(page);
    this.host.sync();
  }

  drawItemNotice(): void {
    const h = this.host;
    this.beginModal(MENU_CANVAS_WIDTH, MENU_CANVAS_HEIGHT);
    this.noticeTextSpecs = [];
    const fullPage = h.page === 'system' || h.page === 'save' || h.page === 'load';
    const writer: MenuTextWriter = {
      add: spec => this.noticeTextSpecs.push(fullPage ? this.modalSurfaceTextSpec(spec) : this.modalTextSpec(spec)),
    };
    this.noticeBand = drawNativeMessage(
      h.surfaces.modal!,
      h.app.menuPanels.assets,
      this.itemNotice!,
      () => {
        this.itemNotice = undefined;
        this.updateItemNotice();
      },
      undefined,
      writer,
      { scroll: (name, x, y, width, height) => this.scroll(name, x, y, width, height, h.surfaces.modal!) },
    );
  }

  updateItemNotice(): void {
    const h = this.host;
    if (!h.surfaces.modal) return;
    this.clearModalScrolls();
    this.noticeBand = undefined;
    this.noticeTextSpecs = [];
    if (this.itemNotice) this.drawItemNotice();
    h.surfaces.menuText?.renderPage(this.itemNotice ? 'native-notice' : h.page);
    h.sync();
  }

  drawPartyColumn(
    v: UiSurface,
    selectMember: (id: string, page: StoryMenuPage) => void,
    nodes?: UiNode[],
  ): void {
    const h = this.host;
    const panels = h.app.menuPanels;
    const party = h.session!.party;
    const ids = party?.activeIds ?? ['player'];
    for (let index = 0; index < ACTIVE_PARTY_SLOT_COUNT; index++) {
      const id = ids[index];
      const top = Math.round((MENU_BODY_HEIGHT - 340) / 2) + index * 113;
      nodes?.push(v.image(panels.assets['character-party-frame'], 8, top, 104, 114));
      if (!id) continue;
      const name = id === 'player'
        ? h.world!.actors[h.session!.campaign.start.actor].name
        : party?.get(id)?.definition.name ?? `队员 ${index + 1}`;
      const button = v.button('', 8, top, 104, 113, () => {
        if (id !== h.selectedMemberId) selectMember(id, h.page);
      }, { bare: true }).setData('label', name);
      nodes?.push(button);
      v.imageCover(this.memberPartyIcon(id), 9, 9, 86, 96, button, .5, .2);
    }
  }

  private memberPartyIcon(id: string): string {
    const h = this.host;
    const member = id === 'player' ? h.session!.hero : h.session!.party?.get(id);
    const source = id === 'player' ? undefined : (member as CompanionMember | undefined)?.source;
    const actor = h.world!.actors[id === 'player' ? h.session!.campaign.start.actor : (member as CompanionMember).definition.actor];
    return memberArtwork(h.app.menuPanels, actor, member!.classId, source).partyIcon;
  }

  setBackdropHole(scene: unknown, rect?: PreviewRect): void {
    const backdrop = this.host.surfaces.backdrop;
    if (!backdrop || !scene) return;
    if (!rect) {
      backdrop.setFillStyle(0, .65);
      for (const piece of this.backdropPieces) piece.setVisible(false);
      return;
    }
    if (!this.backdropPieces.length) {
      this.backdropPieces = Array.from({ length: 4 }, () => new UiNode(scene as ConstructorParameters<typeof UiNode>[0], backdrop).setFillStyle(0, .65));
    }
    backdrop.setFillStyle(0, 0);
    const { width, height } = frameRect();
    const left = Math.max(0, Math.min(width, rect.x));
    const top = Math.max(0, Math.min(height, rect.y));
    const right = Math.max(left, Math.min(width, rect.x + rect.width));
    const bottom = Math.max(top, Math.min(height, rect.y + rect.height));
    const boxes = [
      [0, 0, width, top],
      [0, bottom, width, height - bottom],
      [0, top, left, bottom - top],
      [right, top, width - right, bottom - top],
    ];
    boxes.forEach(([x, y, w, h], index) => this.backdropPieces[index]!.setPosition(x, y).setSize(w, h).setVisible(true));
  }

  layoutBackdropPieces(hasPreview: boolean): void {
    for (const piece of this.backdropPieces) piece.setVisible(hasPreview && piece.visible);
  }

  destroyBackdropPieces(): void {
    for (const piece of this.backdropPieces) piece.destroy();
    this.backdropPieces = [];
  }

  diagnosticState(scene: unknown, open: boolean, page: StoryMenuPage): Record<string, unknown> {
    if (!scene) return { attached: false };
    const { surfaces } = this.host;
    const owned = new Set<unknown>();
    const visit = (node: unknown) => {
      if (!node || owned.has(node)) return;
      owned.add(node);
      for (const child of ((node as { list?: unknown[] }).list ?? [])) visit(child);
    };
    for (const root of surfaces.ownedRoots()) {
      if (root) visit(root);
    }
    if (surfaces.backdrop) owned.add(surfaces.backdrop);
    type LooseNode = { visible?: boolean; texture?: { key?: string }; x?: number; y?: number; width?: number; height?: number; depth?: number; type?: string };
    const loose = ((scene as { children?: { list?: LooseNode[] } }).children?.list ?? [])
      .filter(node => !owned.has(node) && node.visible !== false)
      .slice(0, 20)
      .map(node => ({
        type: node.type ?? null,
        texture: node.texture?.key ?? null,
        x: Math.round(node.x ?? 0),
        y: Math.round(node.y ?? 0),
        width: Math.round(node.width ?? 0),
        height: Math.round(node.height ?? 0),
        depth: node.depth ?? null,
      }));
    return { attached: true, open, page, loose };
  }
}

export function placeModalSurface(surface: UiSurface | undefined, modal: UiSurface | undefined, width: number, height: number): void {
  if (surface && modal) centerModal(modal, surface, width, height);
}

export type { DomLabel };
