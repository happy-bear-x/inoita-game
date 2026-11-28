/**
 * 原版文本控制码。原版实际有两套文本控件，共用同一套 `$A`..`$Y` 色表：
 *
 * - `X_TEXTCTRL_CreateImgString@0x144914`（任务窗、物品/技能说明、选项、即时提示）：
 *   解析 `$A`..`$Y`（色表在 `libgame.so` `0xbb9c8`，由 `X_TEXTCTRL_GetColorFromCode@0x144f3c`
 *   读取；原生按 ABGR 存像素，这里已转成 `#rrggbb`）、`$B`（复位控件基础色）、`&N`（换行）、
 *   `&C`（色段锁）。见 [任务弹窗的原生绘制](../../../work/findings/quest-popup-ui-2026-10-10.md)。
 * - `TEXTCTRL2_LineProcess@0x1da778` + `TEXTCTRL2_Process@0x1da514`（剧情对话框 `EVTSYSTEM_Process`）：
 *   同样解析 `$A`..`$Y`（`$B` 从 `[x19+0x30]` 恢复控件基础色）与 `&C`（色段锁）、`&N`（换行），
 *   并明确处理 `&P`（`0x50`：分页开关开启时返回 `2` 强制分页，否则返回 `1` 换行；复刻在单框内
 *   按换行排版）；对**其余任意 `&A`..`&Z`** 会直接消费 2 字符并返回 `0xff` 断行，不会把 `&B`/`&R`
 *   画到屏幕上。
 *
 * 复刻版只把真正有语义的 `$[A-Y]` 与 `&[NPC]` 解释为控制码（不吞掉英文词组中的字面 `&`，
 * 如通关职员表 `scenario&Game Design`）；原版剧本里误把 `$B`/`$R` 敲成 `&B`/`&R` 的笔误直接在
 * `public/content/campaign.json` 源头修正，并由 `findUnexpectedMarkup` 在内容校验与测试阶段守卫，
 * 杜绝未解析控制码漏到玩家屏幕上。
 *
 * 与物品／技能说明的关系：那边在**导出阶段**就把同样这些码解析成 `{text,color}` 段写进内容
 * （`work/tools/game_content/description_text.py`，同一张色表）。剧情对白在运行期解释，
 * 因为 `campaign.json` 的对白是一整串可跳过的文本流，跳过与逐字显示都按字符推进。
 */
export const TEXT_COLOR_CODES: Readonly<Record<string, string>> = {
  A: '#bf0000', C: '#00ff00', D: '#000000', E: '#000000', F: '#000000', G: '#808080',
  H: '#000000', I: '#000000', J: '#000000', K: '#000000', L: '#0012c8', M: '#4eff00',
  N: '#000000', O: '#ff6c00', P: '#ff00c0', Q: '#bd9e6b', R: '#ff0000', S: '#00b4ff',
  T: '#7878ff', U: '#000000', V: '#9c00ff', W: '#ffffff', X: '#000000', Y: '#fcff00',
};

interface TextRun { text: string; color: string }

const CODE = /(\$[A-Y]|&[NPC]|\n)/g;

/** 内容文本里明确属于英文词组字面 `&` 而非控制码的片段（目前仅通关职员表一处）。 */
const LITERAL_AMPERSAND_PHRASES = ['scenario&Game Design'] as const;

/** 返回文本中残留的未解析控制码（先剥离白名单字面词组再剥离合法 `$[A-Y]`、`&[NPC]`）。 */
export function findUnexpectedMarkup(value: string): string[] {
  let remaining = value ?? '';
  for (const phrase of LITERAL_AMPERSAND_PHRASES) remaining = remaining.replaceAll(phrase, '');
  remaining = remaining.replace(CODE, '');
  return remaining.match(/\$[A-Za-z0-9]?|&[A-Za-z0-9]?/g) ?? [];
}

/** 基础色缺省为白色——任务窗口的口径；对白框要传自己的字色。 */
const DEFAULT_BASE = '#ffffff';

/** 把一段原版文本切成带颜色的片段；换行以 `\n` 落在片段文本里。 */
export function textRuns(value: string, base: string = DEFAULT_BASE): TextRun[] {
  const runs: TextRun[] = [];
  let color = base, locked = false, lockNext = false;
  const push = (text: string): void => {
    if (!text) return;
    const previous = runs.at(-1);
    if (previous && previous.color === color) previous.text += text;
    else runs.push({ text, color });
  };
  for (const token of (value ?? '').split(CODE)) {
    if (!token) continue;
    if (token === '&C') {
      if (locked) { locked = false; color = base; }
      else lockNext = true;
      continue;
    }
    if (token[0] === '$' && token.length === 2) {
      if (!locked) color = token === '$B' ? base : TEXT_COLOR_CODES[token[1]];
      if (lockNext) { locked = true; lockNext = false; }
      continue;
    }
    push(token === '&N' || token === '&P' ? '\n' : token);
  }
  return runs;
}

/**
 * 可见文本，以及每个可见字符在原文里的起始下标；末尾多一项，指向原文长度。
 * 分页与逐字显示都按可见字符计，控制码不占宽度、也不该被显示。
 */
export function visibleIndex(value: string): { text: string; offsets: number[] } {
  const characters: string[] = [], offsets: number[] = [];
  let raw = 0;
  for (const token of (value ?? '').split(CODE)) {
    if (!token) continue;
    const start = raw; raw += token.length;
    if (token === '&N' || token === '&P') { characters.push('\n'); offsets.push(start); continue; }
    if (token === '&C' || token[0] === '$' && token.length === 2) continue;
    // 同一段里的字符下标各不相同，按 UTF-16 长度逐个推进。
    let offset = start;
    for (const character of Array.from(token)) { characters.push(character); offsets.push(offset); offset += character.length; }
  }
  offsets.push(raw);
  return { text: characters.join(''), offsets };
}

/**
 * 逐字显示用的文本与下标：显式换行**不计**进度。
 *
 * 换行是排版断行，从画第一笔起就摆好了位置，不该像打字一样一个个敲出来；
 * 所以它既不算可见字数，也不会让打字机在换行处停一拍。
 */
export function typedIndex(value: string): { text: string; offsets: number[] } {
  const characters: string[] = [], offsets: number[] = [];
  let raw = 0;
  for (const token of (value ?? '').split(CODE)) {
    if (!token) continue;
    const start = raw; raw += token.length;
    if (token === '&N' || token === '&P' || token === '\n') continue;
    if (token === '&C' || token[0] === '$' && token.length === 2) continue;
    let offset = start;
    for (const character of Array.from(token)) { characters.push(character); offsets.push(offset); offset += character.length; }
  }
  offsets.push(raw);
  return { text: characters.join(''), offsets };
}

export function typedLength(value: string): number {
  return typedIndex(value).text.length;
}

/** 打完第 `count` 个字之后，原文的下标位置。 */
export function typedOffset(value: string, count: number): number {
  const { offsets } = typedIndex(value);
  return offsets[Math.max(0, Math.min(count, offsets.length - 1))];
}
