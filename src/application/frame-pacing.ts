/**
 * 帧率上限换算：玩家选的是「想要的帧率」，Phaser 要的是「限帧阈值」。
 *
 * Phaser 的限帧器只在累计时间越过 1000 / 上限 毫秒时才交付一帧，并把不足一帧的
 * 余量直接丢掉。阈值等于屏幕刷新率时，单帧耗时只要比 16.7 毫秒慢一点点，累积时间
 * 就反复差一丁点过不去，画面会成规律地跳到一半（实测刷新 54 次只交付 34 帧）。
 * 所以选的帧率够得着屏幕时，不再把阈值设成和屏幕一样：60 档改用 90 的数值上限，
 * 比 60Hz 高，保证每个 rAF 都能过阈值；30 档仍交给屏幕节拍（limit 0）。
 *
 * 这个判断依赖刷新率量得准。高刷屏在启动初期可能仍按 60Hz 回调，量到的值会偏低，
 * 把 120Hz 屏上的 60 上限误判成「90 上限」；所以游戏跑起来后要补测，并且只采纳
 * 样本足够且更高的结果。
 */

const NEAR_VSYNC_HZ = 2;
/** 真实高刷屏最低物理档位为 75/90/120Hz；60Hz 屏转屏追帧抖动（如 66.5Hz）必须继续走 90 安全上限，防踩进 60 限帧临界区。 */
const SIXTY_HIGH_REFRESH_MIN_HZ = 72;
const SIXTY_NEAR_VSYNC_LIMIT = 90;
const DEFAULT_REFRESH_HZ = 60;
const SAMPLE_COUNT = 24;
const MAX_SAMPLE_MS = 700;
const FALLBACK_WAIT_MS = 1200;
/** 少于这个数量的采样不足以判断刷新率。 */
const MIN_SAMPLES = 6;
/** 有效采样允许的最大相对四分位离散度；超出说明处于转屏排版或卡顿追帧期，丢弃不用。 */
const MAX_RELATIVE_IQR = 0.2;
/** 允许稳定重测回调下调刷新率的最低有效节拍（避免将 30 帧重度卡顿误判为屏幕切低刷）。 */
const MIN_DOWNGRADE_REFRESH_HZ = DEFAULT_REFRESH_HZ - NEAR_VSYNC_HZ;
/** 刷新率的合理范围；超出说明采样被加载卡顿或前后台切换污染，丢弃不用。 */
const MIN_PLAUSIBLE_REFRESH_HZ = 20;
const MAX_PLAUSIBLE_REFRESH_HZ = 300;

/**
 * 把玩家选的帧率换算成 Phaser 的 `fps.limit`；0 表示跟随屏幕刷新率。
 *
 * `refreshHz` 必须是屏幕实际生效的刷新率，不是玩家请求的帧率：实际值只用来决定
 * 「用高一档的数值上限」还是「按数值限帧」。请求 30 时如果误传 30 而不是实际的 60，
 * 这里会返回 0，页面反而按 60 跑；请求 60 时误传 60 而不是实际的 120，会返回 90，
 * 页面跑到 90 左右。
 *
 * 60 档贴近屏幕（含 60Hz 屏偶发追帧测出 ~66Hz）时统一返回 90 而不是 60：60Hz 屏上
 * 90 高于屏幕节拍，每个 rAF 都能过阈值，画面仍是 60 帧，同时避开 `limit = 60` 临界区。
 */
export function resolveFrameLimit(chosen: number, refreshHz: number): number {
  if (chosen === 60) {
    return refreshHz >= SIXTY_HIGH_REFRESH_MIN_HZ ? 60 : SIXTY_NEAR_VSYNC_LIMIT;
  }
  return chosen + NEAR_VSYNC_HZ < refreshHz ? chosen : 0;
}

function sortedCopy(values: readonly number[]): number[] {
  return values.slice().sort((a, b) => a - b);
}

