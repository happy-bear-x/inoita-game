import { textRuns, visibleIndex } from '../domain/text-markup.ts';
import { wrapText } from './text-layout.ts';
import { layoutKeyedText, type KeyedTextLine, type KeyedTextPart } from './quest-popup-layout.ts';

const LITERAL_NEWLINE_LENGTH = 1, MARKUP_NEWLINE_LENGTH = 2;

export interface DialogueTextLayout {
  lines: KeyedTextLine<string>[];
}

export function dialogueTextParts(value: string, base: string): KeyedTextPart<string>[] {
  const parts: KeyedTextPart<string>[] = [];
  for (const run of textRuns(value, base)) {
    const segments = run.text.split('\n');
    segments.forEach((segment, index) => {
      if (index) parts.push({ break: true });
      if (segment) parts.push({ text: segment, key: run.color });
    });
  }
  while (parts.length && 'break' in parts.at(-1)!) parts.pop();
  return parts;
}

export interface DialoguePage {
  text: string;
  end: number;
}

export function dialoguePages(value: string, options: { width: number; lines: number; measure: (text: string) => number }): DialoguePage[] {
  const { text, offsets } = visibleIndex(value);
  const pages: DialoguePage[] = [];
  let start = 0;
  let raw = 0;
  while (start < text.length || !pages.length) {
    while (start < text.length && text[start] === '\n') {
      raw = offsets[start] + (value[offsets[start]] === '\n' ? LITERAL_NEWLINE_LENGTH : MARKUP_NEWLINE_LENGTH);
      start++;
    }
    let end = start;
    while (end < text.length) {
      const next = end + 1;
      if (next > start && wrapText(text.slice(start, next), options.width, options.measure).length > options.lines) break;
      end = next;
    }
    if (end === start) end = Math.min(text.length, start + 1);
    const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
    pages.push({ text: value.slice(raw, offsets[last]), end: offsets[end] });
    raw = offsets[end];
    start = end;
  }
  return pages;
}

export function layoutMarkupText(value: string, base: string, width: number,
  measure: (text: string) => number): DialogueTextLayout {
  const lines = layoutKeyedText(dialogueTextParts(value, base), width, measure);
  return { lines };
}

/** 把一页对白排成带色片段；测量函数由调用方提供（浏览器的字体度量）。 */
export function layoutDialogueText(value: string, base: string, width: number,
  measure: (text: string) => number): DialogueTextLayout {
  return layoutMarkupText(value, base, width, measure);
}

export function revealedRuns(layout: DialogueTextLayout, revealed: number): KeyedTextLine<string>[] {
  let remaining = revealed;
  return layout.lines.map(line => {
    const runs = line.runs.map(run => {
      if (remaining <= 0) return { ...run, text: '' };
      const characters = Array.from(run.text);
      const shown = Math.min(characters.length, remaining);
      remaining -= shown;
      return { ...run, text: characters.slice(0, shown).join('') };
    });
    return { ...line, runs };
  });
}
