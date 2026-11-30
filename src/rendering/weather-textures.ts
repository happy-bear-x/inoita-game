import Phaser from 'phaser';
import type { WeatherKind } from '../domain/content.ts';
import { WEATHER_SPECS } from '../domain/weather.ts';

/** 纯代码程序化天气纹理的全局键前缀；每个 Phaser 会话按需生成一次并跨图复用。 */
const WEATHER_TEXTURE_PREFIX = 'weather-proc:';

/** WebGL 常量（避免在 Node 无浏览器单测环境下依赖全局 WebGLRenderingContext）。 */
const GL_ONE = 0x0001;
const GL_DST_COLOR = 0x0306;
const GL_FUNC_ADD = 0x8006;

/** 每个 WebGL 渲染器只注册一次硬件颜色减淡混合模式（`dst * (1 + src)`）。 */
const colorDodgeBlendModes = new WeakMap<object, number>();

export interface ProceduralWeatherPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export function weatherTextureKey(kind: WeatherKind): string {
  return `${WEATHER_TEXTURE_PREFIX}${kind}`;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 固定种子的二维整数哈希，返回 `[0, 1)`，用于完全确定性的程序化噪声。 */
function hash2(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** 二维平滑值噪声（五次 Hermite 插值，避免网格折痕），返回 `[0, 1]`。 */
function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const v00 = hash2(ix, iy, seed);
  const v10 = hash2(ix + 1, iy, seed);
  const v01 = hash2(ix, iy + 1, seed);
  const v11 = hash2(ix + 1, iy + 1, seed);
  const top = v00 + (v10 - v00) * ux;
  const bottom = v01 + (v11 - v01) * ux;
  return top + (bottom - top) * uy;
}

/** 多倍频分形布朗运动（fBm），归一化到 `[0, 1]`。 */
function fbm(x: number, y: number, octaves: number, seed: number): number {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += amplitude * valueNoise2D(x * frequency, y * frequency, seed + octave * 31);
    norm += amplitude;
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

/** 贴近矩形边界 2 像素的安全包络，确保四周边缘像素严格归零、彻底无矩形接缝。 */
function edgeGuard(x: number, y: number, width: number, height: number): number {
  const dx = Math.min(x, width - 1 - x);
  const dy = Math.min(y, height - 1 - y);
  const d = Math.min(dx, dy);
  if (d <= 1) return 0;
  return smoothstep(1, 5, d);
}

function writeRgb(data: Uint8ClampedArray, offset: number, r: number, g: number, b: number): void {
  const rr = Math.max(0, Math.min(255, Math.round(r)));
  const gg = Math.max(0, Math.min(255, Math.round(g)));
  const bb = Math.max(0, Math.min(255, Math.round(b)));
  if (rr === 0 && gg === 0 && bb === 0) {
    data[offset] = 0; data[offset + 1] = 0; data[offset + 2] = 0; data[offset + 3] = 0;
    return;
  }
  // 写入不透明 RGB：在 ADD / SCREEN / DST_COLOR+ONE 混合下不受 WebGL 预乘 Alpha 影响。
  data[offset] = rr; data[offset + 1] = gg; data[offset + 2] = bb; data[offset + 3] = 255;
}

function writeMultiplyShadow(data: Uint8ClampedArray, offset: number, darkness: number): void {
  const alpha = Math.max(0, Math.min(255, Math.round(clamp01(darkness) * 255)));
  // Phaser 4 MULTIPLY 为 [DST_COLOR, ONE_MINUS_SRC_ALPHA]：纯黑 + alpha 精确等价于 dst * (1 - alpha)。
  data[offset] = 0; data[offset + 1] = 0; data[offset + 2] = 0; data[offset + 3] = alpha;
}

/** 颜色减淡（单层硬件 `dst * (1 + src')`）的源通道预映射：`s' = s / (1 - s)`。 */
function dodgeSingleChannel(s01: number): number {
  const clamped = Math.min(0.49, clamp01(s01));
  return (clamped / (1 - clamped)) * 255;
}

/** 颜色减淡（双层硬件 `dst * (1 + src')²`）的源通道预映射：`s' = sqrt(1 / (1 - s)) - 1`。 */
function dodgeDoubleChannel(s01: number): number {
  const clamped = Math.min(0.72, clamp01(s01));
  return (Math.sqrt(1 / (1 - clamped)) - 1) * 255;
}

/**
 * 纯代码程序化生成六种原版风格的环境雾与光影 RGBA 像素（不依赖 DOM 或 Phaser）。
 * 尺寸、轮廓、倾角与亮度范围逐项参照原版 `i_efx.dat`，并用平滑分形噪声消除 4bpp 色带。
 */
export function synthesizeWeatherPixels(kind: WeatherKind): ProceduralWeatherPixels {
  const { width, height } = WEATHER_SPECS[kind];
  const data = new Uint8ClampedArray(width * height * 4);

  if (kind === 'fog') {
    // 原版 type 0（197×159，SCREEN，水平漂移）：宽展不规则的卷云薄雾，中心柔和灰白（峰值 ~142，均亮 ~54）。
    const cx = width * 0.50;
    const cy = height * 0.50;
    const rx = width * 0.48;
    const ry = height * 0.45;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const guard = edgeGuard(x, y, width, height);
        if (guard <= 0) continue;
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const baseR = Math.hypot(nx, ny);
        if (baseR > 1.32) continue;
        // 低频轮廓扰动造出自然云瓣，避免规则椭圆感。
        const angle = Math.atan2(ny, nx);
        const lobe = (valueNoise2D(Math.cos(angle) * 1.6 + 3.1, Math.sin(angle) * 1.6 + 5.7, 101) - 0.5) * 0.28
          + (valueNoise2D(x * 0.024, y * 0.024, 137) - 0.5) * 0.18;
        const radial = 1 - smoothstep(0.28, 1.0, baseR + lobe);
        if (radial <= 0) continue;
        // 域扭曲 4 层 fBm 形成柔和流动的雾丝纹理。
        const wx = (fbm(x * 0.026, y * 0.026, 3, 211) - 0.5) * 28;
        const wy = (fbm(x * 0.026 + 7.3, y * 0.026 + 2.9, 3, 251) - 0.5) * 22;
        const cloud = fbm((x + wx) * 0.034, (y + wy) * 0.042, 4, 307);
        const wisps = 0.58 + 0.42 * smoothstep(0.15, 0.82, cloud);
        const coreBoost = 0.85 + 0.15 * (1 - smoothstep(0, 0.8, baseR));
        const intensity = clamp01(radial * wisps * coreBoost * guard);
        const luma = intensity * 146;
        writeRgb(data, (y * width + x) * 4, luma * 0.99, luma, luma * 0.99);
      }
    }
    return { width, height, data };
  }

