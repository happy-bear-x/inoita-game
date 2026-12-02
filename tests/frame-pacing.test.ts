import assert from 'node:assert/strict';
import test from 'node:test';
import { measureRefreshRate, mergeRefreshRate, resolveFrameLimit } from '../src/application/frame-pacing.ts';

test('resolveFrameLimit 的 60 档在 60Hz 及转屏抖动区间统一用 90 上限，真高刷屏与低档按数值限帧', () => {
  assert.equal(resolveFrameLimit(60, 60), 90);
  assert.equal(resolveFrameLimit(60, 59.5), 90);
  // iOS 60Hz 屏转屏追帧偶发测出 ~66.5Hz 时，仍必须返回 90 避开 60 临界区。
  assert.equal(resolveFrameLimit(60, 66.5), 90);
  assert.equal(resolveFrameLimit(60, 71.5), 90);
  assert.equal(resolveFrameLimit(120, 60), 0);
  assert.equal(resolveFrameLimit(120, 120), 0);
  assert.equal(resolveFrameLimit(30, 30), 0);
  assert.equal(resolveFrameLimit(30, 60), 30);
  assert.equal(resolveFrameLimit(60, 75), 60);
  assert.equal(resolveFrameLimit(60, 90), 60);
  assert.equal(resolveFrameLimit(60, 120), 60);
  // 屏幕暂时只有 30Hz 时，90 仍高于屏幕节拍，实际还是跟着 30Hz 跑。
  assert.equal(resolveFrameLimit(60, 30), 90);
});

test('mergeRefreshRate 同步满额稳定的新刷新率（含 ProMotion 降回 60Hz），拒绝抖动与掉帧截断样本', () => {
  assert.equal(mergeRefreshRate(60, 120, 24), 120);
  // iOS ProMotion 开启低电量模式后满 24 帧稳定跑在 60Hz，必须回退到 60 以免卡在 limit=60 临界区。
  assert.equal(mergeRefreshRate(120, 60, 24, true), 60);
  // 因重度掉帧被 700ms 截断的不足额样本（如 30fps 只采到 20 帧）不能把高刷屏拉低。
  assert.equal(mergeRefreshRate(120, 30, 20, true), 120);
  assert.equal(mergeRefreshRate(120, 60, 12, true), 120);
  // 抖动失真或样本不足一律忽略。
  assert.equal(mergeRefreshRate(60, 120, 24, false), 60);
  assert.equal(mergeRefreshRate(120, 60, 24, false), 120);
  assert.equal(mergeRefreshRate(60, 120, 2), 60);
});

test('measureRefreshRate 取稳定 rAF 间隔的中位数，并丢弃转屏追帧忽快忽慢的污染样本', async () => {
  const measure = (interval: number): Promise<number> => {
    let clock = 0;
    return measureRefreshRate(callback => { clock += interval; callback(clock); });
  };
  assert.equal(await measure(1000 / 60), 60);
  assert.equal(await measure(1000 / 120), 120);

  // 模拟转屏排版后追帧（14ms 与 28ms 交替抖动，中位数虽偏离 16.67ms 但离散度超标），应回退默认 60Hz。
  const jitterIntervals = [14, 14.5, 28, 14.2, 29, 14.8, 27, 15, 30, 14.4, 26, 15];
  let clock = 0;
  let step = 0;
  const jitterHz = await measureRefreshRate(callback => {
    clock += jitterIntervals[step % jitterIntervals.length]!;
    step++;
    callback(clock);
  });
  assert.equal(jitterHz, 60);
});

test('measureRefreshRate 采样不足时按 60Hz 处理', async () => {
  assert.equal(await measureRefreshRate(() => {}), 60);
});
