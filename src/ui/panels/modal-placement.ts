import type { MenuTextOcclude, MenuTextPoint, MenuTextSpec } from '../dom/menu-text.ts';
import type { UiSurface } from '../widgets.ts';
import { frameRect } from '../viewport.ts';

export type PlaceModal = (width:number, height:number) => void;

export const MENU_CANVAS_WIDTH = 1024;
export const MENU_CANVAS_HEIGHT = 640;
export const MENU_FRAME_MODAL_WIDTH = 718;
export const MENU_FRAME_MODAL_HEIGHT = 415;

export function centerModal(modal: UiSurface, parent: UiSurface, width: number, height: number): void {
  const matrix = parent.root.getWorldTransformMatrix();
  const position = matrix.transformPoint((parent.width - width) / 2, (parent.height - height) / 2);
  modal.root.setSize(width,height).setPosition(position.x, position.y).setScale(matrix.scaleX, matrix.scaleY);
}

export function surfaceScreenPoint(surface: Pick<UiSurface, 'root'>, x: number, y: number): MenuTextPoint {
  const matrix = surface.root.getWorldTransformMatrix();
  const point = matrix.transformPoint(x, y);
  return { x: point.x, y: point.y, scale: matrix.scaleX };
}

function surfacePointToTarget(
  source: Pick<UiSurface, 'root'>,
  target: Pick<UiSurface, 'root'>,
  x: number,
  y: number,
): { x: number; y: number } {
  const world = source.root.getWorldTransformMatrix().transformPoint(x, y);
  const targetMatrix = target.root.getWorldTransformMatrix();
  const origin = targetMatrix.transformPoint(0, 0);
  return { x: (world.x - origin.x) / (targetMatrix.scaleX || 1), y: (world.y - origin.y) / (targetMatrix.scaleY || 1) };
}

export function modalOcclusionRect(
  modal: Pick<UiSurface, 'root'>,
  target: Pick<UiSurface, 'root'>,
  width: number,
  height: number,
  pad = 0,
): MenuTextOcclude {
  const start = surfacePointToTarget(modal, target, 0, 0);
  const end = surfacePointToTarget(modal, target, width, height);
  return { left: start.x - pad, top: start.y - pad, right: end.x + pad, bottom: end.y + pad };
}

export function bandOcclusionRect(
  modal: Pick<UiSurface, 'root'>,
  target: Pick<UiSurface, 'root'>,
  band: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  edge: number,
): MenuTextOcclude {
  const start = surfacePointToTarget(modal, target, band.left, band.top - edge);
  const end = surfacePointToTarget(modal, target, band.left + band.width, band.top + band.height + edge);
  return { left: start.x, top: start.y, right: end.x, bottom: end.y };
}

export function transformModalTextSpec(
  spec: MenuTextSpec,
  modal: Pick<UiSurface, 'root'>,
  target: Pick<UiSurface, 'root'>,
): MenuTextSpec {
  const point = surfacePointToTarget(modal, target, spec.x, spec.y);
  const clip = spec.clip
    ? {
        top: surfacePointToTarget(modal, target, 0, spec.clip.top).y,
        bottom: surfacePointToTarget(modal, target, 0, spec.clip.bottom).y,
      }
    : undefined;
  return { ...spec, x: point.x, y: point.y, clip };
}

export function screenCoverage(surface: UiSurface):{left:number;top:number;width:number;height:number} {
  const matrix = surface.root.getWorldTransformMatrix(), frame = frameRect();
  const scaleX = matrix.scaleX || 1, scaleY = matrix.scaleY || 1;
  const origin = matrix.transformPoint(0, 0);
  return {left:-origin.x / scaleX, top:-origin.y / scaleY,
    width:frame.width / scaleX, height:frame.height / scaleY};
}