  if (kind === 'cloud-shadow') {
    // 原版 type 5（145×114，MULTIPLY，水平漂移）：柔和多瓣云影，中心压暗约 54%（dst * 0.46）。
    const cx = width * 0.50;
    const cy = height * 0.50;
    const rx = width * 0.44;
    const ry = height * 0.43;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const guard = edgeGuard(x, y, width, height);
        if (guard <= 0) continue;
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const baseR = Math.hypot(nx, ny);
        if (baseR > 1.3) continue;
        const angle = Math.atan2(ny, nx);
        const lobe = (valueNoise2D(Math.cos(angle) * 1.5 + 1.9, Math.sin(angle) * 1.5 + 4.3, 401) - 0.5) * 0.26;
        const radial = 1 - smoothstep(0.22, 1.0, baseR + lobe);
        if (radial <= 0) continue;
        const texture = 0.76 + 0.24 * smoothstep(0.2, 0.85, fbm(x * 0.045, y * 0.045, 4, 449));
        const darkness = Math.pow(radial, 1.25) * texture * 0.55 * guard;
        writeMultiplyShadow(data, (y * width + x) * 4, darkness);
      }
    }
    return { width, height, data };
  }

  if (kind === 'sunbeam') {
    // 原版 type 2（97×140，ADD，静止）：从右上向左下斜射的暖金阳光束，内含多道柔和光丝。
    const cx = width * 0.50;
    const cy = height * 0.50;
    // 原版光束倾角约 25°（右上向左下倾斜）
    const angle = 25 * (Math.PI / 180);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const guard = edgeGuard(x, y, width, height);
        if (guard <= 0) continue;
        const dx = x - cx;
        const dy = y - cy;
        // u：垂直于光束轴（横向宽度）；v：沿光束方向（纵向长度）
        const u = dx * cosA + dy * sinA;
        const v = -dx * sinA + dy * cosA;
        const nu = u / 38;
        const nv = v / 63;
        const across = 1 - smoothstep(0.08, 1.05, Math.abs(nu) + (valueNoise2D(x * 0.04, y * 0.04, 509) - 0.5) * 0.16);
        const along = 1 - smoothstep(0.18, 1.05, Math.abs(nv) + (valueNoise2D(u * 0.08 + 4, v * 0.02, 541) - 0.5) * 0.18);
        if (across <= 0 || along <= 0) continue;
        // 沿光束平行的多道光缕（高频在 u，低频在 v）
        const streak1 = 0.5 + 0.5 * Math.cos(u * 0.25 - 0.35);
        const streak2 = valueNoise2D(u * 0.14 + 11.2, v * 0.018 + 3.7, 577);
        const rays = 0.62 + 0.22 * streak1 + 0.16 * streak2;
        const energy = clamp01(Math.pow(across, 1.2) * Math.pow(along, 1.15) * rays * guard);
        writeRgb(data, (y * width + x) * 4, energy * 144, energy * 140, energy * 112);
      }
    }
    return { width, height, data };
  }

  if (kind === 'sunspot') {
    // 原版 type 1（121×85，Color-Dodge，静止）：横向暖色林间柔光斑（峰值约 90/89/82）。
    const cx = width * 0.50;
    const cy = height * 0.50;
    const rx = width * 0.45;
    const ry = height * 0.44;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const guard = edgeGuard(x, y, width, height);
        if (guard <= 0) continue;
        const r = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (r >= 1) continue;
        const subtle = 0.94 + 0.06 * valueNoise2D(x * 0.06, y * 0.06, 613);
        const falloff = Math.pow(1 - r * r, 1.85) * subtle * guard;
        const sr = (falloff * 90) / 255;
        const sg = (falloff * 89) / 255;
        const sb = (falloff * 82) / 255;
        writeRgb(data, (y * width + x) * 4, dodgeSingleChannel(sr), dodgeSingleChannel(sg), dodgeSingleChannel(sb));
      }
    }
    return { width, height, data };
  }

  if (kind === 'lantern-glow') {
    // 原版 type 4（73×95，Color-Dodge 双层硬件叠加，静止）：竖向暖色柔光（峰值约 165/162/140）。
    const cx = width * 0.50;
    const cy = height * 0.50;
    const rx = width * 0.45;
    const ry = height * 0.45;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const guard = edgeGuard(x, y, width, height);
        if (guard <= 0) continue;
        const r = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (r >= 1) continue;
        const falloff = Math.pow(1 - r * r, 1.9) * guard;
        const sr = (falloff * 165) / 255;
        const sg = (falloff * 162) / 255;
        const sb = (falloff * 140) / 255;
        writeRgb(data, (y * width + x) * 4, dodgeDoubleChannel(sr), dodgeDoubleChannel(sg), dodgeDoubleChannel(sb));
      }
    }
    return { width, height, data };
  }

  // shade：原版 type 3（133×117，原版 Overlay s∈[73..128]，静止）：柔和不规则暗影斑块。
  const cx = width * 0.50;
  const cy = height * 0.50;
  const rx = width * 0.44;
  const ry = height * 0.44;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const guard = edgeGuard(x, y, width, height);
      if (guard <= 0) continue;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const baseR = Math.hypot(nx, ny);
      if (baseR > 1.25) continue;
      const angle = Math.atan2(ny, nx);
      const lobe = (valueNoise2D(Math.cos(angle) * 1.4 + 6.2, Math.sin(angle) * 1.4 + 2.4, 701) - 0.5) * 0.22;
      const radial = 1 - smoothstep(0.15, 1.0, baseR + lobe);
      if (radial <= 0) continue;
      const softness = 0.85 + 0.15 * fbm(x * 0.04, y * 0.04, 3, 733);
      const darkness = Math.pow(radial, 1.3) * softness * 0.36 * guard;
      writeMultiplyShadow(data, (y * width + x) * 4, darkness);
    }
  }
  return { width, height, data };
}

