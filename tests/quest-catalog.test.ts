import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseCampaign } from '../src/application/content-validation.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import type { QuestProgress } from '../src/domain/quest-book.ts';
import {
  buildQuestCatalog,
  projectQuestCatalog,
  type QuestCatalogGroup,
} from '../src/debug/quest-catalog.ts';

const campaign = parseCampaign(JSON.parse(readFileSync(
  new URL('../public/content/campaign.json', import.meta.url), 'utf8',
))) as Campaign;
const index = buildQuestCatalog(campaign);

function progress(
  status: QuestProgress['status'],
  goals: Record<string, number> = {},
  completedCycles = status === 'completed' ? 1 : 0,
): QuestProgress {
  return { status, goals, cycle: 0, completedCycles };
}

function shape(catalog: QuestCatalogGroup[]): [string, string[]][] {
  return catalog.map(group => [group.definition.id, group.entries.map(entry => entry.quest.id)]);
}

test('catalog contains all 230 groups and all 487 quests exactly once', () => {
  const catalog = projectQuestCatalog(index, new Map());
  assert.equal(catalog.length, campaign.questGroups.length);
  assert.equal(catalog.length, 230);

  const ids = catalog.flatMap(group => group.entries.map(entry => entry.quest.id));
  assert.equal(ids.length, 487);
  assert.equal(new Set(ids).size, 487);
  assert.deepEqual(new Set(ids), new Set(campaign.quests.map(quest => quest.id)));
  assert.deepEqual(
    new Set(catalog.map(group => group.definition.id)),
    new Set(campaign.questGroups.map(group => group.id)),
  );
});

test('catalog starts with the opening main group and keeps the opening chapters in story order', () => {
  const catalog = projectQuestCatalog(index, new Map());
  assert.equal(catalog[0].definition.id, 'native-group-2');
  assert.equal(catalog[0].definition.title, '刺杀格里普顿伯爵');
  assert.equal(catalog[0].kind, 'main');
  assert.deepEqual(catalog[0].entries.map(entry => entry.quest.id), ['grafton-mission']);

  const at = (id: string): number => catalog.findIndex(group => group.definition.id === id);
  const opening = ['native-group-2', 'native-group-4', 'native-group-5', 'native-group-6', 'native-group-8', 'native-group-14'];
  const indexes = opening.map(at);
  assert.deepEqual(indexes, [...indexes].sort((left, right) => left - right), '开场主线按剧情事件先后排列');
});

test('side groups stay interleaved at their story position instead of being appended', () => {
  const catalog = projectQuestCatalog(index, new Map());
  const at = (id: string): number => catalog.findIndex(group => group.definition.id === id);
  const side = at('native-group-12');
  const before = at('native-group-6');
  const after = at('native-group-14');

  assert.ok(before < side && side < after, `${before} < ${side} < ${after}`);
  assert.equal(catalog[before].kind, 'main');
  assert.equal(catalog[after].kind, 'main');
  assert.equal(catalog[side].definition.title, '坤特的狼狗');
  assert.equal(catalog[side].kind, 'side');
  assert.deepEqual(catalog[side].entries.map(entry => entry.quest.id), ['quest-18']);
  assert.ok(side < catalog.length - 1, '支线组不能全部排在目录末尾');
});

test('side groups follow the main quest that unlocks them instead of their data position', () => {
  const catalog = projectQuestCatalog(index, new Map());
  const at = (id: string): number => catalog.findIndex(group => group.definition.id === id);

  // 中级融合器的数据在第 341 位，但主线“行踪不明的雷顿”一完成就能接。
  assert.ok(at('native-group-37') < at('native-group-250') && at('native-group-250') < at('native-group-38'));
  // 女妖的笑声从第 455 位提到“前往村里的医院”之后。
  assert.ok(at('native-group-166') < at('native-group-223') && at('native-group-223') < at('native-group-167'));
  // 政变从第 462 位提到“峡谷的烽火台”之后。
  assert.ok(at('native-group-95') < at('native-group-227') && at('native-group-227') < at('native-group-235'));
});

test('eventless side groups stay after the side groups they depend on', () => {
  const catalog = projectQuestCatalog(index, new Map());
  const at = (title: string): number => catalog.findIndex(group => group.definition.title === title);
  assert.ok(at('女人的心理') < at('皮肤保养'));
});

