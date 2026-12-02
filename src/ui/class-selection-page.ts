import type { StoryClassContext } from '../application/ports.ts';
import type { ActorDefinition } from '../domain/content.ts';
import type { StoryClass } from '../domain/story-class.ts';
import { visibleStoryClasses } from '../domain/story-class.ts';
import type { CharacterPreviewPort } from './character-preview-port.ts';
import type { UiImage, UiNode, UiSceneHost } from './dom/node.ts';
import { UiSurface, loadUiImages } from './widgets.ts';
import type { ScrollArea } from './widgets.ts';
import type { DomLabel, DomUi } from './dom/dom-ui.ts';
import { screenRectToCanvas, type CanvasSceneViewport } from './viewport.ts';

export type ClassSelectionSceneHost = UiSceneHost & CanvasSceneViewport;

export interface ClassSelectionBackdropHandle {
  setPosition(x: number, y: number): this;
  setDisplaySize(width: number, height: number): this;
  destroy(): void;
}

export interface ClassSelectionCanvasPort {
  setBackdrop(): void;
  loadAssets(
    backgroundFile: string,
    actors: readonly ActorDefinition[],
    signal: AbortSignal,
  ): Promise<{ release(): void; applyFilters(): void }>;
  createBackground(key: string): ClassSelectionBackdropHandle | undefined;
  addHighlight(view: UiSurface, file: string, x: number, y: number, width: number, height: number, parent?: UiNode): UiImage;
  createPreview(): CharacterPreviewPort;
}

/** 装配时传入的 StoryApp 比场景端口多一个 DOM 文字层；缺省时这一页不显示文字。 */
export type StoryClassApp = StoryClassContext & { readonly domUi?: DomUi };

/** 职业选择页的 DOM 文字节点。 */
interface ClassDomText {
  title: DomLabel;
  descriptionClip: DomLabel;
  description: DomLabel;
  attributes: { name: DomLabel; value: DomLabel }[];
}

/** 960×640 页面坐标：说明滚动区和五行属性的位置。 */
const BASE_WIDTH = 960;
const BASE_HEIGHT = 640;
/** 调试模式展示超过 6 个职业时左右对称扩宽的安全留白，确保狂战士右侧的龙枪武士在任意屏幕比例下均不被裁切。 */
const DEBUG_SIDE_PADDING = 104;
const CLASS_BUTTON_WIDTH = 116;
const CLASS_BUTTON_HEIGHT = 114;
const DESCRIPTION = { x: 80, y: 485, width: 622, height: 132 } as const;
const ATTRIBUTE = { nameX: 782, valueX: 894, top: 482, step: 28 } as const;
const CLASS_POSITIONS = [[37, 118], [70, 251], [198, 313], [648, 313], [776, 251], [809, 118], [941, 118], [-95, 118]] as const;
const GOLD = '#f3deb0';

