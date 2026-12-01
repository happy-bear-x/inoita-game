import type { MenuContext } from '../application/ports.ts';
import type { ChangelogRelease } from '../domain/changelog.ts';
import { CHANGELOG_LAYOUT, changelogMetrics, changelogVisibleRange } from './changelog-layout.ts';
import type { DomUi } from './dom/dom-ui.ts';
import { MenuTextLayer, type MenuTextPoint, type MenuTextSpec } from './dom/menu-text.ts';
import type { UiNode } from './dom/node.ts';
import { withSurfaceTextMetrics } from './panels/description-text.ts';
import { centerModal } from './panels/modal-placement.ts';
import { wrapText } from './text-layout.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';

const SLOT_FRAME = '/assets/ui/title-menu/slot.png';
const CLOSE_IMAGE = '/assets/ui/menus/close.png';
const CLOSE_PRESSED = '/assets/ui/menus/close-pressed.png';

export interface TitleChangelogHost {
  readonly app: MenuContext;
  readonly page: string;
  readonly surface?: UiSurface;
  readonly modal?: UiSurface;
  readonly popupMask?: UiNode;
  readonly menuText?: MenuTextLayer;
  isSceneActive(): boolean;
  getDomSpecs(): readonly MenuTextSpec[];
  menuTextPoint(x: number, y: number): MenuTextPoint;
  menuScrollTop(page: string, scroll: string): number | undefined;
  layout(): void;
}

export class TitleChangelogView {
  openFlag = false;
  private state: 'idle' | 'loading' | 'ready' | 'empty' | 'error' = 'idle';
  private releases: ChangelogRelease[] = [];
  private selected = 0;
  private entries: string[] = [];
  private heights: number[] = [];
  private offsets: number[] = [];
  specs: MenuTextSpec[] = [];
  private scroll?: ScrollArea;
  private versionsScroll?: ScrollArea;
  private versionButtons: UiNode[] = [];
  private versionsScrollTop = 0;
  private scrollTop = 0;
  private request?: AbortController;
  private errorMessage = '';
  private backgroundText?: MenuTextLayer;
  private readonly host: TitleChangelogHost;

  constructor(host: TitleChangelogHost) {
    this.host = host;
  }

  get scrollTopFor(): Record<'versions' | 'entries', number | undefined> {
    return {
      versions: this.versionsScroll?.scrollTop,
      entries: this.scroll?.scrollTop,
    };
  }

  scrollTopByName(scroll: string): number | undefined {
    return scroll === 'changelog-versions' ? this.versionsScroll?.scrollTop : this.scroll?.scrollTop;
  }

  setupBackground(dom: DomUi): void {
    const mount = this.host.surface?.mount;
    if (!mount) return;
    const labels: Pick<DomUi, 'label'> = {
      label: (layer, className, anchor) => {
        const label = dom.label(layer, className, anchor);
        label.setStyle({ zIndex: '125' });
        mount.appendChild(label.element);
        return label;
      },
    };
    const background = this.backgroundText = new MenuTextLayer(
      labels,
      (x, y) => this.host.menuTextPoint(x, y),
      (page, scroll) => this.host.menuScrollTop(page, scroll),
    );
    background.register('changelog', writer => {
      for (const spec of this.host.getDomSpecs()) writer.add(spec);
    });
    background.setVisible(false);
  }

  open(): void {
    const h = this.host;
    if (this.openFlag || h.page !== 'home' || !h.app.ui.ready || h.app.ui.suspended) return;
    this.openFlag = true;
    this.state = 'loading';
    this.errorMessage = '';
    this.releases = [];
    this.selected = 0;
    this.entries = [];
    this.heights = [];
    this.offsets = [];
    this.specs = [];
    this.scrollTop = 0;
    this.versionsScrollTop = 0;
    this.request?.abort();
    const controller = this.request = new AbortController();
    this.show();
    if (!h.app.loadChangelog) {
      this.state = 'error';
      this.errorMessage = '当前版本没有更新日志';
      this.update();
      return;
    }
    void h.app.loadChangelog(controller.signal).then(catalog => {
      if (controller.signal.aborted || this.request !== controller || !this.openFlag) return;
      this.releases = catalog.releases.slice();
      this.entries = this.releases[0]?.entries.slice() ?? [];
      this.state = this.releases.length ? 'ready' : 'empty';
      this.populateVersions();
      this.update();
    }, error => {
      if (controller.signal.aborted || this.request !== controller || !this.openFlag) return;
      this.state = 'error';
      this.errorMessage = error instanceof Error ? error.message : '未知原因';
      this.update();
    });
  }