test('the rescue group follows story order and journal-hidden battle quests remain visible', () => {
  const catalog = projectQuestCatalog(index, new Map());

  const battle = catalog.find(group => group.definition.id === 'native-group-100');
  assert.ok(battle);
  assert.deepEqual(battle.entries.map(entry => entry.quest.id), ['quest-218']);
  assert.equal(battle.entries[0].hidden, true);
  assert.equal(battle.entries[0].internal, false);
  assert.equal(battle.summary.hidden, 1);
  assert.equal(battle.summary.journalVisible, 0);

  const rescue = catalog.find(group => group.definition.id === 'native-group-7');
  assert.ok(rescue);
  assert.deepEqual(rescue.entries.map(entry => entry.quest.title), ['潜入艾伦尼城', '艾伦尼士兵的奇袭', '单独潜入', '逃出艾伦尼城']);
  assert.equal(rescue.summary.journalVisible, 4);

  const at = (id: string): number => catalog.findIndex(group => group.definition.id === id);
  assert.ok(at('native-group-30') < at('native-group-7') && at('native-group-7') < at('native-group-16'),
    '组位置取组内最早任务，不取 questIds[0]');
});

test('entries keep each group questIds order forward', () => {
  for (const group of projectQuestCatalog(index, new Map())) {
    assert.deepEqual(
      group.entries.map(entry => entry.quest.id),
      group.definition.questIds,
      group.definition.id,
    );
  }
});

test('side groups resolve the latest referenced main group as their story anchor', () => {
  const catalog = projectQuestCatalog(index, new Map());

  const logue = catalog.find(group => group.definition.id === 'native-group-59');
  assert.ok(logue);
  assert.equal(logue.definition.title, '洛格的订单');
  assert.equal(logue.definition.kind, 'side');
  assert.equal(logue.anchorMainGroupTitle, '修理次元之门');
  const anchorGroup = campaign.questGroups.find(group => group.title === logue.anchorMainGroupTitle);
  assert.equal(anchorGroup?.id, 'native-group-17');
  assert.equal(anchorGroup?.kind, 'main');

  const hunter = catalog.find(group => group.definition.id === 'native-group-104');
  assert.ok(hunter);
  assert.equal(hunter.definition.title, '猎手的遗物');
  // 同时依赖“获得鑫迪的药”和“碍事的卡娜”，取剧情中更晚的那个。
  assert.equal(hunter.anchorMainGroupTitle, '碍事的卡娜');
  const wolf = catalog.find(group => group.definition.title === '坤特的狼狗')!;
  assert.equal(wolf.anchorMainGroupTitle, '孤立的格鲁曼');
  const earlier = campaign.quests.findIndex(quest => quest.id === 'quest-195');
  const later = campaign.quests.findIndex(quest => quest.id === 'quest-215');
  assert.ok(later > earlier);
});

test('projecting new statuses updates entries and summaries without changing order', () => {
  const lockedCatalog = projectQuestCatalog(index, new Map());
  const lockedOrder = shape(lockedCatalog);
  const lockedOpening = lockedCatalog.find(group => group.definition.id === 'native-group-2')!;
  assert.equal(lockedOpening.entries[0].status, 'locked');
  assert.equal(lockedOpening.entries[0].progress.goals.objective, 0);
  assert.equal(lockedOpening.summary.completed, 0);
  assert.equal(lockedOpening.ready, false);
  assert.equal(lockedOpening.current, false);

  const activeCatalog = projectQuestCatalog(index, new Map([
    ['grafton-mission', progress('active', { objective: 0 })],
    ['quest-39', progress('active')],
  ]));
  assert.deepEqual(shape(activeCatalog), lockedOrder);

  const activeOpening = activeCatalog.find(group => group.definition.id === 'native-group-2')!;
  assert.equal(activeOpening.entries[0].status, 'active');
  assert.equal(activeOpening.summary.active, 1);
  assert.equal(activeOpening.summary.completed, 0);
  assert.equal(activeOpening.current, true);

  const activeRescue = activeCatalog.find(group => group.definition.id === 'native-group-7')!;
  assert.equal(activeRescue.entries.find(entry => entry.quest.id === 'quest-39')?.status, 'active');
  assert.equal(activeRescue.summary.active, 1);
  assert.equal(activeRescue.current, true);

  const readyCatalog = projectQuestCatalog(index, new Map([
    ['grafton-mission', progress('ready', { objective: 1 })],
  ]));
  assert.deepEqual(shape(readyCatalog), lockedOrder);
  const readyOpening = readyCatalog.find(group => group.definition.id === 'native-group-2')!;
  assert.equal(readyOpening.entries[0].status, 'ready');
  assert.equal(readyOpening.ready, true);
  assert.equal(readyOpening.current, true);

  const completedCatalog = projectQuestCatalog(index, new Map([
    ['grafton-mission', progress('completed', { objective: 1 })],
  ]));
  assert.deepEqual(shape(completedCatalog), lockedOrder);
  const completedOpening = completedCatalog.find(group => group.definition.id === 'native-group-2')!;
  assert.equal(completedOpening.entries[0].status, 'completed');
  assert.equal(completedOpening.summary.completed, 1);
  assert.equal(completedOpening.ready, false);
  assert.equal(completedOpening.current, false);
});