export class ClassSelectionPage {
  private readonly scene: ClassSelectionSceneHost;
  private disposed = false;
  private releaseUi?: () => void;
  private releaseSceneAssets?: () => void;
  private readonly app: StoryClassApp;
  private surface?: UiSurface;
  /** 当显示调试扩展职业时，原始 960 坐标系相对画布左缘的水平居中偏移。 */
  private pageOffsetX = 0;
  private preview?: CharacterPreviewPort;
  private background?: ClassSelectionBackdropHandle;
  private selections: UiImage[] = [];
  private selected?: StoryClass;
  private request = new AbortController();
  /** DOM 是这一页唯一的文字路径：没有 DOM 文字层时宁可不显示文字，也不回退 Phaser 文字。 */
  private domText?: ClassDomText;
  /** 加载遮罩期间隐藏职业文案，避免 DOM 文字浮在加载页上。 */
  private domShown?: boolean;
  private descriptionScroll?: ScrollArea;
  /** 职业选择整屏独占键盘；场景关闭时注销，避免回到标题页后继续处理按键。 */
  private unregisterInput?: () => void;
  private readonly retry: () => void;
  private readonly canvas?: ClassSelectionCanvasPort;
  constructor(scene: ClassSelectionSceneHost, app: StoryClassApp, retry: () => void = () => { }, canvas?: ClassSelectionCanvasPort) {
    this.scene = scene;
    this.app = app;
    this.retry = retry;
    this.canvas = canvas;
  }
  mount(): void {
    this.request = new AbortController(); this.selected = undefined; this.canvas?.setBackdrop();
    this.unregisterInput?.(); this.unregisterInput = this.app.inputRouter.register('menu', this.routeKey, { exclusive: () => true });

    const signal = this.request.signal;
    void this.open(signal).catch(error => { if (!signal.aborted) this.app.ui.error((error as Error).message, () => this.retry()); });
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unregisterInput?.();
    this.unregisterInput = undefined;
    this.request.abort();
    this.preview?.destroy();
    this.preview = undefined;
    this.background?.destroy();
    this.background = undefined;
    this.surface?.destroy();
    this.surface = undefined;
    this.selections = [];
    this.clearDomText();
    this.descriptionScroll = undefined;
    this.releaseUi?.();
    this.releaseUi = undefined;
    this.releaseSceneAssets?.();
    this.releaseSceneAssets = undefined;
  }
  /** 加载开始/结束时同步隐藏或恢复职业文案；DOM 在画布之上，不主动让位会盖住加载页。 */
  update(): void {
    const shown = this.app.ui.ready && !this.app.suspended;
    if (shown === this.domShown) return;
    this.domShown = shown;
    this.setDomVisible(shown);
    this.preview?.visible(shown);
  }
  private setDomVisible(shown: boolean): void {
    const dom = this.domText; if (!dom) return;
    dom.title.setVisible(shown);
    dom.descriptionClip.setVisible(shown);
    dom.description.setVisible(shown);
    this.selected?.attributes.forEach((_attribute, index) => {
      const pair = dom.attributes[index];
      pair?.name.setVisible(shown); pair?.value.setVisible(shown);
    });
  }
  private routeKey = (event: KeyboardEvent): boolean => {
    if (this.app.suspended) return false;
    if (event.key === 'Escape') { this.app.returnToMenu?.(); return true; }
    return this.surface?.key(event) ?? false;
  };
  private availableClasses(): StoryClass[] {
    return visibleStoryClasses(this.app.storyClasses, !!this.app.debugMode);
  }
  private async open(signal: AbortSignal): Promise<void> {
    const catalog = this.app.storyClasses, classes = this.availableClasses(), canvas = this.canvas;
    if (!canvas) throw new Error('ClassSelectionCanvasPort is required');
    const [, loaded] = await Promise.all([
      loadUiImages([...Object.values(catalog.assets), ...classes.map(entry => entry.icon), '/assets/ui/menus/close.png', '/assets/ui/menus/close-pressed.png'], value => { if (!signal.aborted) this.app.ui.loading('正在准备职业…', value); }, signal).then(lease => { if (signal.aborted) { lease.release(); signal.throwIfAborted(); } this.releaseUi = () => lease.release(); }),
      canvas.loadAssets(catalog.background, classes.map(entry => entry.previewActor), signal),
    ]);
    this.releaseSceneAssets = () => loaded.release();
    signal.throwIfAborted();
    loaded.applyFilters();
    this.background = canvas.createBackground(`class-background:${catalog.background}`);
    this.pageOffsetX = classes.length > 6 ? DEBUG_SIDE_PADDING : 0;
    this.surface = new UiSurface(this.scene, BASE_WIDTH + this.pageOffsetX * 2, BASE_HEIGHT);
    this.preview = canvas.createPreview();
    this.buildPage(); this.choose(classes.find(entry => entry.id === catalog.defaultClass) ?? classes[0]!);
    this.app.ui.loaded(); this.app.syncLifecycle?.(); this.app.prefetchStory?.();
  }
  private buildPage(): void {
    const view = this.surface!, catalog = this.app.storyClasses, classes = this.availableClasses(), ox = this.pageOffsetX;
    view.image(catalog.assets.title, 263 + ox, 20, 434, 56);
    const guard = () => this.app.ui.ready && !this.app.suspended; view.enabled = guard;
    view.button('', 12 + ox, 16, 67, 67, () => this.app.returnToMenu?.(), { image: '/assets/ui/menus/close.png', pressed: '/assets/ui/menus/close-pressed.png', guard }).setData('label', '返回主菜单');
    classes.forEach((character, index) => {
      const [x, y] = CLASS_POSITIONS[index] ?? CLASS_POSITIONS[CLASS_POSITIONS.length - 1];
      const button = view.button('', x + ox, y, CLASS_BUTTON_WIDTH, CLASS_BUTTON_HEIGHT, () => this.choose(character), { image: character.icon, guard }).setData('label', character.name);
      if (this.canvas) {
        this.selections.push(this.canvas.addHighlight(view, catalog.assets.selected, 0, 0, CLASS_BUTTON_WIDTH, CLASS_BUTTON_HEIGHT, button).setVisible(false));
      }
    });
    view.button('', 334 + ox, 388, 292, 77, () => {
      // 加载页由正式界面场景画在画布上，DOM 文案要先让位，别浮到加载背景上面。
      this.domShown = false; this.setDomVisible(false); this.preview?.visible(false);
      this.app.startStory?.(this.selected!.id);
    }, { image: catalog.assets.start, pressed: catalog.assets.startPressed, guard }).setData('label', '开始游戏');
    view.rect(42 + ox, 464, 699, 174, 0x000000, .4);
    view.image(catalog.assets.descriptionTop, 71 + ox, 456);
    view.image(catalog.assets.panelLeft, 32 + ox, 455); view.image(catalog.assets.panelRight, 712 + ox, 455);
    const description = view.scroll(DESCRIPTION.x + ox, DESCRIPTION.y, DESCRIPTION.width, DESCRIPTION.height);
    this.descriptionScroll = description; description.onScroll = () => this.positionDescription();
    view.rect(767 + ox, 464, 151, 174, 0x000000, .4);
    view.image(catalog.assets.attributesTop, 796 + ox, 455);
    view.image(catalog.assets.panelLeft, 757 + ox, 454); view.image(catalog.assets.panelRight, 888 + ox, 454);
  }
  private choose(entry: StoryClass): void {
    if (this.selected === entry) return;
    this.selected = entry;
    const classes = this.availableClasses();
    this.selections.forEach((selection, index) => { const shown = classes[index]?.id === entry.id; if (selection.visible !== shown) selection.setVisible(shown); });
    if (this.descriptionScroll) this.descriptionScroll.scrollTop = 0;
    const clip = entry.previewActor.clips['idle-south']!; this.preview!.show(this.surface!, entry.previewActor, { x: 480 + this.pageOffsetX - clip.frameWidth * 1.5, y: 290 - clip.originY * clip.frameHeight * 3, width: clip.frameWidth * 3, height: clip.frameHeight * 3 });
    this.preview!.visible(this.app.ui.ready && !this.app.suspended);
    this.renderDomText(entry); this.layout();
  }
  layout(): void {
    this.surface?.layout(8);
    if (this.surface && this.background) {
      const matrix = this.surface.root.getWorldTransformMatrix(), point = matrix.transformPoint(80 + this.pageOffsetX, 0);
      const box = screenRectToCanvas(this.scene, { x: point.x, y: point.y, width: 800 * matrix.scaleX, height: 640 * matrix.scaleY });
      this.background.setPosition(box.x, box.y).setDisplaySize(box.width, box.height);
    }
    this.preview?.layout();
    this.layoutDomText();
  }
  /** 页面坐标 → 画框内 CSS 坐标，图片与文字共用页面变换。 */
  private domMatrix(): { scale: number; point: (x: number, y: number) => { x: number; y: number } } {
    const matrix = this.surface?.root.getWorldTransformMatrix();
    if (!matrix) return { scale: 1, point: (x, y) => ({ x, y }) };
    return { scale: matrix.scaleX, point: (x, y) => { const point = matrix.transformPoint(x, y); return { x: point.x, y: point.y }; } };
  }
  private ensureDomText(): ClassDomText | undefined {
    const domUi = this.app.domUi; if (!domUi) return undefined;
    if (this.domText) return this.domText;
    const title = domUi.label('screen', 'dom-label dom-class-title', { x: .5, y: 0 }).setStyle({ pointerEvents: 'none' });
    const descriptionClip = domUi.label('screen', 'dom-label dom-class-description').setStyle({ overflow: 'hidden', pointerEvents: 'none' });
    const description = domUi.label('screen', 'dom-label').setStyle({ pointerEvents: 'none' });
    descriptionClip.element.appendChild(description.element);
    this.domText = { title, descriptionClip, description, attributes: [] };
    return this.domText;
  }
  private attributeLabels(index: number): { name: DomLabel; value: DomLabel } {
    const dom = this.domText!, domUi = this.app.domUi!;
    let pair = dom.attributes[index];
    if (!pair) {
      pair = { name: domUi.label('screen', 'dom-label dom-class-attribute-name'), value: domUi.label('screen', 'dom-label dom-class-attribute-value', { x: 1, y: 0 }) };
      dom.attributes[index] = pair;
    }
    return pair;
  }
  /** 职业名、说明和属性都只写 DOM；说明的换行宽度和行高按页面坐标乘当次缩放。 */
  private renderDomText(entry: StoryClass): void {
    const dom = this.ensureDomText(); if (!dom) return;
    const shown = this.app.ui.ready && !this.app.suspended;
    this.domShown = shown;
    dom.title.setText(entry.name).setVisible(shown);
    dom.description.setText(entry.description).setVisible(shown);
    dom.descriptionClip.setVisible(shown);
    dom.attributes.forEach(pair => { pair.name.setVisible(false); pair.value.setVisible(false); });
    entry.attributes.forEach((attribute, index) => {
      const pair = this.attributeLabels(index);
      pair.name.setText(attribute.name).setVisible(shown);
      pair.value.setText(String(attribute.value)).setVisible(shown);
    });
    this.layoutDomText();
  }
  private styleDomText(scale: number): void {
    const dom = this.domText; if (!dom) return;
    dom.title.setStyle({ fontSize: `${28 * scale}px`, lineHeight: `${28 * scale}px`, color: GOLD });
    dom.description.setStyle({
      fontSize: `${23 * scale}px`, lineHeight: `${28 * scale}px`, color: '#ffffff',
      width: `${DESCRIPTION.width * scale}px`, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'
    });
    for (const pair of dom.attributes) {
      pair.name.setStyle({ fontSize: `${22 * scale}px`, lineHeight: `${22 * scale}px`, color: '#989898' });
      pair.value.setStyle({ fontSize: `${22 * scale}px`, lineHeight: `${22 * scale}px`, color: '#ffffff' });
    }
  }
  private layoutDomText(): void {
    const dom = this.domText, selected = this.selected; if (!dom || !selected) return;
    const { scale, point } = this.domMatrix(), ox = this.pageOffsetX;
    this.styleDomText(scale);
    const title = point(480 + ox, 31); dom.title.setPosition(title.x, title.y);
    const origin = point(DESCRIPTION.x + ox, DESCRIPTION.y);
    dom.descriptionClip.setStyle({ width: `${DESCRIPTION.width * scale}px`, height: `${DESCRIPTION.height * scale}px` }).setPosition(origin.x, origin.y);
    const scroll = this.descriptionScroll;
    if (scroll) {
      // 说明由浏览器按固定宽度换行；用实际排版高度决定滚动范围，避免文字被截在框外。
      const height = dom.description.element.getBoundingClientRect().height;
      scroll.setHeight(Math.max(1, height / Math.max(.0001, scale)));
    }
    this.positionDescription();
    selected.attributes.forEach((_attribute, index) => {
      const pair = dom.attributes[index]; if (!pair) return;
      const name = point(ATTRIBUTE.nameX + ox, ATTRIBUTE.top + index * ATTRIBUTE.step);
      const value = point(ATTRIBUTE.valueX + ox, ATTRIBUTE.top + index * ATTRIBUTE.step);
      pair.name.setPosition(name.x, name.y);
      pair.value.setPosition(value.x, value.y);
    });
  }
  private positionDescription(): void {
    const dom = this.domText, scroll = this.descriptionScroll; if (!dom || !scroll) return;
    const { scale } = this.domMatrix();
    dom.description.setPosition(0, -scroll.scrollTop * scale);
  }
  private clearDomText(): void {
    const dom = this.domText; if (!dom) return;
    dom.title.remove(); dom.description.remove(); dom.descriptionClip.remove();
    for (const pair of dom.attributes) { pair.name.remove(); pair.value.remove(); }
    this.domText = undefined;
  }
}
