import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Campaign } from '../src/domain/campaign.ts';
import { Session } from '../src/domain/session.ts';
import { StoryDirector, type StoryUI } from '../src/domain/story-director.ts';

const campaign = JSON.parse(readFileSync(new URL('../public/content/campaign.json', import.meta.url), 'utf8')) as Campaign;
const ui: StoryUI = { async dialogue() {}, async choice(_prompt, options) { return options[0]; }, async questPopup() {}, closeDialogue() {}, skipDialogue() {} };
const presentation = { begin() {}, async execute() {}, async finish() {}, async release() {} };

function countQuestReads(session: Session) {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), 'quests')!;
  let reads = 0;
  Object.defineProperty(session, 'quests', { configurable: true, get() { reads++; return descriptor.get!.call(session); } });
  return () => reads;
}

test('quest observation reuses the quest book version instead of re-reading every quest', () => {
  const session = new Session(campaign), director = new StoryDirector(campaign, session, ui, () => {}, presentation);
  const reads = countQuestReads(session);
  session.emit();
  const base = reads();
  for (let index = 0; index < 10; index++) session.emit();
  assert.equal(reads(), base);
  session.recordQuestFact('defeat', 'enemy-wolf-1', 'combat');
  assert.equal(reads(), base, '只推进事件序号时不重新采集任务');
  assert.equal(session.accept('grafton-mission'), true);
  const accepted = reads();
  session.recordQuestFact('defeat', 'enemy-earl-grafton-1', 'combat');
  assert.ok(reads() > accepted, '任务变化后应当重新采集');
  director.dispose();
});

function countBagReads(session: Session) {
  const bag = session.bag;
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(bag), 'counts')!;
  let reads = 0;
  Object.defineProperty(bag, 'counts', { configurable: true, get() { reads++; return descriptor.get!.call(bag); } });
  return () => reads;
}

test('inventory observation reuses the bag revision instead of recounting every emit', () => {
  const session = new Session(campaign), director = new StoryDirector(campaign, session, ui, () => {}, presentation);
  const reads = countBagReads(session);
  session.emit();
  const base = reads();
  for (let index = 0; index < 10; index++) session.emit();
  assert.equal(reads(), base);
  session.bag.add('rat-tail');session.emit();
  assert.ok(reads() > base, '背包变化后应当重新统计');
  director.dispose();
});

function countWorldCaptures(session: Session) {
  const world = session.storyWorld, original = world.captureState.bind(world);
  let reads = 0;
  world.captureState = () => { reads++; return original(); };
  return () => reads;
}

test('story observation reads choices and encounters without cloning the whole world', () => {
  const session = new Session(campaign), director = new StoryDirector(campaign, session, ui, () => {}, presentation);
  const captures = countWorldCaptures(session);
  session.emit();
  const base = captures();
  for (let index = 0; index < 10; index++) session.emit();
  assert.equal(captures(), base);
  director.dispose();
});

test('choice and encounter observation reuse their revisions', () => {
  const session = new Session(campaign), director = new StoryDirector(campaign, session, ui, () => {}, presentation);
  let choiceReads = 0, encounterReads = 0;
  const choiceCounts = session.choiceWriteCounts.bind(session);
  session.choiceWriteCounts = () => { choiceReads++; return choiceCounts(); };
  const encounterStatuses = session.storyWorld.encounterStatuses.bind(session.storyWorld);
  session.storyWorld.encounterStatuses = () => { encounterReads++; return encounterStatuses(); };

  session.emit();
  const choiceBase = choiceReads, encounterBase = encounterReads;
  for (let index = 0; index < 10; index++) session.emit();
  assert.equal(choiceReads, choiceBase, '没有选择写入时不再读取选择表');
  assert.equal(encounterReads, encounterBase, '遭遇没变时不再重建状态表');

  session.applyStoryCommands([{ type: 'choice', choice: 'route', value: 'north' }]);session.emit();
  assert.ok(choiceReads > choiceBase, '选择写入后重新读取');
  session.storyWorld.apply({ kind: 'encounter', encounter: { id: 'probe', map: 'forest', status: 'active', spawns: [] } });session.emit();
  assert.ok(encounterReads > encounterBase, '遭遇变化后重新读取');
  director.dispose();
});