/**
 * 按需为当前 Phaser 会话创建并缓存程序化天气 `CanvasTexture`。
 * Phaser 4 在 WebGL 上下文丢失恢复时会自动重传 `CanvasTexture`，无需手动重绘。
 */
export function ensureWeatherTexture(scene: Phaser.Scene, kind: WeatherKind): string {
  const key = weatherTextureKey(kind);
  if (scene.textures.exists(key)) return key;
  const pixels = synthesizeWeatherPixels(kind);
  const texture = scene.textures.createCanvas(key, pixels.width, pixels.height);
  if (!texture) throw new Error(`无法创建环境天气纹理：${key}`);
  try {
    const context = texture.context;
    const imageData = typeof context.createImageData === 'function'
      ? context.createImageData(pixels.width, pixels.height)
      : { data: new Uint8ClampedArray(pixels.data.length), width: pixels.width, height: pixels.height };
    imageData.data.set(pixels.data);
    context.putImageData(imageData as ImageData, 0, 0);
    texture.refresh();
    return key;
  } catch (error) {
    if (scene.textures.exists(key)) scene.textures.remove(key);
    throw error;
  }
}

interface CustomBlendRenderer {
  gl?: { DST_COLOR?: number; ONE?: number; FUNC_ADD?: number };
  blendModes?: { func?: number[]; equation?: number | number[] }[];
  addBlendMode?(func: number[], equation: number): number;
}

