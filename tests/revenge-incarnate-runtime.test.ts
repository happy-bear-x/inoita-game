import assert from 'node:assert/strict';
import test from 'node:test';
import { BattleCharacter } from '../src/domain/character-stats.ts';
import { CombatConditions } from '../src/domain/combat-conditions.ts';
import { CombatHitResolution } from '../src/domain/combat-hit-resolution.ts';
import type { PhysicalHit } from '../src/domain/physical-hit.ts';
import {
  createCombatTestHarness,
  loadBattleCatalog,
  loadCharacterStatsCatalog,
  loadItemCatalog,
} from './support/combat-test-harness.ts';

const catalog = loadBattleCatalog();
const items = loadItemCatalog();
const stats = loadCharacterStatsCatalog();

function fixture() {
  const hero = new BattleCharacter('warrior', stats, items);
  const ally = new BattleCharacter('warrior', stats, items);
  let rank = 0;
  let allyRank = 1;
  const configuration = (value: () => number) => ({
    get version() {
      return value();
    },
    resetVersion: 0,
    draft: () => ({ levels: { 'revenge-incarnate': value() } }),
  });
  Object.assign(ally, { skills: configuration(() => allyRank) });
  const conditions = new CombatConditions();
  const order: string[] = [];
  const harness = createCombatTestHarness({
    battleCatalog: catalog,
    characterStats: stats,
    items,
    conditions,
    hitResolution: new CombatHitResolution(),
    hero,
    members: new Map([
      ['player', hero],
      ['ally', ally],
    ]),
    sessionSkills: () => configuration(() => rank) as never,
    party: () => ({ groupModifiers: () => ({}), groupModifierVersion: 0 }) as never,
    activeParty: () => ['player', 'ally'],
    settlementOverrides: {
      onBuffApplication: () => assert.fail('Revenge has no application effect'),
    },
  });
  harness.settlement.attackProc = () => {};
  const contact = (targetId = 'ally', kind: PhysicalHit['kind'] = 'hit', damageKind: 'physical' | 'magic' = 'physical', damage = 0) =>
    harness.settlement.resolveHitReactions(
      { casterId: targetId === 'player' ? 'ally' : 'player', targetId },
      { kind, damage },
      damageKind,
      'basic-attack',
    );
  const attribute = (key: string, id = 'ally') => harness.stats.actorAttribute(id, key as never);
  const buff = () => conditions.snapshot('ally').find(entry => entry.id === 'revenge-incarnate');
  return {
    harness,
    hero,
    ally,
    conditions,
    order,
    contact,
    attribute,
    buff,
    learn: (value: number) => {
      rank = value;
    },
    learnAlly: (value: number) => {
      allyRank = value;
    },
  };
}

test('each defender’s learned rank supplies the chance and its own five physical damage stacks', t => {
  t.mock.method(Math, 'random', () => 0);
  // Buff45 原式：trunc((400+(30+20*b)*10)/20)，b 取佣兵训练列。
  const companionRates = [2, 4, 6, 8, 9, 10, 11, 12].map(b => Math.trunc((400 + (30 + 20 * b) * 10) / 20));
  for (const [index, rate] of companionRates.entries()) {
    const f = fixture();
    f.learnAlly(index + 1);
    assert.equal(f.attribute('revengeChance'), 100);
    for (let count = 1; count <= 7; count++) {
      f.contact();
      assert.equal(f.attribute('physicalDamageRate'), Math.min(5, count) * rate);
      assert.equal(f.buff()!.sourceId, 'ally');
    }
    assert.equal(f.attribute('physicalDamageRate', 'player'), 0);
    assert.equal(f.attribute('magicDamageRate'), 0);
    assert.equal(f.harness.stats.partyFighter('ally')!.physicalAttack, Math.trunc((f.ally.panel.physicalAttack * (1000 + 5 * rate)) / 1000));
  }
  const f = fixture();
  f.learn(8);
  f.contact('player');
  f.contact('ally');
  assert.equal(f.attribute('physicalDamageRate', 'player'), 165);
  assert.equal(f.attribute('physicalDamageRate'), 55);
});