  close(): void {
    this.request?.abort();
    this.request = undefined;
    this.openFlag = false;
    this.state = 'idle';
    this.errorMessage = '';
    this.releases = [];
    this.selected = 0;
    this.entries = [];
    this.heights = [];
    this.offsets = [];
    this.specs = [];
    this.scroll = undefined;
    this.versionsScroll = undefined;
    this.scrollTop = 0;
    this.versionsScrollTop = 0;
    this.versionButtons = [];
    this.host.modal?.clear();
    this.host.app.releaseChangelog?.();
    this.host.popupMask?.setVisible(false);
    this.backgroundText?.setVisible(false);
    this.host.menuText?.renderPage(this.host.page);
    this.host.layout();
  }

  drawModal(v: UiSurface): void {
    const { panel, scroll: area, versions, close } = CHANGELOG_LAYOUT;
    v.image(SLOT_FRAME, panel.x, panel.y, panel.width, panel.height);
    const list = v.scroll(versions.x, versions.y, versions.width, versions.height);
    this.versionsScroll = list;
    this.versionButtons = [];
    list.onScroll = () => { this.versionsScrollTop = list.scrollTop; this.host.menuText?.refresh(); };
    const scroll = v.scroll(area.x, area.y, area.width, area.height);
    this.scroll = scroll;
    scroll.onScroll = () => { this.scrollTop = scroll.scrollTop; this.rebuildSpecs(); this.host.menuText?.renderPage('changelog'); };
    v.button('', panel.x + panel.width - close.right - close.size, panel.y + close.top, close.size, close.size,
      () => this.close(), { image: CLOSE_IMAGE, pressed: CLOSE_PRESSED }).setData('label', '关闭更新日志');
    this.populateVersions();
    this.update();
  }

  syncRenderedState(textVisible: boolean): void {
    if (this.openFlag) this.backgroundText?.renderPage('changelog');
    this.backgroundText?.setVisible(textVisible && this.openFlag);
  }

  refreshBackgroundLayout(): void {
    this.backgroundText?.refresh();
  }

  dispose(): void {
    this.request?.abort();
    this.request = undefined;
    this.openFlag = false;
    this.host.app.releaseChangelog?.();
    this.backgroundText?.destroy();
    this.backgroundText = undefined;
  }

  private show(): void {
    const { surface, modal, popupMask, app } = this.host;
    if (!surface || !modal) return;
    modal.clear();
    centerModal(modal, surface, CHANGELOG_LAYOUT.canvas.width, CHANGELOG_LAYOUT.canvas.height);
    popupMask?.setVisible(app.ui.ready && !app.ui.suspended);
    this.backgroundText?.renderPage('changelog');
    this.backgroundText?.setVisible(app.ui.ready && !app.ui.suspended);
    this.drawModal(modal);
    this.host.layout();
  }

  private populateVersions(): void {
    const list = this.versionsScroll;
    const view = this.host.modal;
    if (!list || !view) return;
    const area = CHANGELOG_LAYOUT.versions;
    this.versionButtons = this.releases.map((release, index) =>
      view.button('', 0, index * area.rowHeight, area.width - 12, area.buttonHeight, () => {
        if (index === this.selected) return;
        this.versionButtons[this.selected]?.getData('setSelected')?.(false);
        this.selected = index;
        this.versionButtons[index]?.getData('setSelected')?.(true);
        this.entries = release.entries.slice();
        this.scrollTop = 0;
        this.update();
      }, { parent: list.content, guard: list.guard, selected: index === this.selected }).setData('label', release.gameVersion));
    list.setHeight(this.releases.length * area.rowHeight);
    list.scrollTop = this.versionsScrollTop;
  }

