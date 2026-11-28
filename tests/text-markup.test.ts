import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { findUnexpectedMarkup, textRuns, typedIndex, typedLength, typedOffset, visibleIndex, TEXT_COLOR_CODES } from '../src/domain/text-markup.ts';
import { validateStoryPerformance } from '../src/application/story-performance-validation.ts';
import { layoutMarkupText } from '../src/ui/dialogue-text.ts';
import { plainText } from './support/story-fixtures.ts';

/** 选项面板的基础色（`src/ui/widgets.ts` 的 GOLD），$B 回到这里。 */
const CHOICE_GOLD = '#f3deb0';
const measure = (value: string): number => Array.from(value).length * 10;

test('native color codes map to the libgame palette and $B restores the window base color', () => {
  // 色表来自 libgame.so 的 0xbb9c8（X_TEXTCTRL_GetColorFromCode@0x144f3c）。
  assert.equal(TEXT_COLOR_CODES.A, '#bf0000'); assert.equal(TEXT_COLOR_CODES.R, '#ff0000');
  assert.equal(TEXT_COLOR_CODES.S, '#00b4ff'); assert.equal(TEXT_COLOR_CODES.G, '#808080');
  assert.deepEqual(textRuns('$R红$B普通'), [{ text: '红', color: '#ff0000' }, { text: '普通', color: '#ffffff' }]);
  // $B 回到调用方给的基础色，而不是色表里的黑色——对白框的字色不是白的。
  assert.deepEqual(textRuns('$R红$B普通', '#f5eedf'),
    [{ text: '红', color: '#ff0000' }, { text: '普通', color: '#f5eedf' }]);
});

test('explicit breaks and the $C color lock follow the native branches', () => {
  assert.deepEqual(textRuns('上&N下'), [{ text: '上\n下', color: '#ffffff' }]);
  assert.deepEqual(textRuns('上&P下'), [{ text: '上\n下', color: '#ffffff' }]);
  // &C 锁住紧接的那个颜色：后面的色码不再生效，第二个 &C 解锁并回到基础色。
  assert.deepEqual(textRuns('&C$R一直红$G还是红&C$G正常'),
    [{ text: '一直红还是红', color: '#ff0000' }, { text: '正常', color: '#808080' }]);
  // 相邻同色的片段合并成一段，免得画成一堆单字节点。
  assert.deepEqual(textRuns('$R甲乙$R丙'), [{ text: '甲乙丙', color: '#ff0000' }]);
});

test('visible text drops every control code and keeps the breaks', () => {
  assert.equal(plainText('$S凯恩$B大人。'), '凯恩大人。');
  assert.equal(plainText('有消息说那个$R女人$B从这个方向逃了。&N再让她跑了。'), '有消息说那个女人从这个方向逃了。\n再让她跑了。');
  assert.equal(plainText('$G（竟然在执行$R教团任务$G的时候睡着了）$B'), '（竟然在执行教团任务的时候睡着了）');
});

test('choice prompts keep native colors and never draw their control codes', () => {
  // 贝恩的付款选项：$S 蓝、$R 红，$B 回到选项面板的金色，控制码本身不进绘制文本。
  const prompt = '是否向$S贝恩$B支付$R钱$B来打听进入警卫哨所的方法吗？';
  const runs = layoutMarkupText(prompt, CHOICE_GOLD, 1000, measure).lines.flatMap(line => line.runs);
  assert.equal(runs.map(run => run.text).join(''), '是否向贝恩支付钱来打听进入警卫哨所的方法吗？');
  assert.ok(!runs.some(run => /[$&]/.test(run.text)), '控制码不显示给玩家');
  assert.equal(runs.find(run => run.text.includes('贝恩'))?.key, '#00b4ff');
  assert.equal(runs.find(run => run.text.includes('钱'))?.key, '#ff0000');
  assert.equal(runs.find(run => run.text.startsWith('来打听'))?.key, CHOICE_GOLD, '$B 回到选项基础色');
  assert.equal(runs.find(run => run.text.startsWith('是否向'))?.key, CHOICE_GOLD, '没写色码的文字保持原观感');
});

