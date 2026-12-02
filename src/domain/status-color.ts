export interface StatusColor { red: number; green: number; blue: number }

/** 受击闪白时把颜色通道整体提亮 1.5 倍。 */
const HIT_FLASH_BRIGHTNESS = 1.5;
/** 原版 GRP_SetGamma(50) 的权重：偏移项取 128，主项保留一半。 */
const GAMMA_OFFSET_WEIGHT = 128;
const GAMMA_MAIN_WEIGHT = 0.5;

/** 4×5 颜色矩阵：前三个通道各占一行，每行最后一列是该通道的平移量。 */
const MATRIX_COLUMNS = 5;
const MATRIX_TRANSLATION_COLUMN = 4;
/** R、G、B 三个通道的主对角列；第四个通道（透明度）不参与受击提亮。 */
const RGB_SCALE_COLUMNS = [0, 1, 2] as const;

/** 原版按 screen 运算叠加 RGB；每个逻辑帧循环到下一项。 */
export function statusColorMatrix(colors: readonly StatusColor[], logicalFrame: number, hitFlash = false, blackBackdrop = false): number[] {
  const color = colors[Math.max(0, logicalFrame) % colors.length]!;
  // add 与 screen 都以黑色为混合单位元（原版逐帧滤镜里加黑/滤色黑都等于原画面）。
  // 颜色矩阵必须保持 0 → 0，否则整块黑色背景会被抬成灰白色，受击闪白时表现为方形白块。
  // 普通层与正片叠底层没有这个单位元背景，继续用 screen + gamma 的原版语义。
  if (blackBackdrop) {
    const gain = hitFlash ? HIT_FLASH_BRIGHTNESS : 1;
    return [gain * (1 + color.red / 255), 0, 0, 0, 0,
      0, gain * (1 + color.green / 255), 0, 0, 0,
      0, 0, gain * (1 + color.blue / 255), 0, 0,
      0, 0, 0, 1, 0];
  }
  const matrix = [1 - color.red / 255, 0, 0, 0, color.red,
    0, 1 - color.green / 255, 0, 0, color.green,
    0, 0, 1 - color.blue / 255, 0, color.blue,
    0, 0, 0, 1, 0];
  // GRP_SetGamma(50): c + ((256-c)*128 >> 8), followed by buff coloring.
  if (hitFlash) for (const column of RGB_SCALE_COLUMNS) {
    const scale = column * MATRIX_COLUMNS + column;
    const offset = column * MATRIX_COLUMNS + MATRIX_TRANSLATION_COLUMN;
    matrix[offset] += GAMMA_OFFSET_WEIGHT * matrix[scale]; matrix[scale] *= GAMMA_MAIN_WEIGHT;
  }
  return matrix;
}
