import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { attackDistance, resolveBasicAttack } from '../src/domain/basic-attack.ts';
import type { BattleCatalog, EnemyPlayableSkill } from '../src/domain/battle.ts';
import { CombatActionDispatcher } from '../src/domain/combat-action-dispatcher.ts';
import { CombatCooldownStore } from '../src/domain/combat-cooldowns.ts';
import { CombatRuntime } from '../src/domain/combat-runtime.ts';
import {
  CombatController,
  chargeLanding,
  rearLanding,
  resolveCueTargets,
  type ActionPlayback,
  type CombatPort,
  type Combatant,
} from '../src/domain/combat.ts';
import { attackSplashTargets, selectAttackSplashCenter } from '../src/domain/attack-splash.ts';
import type { ActorDefinition, WorldMap } from '../src/domain/content.ts';
import { EnemyController, type EnemyPort } from '../src/domain/enemy-ai.ts';
import { createFlowField } from '../src/domain/flow-field.ts';
import { FriendlySummonController, type FriendlySummonPort } from '../src/domain/friendly-summon-ai.ts';
import { NavigationWorld, type NavigationActor } from '../src/domain/navigation-world.ts';
import { actorBlocksLineOfAttack, segmentBlockedByTerrain, type CollisionMap, type Point } from '../src/domain/navigation.ts';
import { PartyController, type PartyPort } from '../src/domain/party-ai.ts';
import { choosePartyAction } from '../src/domain/party-tactics.ts';
import { WorldEnemyRoster } from '../src/domain/world-enemies.ts';
import { Session } from '../src/domain/session.ts';
import { BattleCharacter } from '../src/domain/character-stats.ts';
import { CHARACTER_ATLAS_ALIASES } from '../tools/character-atlas-aliases.ts';
import {
  loadBattleCatalog,
  loadCampaignCatalog,
  loadCharacterStatsCatalog,
  loadCompanionCatalog,
  loadDropCatalog,
  loadItemCatalog,
} from './support/combat-test-harness.ts';
import { createFakeMovementWorld, createTestWorldCombat } from './support/world-combat-fixture.ts';

function normalizeActorClips(actor: ActorDefinition): void {
  for (const clip of Object.values(actor.clips)) {
    for (const layer of clip?.layers ?? []) {
      if (layer.file) layer.file = CHARACTER_ATLAS_ALIASES[layer.file] ?? layer.file;
    }
  }
}

function normalizeBattleCatalog(raw: BattleCatalog): BattleCatalog {
  const copy = structuredClone(raw);
  for (const cls of copy.classes) normalizeActorClips(cls.actor);
  for (const enemy of copy.enemies) normalizeActorClips(enemy.actor);
  return copy;
}

const battleCatalog = normalizeBattleCatalog(loadBattleCatalog());
const companionCatalog = loadCompanionCatalog();
const rockyMountain = JSON.parse(
  readFileSync(new URL('../public/content/maps/piolren-rocky-mountain-d5173358.json', import.meta.url), 'utf8'),
) as WorldMap;
const unitBox = { x: -8, y: -8, width: 16, height: 16 };

function makeShortWallMap(): CollisionMap {
  // 16x16 瓦片地图（20x12）：第 6 列（x=96..112）在 row 0..5（y=0..96）封墙，row 6..11（y=96..192）留通道可绕行
  const columns = 20, rows = 12;
  const blocked = Array<boolean>(columns * rows).fill(false);
  for (let row = 0; row < 6; row++) blocked[row * columns + 6] = true;
  return { name: 'short-wall', tileSize: 16, columns, rows, blocked };
}

test('piolren rocky mountain blocks line-of-attack across parallel cliff terraces and diagonal staircase pinches', () => {
  const nav = new NavigationWorld(rockyMountain);
  nav.prepareTerrainRouting();

  // 第 25 行 col=10 (x=168,y=408) 与 col=12 (x=200,y=408) 仅隔 1 格崖壁 col=11，但经盘山弯道同属一个连通块
  const lowerPath = { x: 168, y: 408 };
  const middleTerrace = { x: 200, y: 408 };
  assert.equal(nav.sameTerrainRegion(lowerPath, middleTerrace), true, '盘山路上下层连通块相同');
  assert.equal(nav.hasLineOfAttack(lowerPath, middleTerrace), false, '隔着 1 格石山崖壁不可直击');

  // 对角线阶梯崖壁夹角：col=10..11, row=24..25 为 (# .) / (. #)
  const diagLower = { x: 168, y: 408 };
  const diagUpper = { x: 184, y: 392 };
  assert.equal(nav.hasLineOfAttack(diagLower, diagUpper), false, '精确经过对角崖壁交点不可穿透');
  assert.equal(nav.hasLineOfAttack({ x: 168.001, y: 408 }, diagUpper), false, '亚像素偏右仍被阶梯崖壁拦截');
  assert.equal(nav.hasLineOfAttack({ x: 167.999, y: 408 }, diagUpper), false, '亚像素偏左仍被阶梯崖壁拦截');

  // 同一平台通道内畅通无阻
  assert.equal(nav.hasLineOfAttack({ x: 168, y: 408 }, { x: 168, y: 440 }), true, '同层山道内正常命中');
});

