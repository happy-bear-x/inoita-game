import type { RenderScale } from '../application/display-settings.ts';

export interface ControlViewport {
  width: number; height: number;
  insets: { left: number; right: number; top: number; bottom: number };
}

function element(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少界面元素：${id}`);
  return node;
}

/** 世界与画布坐标的参考尺寸。 */
export const GAME_WIDTH = 960;
export const GAME_HEIGHT = 640;
/**
 * CSS 界面缩放用的参考尺寸，与 `GAME_WIDTH/GAME_HEIGHT` 是两套不同基准
 * （3:2 与 5:3），不要互相替换。界面元素按它换算后再落到屏幕上。
 */
export const UI_UNIT_WIDTH = 800;
export const UI_UNIT_HEIGHT = 480;

/** 界面设计单位到屏幕 CSS 像素的倍率：侧边 HUD 按钮与电脑模式技能行共用。 */
export function uiUnitScale(width: number, height: number): number {
  return Math.min(width / UI_UNIT_WIDTH, height / UI_UNIT_HEIGHT);
}

/** 画框（可视区）的 CSS 矩形。DOM 图形、HUD 和文字统一按它换算，不按画布矩形。 */
export function frameRect(): { left: number; top: number; width: number; height: number } {
  const rect = element('game-frame').getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

export interface CanvasSceneViewport {
  readonly game: { readonly canvas: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } } };
  readonly scale: { readonly width: number; readonly height: number };
}

export interface CanvasGameViewport {
  readonly scale: { readonly width: number; readonly height: number; readonly zoom: number; resize(width: number, height: number): unknown; setZoom(zoom: number): unknown };
  readonly canvas: { readonly style: { imageRendering: string }; getBoundingClientRect(): { width: number } };
}

/** 将画框内的 CSS 矩形交给游戏画布，用于菜单动态角色和职业选择背景。 */
export function screenRectToCanvas(scene: CanvasSceneViewport, rect: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const frame = frameRect(), canvas = scene.game.canvas.getBoundingClientRect();
  const scaleX = scene.scale.width / Math.max(1, canvas.width), scaleY = scene.scale.height / Math.max(1, canvas.height);
  return {
    x: (frame.left + rect.x - canvas.left) * scaleX, y: (frame.top + rect.y - canvas.top) * scaleY,
    width: rect.width * scaleX, height: rect.height * scaleY
  };
}

let safeAreaRevision = 0;
let safeAreaCache: { revision: number; value: { left: number; right: number; top: number; bottom: number } } | undefined;

/** 设备安全区，单位为屏幕 CSS 像素。界面换算后使用，画布仍铺满窗口。 */
export function readSafeArea(): { left: number; right: number; top: number; bottom: number } {
  const cached = safeAreaCache;
  if (cached?.revision === safeAreaRevision) return cached.value;
  const safe = getComputedStyle(element('safe-area'));
  const value = {
    left: parseFloat(safe.paddingLeft) || 0, right: parseFloat(safe.paddingRight) || 0,
    top: parseFloat(safe.paddingTop) || 0, bottom: parseFloat(safe.paddingBottom) || 0
  };
  // 安卓横屏时画面已经以可视区顶边为起点；顶部按画面边缘排布，左右仍避开挖孔与手势区。
  const android = typeof globalThis.InotiaNative !== 'undefined'
    || (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent));
  if (android && globalThis.innerWidth > globalThis.innerHeight) value.top = 0;
  safeAreaCache = { revision: safeAreaRevision, value };
  return value;
}

/**
 * 按可视区摆放画布。`keepSize` 只跟随可视区的位置偏移，不按当前可视区重算尺寸：
 * 手机键盘弹出时可视区会变矮，但画布尺寸不能跟着缩，否则菜单会被重排；位置偏移
 * 仍要跟随，否则 iOS 为了露出输入框滚动可视区后，fixed 画布会整体上移。
 */
export function fitViewport(options?: { keepSize?: boolean }): void {
  const viewport = window.visualViewport;
  const frame = element('game-frame');
  Object.assign(frame.style, {
    left: `${viewport?.offsetLeft ?? 0}px`,
    top: `${viewport?.offsetTop ?? 0}px`
  });
  if (options?.keepSize) return;
  // 只有视口重建时安全区才可能变；布局每帧读取时直接复用这次测量。
  safeAreaRevision++;
  const width = Math.max(1, viewport?.width ?? innerWidth);
  const height = Math.max(1, viewport?.height ?? innerHeight);
  Object.assign(frame.style, { width: `${width}px`, height: `${height}px` });
}

/**
 * 按画面精度放大画布内部像素，再用 zoom 缩回画框 CSS 尺寸；地图镜头同步换算，
 * 视野仍按参考尺寸展开。实际倍率不超过本机 DPR。
 */
export function configureCanvas(game: CanvasGameViewport, renderScale: RenderScale = 1): void {
  const bounds = element('game-frame').getBoundingClientRect();
  const density = Math.min(renderScale, Math.max(1, window.devicePixelRatio || 1));
  const width = Math.max(1, Math.round(bounds.width * density));
  const height = Math.max(1, Math.round(bounds.height * density));
  const resized = game.scale.width !== width || game.scale.height !== height;
  if (resized) game.scale.resize(width, height);
  // resize 后画布 CSS 尺寸仍按旧 zoom 算；再用新 zoom 精确压回画框宽高。
  const zoom = bounds.width / width;
  if (resized || game.scale.zoom !== zoom) game.scale.setZoom(zoom);
  game.canvas.style.imageRendering = 'auto';
}
const WORLD_ZOOM_SCALE = 3;

/**
 * 地图镜头的缩放：世界倍率 × 画框内的等比缩放 × 画布像素与 CSS 像素的比例。
 * 画面精度提高后画布像素多于 CSS 像素，比例大于 1；镜头倍率相应放大，视野仍按画框 CSS 尺寸展开。
 */
export function worldZoom(scene: CanvasSceneViewport): number {
  const bounds = scene.game.canvas.getBoundingClientRect();
  const fit = Math.min(bounds.width / GAME_WIDTH, bounds.height / GAME_HEIGHT);
  return WORLD_ZOOM_SCALE * fit * scene.scale.width / Math.max(1, bounds.width);
}

/** 所有屏幕控件共用画框的 CSS 宽高和安全区。 */
export function controlViewport(): ControlViewport {
  const frame = frameRect();
  const safe = readSafeArea();
  return {
    width: frame.width,
    height: frame.height,
    insets: { left: safe.left, right: safe.right, top: safe.top, bottom: safe.bottom },
  };
}
