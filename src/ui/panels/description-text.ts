import type { DescriptionTextPart } from '../../domain/description-text.ts';
import { layoutDescriptionText } from '../description-text-layout.ts';
import { wrapText } from '../text-layout.ts';
import { DESCRIPTION_TEXT } from '../bag-layout.ts';
import type { MenuTextClip, MenuTextSpec, MenuTextWriter } from '../dom/menu-text.ts';
import { TEXT_COLORS } from '../text-style.ts';

const DEFAULT_LINE_SPACING = 5;

export interface DescriptionTextLayout {
  lines: { runs: { text: string; color?: string; x: number }[] }[];
  lineHeight: number;
  height: number;
}

export interface SurfaceHeightMeasurer {
  measureText?(text: string, size: number): number;
  text(value: string, x: number, y: number, width: number, size: number, color?: string): {
    readonly height: number;
    destroy(): void;
  };
}

export interface SurfaceTextMeasurer extends SurfaceHeightMeasurer {
  text(value: string, x: number, y: number, width: number, size: number, color?: string): {
    readonly height: number;
    readonly context: { measureText(text: string): number | { width: number } };
    destroy(): void;
  };
}

export function measureWrappedTextHeight(
  view: SurfaceHeightMeasurer,
  value: string,
  width: number,
  size: number,
  color?: string,
  spacing = DEFAULT_LINE_SPACING,
): number {
  if (typeof view.measureText === 'function') {
    const measureText = view.measureText.bind(view);
    const lines = width ? wrapText(value, width, part => measureText(part, size)) : value.split('\n');
    const lineHeight = size + spacing;
    return Math.max(1, lines.length) * lineHeight - spacing;
  }
  const probe = view.text(value, 0, 0, width, size, color);
  try {
    return probe.height;
  } finally {
    probe.destroy();
  }
}

export function withSurfaceTextMetrics<T>(
  view: SurfaceTextMeasurer,
  size: number,
  use: (measure: (text: string) => number, lineHeight: number) => T,
  spacing = DEFAULT_LINE_SPACING,
): T {
  if (typeof view.measureText === 'function') {
    const measureText = view.measureText.bind(view);
    return use(text => measureText(text, size), size + spacing);
  }
  const probe = view.text('测', 0, 0, 0, size);
  try {
    const measure = (text: string): number => {
      const result = probe.context.measureText(text);
      return typeof result === 'number' ? result : result.width;
    };
    return use(measure, probe.height + spacing);
  } finally {
    probe.destroy();
  }
}

export function layoutDescriptionTextForSurface(view: SurfaceTextMeasurer, parts: readonly DescriptionTextPart[],
  width: number, size: number): DescriptionTextLayout {
  if (!parts.length) return { lines: [], lineHeight: 0, height: 0 };
  return withSurfaceTextMetrics(view, size, (measure, lineHeight) => {
    const lines = layoutDescriptionText(parts, width, measure);
    return { lines, lineHeight, height: Math.max(0, lines.length * lineHeight - DEFAULT_LINE_SPACING) };
  });
}

export function writeDescriptionText(writer: MenuTextWriter, keyPrefix: string, layout: DescriptionTextLayout,
  x: number, y: number, width: number, size: number, scroll?: string, clip?: MenuTextClip): void {
  layout.lines.forEach((line, lineIndex) => line.runs.forEach((run, runIndex) => {
    writer.add({
      key: `${keyPrefix}-${lineIndex}-${runIndex}`,
      text: run.text,
      x: x + run.x,
      y: y + lineIndex * layout.lineHeight,
      // 每个色块只占它在该行里的剩余宽度，避免浏览器量字略宽时越过面板右缘。
      style: { size, color: run.color ?? DESCRIPTION_TEXT, width: Math.max(1, width - run.x),
        lineHeight: layout.lineHeight, wrap: 'word' },
      scroll,
      clip
    });
  }));
}

export interface AppendDescriptionTextOptions {
  readonly keyPrefix: string;
  readonly layout: Pick<DescriptionTextLayout, 'lines' | 'lineHeight'>;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly size: number;
  readonly scroll: string;
  readonly clip: MenuTextClip;
  readonly defaultColor?: string;
}

export function appendDescriptionTextSpecs(target: MenuTextSpec[], options: AppendDescriptionTextOptions): void {
  const { keyPrefix, layout, x, y, width, size, scroll, clip, defaultColor = TEXT_COLORS.white } = options;
  layout.lines.forEach((line, lineIndex) => line.runs.forEach((run, runIndex) => {
    target.push({
      key: `${keyPrefix}-${lineIndex}-${runIndex}`,
      text: run.text,
      x: x + run.x,
      y: y + lineIndex * layout.lineHeight,
      style: { size, color: run.color ?? defaultColor, width, lineHeight: layout.lineHeight, wrap: 'word' },
      scroll,
      clip,
    });
  }));
}
