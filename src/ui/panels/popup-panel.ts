import type { UiSurface } from '../widgets.ts';
import { POPUP_FRAME } from '../shop-layout.ts';

export function drawPopupPanel(v: UiSurface, assets: Record<string, string>, width: number, height: number): void {
  const frame = POPUP_FRAME, { size, outer, inner } = frame.corner, horizontal = frame.horizontal, vertical = frame.vertical;
  v.image(assets['popup-corner-nw'], -outer, -outer, size, size);
  v.image(assets['popup-corner-ne'], width - inner, -outer, size, size);
  v.image(assets['popup-corner-sw'], -outer, height - inner, size, size);
  v.image(assets['popup-corner-se'], width - inner, height - inner, size, size);
  const span = width - inner * 2, reach = height - inner * 2;
  v.image(assets['popup-edge-horizontal'], horizontal.inset, horizontal.top, span, horizontal.height);
  v.image(assets['popup-edge-horizontal'], horizontal.inset, height + horizontal.bottom - horizontal.height, span, horizontal.height).setFlipY(true);
  v.image(assets['popup-edge-vertical'], vertical.left, vertical.top, vertical.width, reach);
  v.image(assets['popup-edge-vertical'], width + vertical.right - vertical.width, vertical.top, vertical.width, reach).setFlipX(true);
  v.rect(inner, inner, span, reach, 0x000000, 1);
}