test('choice prompt breaks from &N stay inside their own colored line', () => {
  const lines = layoutMarkupText('$R第一行$B&N第二行', CHOICE_GOLD, 1000, measure).lines;
  assert.deepEqual(lines.map(line => line.runs.map(run => run.text).join('')), ['第一行', '第二行']);
  assert.equal(lines[0]!.runs[0]!.key, '#ff0000');
  assert.equal(lines[1]!.runs[0]!.key, CHOICE_GOLD);
  // 控制码不占宽度：同样的可见文字在窄宽度下仍按字符正常换行。
  const wrapped = layoutMarkupText('$R甲乙丙丁$B', CHOICE_GOLD, 15, measure);
  assert.equal(wrapped.lines.map(line => line.runs.map(run => run.text).join('')).join(''), '甲乙丙丁');
  assert.ok(wrapped.lines.length > 1);
});

test('visible offsets round-trip on every marked line of the real campaign', () => {
  // 逐字显示与分页都按可见字符推进，再换算回原文下标取子串。这条不变量一旦破了，
  // 打字机会停在半个控制码上、或者把 $ 显示出来。
  const campaign = JSON.parse(readFileSync(new URL('../public/content/campaign.json', import.meta.url), 'utf8'));
  const texts: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (node.type === 'dialogue' && typeof node.text === 'string') texts.push(node.text);
    Object.values(node).forEach(walk);
  };
  walk(campaign);
  const marked = texts.filter(text => /[$&][A-Z]/.test(text));
  assert.ok(marked.length > 1000, `带控制码的对白只有 ${marked.length} 条，内容可能没加载对`);
  for (const text of marked) {
    // 分页口径：可见文本连换行一起，和去掉控制码的结果逐字相同。
    const { text: visible, offsets } = visibleIndex(text);
    assert.equal(offsets.length, visible.length + 1, text);
    assert.equal(offsets.at(-1), text.length, text);
    assert.equal(plainText(text), visible, text);
    for (let index = 1; index < offsets.length; index++) assert.ok(offsets[index]! >= offsets[index - 1]!, text);

    // 逐字口径：换行不占进度。按「打出来的字数」取原文前缀，再数一遍必须还是这个数。
    const typed = typedIndex(text);
    assert.equal(typed.text, visible.replace(/\n/g, ''), text);
    assert.equal(typedLength(text), typed.text.length, text);
    for (const count of [0, 1, Math.floor(typed.text.length / 2), typed.text.length]) {
      const raw = text.slice(0, typedOffset(text, count));
      assert.equal(typedLength(raw), count, `${text} 进度 ${count}`);
      assert.equal(typedIndex(raw).text, typed.text.slice(0, count), `${text} 前缀 ${count}`);
    }
  }
});

test('findUnexpectedMarkup catches malformed $ and & tokens while allowing valid codes and explicit literal phrases', () => {
  assert.deepEqual(findUnexpectedMarkup('$R红字$B&N第二行&P翻页&C$G锁色&C'), []);
  assert.deepEqual(findUnexpectedMarkup('$Sscenario&Game Design$B'), []);
  assert.deepEqual(findUnexpectedMarkup('到&R东边$B'), ['&R']);
  assert.deepEqual(findUnexpectedMarkup('休息了）&B'), ['&B']);
  assert.deepEqual(findUnexpectedMarkup('小写&b和&r与数字&1与尾随&'), ['&b', '&r', '&1', '&']);
  assert.deepEqual(findUnexpectedMarkup('越界$Z小写$a数字$1尾随$'), ['$Z', '$a', '$1', '$']);
  // 控制码不能先剥离导致拼出白名单词组：先删白名单再删 $R 后，残留 &G 会被检出
  assert.deepEqual(findUnexpectedMarkup('scenario&$RGame Design'), ['&G']);
});