/**
 * 解析硬件颜色减淡混合模式（`gl.blendFunc(gl.DST_COLOR, gl.ONE)`，`out = dst * (1 + src)`）。
 *
 * 注意：Phaser 4.2.1 的 `WebGLRenderer.addBlendMode` 存在返回值多减 1 的缺陷，
 * 这里直接取新压入的 `blendModes.length - 1` 并严格核验 `func` 与 `equation`，避免误用前一个或空槽位。
 */
export function resolveColorDodgeBlendMode(scene: Phaser.Scene): Phaser.BlendModes | number {
  const renderer = scene.game?.renderer as unknown as CustomBlendRenderer | undefined;
  if (!renderer || typeof renderer.addBlendMode !== 'function' || !Array.isArray(renderer.blendModes)) {
    return Phaser.BlendModes.ADD;
  }

  const dstColor = renderer.gl?.DST_COLOR ?? GL_DST_COLOR;
  const one = renderer.gl?.ONE ?? GL_ONE;
  const funcAdd = renderer.gl?.FUNC_ADD ?? GL_FUNC_ADD;
  const matches = (index: number): boolean => {
    const entry = renderer.blendModes?.[index];
    if (!entry || !Array.isArray(entry.func)) return false;
    if (entry.func[0] !== dstColor || entry.func[1] !== one) return false;
    if (Array.isArray(entry.equation)) return entry.equation[0] === funcAdd;
    if (typeof entry.equation === 'number') return entry.equation === funcAdd;
    return true;
  };

  const cached = colorDodgeBlendModes.get(renderer);
  if (cached !== undefined && matches(cached)) return cached;

  const beforeLength = renderer.blendModes.length;
  const returned = renderer.addBlendMode([dstColor, one], funcAdd);
  const pushedIndex = renderer.blendModes.length - 1;
  let resolved: number | undefined;
  if (pushedIndex >= beforeLength && matches(pushedIndex)) resolved = pushedIndex;
  else if (returned >= 0 && matches(returned)) resolved = returned;
  if (resolved === undefined) return Phaser.BlendModes.ADD;

  colorDodgeBlendModes.set(renderer, resolved);
  return resolved;
}
