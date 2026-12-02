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
  rearLanding,
  resolveCueTargets,
  type ActionPlayback,
  type CombatPort,
  type Combatant,
} from '../src/domain/combat.ts';
import { attackSplashTargets, selectAttackSplashCenter } from '../src/domain/attack-splash.ts';
import type { ActorDefinition, WorldMap } from '../src/domain/content.ts';
import { EnemyController, type EnemyPort } from '../src/domain/enemy-ai.ts';
import { FriendlySummonController, type FriendlySummonPort } from '../src/domain/friendly-summon-ai.ts';
import { NavigationWorld, type NavigationActor } from '../src/domain/navigation-world.ts';
import type { CollisionMap, Point } from '../src/domain/navigation.ts';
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

test('WorldCombat scene integration on piolren rocky mountain prevents cross-cliff attacks and allows same-path combat', async () => {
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

  // 将玩家移到与怪物同一层无阻挡通道 (200,432) 后，普攻正常造成伤害
  movement.place(fixture.playerVisual, { x: 200, y: 432 });
  fixture.combat.selectEnemy(placed.key);
  fixture.combat.attack();
  for (let i = 0; i < 30; i++) fixture.combat.update(60, true);
  assert.ok(roster.enemySnapshot(placed.key, enemyDef, hero.level)!.health < initialEnemyHp, '同层无阻挡山道可正常命中怪物');

  fixture.combat.destroy();
});
