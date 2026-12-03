function fitLength(chars: readonly string[], from: number, width: number, measure: (text: string) => number): number {
  let low = from + 1, high = chars.length, best = from + 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (measure(chars.slice(from, middle).join('')) <= width) { best = middle; low = middle + 1; }
    else high = middle - 1;
  }
  return best;
}

function wrapParagraph(chars: readonly string[], width: number, measure: (text: string) => number): string[] {
  if (!chars.length) return [''];
  const lines: string[] = [];
  let start = 0;
  while (start < chars.length) {
    const end = fitLength(chars, start, width, measure);
    lines.push(chars.slice(start, end).join(''));
    start = end;
  }
  return lines;
}

export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) lines.push(...wrapParagraph(Array.from(paragraph), width, measure));
  return lines;
}
