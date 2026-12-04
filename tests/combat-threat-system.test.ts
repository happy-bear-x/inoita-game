import test from 'node:test';
import assert from 'node:assert/strict';
import { CombatThreatSystem, type CombatThreatActor, type CombatThreatPort } from '../src/domain/combat-threat-system.ts';

const actor = (id: string, team = 'party', values: Partial<CombatThreatActor> = {}): CombatThreatActor => ({
  id,
  team,
  position: { x: 0, y: 0 },
  bounds: { x: -8, y: -8, width: 16, height: 16 },
  active: true,
  level: 5,
  sightRangeUnits: 8,
  tracksThreat: team === 'hostile',
  ...values,
});

function fixture(roster: CombatThreatActor[]) {
  const actors = new Map(roster.map(value => [value.id, value]));
  const current = new Map<string, string>(), taunts = new Map<string, string>();
  const generation = new Map<string, number>(), reduction = new Map<string, number>();
  const normal = new Map<string, { physical: number; magic: number }>();
  const summonOwners = new Map<string, string>();
  const tanks = new Set<string>();
  const events: string[] = [];
  let tick = 1;
  const port: CombatThreatPort = {
    actor: id => actors.get(id),
    actors: () => [...actors.values()],
    currentTarget: id => current.get(id),
    logicTick: () => { events.push('tick'); return tick; },
    generationRate: id => { events.push(`generation:${id}`); return generation.get(id) ?? 1000; },
    reductionRate: id => { events.push(`reduction:${id}`); return reduction.get(id) ?? 0; },
    normalDamage: id => { events.push(`normal:${id}`); return normal.get(id) ?? { physical: 17, magic: 23 }; },
    tauntSource: id => taunts.get(id),
    applyTaunt: (source, target) => { events.push(`taunt:${source}:${target}`); taunts.set(target, source); },
    summonOwner: id => summonOwners.get(id),
    isTank: id => tanks.has(id),
    combatStarted: id => events.push(`combat:${id}`),
  };
  const system = new CombatThreatSystem(port);
  const score = (owner: string, source: string) =>
    system.captureState().entries.find(entry => entry.ownerId === owner && entry.sourceId === source)?.score;
  return {
    system, actors, current, taunts, generation, reduction, normal, summonOwners, tanks, events, port, score,
    setTick: (value: number) => { tick = value; },
  };
}

test('positive damage uses 6-unit rectangle gap threshold before source rates and retains reflected or periodic sources', () => {
  const f = fixture([actor('hero'), actor('near', 'hostile', { position: { x: 64, y: 0 } }), actor('far', 'hostile', { position: { x: 72, y: 0 } })]);
  f.generation.set('hero', 1500);
  f.reduction.set('hero', 500);
  f.system.damage('hero', 'near', 7);
  f.system.damage('hero', 'far', 7);
  assert.equal(f.score('near', 'hero'), 5);
  assert.equal(f.score('far', 'hero'), 4);
  f.system.damage('near', 'far', 20);
  assert.equal(f.score('far', 'near'), 20);
  assert.equal(f.system.has('near', 'far'), false);
});

test('damage ignores zero, negative and immune results, but inactivity alone does not reject AddDamage', () => {
  const f = fixture([actor('hero'), actor('enemy', 'hostile')]);
  for (const damage of [0, -1]) f.system.damage('hero', 'enemy', damage);
  f.actors.get('enemy')!.states = ['damage-immune'];
  f.system.damage('hero', 'enemy', 100);
  f.system.damage('missing', 'enemy', 100);
  f.system.damage('hero', 'missing', 100);
  f.system.damage('enemy', 'hero', 100);
  assert.deepEqual(f.system.captureState(), { entries: [] });
  f.actors.get('enemy')!.states = [];
  f.actors.get('enemy')!.active = false;
  f.actors.get('hero')!.active = false;
  f.system.damage('hero', 'enemy', 100);
  assert.equal(f.score('enemy', 'hero'), 100);
});

