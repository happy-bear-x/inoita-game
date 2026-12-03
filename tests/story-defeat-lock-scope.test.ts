import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import type { Campaign } from '../src/domain/campaign.ts';
import { Session } from '../src/domain/session.ts';
import { StoryDirector } from '../src/domain/story-director.ts';
import { GameUI } from '../src/ui/game-ui.ts';
import { buildTestWorldScene, loadWorldSceneClass } from './support/world-scene-fixture.ts';

const WorldScene = await loadWorldSceneClass();

const campaign = JSON.parse(readFileSync(new URL('../public/content/campaign.json', import.meta.url), 'utf8')) as Campaign;
const presentation = { begin() {}, async execute() {}, async finish() {}, async release() {} };
const spawn = (enemyId: string) => ({ id: 'killed:' + enemyId, enemyId, x: 0, y: 0 });
async function idle(director: StoryDirector): Promise<void> {
  for (let i = 0; i < 50; i++) { await tick(); if (!director.busy) return; }
  assert.fail('导演没有在有限调度次数内空闲');
}

function harness(content: Campaign = campaign) {
  const session = new Session(content), ui = new GameUI(), visible: Record<string, boolean | undefined> = {}, locks: boolean[] = [];
  ui.mode = 'game'; ui.ready = true;
  ui.dialogue = async () => {}; ui.choice = async (_prompt, options) => options[0]; ui.questPopup = async () => {};
  const counters = { resets: 0, stops: 0, idleAssignments: 0, pauses: [] as boolean[] };
  const view = (name: string) => ({ setVisible(value: boolean) { visible[name] = value; } });
  const overhead = view('overhead');
  const host = buildTestWorldScene(WorldScene, {
    app: { ui, suspended: false, session },
    player: { container: {} },
    movement: { stop() { counters.stops++; } },
    combat: { setPaused(value: boolean) { counters.pauses.push(value); }, hasHostileTarget: () => false },
    worldHud: {
      sync(state: { enabled: boolean; backgroundVisible: boolean }) {
        visible.stick = state.enabled;
        visible.controls = state.enabled;
        visible.minimap = state.backgroundVisible;
        visible.statusHud = state.backgroundVisible;
      },
      resetInput() {},
    },
    sceneOverrides: {
      get canControl() { return !ui.locked; },
      get canCombatControl() { return !ui.locked; },
      overheadStatus: overhead,
      refreshCombatTarget() {},
    },
  });
  ui.onStateChange = () => host.syncHud();
  ui.onResetInput = () => { counters.resets++; host.resetInput(); };
  const director = new StoryDirector(content, session, ui, locked => {
    locks.push(locked); ui.lock(locked, 'game'); if (locked) counters.idleAssignments++;
  }, presentation);
  host.syncHud();
  return { session, ui, director, locks, visible, counters };
}

test('syncHud tolerates the boot state before a session is installed', () => {
  const ui = new GameUI();
  ui.mode = 'menu'; ui.ready = false;
  const host = buildTestWorldScene(WorldScene, {
    loadingWorld: true,
    app: { ui, suspended: false, session: undefined },
    player: { container: {} },
    worldHud: { sync() {}, resetInput() {} },
    sceneOverrides: {
      canControl: false,
      sys: { isActive: () => false },
      overheadStatus: { setVisible() {} },
    },
  });
  assert.doesNotThrow(() => host.syncHud());
});

test('a defeat with no matching battle event leaves the input, the pose and the HUD untouched', async () => {
  const h = harness();
  assert.deepEqual(campaign.events.filter(event => event.source === 'battle' && event.key === 'defeat:enemy-wolf-1'), []);
  const beforeVisible = { ...h.visible };
  const factBefore = h.session.captureState().factSequences.find(([source]) => source === 'combat')?.[1] ?? 0;

  h.session.enemyDefeated(spawn('enemy-wolf-1'));

  assert.deepEqual(h.locks, []); assert.equal(h.ui.locked, false); assert.equal(h.director.busy, false);
  assert.deepEqual(h.visible, beforeVisible);
  await idle(h.director);
  assert.deepEqual(h.locks, []); assert.equal(h.ui.locked, false);
  assert.deepEqual(h.visible, beforeVisible);
  assert.deepEqual(h.counters, { resets: 0, stops: 0, idleAssignments: 0, pauses: [] });
  assert.deepEqual(h.director.runtime.snapshot().runs, []);

  const factAfter = h.session.captureState().factSequences.find(([source]) => source === 'combat')?.[1] ?? 0;
  assert.equal(factAfter, factBefore + 1);
  h.director.dispose();
});

for (const [enemy, event, previous] of [
  ['enemy-head-werewolf-1', 'event-61', 'quest-46'],
  ['enemy-zahad-kuruhatt-1', 'event-112', 'quest-123'],
]) test(`${event} still takes the lock exactly once and plays exactly once`, async () => {
  const trigger = campaign.events.find(candidate => candidate.id === event)!;
  assert.equal(trigger.key, 'defeat:' + enemy);
  const h = harness({ ...campaign, events: [trigger] });
  const battleMap = campaign.scripts[event].nodes.flatMap(node => node.presentation).find(action => action.type === 'stage')!.map;
  h.session.storyWorld.apply({ kind: 'travel', destination: { map: battleMap, x: 0, y: 0, facing: 'south' } });
  h.session.applyStoryCommands([{ type: 'quest', command: { type: 'accept', quest: previous } }]);

  h.session.enemyDefeated(spawn(enemy)); await idle(h.director);
  assert.deepEqual(h.locks, [true, false]);
  assert.equal(h.director.runtime.eventStatus(event), 'completed');
  assert.equal(h.director.busy, false); assert.equal(h.ui.locked, false);

  h.session.enemyDefeated(spawn(enemy)); await idle(h.director);
  assert.deepEqual(h.locks, [true, false]);
  h.director.dispose();
});

test('an unmatched defeat cannot release a story run that already holds the lock', async () => {
  const h = harness();
  let finish!: () => void;
  const running = h.director.run(() => new Promise<void>(resolve => { finish = resolve; }));
  await tick();
  assert.deepEqual(h.locks, [true]);

  h.session.enemyDefeated(spawn('enemy-wolf-1')); await tick(); await tick();
  assert.equal(h.director.busy, true); assert.equal(h.ui.locked, true); assert.deepEqual(h.locks, [true]);

  finish(); await running; await idle(h.director);
  assert.deepEqual(h.locks, [true, false]); assert.equal(h.ui.locked, false);
  h.director.dispose();
});