  private update(): void {
    const view = this.host.modal;
    const scroll = this.scroll;
    if (!view || !scroll) return;
    if (this.state === 'loading') this.showMessage('正在加载更新日志…');
    else if (this.state === 'error') this.showMessage(`更新日志加载失败：${this.errorMessage}`);
    else if (this.state !== 'ready' || !this.entries.length) {
      scroll.setHeight(0);
      scroll.scrollTop = 0;
      this.heights = [];
      this.offsets = [];
      this.showMessage('暂无更新日志。');
    } else this.renderEntries(view, scroll, CHANGELOG_LAYOUT.textSize);
    this.host.menuText?.renderPage('changelog');
    this.host.menuText?.setVisible(this.host.app.ui.ready && !this.host.app.ui.suspended);
  }

  private titleSpec(): MenuTextSpec {
    const { scroll, titleY } = CHANGELOG_LAYOUT;
    const version = this.releases[this.selected]?.gameVersion;
    return {
      key: 'changelog-title',
      text: version ? `${version} 更新说明` : '更新说明',
      x: scroll.x + scroll.width / 2,
      y: titleY,
      style: { size: 28, color: GOLD, anchorX: .5, anchorY: .5, align: 'center' },
      space: 'modal',
    };
  }

  private versionSpecs(): MenuTextSpec[] {
    const area = CHANGELOG_LAYOUT.versions;
    return this.releases.map((release, index) => ({
      key: `changelog-version-${index}`,
      text: release.gameVersion,
      x: area.x + (area.width - 12) / 2,
      y: area.y + index * area.rowHeight + area.buttonHeight / 2,
      style: { size: 22, color: GOLD, anchorX: .5, anchorY: .5, align: 'center' },
      scroll: 'changelog-versions',
      clip: { top: area.y, bottom: area.y + area.height },
      space: 'modal',
    }));
  }

  private entryText(index: number): string {
    return `${index + 1}. ${this.entries[index]!}`;
  }

  private showMessage(text: string): void {
    const area = CHANGELOG_LAYOUT.scroll;
    this.specs = [
      this.titleSpec(),
      ...this.versionSpecs(),
      {
        key: 'changelog-message',
        text,
        x: area.x + area.width / 2,
        y: area.y + area.height / 2,
        style: { size: CHANGELOG_LAYOUT.textSize, color: GOLD, anchorX: .5, anchorY: .5, width: area.width - 40, align: 'center', wrap: 'word' },
        space: 'modal',
      },
    ];
  }

  private renderEntries(v: UiSurface, scroll: ScrollArea, textSize: number): void {
    const area = CHANGELOG_LAYOUT.scroll;
    const heights = withSurfaceTextMetrics(v, textSize, (measure, lineHeight) =>
      this.entries.map((_entry, index) => {
        const lines = wrapText(this.entryText(index), area.width, measure);
        return Math.max(1, lines.length) * lineHeight - 5;
      }));
    const metrics = changelogMetrics(heights);
    this.heights = heights;
    this.offsets = metrics.offsets;
    scroll.setHeight(metrics.total);
    scroll.scrollTop = this.scrollTop;
    this.rebuildSpecs();
  }

  private rebuildSpecs(): void {
    const scroll = this.scroll;
    if (!scroll) return;
    const area = CHANGELOG_LAYOUT.scroll;
    const { first, last } = changelogVisibleRange(this.offsets, this.heights, scroll.scrollTop, area.height);
    const specs: MenuTextSpec[] = [this.titleSpec(), ...this.versionSpecs()];
    for (let index = first; index <= last; index++) {
      specs.push({
        key: `changelog-${index}`,
        text: this.entryText(index),
        x: area.x,
        y: area.y + this.offsets[index]!,
        style: { size: CHANGELOG_LAYOUT.textSize, color: GOLD, width: area.width, wrap: 'word' },
        scroll: 'changelog',
        clip: { top: area.y, bottom: area.y + area.height },
        space: 'modal',
      });
    }
    this.specs = specs;
  }
}