test('physical blocks and zero damage qualify while misses, magic and unlearned zero chance consume no revenge roll', t => {
  for (const damageKind of ['physical', 'magic'] as const) {
    for (const outcome of ['hit', 'critical', 'weapon-block', 'shield-block', 'miss'] as const) {
      const f = fixture();
      let rolls = 0;
      t.mock.method(Math, 'random', () => {
        rolls++;
        return 0;
      });
      f.contact('ally', outcome, damageKind, 0);
      const accepts = damageKind === 'physical' && outcome !== 'miss';
      assert.equal(rolls, accepts ? 2 : 0, `${damageKind}:${outcome}`);
      assert.equal(!!f.buff(), accepts);
    }
  }
  const f = fixture();
  f.learnAlly(0);
  let draws = 0;
  t.mock.method(Math, 'random', () => {
    draws++;
    return 0;
  });
  assert.equal(f.attribute('revengeChance'), 0);
  f.contact();
  assert.equal(draws, 1, '只有残影的抽签');
  assert.equal(f.buff(), undefined);
});

test('the defender’s current learned rank is read only after a successful strict roll, including explicit cached chance', t => {
  const f = fixture();
  let reads = 0;
  let rolls = 0;
  const learned = f.harness.stats.learnedReactionBuff.bind(f.harness.stats);
  f.harness.stats.learnedReactionBuff = (...args) => {
    reads++;
    return learned(...args);
  };
  t.mock.method(Math, 'random', () => {
    rolls++;
    return (100 - 0.5) / 999;
  });
  f.contact();
  assert.equal(reads, 0);
  assert.equal(rolls, 2, '一次残影、一次复仇');
  assert.equal(f.buff(), undefined);
  t.mock.method(Math, 'random', () => {
    rolls++;
    f.learnAlly(8);
    return (99 - 0.5) / 999;
  });
  f.contact();
  assert.equal(reads, 1);
  assert.equal(f.attribute('physicalDamageRate'), 155);
  f.conditions.removeBuff('ally', 'revenge-incarnate');
  f.learnAlly(0);
  f.conditions.setTemporaryAttribute('ally', 'revengeChance', 1000);
  t.mock.method(Math, 'random', () => {
    rolls++;
    return 0.999;
  });
  f.contact();
  assert.equal(rolls, 6);
  assert.equal(reads, 2);
  assert.equal(f.buff(), undefined);
  f.conditions.setTemporaryAttribute('ally', 'revengeChance', -1);
  f.contact();
  assert.equal(rolls, 7, '负阈值只消耗残影那一次');
});

test('strong refresh reprices existing stacks, weak refresh preserves the node, and the last native frame stays active', t => {
  t.mock.method(Math, 'random', () => 0);
  const f = fixture();
  f.contact();
  f.contact();
  assert.equal(f.attribute('physicalDamageRate'), 110);
  f.conditions.update(600);
  f.learnAlly(8);
  f.contact();
  assert.equal(f.attribute('physicalDamageRate'), 465);
  f.conditions.update(600);
  const before = f.buff();
  f.learnAlly(1);
  f.contact();
  assert.deepEqual(f.buff(), before);
  f.learnAlly(8);
  f.contact();
  assert.equal(f.attribute('physicalDamageRate'), 620);
  f.conditions.update(91 * 60);
  assert.ok(f.buff());
  assert.equal(f.attribute('physicalDamageRate'), 620);
  f.conditions.update(60);
  assert.equal(f.buff(), undefined);
  assert.equal(f.attribute('physicalDamageRate'), 0);
});

test('the party storm completes before the defender’s revenge roll and reflection observes the accepted node', t => {
  const f = fixture();
  const unit = catalog.skills['storm-of-frenzy'].action!.combatUnits![0];
  assert.equal(unit.effect, 'buff');
  if (unit.effect !== 'buff') throw new Error('missing storm parent');
  f.conditions.applyBuff('player', unit.buff, unit.ranks[0].strength, unit.ranks[0].effect);
  f.conditions.setTemporaryAttribute('ally', 'moltenReflectionPerThousand', 100);
  const apply = f.harness.settlement.applyActorBuff.bind(f.harness.settlement);
  f.harness.settlement.applyActorBuff = (...args) => {
    f.order.push(`${args[1]}:${args[0]}`);
    return apply(...args);
  };
  t.mock.method(Math, 'random', () => {
    f.order.push('revenge-roll');
    return 0;
  });
  f.harness.settlement.moltenReflection = () => {
    f.order.push(`reflection:${f.attribute('physicalDamageRate')}`);
  };
  // 残影的抽样在剑之灵魂/吸血之剑之后、反伤与队伍暴风之前（原版 17c98c），
  // 所以这一条抽签排在队伍暴风前面；队伍的暴风仍在防守方复仇抽签之前完成。
  f.contact();
  assert.deepEqual(f.order, [
    'revenge-roll',
    'storm-of-frenzy-power:player',
    'storm-of-frenzy-power:ally',
    'revenge-roll',
    'revenge-incarnate:ally',
    'reflection:135',
  ]);
});