test('static map obstacles block attacks until disabled while combatants and breakables never block', () => {
  const map: CollisionMap = { name: 'arena', tileSize: 16, columns: 16, rows: 16, blocked: Array<boolean>(256).fill(false) };
  const nav = new NavigationWorld(map);
  let gateClosed = true;
  const gate: NavigationActor = {
    shape: () => ({ collision: { x: -16, y: -16, width: 32, height: 32 } }),
    position: () => ({ x: 128, y: 128 }),
    enabled: () => gateClosed,
    faction: () => 'neutral',
    content: () => true,
  };
  nav.register(gate);

  const west = { x: 80, y: 128 };
  const east = { x: 176, y: 128 };
  assert.equal(nav.hasLineOfAttack(west, east), false, '关闭的铁门/路障阻挡攻击');
  // 贴着路障西侧外沿平行射击或向外射击不误挡
  assert.equal(nav.hasLineOfAttack({ x: 112, y: 96 }, { x: 112, y: 160 }), true, '贴外沿平行不阻挡');
  assert.equal(nav.hasLineOfAttack({ x: 112, y: 128 }, { x: 64, y: 128 }), true, '背靠障碍向外射击不阻挡');

  gateClosed = false;
  assert.equal(nav.hasLineOfAttack(west, east), true, '机关解除或宝箱打开后立即放行');

  // 战斗单位（前排队友、敌人、不可移动罐子）不阻挡后排射击
  const tank: NavigationActor = {
    shape: () => ({ collision: unitBox }),
    position: () => ({ x: 112, y: 128 }),
    enabled: () => true,
    faction: () => 'party',
  };
  const breakableJar: NavigationActor = {
    shape: () => ({ collision: unitBox }),
    position: () => ({ x: 144, y: 128 }),
    enabled: () => true,
    faction: () => 'hostile',
    content: () => true,
  };
  nav.register(tank);
  nav.register(breakableJar);
  assert.equal(nav.hasLineOfAttack(west, east), true, '队友与可破坏罐子不充当永久掩体');
});

test('area shapes, splashes, projectiles in flight, and rear-teleport all respect terrain and obstacle barriers', () => {
  const nav = new NavigationWorld(makeShortWallMap());
  const hasLine = (from: Point, to: Point) => nav.hasLineOfAttack(from, to);

  const caster: Combatant = { id: 'caster', team: 'party', position: { x: 80, y: 48 }, bounds: unitBox, facing: 'east' };
  const sameSideEnemy: Combatant = { id: 'same-side', team: 'hostile', position: { x: 80, y: 72 }, bounds: unitBox, facing: 'north' };
  const behindWallEnemy: Combatant = { id: 'behind-wall', team: 'hostile', position: { x: 128, y: 48 }, bounds: unitBox, facing: 'east' };
  const pool = [caster, sameSideEnemy, behindWallEnemy];

  // 圆形 AoE、直线、扇形、十字、前方圆均不得穿过第 6 列墙壁打到 behindWallEnemy
  for (const cue of [
    { target: 'area' as const, targetRangePx: 96 },
    { target: 'area' as const, targetRangePx: 96, areaShape: { kind: 'line' as const, lengthPx: 96, halfWidthPx: 32 } },
    { target: 'area' as const, targetRangePx: 96, areaShape: { kind: 'sector' as const, radiusPx: 96, angleDeg: 180 } },
    { target: 'area' as const, targetRangePx: 96, areaShape: { kind: 'cross' as const, lengthPx: 96, halfWidthPx: 32 } },
    { target: 'area' as const, targetRangePx: 96, areaShape: { kind: 'front-circle' as const, forwardOffsetPx: 32, radiusPx: 64 } },
  ]) {
    const hitIds = resolveCueTargets(cue, caster, behindWallEnemy, pool, [], 0, undefined, undefined, hasLine).map(a => a.id);
    assert.equal(hitIds.includes('behind-wall'), false, `${cue.areaShape?.kind ?? 'circle'} 不得穿墙命中`);
  }

  // 目标溅射：中心在墙西侧 (88,48)，不得把伤害溅射到墙东侧 (120,48)
  const centerSelection = selectAttackSplashCenter(caster, [behindWallEnemy, sameSideEnemy], 12, {
    currentTargetId: behindWallEnemy.id,
    hasLineOfAttack: hasLine,
  });
  assert.notEqual(centerSelection.targetId, 'behind-wall', '被墙遮挡的旧目标不能作为溅射中心');
  const splashed = attackSplashTargets(caster, { x: 88, y: 48 }, [sameSideEnemy, { ...behindWallEnemy, position: { x: 120, y: 48 } }], 8, hasLine);
  assert.deepEqual(splashed.map(a => a.id), ['same-side'], '爆炸溅射不得穿透薄墙');

  // 背后瞬移：目标面向东、背贴第 6 列墙东侧 (x=120,y=48)，正后方 (x=96/88,y=48) 落在墙西侧，必须拒绝穿墙落点并改落同侧上下方
  const wallBackedTarget: Combatant = { id: 'backed', team: 'hostile', position: { x: 120, y: 48 }, bounds: unitBox, facing: 'east' };
  const landing = rearLanding(caster, wallBackedTarget, {
    canPlaceBody: point => nav.canPlaceBody({ collision: unitBox }, point),
    canRelocateReach: point => nav.sameTerrainRegion(wallBackedTarget.position, point),
    navigationBounds: () => nav.bounds,
    hasLineOfAttack: hasLine,
  });
  assert.ok(landing, '目标同侧仍有合法侧翼/正面瞬移点');
  assert.ok(landing.x >= 112, `瞬移落点不得穿入墙西侧房间，实际 x=${landing.x}`);
  assert.equal(nav.hasLineOfAttack(landing, wallBackedTarget.position), true);

  // 追踪箭矢飞行途中目标躲入墙后：抵达时不结算普攻伤害，且受控角色对墙后目标按技能不会锁死在 approaching
  let frame = 0;
  let contacts = 0;
  const runtime = new CombatRuntime(() => frame);
  const cooldowns = new CombatCooldownStore(() => frame);
  const rangerClass = battleCatalog.classes.find(entry => entry.id === 'ranger')!;
  const movingTarget: Combatant = { id: 'runner', team: 'hostile', position: { x: 80, y: 120 }, bounds: unitBox };
  const actors = new Map<string, Combatant>([
    [caster.id, { ...caster, position: { x: 80, y: 48 } }],
    [movingTarget.id, movingTarget],
  ]);
  const dispatcher = new CombatActionDispatcher({
    runtime,
    catalog: battleCatalog,
    actor: id => actors.get(id),
    candidates: () => [...actors.values()],
    hasLineOfAttack: hasLine,
    random: () => 0.5,
    viewport: () => ({ width: 800, height: 480 }),
    pose: () => {},
    effect: () => {},
    flight: () => {},
    screen: () => {},
    notify: () => {},
    canSummonAt: () => true,
    nearestSummonSpot: p => p,
    beginSummons: () => {},
    summon: () => undefined,
  });
  const basic = resolveBasicAttack(battleCatalog, rangerClass);
  const port: CombatPort = {
    cooldowns: cooldowns.forActor(caster.id),
    isPaused: () => runtime.paused,
    actor: id => actors.get(id),
    candidates: () => [...actors.values()],
    hasLineOfAttack: hasLine,
    facing: () => 'south',
    canStand: p => nav.terrainFree(p),
    stop: () => {},
    moveToward: () => {},
    relocate: p => { actors.get(caster.id)!.position = p; },
    clearEffects: () => runtime.cancel(caster.id),
    play: (action, onFrame, complete) => runtime.play(action, { sourceFrames: basic.effectiveCycleFrames, frameDurationMs: 60 }, onFrame, complete),
    frame: (action, idx, contact, ready, area) => dispatcher.frame(action, idx, contact, ready, () => {}, undefined, area),
    contact: () => { contacts++; },
  };
  const controller = new CombatController(caster.id, basic, port);
  runtime.registerActor(caster.id, controller);
  assert.equal(controller.requestTarget(movingTarget.id), 'started');
  // 推进到猎手第 10 帧射出箭矢后，目标立刻躲到墙东侧封闭段 (128, 48)
  for (let i = 0; i < 11; i++) runtime.step(++frame);
  movingTarget.position = { x: 128, y: 48 };
  for (let i = 0; i < 20 && !runtime.idle; i++) runtime.step(++frame);
  assert.equal(contacts, 0, '箭矢飞行途中目标躲到墙后不应穿墙命中');

  // 受控角色无自动寻路器，对墙后目标请求主动技能直接返回 no-target，不滞留 approaching 锁死摇杆
  const starterSkill = battleCatalog.skills[rangerClass.skills[0]!]!;
  const manualResult = controller.requestManualSkill(
    { id: rangerClass.skills[0]!, action: starterSkill.action!, level: 1, manaCost: 0 },
    movingTarget.id,
  );
  assert.equal(manualResult, 'no-target');
  assert.equal(controller.actionState(), 'idle', '受控角色不进入卡墙接近状态');
  runtime.dispose();
});

