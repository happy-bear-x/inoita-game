import assert from 'node:assert/strict';
import test from 'node:test';
import { BattleCharacter, effectiveCharacterPanel, fighterBaseFromPanel } from '../src/domain/character-stats.ts';
import { CombatConditions } from '../src/domain/combat-conditions.ts';
import { combatMovementSpeed } from '../src/domain/combat-tempo.ts';
import { executeSkillUnits } from '../src/domain/combat-unit-execution.ts';
import { rollMagicHit, rollPhysicalHit, type PhysicalFighter } from '../src/domain/physical-hit.ts';
import { Session } from '../src/domain/session.ts';
import { headlessContent } from './helpers/story-playthrough.ts';
import {
  createCombatTestHarness,
  createTestEnemy,
  createTestMember,
  loadBattleCatalog,
  ZERO_PRIMARY_ATTRIBUTES,
} from './support/combat-test-harness.ts';

const catalog = loadBattleCatalog();

test('combat level-up refills hero and companion HP/MP to the new level maximum even while combatResourceLimits are active', () => {
  const { campaign, items, battle, stats, companions } = headlessContent;
  const hero = new BattleCharacter('dark-knight', stats, items);
  const session = new Session(campaign, undefined, undefined, items, hero, battle, stats, companions);
  session.bag.add('mercenary-emblem-priest');
  const ally = session.party!.recruit(
    session.bag.entries.find(entry => entry.item === 'mercenary-emblem-priest')!.id,
    () => 0,
  ).member;
  session.party!.deployFirstAvailable(ally.id);

  // 模拟战斗逻辑帧已给主角与伙伴写上 1 级时的 combatResourceLimits，且两人都受了伤耗了蓝。
  hero.setCombatResourceLimits(hero.panel.maxHealth, hero.panel.maxMana);
  ally.setCombatResourceLimits(ally.panel.maxHealth, ally.panel.maxMana);
  hero.setHealth(10);
  hero.setMana(5);
  ally.setHealth(10);
  ally.setMana(5);

  const heroExpToLevel2 = stats.experience[0]!;
  const allyExpToLevel2 = stats.experience[ally.level - 1]!;
  assert.equal(hero.addExperience(heroExpToLevel2), 1);
  assert.equal(ally.addExperience(allyExpToLevel2), 1);

  assert.equal(hero.player.health, hero.panel.maxHealth, '主角战斗中升级必须回满到新等级生命上限');
  assert.equal(hero.player.mana, hero.panel.maxMana, '主角战斗中升级必须回满到新等级法力上限');
  assert.equal(ally.player.health, ally.panel.maxHealth, '伙伴战斗中升级必须回满到新等级生命上限');
  assert.equal(ally.player.mana, ally.panel.maxMana, '伙伴战斗中升级必须回满到新等级法力上限');
});

test('resisting a same-buff refresh preserves remaining control frames, and expiring frame states clean up empty actor maps', () => {
  const conditions = new CombatConditions();
  const stunBuff = {
    durationMs: 3000,
    tickMs: 0,
    simulationFrames: { lastActiveFrame: 30 },
    modifiers: [],
    states: ['stun' as const],
    periodic: [],
    appearanceColors: [{ red: 100, green: 100, blue: 100 }],
  };

  // 首次命中眩晕 20 帧，推进 5 帧后剩余 15 帧
  conditions.applyBuff('boss', 'attack-stun', 0, stunBuff, 'player', () => ({ lastActiveFrame: 20 }));
  conditions.update(5 * 60);
  assert.equal(conditions.hasState('boss', 'stun'), true);

  // 再次触发同名同强度 Buff，但本次目标抵抗了眩晕（initializeState 返回 false）：原有眩晕不得被清掉
  conditions.applyBuff('boss', 'attack-stun', 0, stunBuff, 'player', () => false);
  assert.equal(conditions.hasState('boss', 'stun'), true, '抵抗刷新不得把已生效的眩晕提前解掉');

  // 单独施加一个帧计时状态并推进到自然过期，states 映射不应残留空表
  conditions.applyStateFrames('hero', 'stealthed', 2, 'hero');
  assert.equal(conditions.hasState('hero', 'stealthed'), true);
  conditions.update(4 * 60);
  assert.equal(conditions.hasState('hero', 'stealthed'), false);
  assert.deepEqual(conditions.captureState().states.filter(([id]) => id === 'hero'), [], '帧状态自然过期后不得残留空角色状态表');
});

test('enemyFighter retains an awaiting-defeat enemy within the same hitResolution sequence', () => {
  const enemyDef = catalog.enemies[0]!;
  const enemy = createTestEnemy({ key: 'e1', definition: enemyDef, health: 0, maxHealth: 100, level: 10 });
  const harness = createCombatTestHarness({
    battleCatalog: catalog,
    enemies: new Map([['e1', enemy]]),
    withThreat: false,
  });
  assert.equal(harness.stats.fighterOf('e1'), undefined, '正常 0 血敌人不返回战斗者');
  harness.hitResolution.run(() => {
    harness.hitResolution.deferDefeat('e1', () => {});
    assert.ok(harness.stats.fighterOf('e1'), '同帧 awaitingDefeat 期间仍保留施法者快照供后续单元清临时属性');
  });
});