test('healing adds only to active enemies currently targeting the recipient and measures each healer-to-owner distance', () => {
  const f = fixture([
    actor('healer'),
    actor('recipient', 'party', { states: ['stealthed'] }),
    actor('near', 'hostile', { position: { x: 64, y: 0 }, states: ['stealthed'] }),
    actor('far', 'hostile', { position: { x: 72, y: 0 } }),
    actor('inactive', 'hostile', { active: false }),
    actor('other', 'hostile'),
    actor('friend'),
  ]);
  for (const id of ['near', 'far', 'inactive', 'friend']) f.current.set(id, 'recipient');
  f.current.set('other', 'healer');
  f.system.notice('other', 'recipient');
  const previous = f.score('other', 'recipient');
  f.generation.set('healer', 1500);
  f.reduction.set('healer', 500);
  f.events.length = 0;
  f.system.heal('healer', 'recipient', 100);
  assert.equal(f.score('near', 'healer'), 19);
  assert.equal(f.score('far', 'healer'), 14);
  assert.equal(f.system.has('inactive', 'healer'), false);
  assert.equal(f.system.has('other', 'healer'), false);
  assert.equal(f.system.has('friend', 'healer'), false);
  assert.equal(f.score('other', 'recipient'), previous);
  assert.equal(f.events.filter(event => event === 'generation:healer').length, 1);
  assert.deepEqual(f.events.filter(event => event.startsWith('combat:')), ['combat:near', 'combat:far']);
});

test('zero actual healing still creates an entry and starts combat; taunt gate blocks non-taunter healing threat', () => {
  const f = fixture([actor('healer'), actor('recipient'), actor('enemy', 'hostile')]);
  f.current.set('enemy', 'recipient');
  f.system.heal('healer', 'recipient', 0);
  assert.equal(f.system.has('enemy', 'healer'), true);
  assert.equal(f.score('enemy', 'healer'), 0);
  assert.ok(f.events.includes('combat:enemy'));
  f.taunts.set('enemy', 'recipient');
  f.events.length = 0;
  const before = f.system.captureState();
  f.system.heal('healer', 'recipient', 1000);
  assert.deepEqual(f.system.captureState(), before);
  assert.equal(f.events.some(event => event.startsWith('reduction:') || event.startsWith('combat:')), false);
});

test('successful direct state uses source level and rates only for opposing teams', () => {
  const f = fixture([actor('hero', 'party', { level: 7 }), actor('friend'), actor('enemy', 'hostile')]);
  f.generation.set('hero', 2000);
  f.reduction.set('hero', 250);
  f.system.state('hero', 'enemy');
  f.system.state('hero', 'friend');
  f.system.state('missing', 'enemy');
  assert.equal(f.score('enemy', 'hero'), 126);
  assert.equal(f.system.has('friend', 'hero'), false);
  assert.deepEqual(f.events.filter(event => event.startsWith('combat:')), ['combat:enemy']);
});

test('taunt snaps caster above 120% of highest rival plus attack cushion, clamps same-team rivals, and locks select()', () => {
  const f = fixture([
    actor('caster', 'party'),
    actor('competitor'),
    actor('low'),
    actor('neutral-to-caster', 'hostile'),
    actor('enemy', 'hostile'),
  ]);
  f.system.restoreState({
    entries: [
      { ownerId: 'enemy', sourceId: 'competitor', score: 1000, updatedTick: 1 },
      { ownerId: 'enemy', sourceId: 'low', score: 20, updatedTick: 1 },
      { ownerId: 'enemy', sourceId: 'neutral-to-caster', score: 2000, updatedTick: 1 },
    ],
  });
  f.generation.set('caster', 2000);
  f.reduction.set('caster', 500);
  f.setTick(5);
  f.system.taunt('caster', 'enemy');
  assert.equal(f.score('enemy', 'caster'), 1280);
  assert.equal(f.score('enemy', 'competitor'), 1000);
  assert.equal(f.score('enemy', 'low'), 20);
  assert.equal(f.score('enemy', 'neutral-to-caster'), 2000);
  assert.equal(f.taunts.get('enemy'), 'caster');
  assert.equal(f.system.select('enemy', 'competitor'), 'caster');
  f.actors.get('caster')!.states = ['stealthed'];
  assert.equal(f.system.select('enemy', 'competitor'), 'competitor');
  f.system.damage('low', 'enemy', 100);
  assert.equal(f.score('enemy', 'low'), 120);
  f.actors.get('caster')!.states = [];
  f.actors.get('caster')!.active = false;
  f.system.damage('low', 'enemy', 50);
  assert.equal(f.score('enemy', 'low'), 170);
});

