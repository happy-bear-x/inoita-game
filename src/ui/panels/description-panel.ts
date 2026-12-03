import type { UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';
import { DESCRIPTION_PANEL, DESCRIPTION_TEXT } from '../bag-layout.ts';
import type { ItemDescriptionRow } from '../item-detail-lines.ts';
import type { MenuTextClip, MenuTextWriter } from '../dom/menu-text.ts';
import { layoutDescriptionTextForSurface, writeDescriptionText, type SurfaceTextMeasurer } from './description-text.ts';

const DESCRIPTION_BODY_SIZE = 22, DESCRIPTION_ROW_GAP = 5;
const DESCRIPTION_FILL_RADIUS = 5;
const DOTTED_LINE_STEP = 8, DOTTED_LINE_DASH = 5, DOTTED_LINE_COLOR = 0x8caace;

type CloseRect = { close:{x:number; y:number; size:number} };

interface DescriptionDomTarget {
  writer: MenuTextWriter;
  keyPrefix: string;
  x: number;
  y: number;
  scroll?: string;
  clip?: MenuTextClip;
}

export function drawDescriptionPanel(v: UiSurface, assets: Record<string, string>, x: number, y: number, width: number,
  height = DESCRIPTION_PANEL.height, backgroundAlpha = DESCRIPTION_PANEL.backgroundAlpha): void {
  const { inset: targetInset, background } = DESCRIPTION_PANEL;
  const inset = Math.min(targetInset, Math.max(0, width) / 2, Math.max(0, height) / 2);
  const fillWidth = Math.max(0, width - inset * 2), fillHeight = Math.max(0, height - inset * 2);
  const fill = v.rect(x + inset, y + inset, fillWidth, fillHeight, background, backgroundAlpha);
  if (fill?.element?.style) {
    fill.element.style.borderRadius = `${Math.min(DESCRIPTION_FILL_RADIUS, fillWidth / 2, fillHeight / 2)}px`;
  }
  v.border(assets, x, y, width, height);
}

export function drawDescriptionTitle(name: string, x: number, y: number, width: number,
  color: string | undefined, dom: Pick<DescriptionDomTarget, 'writer' | 'keyPrefix'>): void {
  const title = DESCRIPTION_PANEL.title;
  const textWidth = Math.max(0, width - title.right);
  dom.writer.add({ key: dom.keyPrefix, text: name, x: x + title.x, y: y + title.y,
    style: { size: title.size, color: color ?? DESCRIPTION_TEXT, anchorX: 0, anchorY: 0, width: textWidth, wrap: 'word' } });
}

function descriptionTitleHeight(v: SurfaceTextMeasurer, name: string, width: number): number {
  const title = DESCRIPTION_PANEL.title;
  return layoutDescriptionTextForSurface(v, [{ text: name }], Math.max(0, width - title.right), title.size).height;
}

export function descriptionTitleOverflow(v: SurfaceTextMeasurer, name: string, width: number,
  titleY: number, scrollY: number, scrollHeight: number): number {
  const overflow = Math.max(0, titleY + descriptionTitleHeight(v, name, width) - scrollY);
  return Math.min(overflow, Math.max(0, scrollHeight - 60));
}

export function drawDescriptionSeparator(v: UiSurface, x: number, y: number, width: number, parent?: UiNode): void {
  for (let offset = 0; offset < width; offset += DOTTED_LINE_STEP) {
    v.rect(x + offset, y, Math.min(DOTTED_LINE_DASH, width - offset), 1, DOTTED_LINE_COLOR, 1, parent);
  }
}

export function drawDescriptionRows(v: SurfaceTextMeasurer, rows: ItemDescriptionRow[], width: number,
  dom: DescriptionDomTarget): number {
  let y = 0;
  rows.forEach((row, index) => {
    const layout = layoutDescriptionTextForSurface(v, row.parts, width, DESCRIPTION_BODY_SIZE);
    writeDescriptionText(dom.writer, `${dom.keyPrefix}-${index}`, layout, dom.x, dom.y + y, width, DESCRIPTION_BODY_SIZE,
      dom.scroll, dom.clip);
    y += layout.height + DESCRIPTION_ROW_GAP;
  });
  return y;
}

/**
 * 右上角的关闭按钮：`UIDesc_DrawButton @0x145e18` 画图组 15 索引 23，即 `close` 那张
 * 67×67 的圆钮（正是背包页外面那枚关闭菜单的同一张图），落点取面板的 `close` 矩形，
 * 比面板顶边高 6 像素，骑在右上角。按下去时叠的是索引 38 那张橙色圆环，所以高亮也是圆的，
 * 不会在圆钮上罩出一块方块。标签留给键盘与调试用，面板上不画字。
 */
export function drawDescriptionClose(v: UiSurface, assets: Record<string, string>, panel: CloseRect,
  left: number, top: number, action: () => void): void {
  v.button('', left + panel.close.x, top + panel.close.y, panel.close.size, panel.close.size, action,
    { image: assets['close'], pressed: assets['close-pressed'] }).setData('label', '关闭');
}
