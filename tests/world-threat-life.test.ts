import assert from 'node:assert/strict';
import test from 'node:test';
import { CombatThreatSystem, type CombatThreatActor } from '../src/domain/combat-threat-system.ts';
import { loadBattleCatalog } from './support/combat-test-harness.ts';
import { createTestWorldCombat } from './support/world-combat-fixture.ts';

test('host actor departure clears the current enemy target without deleting its third-party threat', async () => {
  const actor = (id: string, team: string): CombatThreatActor => ({
    id,
    team,
    active: true,
    level: 1,
    tracksThreat: team === 'hostile',
    sightRangeUnits: 10,
    position: { x: 0, y: 0 },
    bounds: { x: 0, y: 0, width: 8, height: 8 },
  });
  const actors = new Map([actor('player', 'party'), actor('departing', 'party'), actor('watcher', 'hostile')].map(value => [value.id, value]));
  let current: string | undefined = 'departing';
  const threat = new CombatThreatSystem({
    actor: id => actors.get(id),
    actors: () => [...actors.values()],
    currentTarget: () => current,
    logicTick: () => 1,
    generationRate: () => 1000,
    reductionRate: () => 0,
    normalDamage: () => ({ physical: 10, magic: 0 }),
    tauntSource: () => undefined,
    applyTaunt: () => {},
  });
  threat.restoreState({
    entries: [
      { ownerId: 'watcher', sourceId: 'departing', score: 100, updatedTick: 1 },
      { ownerId: 'watcher', sourceId: 'player', score: 80, updatedTick: 1 },
      { ownerId: 'departing', sourceId: 'player', score: 20, updatedTick: 1 },
    ],
  });
  actors.delete('departing');
  threat.removeActor('departing');
  current = undefined;
  assert.deepEqual(threat.captureState().entries, [{ ownerId: 'watcher', sourceId: 'player', score: 80, updatedTick: 1 }]);
  assert.equal(threat.select('watcher', current), 'player');

  const catalog = loadBattleCatalog();
  const shin = catalog.enemies.find(entry => entry.id === 'enemy-shin-1')!;
  const pawn = catalog.enemies.find(entry => entry.id === 'enemy-hell-s-pawn-1')!;
  const quietWatcher = { ...shin, behavior: { ...shin.behavior, aggression: 'none' as const } };
  const quietSummon = { ...pawn, actor: { ...pawn.actor, clips: shin.actor.clips }, behavior: { ...pawn.behavior, aggression: 'none' as const } };
  const battleCatalog = {
    ...catalog,
    enemies: catalog.enemies.map(entry => (entry.id === quietWatcher.id ? quietWatcher : entry.id === quietSummon.id ? quietSummon : entry)),
  };
  const world = await createTestWorldCombat({ battleCatalog });
  const departing = world.roster.placeEnemy(quietSummon.id, 80, 64);
  departing.summonedBy = 'player';
  const watcher = world.roster.placeEnemy(quietWatcher.id, 96, 64);
  await world.combat.start();
  const saved = world.combat.captureState();
  saved.summonGroups = [['player', [departing.key]]];
  saved.threat.entries = [
    { ownerId: watcher.key, sourceId: departing.key, score: 100, updatedTick: world.session.combatTick },
    { ownerId: watcher.key, sourceId: 'player', score: 80, updatedTick: world.session.combatTick },
    { ownerId: departing.key, sourceId: 'player', score: 20, updatedTick: world.session.combatTick },
  ];
  await world.combat.restoreState(saved);
  world.combat.removeEnemy(departing.key);
  const after = world.combat.captureState().threat.entries;
  assert.ok(after.some(entry => entry.ownerId === watcher.key && entry.sourceId === 'player' && entry.score === 80));
  assert.equal(after.some(entry => entry.ownerId === departing.key || entry.sourceId === departing.key), false);

  const stateWithFallen = world.combat.captureState();
  stateWithFallen.threat.entries = [
    { ownerId: watcher.key, sourceId: 'player', score: 3000, updatedTick: world.session.combatTick },
  ];
  await world.combat.restoreState(stateWithFallen);
  world.hero.setHealth(10);
  world.combat.reviveMember('player');
  assert.equal(
    world.combat.captureState().threat.entries.some(entry => entry.sourceId === 'player'),
    false,
  );
  world.combat.destroy();
});

test('a defeated party member is removed from the threat ledger before the next taunt can count it', async () => {
  const world = await createTestWorldCombat();
  await world.combat.start();
  const state = world.combat.captureState();
  state.threat.entries = [
    { ownerId: 'enemy', sourceId: 'player', score: 3000, updatedTick: world.session.combatTick },
  ];
  await world.combat.restoreState(state);

  world.hero.setHealth(0);

  assert.equal(
    world.combat.captureState().threat.entries.some(entry => entry.ownerId === 'player' || entry.sourceId === 'player'),
    false,
  );
  world.combat.destroy();
});