test('taunt ignores defeated rivals so a fallen teammate cannot inflate the overtake floor', () => {
  const f = fixture([actor('caster'), actor('fallen'), actor('alive'), actor('enemy', 'hostile')]);
  f.actors.get('fallen')!.active = false;
  f.system.restoreState({
    entries: [
      { ownerId: 'enemy', sourceId: 'fallen', score: 1000, updatedTick: 1 },
      { ownerId: 'enemy', sourceId: 'alive', score: 100, updatedTick: 1 },
    ],
  });
  f.normal.set('caster', { physical: 0, magic: 0 });
  f.system.taunt('caster', 'enemy');
  assert.equal(f.score('enemy', 'caster'), 160, '只按存活队友 100 的 120% 加 40 基础威慑');
  assert.equal(f.score('enemy', 'alive'), 100);
});

test('a new taunter without a prior entry overrides an active old taunt instead of being silently blocked', () => {
  const f = fixture([actor('pet'), actor('hero'), actor('enemy', 'hostile')]);
  f.system.damage('pet', 'enemy', 100);
  f.taunts.set('enemy', 'pet');
  f.system.taunt('hero', 'enemy');
  assert.equal(f.score('enemy', 'hero'), 200);
  assert.equal(f.taunts.get('enemy'), 'hero');
  assert.equal(f.system.select('enemy', 'pet'), 'hero');
  f.system.damage('pet', 'enemy', 500);
  assert.equal(f.score('enemy', 'pet'), 100);
});

test('refused taunt state still retains the snapped numerical lead over competitors', () => {
  const f = fixture([actor('caster'), actor('competitor'), actor('enemy', 'hostile')]);
  f.system.damage('competitor', 'enemy', 500);
  f.normal.set('caster', { physical: 0, magic: 0 });
  f.port.applyTaunt = () => f.events.push('state-rejected');
  f.system.taunt('caster', 'enemy');
  assert.equal(f.score('enemy', 'caster'), 640);
  assert.equal(f.score('enemy', 'competitor'), 500);
  assert.equal(f.system.select('enemy', 'competitor'), 'caster');
  assert.equal(f.events.at(-1), 'state-rejected');
  const saved = f.system.captureState();
  f.system.taunt('caster', 'caster');
  f.system.taunt('missing', 'enemy');
  f.system.taunt('enemy', 'caster');
  assert.deepEqual(f.system.captureState(), saved);
});

test('presence threat scales by generationRate so front-line tanks naturally outrank squishy teammates on first sight', () => {
  const f = fixture([actor('mage'), actor('tank'), actor('enemy', 'hostile', { level: 10 })]);
  f.actors.get('mage')!.role = 'player';
  f.actors.get('tank')!.role = 'member';
  f.generation.set('mage', 700);
  f.generation.set('tank', 2300);
  f.system.notice('enemy', 'mage');
  f.system.notice('enemy', 'tank');
  assert.equal(f.score('enemy', 'mage'), 42);
  assert.equal(f.score('enemy', 'tank'), 138);
  assert.equal(f.system.select('enemy', undefined), 'tank');
});

