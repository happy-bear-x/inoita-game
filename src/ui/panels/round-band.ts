import type { UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';

/** 圆角半径，与原版 `UI_FillRoundRect @0x1434d4` 四角 15×15 灰圆角件一致。 */
const CORNER_RADIUS = 15;
/** 原版填充色 RGB(111,111,111)。 */
const BAND_COLOR = 0x6f6f6f;
/** 强度按百分比给出，100 表示完全不透明。 */
const FULL_STRENGTH = 100;

export interface RoundBandHole {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 压暗的圆角带，对应原版 `UI_FillRoundRect @0x1434d4`（人物属性行与队伍页底带）。
 *
 * 原版用 4 块 15×15 纯灰圆角贴图加 5 块 `RGB(111,111,111)` 矩形拼九宫格；在 DOM 缩放容器下，
 * 半透明（如 50%）多块拼接会在接缝处产生重影亮线或亚像素透底缝。这里改为单个圆角矩形节点，
 * 零内部接缝；带挖空区时，贯通式挖空拆成两块互不接触的外圆角端帽，其余情况用轴对齐 `evenodd`
 * 路径在单节点上挖空。
 */
export function drawRoundBand(
  v: UiSurface,
  x: number,
  y: number,
  width: number,
  height: number,
  strength: number,
  hole?: RoundBandHole,
): void {
  if (width <= 0 || height <= 0) return;
  const alpha = Math.max(0, Math.min(1, strength / FULL_STRENGTH));
  if (alpha <= 0) return;
  const radius = Math.min(CORNER_RADIUS, width / 2, height / 2);

  if (hole) {
    const l = Math.max(0, Math.min(width, hole.x - x));
    const r = Math.max(0, Math.min(width, hole.x + hole.width - x));
    const t = Math.max(0, Math.min(height, hole.y - y));
    const b = Math.max(0, Math.min(height, hole.y + hole.height - y));
    if (l < r && t < b) {
      if (l === 0 && r === width && t === 0 && b === height) return;
      if (t === 0 && b === height) {
        if (l > 0) styleRounded(v.rect(x, y, l, height, BAND_COLOR, alpha), `${radius}px 0 0 ${radius}px`);
        if (r < width) styleRounded(v.rect(x + r, y, width - r, height, BAND_COLOR, alpha), `0 ${radius}px ${radius}px 0`);
        return;
      }
      if (l === 0 && r === width) {
        if (t > 0) styleRounded(v.rect(x, y, width, t, BAND_COLOR, alpha), `${radius}px ${radius}px 0 0`);
        if (b < height) styleRounded(v.rect(x, y + b, width, height - b, BAND_COLOR, alpha), `0 0 ${radius}px ${radius}px`);
        return;
      }
      const node = styleRounded(v.rect(x, y, width, height, BAND_COLOR, alpha), `${radius}px`);
      if (node.element?.style) {
        node.element.style.clipPath =
          `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 ${t}px, ${l}px ${t}px, ${l}px ${b}px, ${r}px ${b}px, ${r}px ${t}px, 0 ${t}px)`;
      }
      return;
    }
  }

  styleRounded(v.rect(x, y, width, height, BAND_COLOR, alpha), `${radius}px`);
}

function styleRounded(node: UiNode, borderRadius: string): UiNode {
  if (node.element?.style) node.element.style.borderRadius = borderRadius;
  return node;
}