test('ranged monster, companion, and friendly summon do not fire through walls and route around short walls via A*', () => {
  const map = makeShortWallMap();
  const nav = new NavigationWorld(map);
  nav.prepareTerrainRouting();
  const hasLine = (from: Point, to: Point) => nav.hasLineOfAttack(from, to);
  const rangerAttack = resolveBasicAttack(battleCatalog, battleCatalog.classes.find(c => c.id === 'ranger')!);

  // 1) 怪物 AI：隔墙不主动发现；接战后即使直线距离（48px=6格）小于弓箭射程（12格），也不隔墙射箭，而是绕过 y>=96 墙角后再出手
  const monster: Combatant = { id: 'archer-mob', team: 'hostile', position: { x: 80, y: 48 }, bounds: unitBox };
  const hero: Combatant = { id: 'player', team: 'party', position: { x: 128, y: 48 }, bounds: unitBox };
  const monsterPlays: ActionPlayback[] = [];
  const scores = new Map<string, number>();
  let monsterWaypoint: (() => Point | undefined) | undefined;
  const enemyPort: EnemyPort = {
    cooldowns: new CombatCooldownStore(() => 0).forActor(monster.id),
    actor: id => (id === monster.id ? monster : id === hero.id ? hero : undefined),
    candidates: () => [monster, hero],
    hasLineOfAttack: hasLine,
    facing: () => 'east',
    home: () => ({ x: 80, y: 48 }),
    navigationBounds: () => nav.bounds,
    canStand: p => nav.terrainFree(p),
    moveToward: pos => {
      monsterWaypoint = undefined;
      const dx = pos.x - monster.position.x, dy = pos.y - monster.position.y, d = Math.hypot(dx, dy);
      if (d > 0) monster.position = nav.constrainTerrain(monster.position, (dx / d) * 6, (dy / d) * 6);
    },
    followPath: next => { monsterWaypoint = next; },
    stop: () => { monsterWaypoint = undefined; },
    relocate: p => { monster.position = { ...p }; },
    play: (action, _f, complete) => { monsterPlays.push(action); return () => { void complete; }; },
    frame: () => {},
    clearEffects: () => {},
    threat: {
      select: () => (scores.has(hero.id) ? hero.id : undefined),
      notice: id => { scores.set(id, 10); },
      has: id => scores.has(id),
      clear: () => { scores.clear(); },
    },
  };
  const enemyAi = new EnemyController(
    monster.id,
    { aggression: 'active', awarenessRangeUnits: 12, canMove: true, canTurn: true, moveSpeedPxPerSecond: 120 },
    rangerAttack,
    enemyPort,
    [],
    () => 0,
  );
  enemyAi.update(60);
  assert.equal(scores.has(hero.id), false, '普通怪物不隔墙主动发现玩家');
  assert.equal(monsterPlays.length, 0);

  // 模拟已被激怒接战：怪物绕过 y>=96 墙底取得畅通视线后才拉弓
  scores.set(hero.id, 10);
  enemyAi.onThreatAdded();
  for (let step = 0; step < 60 && !monsterPlays.length; step++) {
    const wp = monsterWaypoint?.();
    if (wp) monster.position = { ...wp };
    enemyAi.update(60);
  }
  assert.equal(monsterPlays.length, 1, '绕过短墙取得视线后正常出招');
  assert.equal(hasLine(monster.position, hero.position), true, '出手瞬间必须具备畅通攻击视线');

  // 2) 伙伴 AI：玩家仅点选未交战的墙后怪物时不盲目出击；一旦该怪正在攻击我方，伙伴绕过墙角后再射击且不在墙后空放技能
  const ally: Combatant = { id: 'ally-ranger', team: 'party', position: { x: 80, y: 48 }, bounds: unitBox };
  const leader: Combatant = { id: 'leader', team: 'party', position: { x: 64, y: 48 }, bounds: unitBox };
  const targetMob: Combatant = { id: 'wall-mob', team: 'hostile', position: { x: 128, y: 48 }, bounds: unitBox };
  const partyPlays: ActionPlayback[] = [];
  let mobTarget: string | undefined;
  let allyWaypoint: (() => Point | undefined) | undefined;
  const arrowSkillDef = battleCatalog.skills['multiple-arrow'] ?? battleCatalog.skills[battleCatalog.classes.find(c => c.id === 'ranger')!.skills[0]!]!;
  const aiSkill: EnemyPlayableSkill = {
    id: 'ranger-skill',
    name: arrowSkillDef.name,
    action: arrowSkillDef.action!,
    clips: { north: 'idle-north', south: 'idle-south', east: 'idle-east', west: 'idle-west' },
    manaCost: 0,
    frequency: 2,
  };
  const partyPort: PartyPort = {
    cooldowns: new CombatCooldownStore(() => 0).forActor(ally.id),
    actor: id => [ally, leader, targetMob].find(a => a.id === id),
    candidates: () => [ally, leader, targetMob],
    hasLineOfAttack: hasLine,
    leader: () => leader,
    leaderFacing: () => 'east',
    followSlot: () => 0,
    focusTarget: () => targetMob.id,
    targetOf: id => (id === targetMob.id ? mobTarget : undefined),
    inCombat: () => true,
    facing: () => 'east',
    face: () => {},
    navigationBounds: () => nav.bounds,
    canStand: p => nav.terrainFree(p),
    followPath: next => { allyWaypoint = next; },
    moveToward: () => assert.fail('party AI must use pathfinding'),
    stop: () => { allyWaypoint = undefined; },
    relocate: p => { ally.position = { ...p }; },
    skills: () => [aiSkill],
    skillUses: () => ['damage'],
    vitals: () => ({ health: 100, maxHealth: 100, mana: 100, maxMana: 100 }),
    attacking: () => false,
    attackRange: () => rangerAttack.approachDistanceUnits,
    play: action => { partyPlays.push(action); return () => {}; },
    frame: () => {},
    clearEffects: () => {},
  };
  const partyCombat = new CombatController(ally.id, rangerAttack, partyPort);
  const partyAi = new PartyController(ally.id, partyPort, partyCombat);

  assert.equal(choosePartyAction(ally, targetMob, partyPort, partyCombat), undefined, '墙后目标不触发伙伴技能评分');
  partyAi.update(60);
  assert.equal(partyPlays.length, 0, '仅点选墙后未开战怪物时伙伴不隔墙攻击');

  mobTarget = leader.id;
  for (let step = 0; step < 60 && !partyPlays.length; step++) {
    const wp = allyWaypoint?.();
    if (wp) ally.position = { ...wp };
    partyAi.update(60);
  }
  assert.ok(partyPlays.length > 0, '怪物接战后伙伴绕过短墙正常接敌');
  assert.equal(hasLine(ally.position, targetMob.position), true, '伙伴出手位置具备畅通视线');
  assert.ok(attackDistance(ally.position, ally.bounds, targetMob.position, targetMob.bounds) <= rangerAttack.approachDistanceUnits);

  // 3) 友方召唤物 AI：隔墙不自索敌，受主人接战引导时绕墙取得视线后攻击
  const summon: Combatant = { id: 'summon-1', team: 'party', position: { x: 80, y: 48 }, bounds: unitBox };
  const summonPlays: ActionPlayback[] = [];
  let summonWaypoint: (() => Point | undefined) | undefined;
  let engaged: string[] = [];
  const summonPort: FriendlySummonPort = {
    ...enemyPort,
    cooldowns: new CombatCooldownStore(() => 0).forActor(summon.id),
    actor: id => [summon, leader, targetMob].find(a => a.id === id),
    candidates: () => [summon, leader, targetMob],
    followPath: next => { summonWaypoint = next; },
    stop: () => { summonWaypoint = undefined; },
    play: action => { summonPlays.push(action); return () => {}; },
    tactics: () => ({ engagedTargetIds: engaged, ownerTargetId: engaged[0], threats: [], partyIds: [leader.id] }),
    navigationSnapshot: () => ({ bounds: nav.bounds, start: { ...summon.position }, canStand: p => nav.terrainFree(p) }),
    tryRecall: () => false,
    autonomousTarget: () => true,
  };
  const summonAi = new FriendlySummonController(
    summon.id,
    leader.id,
    'hell-soldier',
    { aggression: 'active', awarenessRangeUnits: 12, canMove: true, canTurn: true, moveSpeedPxPerSecond: 120 },
    rangerAttack,
    summonPort,
  );
  for (let i = 0; i < 5; i++) summonAi.step();
  assert.equal(summonPlays.length, 0, '友方召唤物不隔墙自主索敌攻击');

  engaged = [targetMob.id];
  for (let i = 0; i < 60 && !summonPlays.length; i++) {
    const wp = summonWaypoint?.();
    if (wp) summon.position = { ...wp };
    summonAi.step();
  }
  assert.equal(summonPlays.length, 1, '召唤物绕过短墙后正常攻击');
  assert.equal(hasLine(summon.position, targetMob.position), true);
});