test('summon notice does not hijack aggro from a tank, but peels when its non-tank master is actively targeted', () => {
  const f = fixture([actor('tank'), actor('mage'), actor('summon'), actor('enemy', 'hostile', { level: 5 })]);
  f.actors.get('summon')!.role = 'summon';
  f.summonOwners.set('summon', 'mage');
  f.tanks.add('tank');

  f.system.restoreState({
    entries: [
      { ownerId: 'enemy', sourceId: 'tank', score: 1000, updatedTick: 1 },
      { ownerId: 'enemy', sourceId: 'mage', score: 300, updatedTick: 1 },
    ],
  });
  f.current.set('enemy', 'tank');
  f.system.notice('enemy', 'summon');
  assert.equal(f.score('enemy', 'summon'), 40);
  assert.equal(f.system.select('enemy', 'tank'), 'tank');

  f.system.clear();
  f.system.restoreState({ entries: [{ ownerId: 'enemy', sourceId: 'mage', score: 300, updatedTick: 1 }] });
  f.current.set('enemy', 'mage');
  f.system.notice('enemy', 'summon');
  assert.equal(f.score('enemy', 'summon'), 385);
  assert.equal(f.system.select('enemy', 'mage'), 'summon');
});

test('recovery pulses gently decay current/in-sight threat by 12% (floor 1) while rapidly dropping out-of-sight non-targets', () => {
  const f = fixture([
    actor('danger', 'party', { position: { x: 72, y: 0 } }),
    actor('other', 'party', { position: { x: 72, y: 0 } }),
    actor('enemy', 'hostile', { sightRangeUnits: 8 }),
  ]);
  f.system.restoreState({
    entries: [
      { ownerId: 'enemy', sourceId: 'danger', score: 100, updatedTick: 1 },
      { ownerId: 'enemy', sourceId: 'other', score: 43, updatedTick: 2 },
    ],
  });
  f.current.set('enemy', 'danger');
  f.system.decay();
  assert.equal(f.score('enemy', 'danger'), 88);
  assert.equal(f.score('enemy', 'other'), 11);
  f.system.decay();
  assert.equal(f.score('enemy', 'other'), undefined);
});

test('selection filters inactive, same-team and hidden candidates without clearing scores or enforcing sight range', () => {
  const f = fixture([
    actor('hero'),
    actor('hidden', 'party', { states: ['stealthed'] }),
    actor('inactive', 'party', { active: false }),
    actor('far', 'party', { position: { x: 10000, y: 0 } }),
    actor('friend', 'hostile'),
    actor('enemy', 'hostile'),
  ]);
  for (const [id, damage] of [['hero', 100], ['hidden', 200], ['inactive', 300], ['far', 110], ['friend', 400]] as const) {
    f.system.restoreState({ entries: [...f.system.captureState().entries, { ownerId: 'enemy', sourceId: id, score: damage, updatedTick: 1 }] });
  }
  const before = f.system.captureState();
  assert.equal(f.system.select('enemy', 'hero'), 'far');
  assert.deepEqual(f.system.captureState(), before);
  assert.equal(f.current.size, 0);
  f.actors.get('hidden')!.states = [];
  assert.equal(f.system.select('enemy', 'far'), 'hidden');
  assert.equal(f.system.select('hero', 'enemy'), 'enemy');
  assert.equal(f.system.select('missing', 'hero'), undefined);
});

test('owner cleanup, actor departure and map reset have distinct effects and restored snapshots remain detached', () => {
  const f = fixture([actor('hero'), actor('enemy', 'hostile'), actor('other', 'hostile')]);
  f.system.notice('enemy', 'hero');
  f.system.notice('other', 'enemy');
  f.system.notice('other', 'hero');
  const saved = f.system.captureState(), restored = new CombatThreatSystem(f.port);
  restored.restoreState(saved);
  saved.entries[0].score = 999;
  assert.notDeepEqual(restored.captureState(), saved);
  restored.clearOwner('enemy');
  assert.equal(restored.has('other', 'enemy'), true);
  restored.removeActor('enemy');
  assert.equal(restored.has('other', 'enemy'), false);
  assert.equal(restored.has('other', 'hero'), true);
  assert.equal(f.system.has('enemy', 'hero'), true);
  restored.clear();
  assert.deepEqual(restored.captureState(), { entries: [] });
});
