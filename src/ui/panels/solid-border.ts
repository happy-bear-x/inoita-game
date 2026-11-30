import type { UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';

/**
 * 原版 `UI_FillBorderRect @0x1438dc` 的像素几何（由四角 24×27 / 24×26 与横条 361×24 实测）：
 * - 四周外侧 4px 为柔和黑色外阴影，第 5px（索引 4）为 1px 纯黑外描边；
 * - 紧贴黑边内侧为 2px 金米色亮边 `#ae9b7c`（索引 5..6）；
 * - 内部纯色填充 `#695031`（原版尾调用 `GRPX_FillRect(..., 0xff315069)`）；
 * - 圆角圆心落在 `(x+24, y+24)`，因此内缩 5px 后的边框盒外半径恰好为 `24 - 5 = 19px`。
 */
const OUTER_INSET = 5;
const RIM_WIDTH = 2;
const BORDER_RADIUS = 19;
const FILL_COLOR = 0x695031;
const RIM_COLOR = '#ae9b7c';
const OUTER_SHADOW = '0 0 0 1px #000000, 0 0 4px 1px rgba(0, 0, 0, .95)';

/**
 * 实心圆角金边条，对应原版 `UI_FillBorderRect @0x1438dc`（人物页「能力点」、技能页「技能点」顶栏）。
 *
 * 原先用 4 块角图 + 2 块纵向拉伸的 24px 横条拼接：既漏掉了原版中段 `#695031` 填充、把带描边的
 * 横条拉变形造成四角错位台阶，又在 DOM 缩放容器下于多节点接缝处产生亚像素裂缝。
 * 改为单个 DOM 矢量圆角节点绘制，在任意尺寸与屏幕缩放倍率下完全无缝、无拉伸错位。
 */
export function drawSolidBorder(
  v: UiSurface,
  x: number,
  y: number,
  width: number,
  height: number,
): UiNode | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const inset = Math.min(OUTER_INSET, width / 2, height / 2);
  const innerWidth = Math.max(0, width - inset * 2);
  const innerHeight = Math.max(0, height - inset * 2);
  const radius = Math.min(BORDER_RADIUS, innerWidth / 2, innerHeight / 2);
  const node = v.rect(x + inset, y + inset, innerWidth, innerHeight, FILL_COLOR, 1);
  if (node.element?.style) {
    Object.assign(node.element.style, {
      boxSizing: 'border-box',
      border: `${RIM_WIDTH}px solid ${RIM_COLOR}`,
      borderRadius: `${radius}px`,
      boxShadow: OUTER_SHADOW,
    });
  }
  return node;
}
