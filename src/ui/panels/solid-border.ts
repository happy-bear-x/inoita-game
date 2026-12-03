import type { UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';

const OUTER_INSET = 5;
const RIM_WIDTH = 2;
const BORDER_RADIUS = 19;
const FILL_COLOR = 0x695031;
const RIM_COLOR = '#ae9b7c';
const OUTER_SHADOW = '0 0 0 1px #000000, 0 0 4px 1px rgba(0, 0, 0, .95)';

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
