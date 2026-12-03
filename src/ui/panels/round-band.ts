import type { UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';

const CORNER_RADIUS = 15;
const BAND_COLOR = 0x6f6f6f;
const FULL_STRENGTH = 100;

export interface RoundBandHole {
  x: number;
  y: number;
  width: number;
  height: number;
}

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
