export const CHANGELOG_LAYOUT = {
  canvas: { width: 1200, height: 640 },
  panel: { x: 38, y: 40, width: 1124, height: 560 },
  scroll: { x: 296, y: 160, width: 810, height: 370 },
  versions: { x: 94, y: 160, width: 178, height: 370, rowHeight: 68, buttonHeight: 58 },
  titleY: 126,
  close: { size: 67, right: 44, top: 50 },
  textSize: 24,
  entryGap: 26,
  overscan: 320,
} as const;

export interface ChangelogMetrics {
  offsets: number[];
  total: number;
}

export function changelogMetrics(heights: readonly number[], gap: number = CHANGELOG_LAYOUT.entryGap): ChangelogMetrics {
  const offsets: number[] = [];
  let total = 0;
  heights.forEach((height, index) => {
    offsets.push(total);
    total += Math.max(1, height);
    if (index < heights.length - 1) total += gap;
  });
  return { offsets, total };
}

export function changelogVisibleRange(offsets: readonly number[], heights: readonly number[],
  scrollTop: number, viewportHeight: number, overscan: number = CHANGELOG_LAYOUT.overscan): { first: number; last: number } {
  if (!heights.length) return { first: 0, last: -1 };
  const top = scrollTop - overscan, bottom = scrollTop + viewportHeight + overscan;
  let first = 0;
  while (first < heights.length && offsets[first]! + heights[first]! <= top) first++;
  let last = first - 1;
  for (let index = first; index < heights.length; index++) {
    if (offsets[index]! >= bottom) break;
    last = index;
  }
  return { first, last };
}