test('campaign dialogue, choices, instant messages, and quests contain no unresolved markup codes', () => {
  const campaign = JSON.parse(readFileSync(new URL('../public/content/campaign.json', import.meta.url), 'utf8'));
  const offenders: string[] = [];
  const check = (where: string, value: unknown): void => {
    if (typeof value !== 'string') return;
    const unexpected = findUnexpectedMarkup(value);
    if (unexpected.length) offenders.push(`${where}: ${unexpected.join(',')} in ${value}`);
  };
  const visitAction = (where: string, action: any): void => {
    if (action.type === 'parallel') {
      for (const child of action.actions ?? []) visitAction(where, child);
      return;
    }
    if (action.type === 'dialogue' || action.type === 'instant-message') {
      check(where, action.text);
    } else if (action.type === 'choice') {
      check(`${where}.prompt`, action.prompt);
      check(`${where}.description`, action.description);
      for (const option of action.options ?? []) {
        check(`${where}.option`, option.label);
        for (const line of option.lines ?? []) check(`${where}.option.line`, line.text);
      }
    }
  };
  for (const [scriptId, script] of Object.entries(campaign.scripts as Record<string, { nodes: any[] }>)) {
    for (const node of script.nodes) {
      for (let i = 0; i < (node.presentation ?? []).length; i++) {
        visitAction(`${scriptId}/${node.id}[${i}]`, node.presentation[i]);
      }
    }
  }
  for (const quest of campaign.quests ?? []) {
    check(`quest/${quest.id}.title`, quest.title);
    check(`quest/${quest.id}.description`, quest.description);
    check(`quest/${quest.id}.progressText`, quest.progressText);
    check(`quest/${quest.id}.completeText`, quest.completeText);
    for (let i = 0; i < (quest.goals ?? []).length; i++) check(`quest/${quest.id}.goal[${i}]`, quest.goals[i].label);
    for (let i = 0; i < (quest.targetChanges ?? []).length; i++) {
      check(`quest/${quest.id}.targetChanges[${i}].changedText`, quest.targetChanges[i].changedText);
      check(`quest/${quest.id}.targetChanges[${i}].interactText`, quest.targetChanges[i].interactText);
    }
  }
  assert.deepEqual(offenders, [], `存在未解析文本控制码：\n${offenders.join('\n')}`);

  // 回归：序章 event-0 与孤立的训练兵前置 event-158 原版笔误已修正为 $R / $B，职员表字面 & 保持原样。
  const ev0Line = campaign.scripts['event-0'].nodes[2].presentation.find(
    (a: any) => a.type === 'dialogue' && a.text.includes('影子丛林'),
  )?.text;
  assert.equal(ev0Line, '是的。卓拉德大人要您到$R东边$B的$S影子丛林$B里去找他。');
  assert.deepEqual(textRuns(ev0Line, '#f5eedf').find(run => run.text === '东边'), { text: '东边', color: '#ff0000' });

  const ev158Line = campaign.scripts['event-158'].nodes[0].presentation.find(
    (a: any) => a.type === 'dialogue' && a.text.includes('休息了'),
  )?.text;
  assert.equal(ev158Line, '$G（我也该回$R房间$G休息了...）$B');
  assert.equal(plainText(ev158Line), '（我也该回房间休息了...）');

  const creditsLine = campaign.scripts['event-559'].nodes[0].presentation.find(
    (a: any) => a.type === 'dialogue' && a.text.includes('scenario&Game Design'),
  )?.text;
  assert.ok(creditsLine && plainText(creditsLine).includes('scenario&Game Design'), '职员表字面英文 & 不应被破坏');
});

test('validateStoryPerformance rejects unresolved markup in dialogue, choices, parallel instant messages, and quests', () => {
  const world = JSON.parse(readFileSync(new URL('../public/content/world.json', import.meta.url), 'utf8'));
  const baseCampaign = {
    start: { map: world.maps[0].id, x: 16, y: 16, facing: 'south', actor: 'kiyan' },
    events: [],
    quests: [],
    scripts: {
      sample: {
        entry: 'n1',
        nodes: [{ id: 'n1', presentation: [], commands: [], exit: { type: 'end' } }],
      },
    },
  };

  const withDialogue = structuredClone(baseCampaign);
  withDialogue.scripts.sample.nodes[0]!.presentation.push({ type: 'dialogue', speaker: '凯恩', text: '测试&B' } as never);
  assert.throws(() => validateStoryPerformance(world, withDialogue as never), /未解析控制码/);

  const withChoice = structuredClone(baseCampaign);
  withChoice.scripts.sample.nodes[0]!.presentation.push({
    type: 'choice', prompt: '选择&R项', options: [{ value: 'a', label: '确认' }],
  } as never);
  assert.throws(() => validateStoryPerformance(world, withChoice as never), /未解析控制码/);

  const withParallelInstant = structuredClone(baseCampaign);
  withParallelInstant.scripts.sample.nodes[0]!.presentation.push({
    type: 'parallel', actions: [{ type: 'instant-message', text: '提示&b' }],
  } as never);
  assert.throws(() => validateStoryPerformance(world, withParallelInstant as never), /未解析控制码/);

  const withQuest = structuredClone(baseCampaign);
  withQuest.quests.push({
    id: 'q1', title: '测试', description: '去&R东边$B', progressText: '', completeText: '', goals: [],
  } as never);
  assert.throws(() => validateStoryPerformance(world, withQuest as never), /未解析控制码/);
});