test('WorldCombat scene integration on piolren rocky mountain prevents cross-cliff attacks and allows same-path combat', async t => {
  // 命中判定按 0–999 掷骰，低掷会 miss；固定高掷，让这段只验证攻击视线而不是命中率。
  t.mock.method(Math, 'random', () => 0.999);
  const stats = loadCharacterStatsCatalog();
  const items = loadItemCatalog();
  const campaign = loadCampaignCatalog();
  const companions = loadCompanionCatalog();
  const drops = loadDropCatalog();
  const hero = new BattleCharacter('ranger', stats, items);
  const session = new Session(campaign, undefined, undefined, items, hero, battleCatalog, stats, companions);

  const map: WorldMap = { ...rockyMountain, enemySpawns: [] };
  const movement = createFakeMovementWorld(new NavigationWorld(map));
  const roster = new WorldEnemyRoster(session, map, []);
  const rockyEnemyIds = new Set((rockyMountain.enemySpawns ?? []).map(spawn => spawn.enemyId));
  const enemyDef = battleCatalog.enemies.find(
    e => rockyEnemyIds.has(e.id) && e.basicAttack !== null && e.behavior.aggression === 'active',
  ) ?? battleCatalog.enemies.find(e => rockyEnemyIds.has(e.id) && e.basicAttack !== null)!;
  // 1 级角色打 47 级怪会因等级差偶尔只造成 0 伤害，命中与否变成掷骰；把测试角色升到怪物等级，
  // 让这段只验证攻击视线，而不是等级压制。
  let experience = 0;
  for (let level = 1; level < (enemyDef.level ?? 1); level++) experience += stats.experience[level - 1] ?? 0;
  hero.addExperience(experience);
  const placed = roster.placeEnemy(enemyDef.id, 200, 408);

  const fixture = await createTestWorldCombat({
    map,
    hero,
    session,
    battleCatalog,
    drops,
    roster,
    movement,
  });
  movement.place(fixture.playerVisual, { x: 168, y: 408 });
  await fixture.combat.start();

  const initialEnemyHp = roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health;
  const initialHeroHp = hero.player.health;

  // 玩家在 (168,408)，怪物在隔着石山崖壁的 (200,408)：无论玩家按键还是推进逻辑帧，双方均不能隔崖伤血
  fixture.combat.selectEnemy(placed.key);
  fixture.combat.attack();
  for (let i = 0; i < 30; i++) fixture.combat.update(60, true);
  assert.equal(roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health, initialEnemyHp, '玩家不能隔着石山崖壁打伤上层怪物');
  assert.equal(hero.player.health, initialHeroHp, '上层怪物不能隔着石山崖壁打伤下层玩家');

  // 先让跨崖那次动作与射后节奏锁结束，再把玩家移到同层 12 格射程边缘。
  // 复用同一场景会带着上一轮在途箭矢与普攻节奏锁，直接按攻击可能被拒绝。
  for (let i = 0; i < 60 && (fixture.combat.attackState !== 'idle' || fixture.combat.basicLocked); i++) fixture.combat.update(60, true);

  movement.place(fixture.playerVisual, { x: 200, y: 504 });
  fixture.combat.selectEnemy(placed.key);
  fixture.combat.attack();
  const sameLayerHp = roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health;
  for (let i = 0; i < 60; i++) {
    fixture.combat.update(60, true);
    if (roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health < sameLayerHp) break;
  }
  assert.ok(roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health < sameLayerHp, '同层无阻挡山道可正常命中怪物');

  fixture.combat.destroy();
});

