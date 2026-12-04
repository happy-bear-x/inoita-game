import type Phaser from 'phaser';

/**
 * Phaser 4 内部未导出字段适配器（Adapter Pattern）。
 *
 * 将 Phaser 4.2.1 类型声明缺失或未公开的运行时字段访问统一收口于此模块，
 * 避免业务渲染层四处散落 `as unknown as` 双重强转。
 * 仅使用 `import type Phaser`，保证 Node 无浏览器单测可直接加载。
 */

export interface PhaserRendererInternals {
  on?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
  contextLost?: boolean;
  gl?: Pick<WebGLRenderingContext, 'isContextLost' | 'getParameter' | 'MAX_TEXTURE_SIZE' | 'MAX_RENDERBUFFER_SIZE'> & {
    DST_COLOR?: number;
    ONE?: number;
    FUNC_ADD?: number;
  };
  blendModes?: { func?: number[]; equation?: number | number[] }[];
  addBlendMode?(func: number[], equation: number): number;
}

export interface PhaserLoaderMultiFile {
  readonly state?: number;
  readonly files?: Phaser.Loader.File[];
}

function readObjectProp(target: unknown, key: string): unknown {
  if (!target || typeof target !== 'object') return undefined;
  return Reflect.get(target, key);
}

/** 读取场景底层渲染器的扩展事件、WebGL 上下文与自定义混合模式接口。 */
export function phaserRendererInternals(scene: Phaser.Scene): PhaserRendererInternals | undefined {
  const renderer: unknown = scene.game?.renderer;
  if (!renderer || typeof renderer !== 'object') return undefined;
  return renderer as PhaserRendererInternals;
}

/**
 * 读取 Arcade 物理世界当前尚未消耗的帧余量（毫秒）。
 * Phaser 未公开该字段；同一场景换幕或换图后新建移动世界时，用它与物理时钟对齐。
 */
export function arcadeWorldElapsed(world: Phaser.Physics.Arcade.World): number {
  const elapsed = readObjectProp(world, '_elapsed');
  return typeof elapsed === 'number' ? elapsed : 0;
}

/** 读取场景显示列表子节点数组（用于纹理退役时的可见引用扫描）。 */
export function sceneDisplayList(scene: Phaser.Scene): readonly unknown[] | undefined {
  const list = readObjectProp(scene.children, 'list');
  return Array.isArray(list) ? list : undefined;
}

/** 读取 TextureManager 反向挂载的 Phaser.Game 实例。 */
export function textureManagerGame(textures: Phaser.Textures.TextureManager): Phaser.Game | undefined {
  const game = readObjectProp(textures, 'game');
  return game && typeof game === 'object' ? (game as Phaser.Game) : undefined;
}

/**
 * 检查已有动画的任意帧是否因贴图页被退役而失去 `frame.texture` 引用。
 * 供角色动画、伤害数字动画与图集特效动画统一复用。
 */
export function hasStaleAnimationFrames(animation: Phaser.Animations.Animation | undefined): boolean {
  if (!animation) return false;
  if (!animation.frames.length) return true;
  for (const frame of animation.frames) {
    const textureFrame = readObjectProp(frame, 'frame');
    if (textureFrame && typeof textureFrame === 'object' && !readObjectProp(textureFrame, 'texture')) {
      return true;
    }
  }
  return false;
}

/** 读取 Loader 文件内部状态码（Phaser 未导出该数值字段类型）。 */
export function loaderFileState(file: object | undefined): number | undefined {
  const state = readObjectProp(file, 'state');
  return typeof state === 'number' ? state : undefined;
}

/** 读取图集/多文件加载项所属的父级 MultiFile 对象。 */
export function loaderMultiFile(file: Phaser.Loader.File): PhaserLoaderMultiFile | undefined {
  const parent = readObjectProp(file, 'multiFile');
  return parent && typeof parent === 'object' ? (parent as PhaserLoaderMultiFile) : undefined;
}

/** 在 Node 测试环境中取消定时器对事件循环的保活引用；浏览器中安全空操作。 */
export function unrefOptionalTimer(timer: ReturnType<typeof setTimeout>): void {
  const unref = readObjectProp(timer, 'unref');
  if (typeof unref === 'function') (unref as () => void).call(timer);
}
