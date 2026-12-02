/** 概率按千分比记录：1000 必定成功；其余对 1–999 的随机整数做严格小于比较。 */
const CERTAIN_CHANCE_PER_THOUSAND = 1000;
const CHANCE_ROLL_MAX = 999;

/** 原版概率骰：把 [0,1) 的随机值映射成 1–999。调用方统一用 `roll < threshold` 判定成败。 */
export function nativeChanceRoll(randomValue: number): number {
  return Math.floor(randomValue * CHANCE_ROLL_MAX) + 1;
}

export function passesChanceThreshold(threshold: number, random: () => number = Math.random): boolean {
  return threshold === CERTAIN_CHANCE_PER_THOUSAND || nativeChanceRoll(random()) < threshold;
}