test('world barrier classification, four-wall terrain symmetry, sub-epsilon ray crossing, and flow-field cliff seeding', () => {
  // 1) 真实地图实体分类：门/栅栏/路障/巨石/宝箱阻挡视线，昏迷士兵/商人/泉水/开关不充当防弹掩体
  assert.equal(actorBlocksLineOfAttack({ id: 'closed-door-6b754235', collision: unitBox }), true);
  assert.equal(actorBlocksLineOfAttack({ id: 'fence-d81a4024', collision: unitBox }), true);
  assert.equal(actorBlocksLineOfAttack({ id: 'barricade-4ae2c96a', collision: unitBox }), true);
  assert.equal(actorBlocksLineOfAttack({ id: 'boulder2-01484abb', collision: unitBox }), true);
  assert.equal(actorBlocksLineOfAttack({ id: 'treasure-box-a0caef88', chest: 'ordinary', collision: unitBox }), true);
  assert.equal(actorBlocksLineOfAttack({ id: 'collapsed-berkel-soldier-2c527b41', collision: unitBox }), false);
  assert.equal(actorBlocksLineOfAttack({ id: 'clear-springs-f6f095b4', collision: unitBox }), false);
  assert.equal(actorBlocksLineOfAttack({ id: 'switch-81c1a471', collision: unitBox }), false);
  assert.equal(actorBlocksLineOfAttack({ id: 'innkeeper-ad05fa66', service: 'innkeeper', collision: unitBox }), false);
  assert.equal(actorBlocksLineOfAttack({ id: 'npc-guard', portrait: 'guard.png', collision: unitBox }), false);

  // 2) 四周封墙房间 [16,48]x[16,48]：紧贴东/西/南/北四面墙外沿平行射击完全对称放行，亚阈值跨格穿入阻挡格精确拦截
  const roomBlocked = Array<boolean>(16).fill(true);
  for (const r of [1, 2]) for (const c of [1, 2]) roomBlocked[r * 4 + c] = false;
  const room: CollisionMap = { name: 'room', tileSize: 16, columns: 4, rows: 4, blocked: roomBlocked };
  assert.equal(segmentBlockedByTerrain(room, 0, 0, { x: 16, y: 24 }, { x: 16, y: 40 }), false, '贴西墙平行畅通');
  assert.equal(segmentBlockedByTerrain(room, 0, 0, { x: 48, y: 24 }, { x: 48, y: 40 }), false, '贴东墙平行对称畅通');
  assert.equal(segmentBlockedByTerrain(room, 0, 0, { x: 24, y: 16 }, { x: 40, y: 16 }), false, '贴北墙平行畅通');
  assert.equal(segmentBlockedByTerrain(room, 0, 0, { x: 24, y: 48 }, { x: 40, y: 48 }), false, '贴南墙平行对称畅通');

  const centerPillarBlocked = Array<boolean>(9).fill(false);
  centerPillarBlocked[1 * 3 + 1] = true;
  const pillarMap: CollisionMap = { name: 'pillar', tileSize: 16, columns: 3, rows: 3, blocked: centerPillarBlocked };
  assert.equal(segmentBlockedByTerrain(pillarMap, 0, 0, { x: 16 - 4e-8, y: 8 }, { x: 16 + 4e-8, y: 40 }), true, '亚阈值跨格穿入阻挡格必须拦截');

  // 3) 共享流场在比奥利安石山不得跨对角阶梯崖壁向崖下播撒 0 距离种子
  const nav = new NavigationWorld(rockyMountain);
  const flow = createFlowField(
    { x: 184, y: 392 },
    {
      bounds: nav.bounds,
      canStand: p => nav.terrainFree(p),
      hasLineOfAttack: (from, to) => nav.hasLineOfAttack(from, to),
    },
    19.31,
  );
  flow.step(4096);
  assert.ok(flow.distanceAt({ x: 168, y: 408 }) > 0, '隔着石山对角崖壁的下层格子不能成为 0 距离流场终点');
});