test('criticalDamage never flips negative resistance product to positive, and combatMovementSpeed avoids float truncation loss', () => {
  const baseFighter: PhysicalFighter = {
    level: 20,
    physicalAttack: 100,
    magicAttack: 100,
    hitBase: 500,
    hitBonus: 1000,
    evasionBase: 0,
    evasionBonus: 0,
    criticalRate: 1000,
    criticalResistance: 0,
    criticalDamage: 500,
    criticalDamageResistance: 1500,
    weaponBlock: 0,
    shieldBlock: 0,
    physicalResistance: 1200,
    magicResistance: 1200,
  };
  assert.equal(rollPhysicalHit(baseFighter, baseFighter, () => 0, 100).damage, 0, '物抗与暴伤抗性均超 1000‰ 时暴击不得负负得正');
  assert.equal(rollMagicHit(baseFighter, baseFighter, 100, () => 0).damage, 0, '魔抗与暴伤抗性均超 1000‰ 时暴击不得负负得正');

  assert.equal(combatMovementSpeed(100, 1140), 114);
  assert.equal(combatMovementSpeed(100, 1150), 115);
  assert.equal(combatMovementSpeed(100, 1160), 116);
  assert.equal(combatMovementSpeed(100, 580), 58);
});

test('effectiveCharacterPanel applies zealotRate physicalResistance penalty identically to CombatConditions.fighter', () => {
  const { items, stats } = headlessContent;
  const hero = new BattleCharacter('dark-knight', stats, items);
  const panel = hero.panel;
  const display = effectiveCharacterPanel(panel, hero.level, [], undefined, 200);
  const combat = new CombatConditions().fighter('player', fighterBaseFromPanel(panel, hero.level, 200), [], { offhandShield: panel.offhandShield });
  assert.equal(display.physicalResistance, combat.physicalResistance, '状态面板显示的物理抗性必须与实战狂战士减成完全一致');
});

test('target-area skill execution honors rangeBonusUnits and maxTargets', () => {
  const giantBlow = catalog.skills['giant-blow'].action!;
  const baseCue = giantBlow.events.find(e => e.kind === 'units')!.cues[0]!;
  const bounds = { x: -8, y: -8, width: 16, height: 16 };
  const caster = { id: 'player', team: 'party' as const, position: { x: 0, y: 0 }, bounds, facing: 'east' as const };
  const farTarget = { id: 'e1', team: 'hostile' as const, position: { x: 72, y: 0 }, bounds }; // 超出默认 40px (5格)，但在 +4 格射程内
  const splashNeighbor = { id: 'e2', team: 'hostile' as const, position: { x: 80, y: 0 }, bounds };
  const hitTargets: string[] = [];

  executeSkillUnits(
    {
      casterId: 'player',
      skill: { id: 'giant-blow', level: 1, action: giantBlow },
      cues: [{ ...baseCue, maxTargets: 1 }],
      selectedTargetId: 'e1',
    },
    {
      actor: id => (id === 'player' ? caster : id === 'e1' ? farTarget : id === 'e2' ? splashNeighbor : undefined),
      candidates: () => [caster, farTarget, splashNeighbor],
      rangeBonusUnits: () => 4,
      unit: hit => {
        hitTargets.push(hit.targetId);
        return 'success';
      },
    },
  );
  assert.deepEqual(hitTargets, ['e1'], 'target-area 应叠加 rangeBonusUnits 够到远端目标并遵守 maxTargets=1');
});

test('magic-curse does not drain-heal off invulnerable targets, and settleHit ignores fallen targets while honoring 0-damage OneHitKill', () => {
  const enemyDef = catalog.enemies[0]!;
  const enemy = createTestEnemy({ key: 'e1', definition: enemyDef, health: 500, maxHealth: 500, level: 10 });
  let shownHits = 0;
  const hero = createTestMember({
    id: 'player',
    classId: 'warlock',
    health: 50,
    maxHealth: 200,
    panel: { attributes: { ...ZERO_PRIMARY_ATTRIBUTES }, magicAttack: 100 },
  });
  let playerFallen = false;
  let oneHitKill = false;
  const harness = createCombatTestHarness({
    battleCatalog: catalog,
    hero,
    members: new Map([['player', hero]]),
    activeParty: () => ['player'],
    enemies: new Map([['e1', enemy]]),
    settlementOverrides: {
      isFallen: id => id === 'player' && playerFallen,
      isOneHitKill: () => oneHitKill,
      onShowHit: () => { shownHits++; },
    },
    withThreat: false,
  });

  // 1. 目标挂上无敌（damage-immune）时，magic-curse 不得凭空给施法者吸血回血
  harness.conditions.applyStateFrames('e1', 'damage-immune', 10, 'e1');
  harness.settlement.periodicTick({
    sourceId: 'player',
    targetId: 'e1',
    buffId: 'blood-curse',
    stackCount: 1,
    effect: { kind: 'magic-curse', ratePerThousand: 500, healEffect: 'heal' },
  });
  assert.equal(hero.player.health, 50, '目标免疫伤害时 magic-curse 不得触发吸血回血');
  harness.conditions.removeState('e1', 'damage-immune');

  // 2. 已倒地（isFallen）的目标不再触发命中浮字展示
  playerFallen = true;
  harness.settlement.settleHit({ casterId: 'e1', targetId: 'player' }, { kind: 'hit', damage: 20 });
  assert.equal(shownHits, 0, '已倒地角色不再弹伤害浮字');

  // 3. GM 一击必杀即使在原本高防/格挡算出 0 伤的非落空命中上也直接秒杀
  oneHitKill = true;
  harness.settlement.settleHit(
    { casterId: 'player', targetId: 'e1' },
    { kind: 'shield-block', damage: 0 },
    enemy,
  );
  assert.equal(enemy.health, 0, 'GM 一击必杀在 0 伤格挡命中时仍须秒杀目标');
});