function medianSorted(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function isStableIntervals(sorted: readonly number[], med: number): boolean {
  if (sorted.length < MIN_SAMPLES || !(med > 0)) return false;
  const q1 = sorted[Math.floor(sorted.length * 0.25)]!;
  const q3 = sorted[Math.floor((sorted.length - 1) * 0.75)]!;
  return (q3 - q1) / med <= MAX_RELATIVE_IQR;
}

function evaluateIntervals(intervals: readonly number[]): { hz: number; stable: boolean } {
  if (intervals.length < MIN_SAMPLES) return { hz: DEFAULT_REFRESH_HZ, stable: false };
  const sorted = sortedCopy(intervals);
  const med = medianSorted(sorted);
  const hz = 1000 / med;
  if (!Number.isFinite(hz) || hz < MIN_PLAUSIBLE_REFRESH_HZ || hz > MAX_PLAUSIBLE_REFRESH_HZ) {
    return { hz: DEFAULT_REFRESH_HZ, stable: false };
  }
  const stable = isStableIntervals(sorted, med);
  return { hz: stable ? Math.round(hz * 2) / 2 : DEFAULT_REFRESH_HZ, stable };
}

interface RefreshMeasurement {
  hz: number;
  samples: number;
  stable: boolean;
}

/**
 * 量屏幕刷新率：连续记录 rAF 间隔，取中位数并校验四分位稳定性。最多等约 0.7 秒；
 * 页面不可见、浏览器不给 rAF 或处于转屏追帧抖动期时标记为不可信并按 60 处理。
 */
function measureRefreshRateSample(
  schedule: (callback: (time: number) => void) => void,
): Promise<RefreshMeasurement> {
  return new Promise(resolve => {
    const intervals: number[] = [];
    let first = 0, last = 0, done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const evaluated = evaluateIntervals(intervals);
      resolve({
        hz: evaluated.hz,
        samples: intervals.length,
        stable: evaluated.stable,
      });
    };
    const timer = setTimeout(finish, FALLBACK_WAIT_MS);
    const tick = (time: number): void => {
      if (done) return;
      if (!first) first = time;
      if (last) intervals.push(time - last);
      last = time;
      if (intervals.length >= SAMPLE_COUNT || time - first >= MAX_SAMPLE_MS) finish();
      else schedule(tick);
    };
    // 第一拍只用来取起点；启动时的 rAF 时间戳不一定从 0 开始。
    schedule(time => {
      if (done) return;
      first = last = time;
      schedule(tick);
    });
  });
}

/** 只取刷新率数值，采样细节留给需要判断可信度的调用方。 */
export function measureRefreshRate(
  schedule: (callback: (time: number) => void) => void = callback => { requestAnimationFrame(callback); },
): Promise<number> {
  return measureRefreshRateSample(schedule).then(measurement => measurement.hz);
}

let measuredRefreshHz = DEFAULT_REFRESH_HZ;
let measuredSamples = 0;

/**
 * 合并一次测量：仅采纳样本充足且间隔稳定的结果。
 * - 启动初期可能按 60Hz 回调，后来量到 120Hz 时上调；
 * - iOS ProMotion 开启低电量模式或切外接屏后，若满额 24 帧稳定跑在 >=58Hz 的新节拍，允许同步下调，
 *   避免屏幕已降回 60Hz 却仍沿用旧 120Hz 导致 `fps.limit = 60` 踩进临界区；
 * - 因重度卡顿被 0.7s 上限截断的不足额采样（<24 帧）只升不降，防把掉帧误判成低刷屏。
 */
export function mergeRefreshRate(current: number, measured: number, samples: number, stable = true): number {
  if (!stable || samples < MIN_SAMPLES) return current;
  if (samples >= SAMPLE_COUNT && measured >= MIN_DOWNGRADE_REFRESH_HZ) return measured;
  return Math.max(current, measured);
}

/** 补测刷新率；样本不足或抖动失真的结果不覆盖已有值。量完之前按 60Hz 处理。 */
export async function detectRefreshRate(): Promise<number> {
  const measurement = await measureRefreshRateSample(callback => { requestAnimationFrame(callback); });
  if (measurement.stable && measurement.samples >= MIN_SAMPLES) measuredSamples = measurement.samples;
  measuredRefreshHz = mergeRefreshRate(measuredRefreshHz, measurement.hz, measurement.samples, measurement.stable);
  return measuredRefreshHz;
}

/** 样本够多才算真的量到了；页面启动时在后台会让 rAF 不跑，需要在恢复可见后补测。 */
export function refreshRateKnown(): boolean {
  return measuredSamples >= MIN_SAMPLES;
}

/** 最近一次测到的刷新率；没测过是 60。 */
export function currentRefreshRate(): number {
  return measuredRefreshHz;
}

/**
 * 壳选好显示模式后直接告诉页面屏幕刷新率，比页面自己重测更可靠。
 * 从 120Hz 切到 60Hz 时如果还按旧的 120 换算，60 上限会踩进限帧器临界区。
 */
export function setRefreshRate(hz: number): void {
  if (!Number.isFinite(hz) || hz < MIN_PLAUSIBLE_REFRESH_HZ || hz > MAX_PLAUSIBLE_REFRESH_HZ) return;
  measuredRefreshHz = Math.round(hz * 2) / 2;
  measuredSamples = SAMPLE_COUNT;
}