test('charge avoids stopping behind thin walls, locked target is never hijacked, and launchOrigin preserves shoot-and-cover & ground pillars', () => {
  const nav = new NavigationWorld(makeShortWallMap());
  const hasLine = (from: Point, to: Point) => nav.hasLineOfAttack(from, to);

  // 1) 冲锋技能（狂暴突进）：斜角冲向短墙东侧怪物时，不会停在墙西侧 (88,88) 空挥，而是绕过 y=96 墙端落到具备攻击视线的格子
  const rush = battleCatalog.skills['rush-of-anger']!.action!;
  const warrior: Combatant = { id: 'warrior', team: 'party', position: { x: 94, y: 128 }, bounds: unitBox, facing: 'north' };
  const wallEastMob: Combatant = { id: 'mob-east', team: 'hostile', position: { x: 119, y: 92 }, bounds: unitBox };
  const plan = chargeLanding(warrior, wallEastMob, rush.charge!, {
    canPlaceBody: p => nav.canPlaceBody({ collision: unitBox }, p),
    canRelocateReach: p => nav.sameTerrainRegion(warrior.position, p),
    canRelocateVerify: p => nav.terrainFree(p),
    hasLineOfAttack: hasLine,
  });
  assert.ok(plan, '冲锋绕过短墙末端找到合法落点');
  assert.equal(hasLine(plan.destination, wallEastMob.position), true, '冲锋落点对目标具备无阻挡攻击视线');

  // 2) 手动锁定目标（selectedId）被墙遮挡时按技能快捷键，绝不静默改打旁边小怪吞掉大招冷却
  let frame = 0;
  let contacts = 0;
  let impactEvents = 0;
  let unitHits = 0;
  const runtime = new CombatRuntime(() => frame);
  const cooldowns = new CombatCooldownStore(() => frame);
  const rangerClass = battleCatalog.classes.find(c => c.id === 'ranger')!;
  const basic = resolveBasicAttack(battleCatalog, rangerClass);
  const caster: Combatant = { id: 'caster', team: 'party', position: { x: 80, y: 48 }, bounds: unitBox, facing: 'south' };
  const bossBehindWall: Combatant = { id: 'boss', team: 'hostile', position: { x: 128, y: 48 }, bounds: unitBox };
  const nearbyTrash: Combatant = { id: 'trash', team: 'hostile', position: { x: 80, y: 80 }, bounds: unitBox };
  const actors = new Map<string, Combatant>([
    [caster.id, caster],
    [bossBehindWall.id, bossBehindWall],
    [nearbyTrash.id, nearbyTrash],
  ]);
  const dispatcher = new CombatActionDispatcher({
    runtime,
    catalog: battleCatalog,
    actor: id => actors.get(id),
    candidates: () => [...actors.values()],
    hasLineOfAttack: hasLine,
    random: () => 0.5,
    viewport: () => ({ width: 800, height: 480 }),
    pose: () => {},
    effect: () => {},
    flight: () => {},
    screen: () => {},
    notify: name => { if (name === 'basic-attack-impact') impactEvents++; },
    canSummonAt: () => true,
    nearestSummonSpot: p => p,
    beginSummons: () => {},
    summon: () => undefined,
  });
  const port: CombatPort = {
    cooldowns: cooldowns.forActor(caster.id),
    isPaused: () => runtime.paused,
    actor: id => actors.get(id),
    candidates: () => [...actors.values()],
    hasLineOfAttack: hasLine,
    facing: () => caster.facing ?? 'south',
    canStand: p => nav.terrainFree(p),
    stop: () => {},
    moveToward: () => {},
    relocate: p => { caster.position = { ...p }; },
    clearEffects: () => runtime.cancel(caster.id),
    play: (action, onFrame, complete) => runtime.play(action, { sourceFrames: action.skill ? 20 : basic.effectiveCycleFrames, frameDurationMs: 60 }, onFrame, complete),
    frame: (action, idx, contact, ready, area) => dispatcher.frame(action, idx, contact, ready, () => {}, undefined, area),
    unit: () => { unitHits++; return 'success'; },
    contact: () => { contacts++; },
  };
  const controller = new CombatController(caster.id, basic, port);
  runtime.registerActor(caster.id, controller);

  assert.equal(controller.selectTarget('boss'), true);
  const starterId = rangerClass.skills[0]!;
  const starterAction = battleCatalog.skills[starterId]!.action!;
  assert.equal(controller.requestManualSkill({ id: starterId, action: starterAction, level: 1, manaCost: 0 }), 'no-target');
  assert.equal(controller.selectedTargetId(), 'boss', '锁定目标不被篡改为旁边小怪');
  assert.equal(controller.skillReady(starterId), true, '受阻未出手不扣技能冷却');

  // 3) 射后进掩体（launchOrigin）正常命中；目标进掩体则伤害与受击通知双双拦截
  caster.position = { x: 80, y: 120 };
  nearbyTrash.position = { x: 144, y: 120 };
  assert.equal(controller.selectTarget('trash'), true);
  assert.equal(controller.request(), 'started');
  for (let i = 0; i < 11; i++) runtime.step(++frame);
  // 箭已离弦，射手立刻退入墙西封闭段 (80, 48)，目标仍站在空地 (144, 120)
  caster.position = { x: 80, y: 48 };
  for (let i = 0; i < 20 && !runtime.idle; i++) runtime.step(++frame);
  assert.equal(contacts, 1, '合法射出的箭矢在射手退入掩体后仍正常命中原地目标');
  assert.equal(impactEvents, 1);

  // 反之：射手在空地射出箭矢后，目标躲入墙东封闭段 (128, 48)，既无伤害也不播穿墙受击通知
  caster.position = { x: 80, y: 120 };
  assert.equal(controller.requestTarget('trash'), 'started');
  for (let i = 0; i < 11; i++) runtime.step(++frame);
  nearbyTrash.position = { x: 128, y: 48 };
  for (let i = 0; i < 20 && !runtime.idle; i++) runtime.step(++frame);
  assert.equal(contacts, 1, '目标躲入墙后不造成穿墙伤害');
  assert.equal(impactEvents, 1, '目标躲入墙后不触发穿墙受击特效通知');

  // 4) 驻留地面法阵（火之祭奠 fire-offering）：施法后术士拐进墙后，已在空地生成的火柱仍正常灼烧目标
  caster.position = { x: 80, y: 120 };
  nearbyTrash.position = { x: 144, y: 120 };
  const fireOffering = battleCatalog.skills['fire-offering']!.action!;
  assert.equal(controller.selectTarget('trash'), true);
  assert.equal(controller.requestManualSkill({ id: 'fire-offering', action: fireOffering, level: 1, manaCost: 0 }), 'started');
  for (let i = 0; i < 6; i++) runtime.step(++frame);
  caster.position = { x: 80, y: 48 };
  for (let i = 0; i < 20 && !runtime.idle; i++) runtime.step(++frame);
  assert.ok(unitHits > 0, '已落地的火之祭奠不因施法者事后走入掩体而哑火');
  runtime.dispose();
});

test('immobile bosses retarget visible threats, rooted companions fight back, priest casts blinding-flash/holy-sacrifice behind cover, and continuous physics steps clear wall corners', () => {
  const nav = new NavigationWorld(makeShortWallMap());
  const hasLine = (from: Point, to: Point) => nav.hasLineOfAttack(from, to);
  const meleeAttack = resolveBasicAttack(battleCatalog, battleCatalog.classes.find(c => c.id === 'warrior')!);
  const rangerAttack = resolveBasicAttack(battleCatalog, battleCatalog.classes.find(c => c.id === 'ranger')!);

  // 1) 不可移动首领：最高仇恨主坦躲在墙东 (128,48)，脆皮输出贴脸站在首领旁 (80,56)，首领不发呆也不清表，立即转打贴脸输出并能释放纯召唤技
  const boss: Combatant = { id: 'immobile-boss', team: 'hostile', position: { x: 80, y: 48 }, bounds: unitBox };
  const hiddenTank: Combatant = { id: 'tank', team: 'party', position: { x: 128, y: 48 }, bounds: unitBox };
  const exposedDps: Combatant = { id: 'dps', team: 'party', position: { x: 80, y: 56 }, bounds: unitBox };
  const bossPlays: ActionPlayback[] = [];
  const bossThreat = new Map<string, number>([['tank', 1000], ['dps', 200]]);
  let threatClears = 0;
  const bossPort: EnemyPort = {
    cooldowns: new CombatCooldownStore(() => 0).forActor(boss.id),
    actor: id => [boss, hiddenTank, exposedDps].find(a => a.id === id),
    candidates: () => [boss, hiddenTank, exposedDps],
    hasLineOfAttack: hasLine,
    facing: () => 'south',
    home: () => ({ x: 80, y: 48 }),
    navigationBounds: () => nav.bounds,
    canStand: p => nav.terrainFree(p),
    moveToward: () => {},
    followPath: () => {},
    stop: () => {},
    relocate: () => {},
    play: action => { bossPlays.push(action); return () => {}; },
    frame: () => {},
    clearEffects: () => {},
    threat: {
      select: () => 'tank',
      notice: id => { bossThreat.set(id, 100); },
      has: id => bossThreat.has(id),
      clear: () => { threatClears++; bossThreat.clear(); },
    },
  };
  const bossAi = new EnemyController(
    boss.id,
    { aggression: 'active', awarenessRangeUnits: 12, canMove: false, canTurn: true, moveSpeedPxPerSecond: 0 },
    meleeAttack,
    bossPort,
    [],
    () => 0,
  );
  bossAi.update(60);
  assert.equal(threatClears, 0, '不可移动首领不清空全团仇恨');
  assert.equal(bossPlays.length, 1, '不可移动首领在主坦躲墙后时立即攻击眼前的次仇恨目标');
  assert.equal(bossPlays[0]!.target?.id, 'dps');

  // 2) 伙伴 AI：连续 1.667px/帧真实物理步绕墙角（含 combatAnchor 侧翼锚点与 0.5px 末航点保护）不会卡死在墙角外 0.4px，定身时也会还击贴脸怪
  const ally: Combatant = { id: 'ally', team: 'party', position: { x: 64, y: 48 }, bounds: unitBox };
  const leader: Combatant = { id: 'leader', team: 'party', position: { x: 136, y: 88 }, bounds: unitBox };
  const cornerMob: Combatant = { id: 'corner-mob', team: 'hostile', position: { x: 128, y: 80 }, bounds: unitBox };
  const bruiserOnAlly: Combatant = { id: 'bruiser', team: 'hostile', position: { x: 64, y: 56 }, bounds: unitBox };
  const allyPlays: ActionPlayback[] = [];
  let nextWp: (() => Point | undefined) | undefined;
  const partyPort: PartyPort = {
    cooldowns: new CombatCooldownStore(() => 0).forActor(ally.id),
    actor: id => [ally, leader, cornerMob, bruiserOnAlly].find(a => a.id === id),
    candidates: () => [ally, leader, cornerMob],
    hasLineOfAttack: hasLine,
    leader: () => leader,
    leaderFacing: () => 'north',
    followSlot: () => 0,
    focusTarget: () => cornerMob.id,
    targetOf: id => (id === cornerMob.id ? leader.id : id === bruiserOnAlly.id ? ally.id : undefined),
    inCombat: () => true,
    facing: () => 'east',
    face: () => {},
    navigationBounds: () => nav.bounds,
    canStand: p => nav.terrainFree(p),
    followPath: fn => { nextWp = fn; },
    moveToward: () => {},
    stop: () => { nextWp = undefined; },
    relocate: p => { ally.position = { ...p }; },
    skills: () => [],
    skillUses: () => [],
    vitals: () => ({ health: 100, maxHealth: 100, mana: 100, maxMana: 100 }),
    attacking: () => false,
    attackRange: () => rangerAttack.approachDistanceUnits,
    play: action => { allyPlays.push(action); return () => {}; },
    frame: () => {},
    clearEffects: () => {},
  };
  const allyCombat = new CombatController(ally.id, rangerAttack, partyPort);
  const allyAi = new PartyController(ally.id, partyPort, allyCombat);

  for (let tick = 0; tick < 80 && !allyPlays.length; tick++) {
    allyAi.update(60);
    // 模拟每 60ms 内 3.6 个 60fps 物理小步（每步 1.667px），复现真实擦角亚像素到达
    for (let sub = 0; sub < 4; sub++) {
      const wp = nextWp?.();
      if (!wp) break;
      const dx = wp.x - ally.position.x, dy = wp.y - ally.position.y, d = Math.hypot(dx, dy);
      const step = Math.min(d, 1.667);
      if (step > 0) ally.position = { x: ally.position.x + (dx / d) * step, y: ally.position.y + (dy / d) * step };
    }
  }
  assert.ok(allyPlays.length > 0, '带侧翼锚点的佣兵在连续物理微步下顺利绕过短墙出手，不罚站死锁');
  assert.equal(hasLine(ally.position, cornerMob.position), true);

  // 定身佣兵在集火目标躲墙后时立即反击贴脸怪 bruiser
  allyPlays.length = 0;
  allyCombat.cancel(true);
  ally.position = { x: 64, y: 48 };
  ally.states = ['immobilized'];
  partyPort.candidates = () => [ally, leader, cornerMob, bruiserOnAlly];
  allyAi.update(60);
  assert.equal(allyPlays.length, 1, '被定身佣兵不死锁墙后怪，立即还击贴脸近战怪');
  assert.equal(allyPlays[0]!.target?.id, 'bruiser');

  // 3) 祭司站在墙西 (80,88)，主坦站在墙角通道 (96,104) 被墙东怪物 (128,88) 围攻残血：祭司虽看不见怪物，仍释放耀眼的闪光与圣徒之牺牲救场
  const priest: Combatant = { id: 'priest', team: 'party', position: { x: 80, y: 88 }, bounds: unitBox };
  const frontTank: Combatant = { id: 'front-tank', team: 'party', position: { x: 96, y: 104 }, bounds: unitBox };
  const eastAttacker: Combatant = { id: 'east-mob', team: 'hostile', position: { x: 128, y: 88 }, bounds: unitBox };
  assert.equal(hasLine(priest.position, eastAttacker.position), false, '祭司与怪物之间隔着短墙');
  const flashDef = battleCatalog.skills['blinding-flash']!;
  const sacrificeDef = battleCatalog.skills['holy-sacrifice']!;
  const clips = { north: 'idle-north', south: 'idle-south', east: 'idle-east', west: 'idle-west' } as const;
  const flashSkill: EnemyPlayableSkill = { id: 'blinding-flash', name: flashDef.name, action: flashDef.action!, clips, manaCost: 0, frequency: 2 };
  const sacrificeSkill: EnemyPlayableSkill = { id: 'holy-sacrifice', name: sacrificeDef.name, action: sacrificeDef.action!, clips, manaCost: 0, frequency: 2 };
  let activeSkills: EnemyPlayableSkill[] = [flashSkill];
  const priestPort: PartyPort = {
    ...partyPort,
    cooldowns: new CombatCooldownStore(() => 0).forActor(priest.id),
    actor: id => [priest, frontTank, eastAttacker].find(a => a.id === id),
    candidates: () => [priest, frontTank, eastAttacker],
    targetOf: id => (id === eastAttacker.id ? frontTank.id : undefined),
    skills: () => activeSkills,
    skillUses: id => companionCatalog.autoSkills[id]?.uses ?? [],
    vitals: id => (id === frontTank.id ? { health: 30, maxHealth: 100, mana: 50, maxMana: 100 } : { health: 90, maxHealth: 100, mana: 100, maxMana: 100 }),
  };
  const priestCombat = new CombatController(priest.id, rangerAttack, priestPort);
  const flashChoice = choosePartyAction(priest, eastAttacker, priestPort, priestCombat);
  assert.ok(flashChoice && 'skill' in flashChoice && flashChoice.skill.id === 'blinding-flash', '祭司在墙后仍释放耀眼的闪光群抬残血队友');

  activeSkills = [sacrificeSkill];
  const sacrificeChoice = choosePartyAction(priest, eastAttacker, priestPort, priestCombat);
  assert.ok(sacrificeChoice && 'skill' in sacrificeChoice && sacrificeChoice.skill.id === 'holy-sacrifice', '祭司在墙后仍为主坦挂圣徒之牺牲');
});
