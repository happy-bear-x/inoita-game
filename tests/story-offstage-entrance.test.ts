import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCampaign } from '../src/application/content-validation.ts';
import { validateStoryPerformance } from '../src/application/story-performance-validation.ts';
import type { SceneActorState, SceneSnapshot } from '../src/domain/scene-snapshot.ts';
import {
  pendingEntranceAliases,
  type PerformanceAction,
  type StoryStage,
  type StoryStageSnapshot,
} from '../src/domain/story-performance.ts';
import {
  applyStorySceneAction,
  boundSceneActor,
  hidePendingEntrances,
  resolveStoryScene,
} from '../src/domain/story-scene.ts';
import type { WorldIndex, WorldMap } from '../src/domain/content.ts';
import type { StoryNode } from '../src/domain/story-graph.ts';

const read = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../public/content/${file}`, import.meta.url), 'utf8')) as T;

const campaign = parseCampaign(read('campaign.json'));
const world = read<WorldIndex>('world.json');
const maps = new Map<string, WorldMap>(
  world.maps.map(ref => [
    ref.id,
    JSON.parse(readFileSync(new URL(`../public/${ref.file}`, import.meta.url), 'utf8')) as WorldMap,
  ]),
);

type NodeAction = StoryNode['presentation'][number];

function stageOf(scriptId: string, nodeId: string): { presentation: readonly NodeAction[]; stage: StoryStage; stageIndex: number } {
  const node = campaign.scripts[scriptId]!.nodes.find(candidate => candidate.id === nodeId)!;
  assert.ok(node, `${scriptId}/${nodeId} 节点不存在`);
  const stageIndex = node.presentation.findIndex(action => action.type === 'stage');
  assert.ok(stageIndex >= 0, `${scriptId}/${nodeId} 缺少 stage`);
  return {
    presentation: node.presentation,
    stage: node.presentation[stageIndex] as StoryStage,
    stageIndex,
  };
}

function replayUntil(
  scriptId: string,
  nodeId: string,
  stopIndex: number,
  worldActors: SceneActorState[] = [],
): StoryStageSnapshot {
  const { presentation, stage, stageIndex } = stageOf(scriptId, nodeId);
  const source: SceneSnapshot = {
    map: stage.map,
    actors: [
      { id: 'player', actor: campaign.start.actor, memberId: 'player', x: stage.x, y: stage.y, facing: stage.facing, visible: true },
      ...worldActors,
    ],
  };
  let snapshot = resolveStoryScene(stage, source);
  const pending = pendingEntranceAliases(presentation.slice(stageIndex + 1));
  if (pending.length) snapshot = hidePendingEntrances(snapshot, stage, pending);
  for (let i = stageIndex + 1; i < stopIndex; i++) {
    const action = presentation[i]!;
    if (action.type === 'stage') break;
    if (
      action.type === 'dialogue' || action.type === 'choice' || action.type === 'quest-popup'
      || action.type === 'sound' || action.type === 'music' || action.type === 'stop-audio'
      || action.type === 'wait' || action.type === 'fade' || action.type === 'camera'
      || action.type === 'camera-point' || action.type === 'effect' || action.type === 'location-effect'
      || action.type === 'map-effect' || action.type === 'instant-message' || action.type === 'refresh-appearance'
    ) continue;
    snapshot = applyStorySceneAction(snapshot, action);
  }
  return snapshot;
}

test('孤立的训练兵前置（event-158/scene-2）：士兵在门外呼喊前保持隐身，之后才在门口现身', () => {
  const { presentation } = stageOf('event-158', 'scene-2');
  const shoutIndex = presentation.findIndex(
    action => action.type === 'dialogue' && action.text.includes('卓拉德大人'),
  );
  const entranceIndex = presentation.findIndex(
    action => action.type === 'appear' && action.target === 'shadow-soldier',
  );
  assert.ok(shoutIndex > 0, '应存在士兵门外呼喊台词');
  assert.ok(entranceIndex > shoutIndex, '士兵正式 appear 必须在门外呼喊之后');

  const beforeEntrance = replayUntil('event-158', 'scene-2', entranceIndex);
  const soldierBefore = boundSceneActor(beforeEntrance, 'shadow-soldier')!;
  assert.equal(soldierBefore.visible, false, '卓拉德与凯恩对话时黑教团士兵不应提前站在房门口');

  const afterEntrance = replayUntil('event-158', 'scene-2', entranceIndex + 1);
  const soldierAfter = boundSceneActor(afterEntrance, 'shadow-soldier')!;
  assert.deepEqual([soldierAfter.visible, soldierAfter.x, soldierAfter.y], [true, 216, 200]);
});

test('中途入场的 NPC/敌人不会在开场提前站在地图角落或入口（涵盖地图已有实体、动态图与孤立 remove-enemy 清理）', () => {
  const cases: { script: string; node: string; target: string; expectXY: [number, number]; expectedAppears?: number; existingOnMap?: SceneActorState }[] = [
    { script: 'event-10', node: 'scene-1', target: 'darius', expectXY: [232, 72], expectedAppears: 2 },
    { script: 'event-19', node: 'scene-2', target: 'saint', expectXY: [168, 120] },
    { script: 'event-27', node: 'scene-1', target: 'enemy-queen-spider-1', expectXY: [216, 72] },
    { script: 'event-142', node: 'scene-1', target: 'story-cornette-db80543f', expectXY: [248, 312] },
    { script: 'event-157', node: 'scene-2', target: 'darius', expectXY: [216, 200] },
    { script: 'event-162', node: 'scene-1', target: 'story-berkel-dispatch-soldier-1dce097c', expectXY: [40, 328] },
    { script: 'event-183', node: 'scene-2', target: 'darius', expectXY: [120, 120] },
    { script: 'event-198', node: 'scene-5', target: 'story-azad-c7a37952-53', expectXY: [312, 600] },
    { script: 'event-207', node: 'scene-1', target: 'story-yirien-27c6ae81', expectXY: [280, 264] },
    { script: 'event-260', node: 'scene-6', target: 'story-chasers-scout-captain-0a9dd359', expectXY: [24, 248] },
    { script: 'event-326', node: 'scene-1', target: 'dominique-632', expectXY: [200, 584] },
    {
      script: 'event-388', node: 'scene-2', target: 'dominique-850ecc9b', expectXY: [344, 184],
      existingOnMap: {
        id: 'entity:dominique-world', actor: 'dominique-850ecc9b', characterId: 'npc-452',
        worldEntityId: 'dominique-world', x: 120, y: 152, facing: 'south', visible: true,
      },
    },
    { script: 'event-411', node: 'scene-2', target: 'portia', expectXY: [248, 200] },
    {
      script: 'event-456', node: 'scene-4', target: 'elinia-603', expectXY: [232, 184],
      existingOnMap: {
        id: 'entity:elinia-world', actor: 'elinia-603', characterId: 'npc-603',
        worldEntityId: 'elinia-world', x: 232, y: 184, facing: 'south', visible: true,
      },
    },
    { script: 'event-4', node: 'scene-1', target: 'berkel-soldier-1f8decbe', expectXY: [8, 184] },
    { script: 'event-69', node: 'scene-2', target: 'nirniti-3c3ca603', expectXY: [136, 440] },
  ];

  for (const item of cases) {
    const { presentation } = stageOf(item.script, item.node);
    const appears = presentation
      .map((action, index) => ({ action, index }))
      .filter(({ action }) => action.type === 'appear' && action.target === item.target);
    assert.equal(appears.length, item.expectedAppears ?? 1, `${item.script}/${item.node} ${item.target} appear 次数不符`);
    const entranceIndex = appears[0]!.index;

    const before = replayUntil(item.script, item.node, entranceIndex, item.existingOnMap ? [item.existingOnMap] : []);
    assert.equal(
      boundSceneActor(before, item.target)!.visible,
      false,
      `${item.script}/${item.node} ${item.target} 在正式入场前不应可见`,
    );

    const after = replayUntil(item.script, item.node, entranceIndex + 1, item.existingOnMap ? [item.existingOnMap] : []);
    const actor = boundSceneActor(after, item.target)!;
    assert.deepEqual(
      [actor.visible, actor.x, actor.y],
      [true, item.expectXY[0], item.expectXY[1]],
      `${item.script}/${item.node} ${item.target} 应落在真实入场点`,
    );
  }

  // 画外音怪物 0x28 衍生的孤立 remove-enemy 命令必须同步清理，不能在战斗开始前误删 Boss
  for (const [scriptId, nodeId, enemyId] of [
    ['event-13', 'scene-1', 'enemy-berkel-dispatch-soldier-1'],
    ['event-27', 'scene-1', 'enemy-queen-spider-1'],
    ['event-152', 'scene-1', 'enemy-lunatic-djinn-1'],
  ] as const) {
    const node = campaign.scripts[scriptId]!.nodes.find(candidate => candidate.id === nodeId)!;
    assert.equal(
      node.commands.some(cmd => cmd.type === 'world' && cmd.command.kind === 'remove-enemy' && cmd.command.enemyId === enemyId),
      false,
      `${scriptId}/${nodeId} 不应残留画外音衍生的 remove-enemy ${enemyId}`,
    );
  }
});

test('纯画外音 NPC 与远程切镜/回忆过场不会在地图角落实体化或露出主角', () => {
  for (const [scriptId, nodeId, alias] of [
    ['event-45', 'scene-1', 'sahir-3dd7b1b2'],
    ['event-50', 'scene-2', 'story-arnen-soldier-4d35dd27-68'],
    ['event-52', 'scene-2', 'story-arnen-soldier-4d35dd27'],
    ['event-53', 'scene-1', 'story-arnen-soldier-4d35dd27-68'],
    ['event-74', 'scene-1', 'nirniti-3c3ca603'],
    ['event-85', 'scene-1', 'nirniti-3c3ca603'],
    ['event-187', 'scene-1', 'nirniti-3c3ca603'],
    ['event-342', 'scene-1', 'story-eara-e221699c'],
    ['event-421', 'scene-1', 'story-olaf-d48a31ff'],
    ['event-562', 'scene-1', 'story-olaf-d48a31ff'],
  ] as const) {
    const { stage, presentation } = stageOf(scriptId, nodeId);
    assert.equal(stage.cast.some(member => member.id === alias), false, `${scriptId}/${nodeId} 不应保留无用画外音 cast ${alias}`);
    assert.equal(
      presentation.some(action => action.type === 'appear' && action.target === alias),
      false,
      `${scriptId}/${nodeId} 不应为画外音生成 appear ${alias}`,
    );
  }

  for (const [scriptId, nodeId] of [
    ['event-20', 'scene-3'],
    ['event-116', 'scene-4'],
    ['event-181', 'scene-3'],
    ['event-211', 'scene-2'],
    ['event-302', 'scene-3'],
    ['event-302', 'scene-5'],
    ['event-302', 'scene-6'],
    ['event-316', 'scene-2'],
    ['event-337', 'scene-4'],
    ['event-378', 'scene-2'],
    ['event-558', 'scene-2'],
  ] as const) {
    const { presentation } = stageOf(scriptId, nodeId);
    const end = replayUntil(scriptId, nodeId, presentation.length);
    assert.equal(end.playerVisible, false, `${scriptId}/${nodeId} 远程切镜中主角不应现身`);
  }

  // event-402/scene-3 末尾在白屏中离场，scene-4 在白屏淡出后通过 appear 正式现身
  const ev402s3 = campaign.scripts['event-402']!.nodes.find(candidate => candidate.id === 'scene-3')!;
  assert.ok(ev402s3.presentation.some(action => action.type === 'leave' && action.target === 'player'));
  assert.equal(ev402s3.presentation.some(action => action.type === 'appear' && action.target === 'player'), false);

  for (const [scriptId, nodeId, expectXY] of [
    ['event-182', 'scene-3', [200, 408]],
    ['event-260', 'scene-6', [168, 216]],
    ['event-347', 'scene-2', [328, 56]],
    ['event-348', 'scene-2', [24, 264]],
    ['event-388', 'scene-2', [344, 184]],
    ['event-391', 'scene-9', [200, 200]],
    ['event-402', 'scene-4', [200, 200]],
    ['event-419', 'scene-2', [328, 56]],
    ['event-456', 'scene-4', [232, 232]],
    ['event-472', 'scene-4', [216, 280]],
    ['event-497', 'scene-4', [232, 280]],
    ['event-516', 'scene-4', [200, 216]],
  ] as const) {
    const { presentation } = stageOf(scriptId, nodeId);
    const entranceIndex = presentation.findIndex(action => action.type === 'appear' && action.target === 'player');
    assert.ok(entranceIndex > 0, `${scriptId}/${nodeId} 应存在主角正式入场`);
    const before = replayUntil(scriptId, nodeId, entranceIndex);
    assert.equal(before.playerVisible, false, `${scriptId}/${nodeId} 主角入场前不应提前可见`);
    const after = replayUntil(scriptId, nodeId, entranceIndex + 1);
    assert.deepEqual([after.playerVisible, after.x, after.y], [true, expectXY[0], expectXY[1]]);
  }
});

test('前往神圣骑士团（event-182/scene-3）：主角直接从底部入口走廊朝北现身入列，不再从大厅左上方绕路', () => {
  const { stage, presentation } = stageOf('event-182', 'scene-3');
  assert.deepEqual([stage.x, stage.y, stage.playerVisible], [200, 408, false]);
  assert.equal(
    presentation.some(
      action => (action.type === 'appear' || action.type === 'walk') && action.target === 'player' && action.x === 88 && action.y === 152,
    ),
    false,
    '不应残留左上角墙内坐标吸附产生的 (88, 152) 假现身点',
  );
  const entranceIndex = presentation.findIndex(action => action.type === 'appear' && action.target === 'player');
  assert.ok(entranceIndex > 0);
  const afterEntrance = replayUntil('event-182', 'scene-3', entranceIndex + 1);
  assert.deepEqual([afterEntrance.playerVisible, afterEntrance.x, afterEntrance.y, afterEntrance.facing], [true, 200, 408, 'north']);

  const firstDialogueIndex = presentation.findIndex(action => action.type === 'dialogue');
  const inFormation = replayUntil('event-182', 'scene-3', firstDialogueIndex);
  assert.deepEqual([inFormation.playerVisible, inFormation.x, inFormation.y, inFormation.facing], [true, 216, 328, 'north']);
});

test('全战役所有静态舞台与动态舞台不再残留原版地图外哨兵坐标', () => {
  const sentinelHits: string[] = [];
  const isDynamicSentinel = (x: number, y: number): boolean =>
    x >= 800 || y >= 800
    || (x === 648 && y === 648)
    || (x === 760 && y === 648)
    || (x === 8 && y >= 480);

  const checkStage = (scriptId: string, nodeId: string, stage: StoryStage): { map: WorldMap | undefined; dynamic: boolean } => {
    const map = maps.get(stage.map);
    const dynamic = stage.mapFromWorld === true;
    if (!dynamic && map) {
      if (stage.x < 0 || stage.x >= map.width || stage.y < 0 || stage.y >= map.height) {
        sentinelHits.push(`${scriptId}/${nodeId} static stage player (${stage.x},${stage.y}) 超出 ${map.id}`);
      }
      for (const member of stage.cast) {
        if (!member.unpositioned && (member.x < 0 || member.x >= map.width || member.y < 0 || member.y >= map.height)) {
          sentinelHits.push(`${scriptId}/${nodeId} static stage cast ${member.id} (${member.x},${member.y}) 超出 ${map.id}`);
        }
      }
    } else if (dynamic) {
      if (isDynamicSentinel(stage.x, stage.y)) {
        sentinelHits.push(`${scriptId}/${nodeId} dynamic stage player (${stage.x},${stage.y})`);
      }
      for (const member of stage.cast) {
        if (!member.unpositioned && isDynamicSentinel(member.x, member.y)) {
          sentinelHits.push(`${scriptId}/${nodeId} dynamic stage cast ${member.id} (${member.x},${member.y})`);
        }
      }
    }
    return { map, dynamic };
  };

  const checkAction = (scriptId: string, nodeId: string, map: WorldMap | undefined, dynamic: boolean, action: PerformanceAction): void => {
    if (action.type === 'parallel') {
      for (const child of action.actions) checkAction(scriptId, nodeId, map, dynamic, child);
      return;
    }
    if (action.type !== 'appear') return;
    if (!dynamic && map) {
      if (action.x < 0 || action.x >= map.width || action.y < 0 || action.y >= map.height) {
        sentinelHits.push(`${scriptId}/${nodeId} appear ${action.target} (${action.x},${action.y}) 超出 ${map.id}`);
      }
    } else if (isDynamicSentinel(action.x, action.y)) {
      sentinelHits.push(`${scriptId}/${nodeId} dynamic appear ${action.target} (${action.x},${action.y})`);
    }
  };

  for (const [scriptId, script] of Object.entries(campaign.scripts)) {
    let currentMap: WorldMap | undefined;
    let dynamic = false;
    for (const node of script.nodes) {
      if (node.stage) {
        const next = checkStage(scriptId, node.id, node.stage);
        currentMap = next.map;
        dynamic = next.dynamic;
      }
      for (const action of node.presentation) {
        if (action.type === 'stage') {
          const next = checkStage(scriptId, node.id, action);
          currentMap = next.map;
          dynamic = next.dynamic;
        } else if (action.type !== 'dialogue' && action.type !== 'choice' && action.type !== 'quest-popup') {
          checkAction(scriptId, node.id, currentMap, dynamic, action);
        }
      }
    }
  }
  assert.deepEqual(sentinelHits, [], `发现残留场外哨兵坐标：\n${sentinelHits.join('\n')}`);
});

test('validateStoryPerformance rejects out-of-bounds static stage and appear coordinates (direct and parallel)', () => {
  const roomId = 'kiyan-s-room-3b44ed56';
  const roomMap = maps.get(roomId)!;
  const subset = new Map([[roomId, roomMap]]);
  const makeCampaign = (presentation: PerformanceAction[]) => ({
    start: { map: roomId, x: 152, y: 136, facing: 'south', actor: 'kiyan' },
    events: [],
    quests: [],
    placements: [],
    scripts: {
      sample: {
        entry: 'n1',
        nodes: [{ id: 'n1', presentation, commands: [], exit: { type: 'end' } }],
      },
    },
  });

  // 1. 静态 stage 主角越界（即使 playerVisible: false 也应拒绝）
  assert.throws(() => validateStoryPerformance(world, makeCampaign([
    { type: 'stage', map: roomId, x: 488, y: 488, facing: 'south', playerVisible: false, cast: [] },
  ]) as never, subset), /舞台主角坐标越界/);

  // 2. 静态 stage cast 越界（即使 visible: false，只要没标 unpositioned 也应拒绝）
  assert.throws(() => validateStoryPerformance(world, makeCampaign([
    {
      type: 'stage', map: roomId, x: 152, y: 136, facing: 'south', playerVisible: true,
      cast: [{ id: 'guard', actor: 'shadow-soldier', x: 488, y: 488, facing: 'south', visible: false }],
    },
  ]) as never, subset), /舞台演员坐标越界/);

  // 3. parallel 内 appear 越界
  assert.throws(() => validateStoryPerformance(world, makeCampaign([
    {
      type: 'stage', map: roomId, x: 152, y: 136, facing: 'south', playerVisible: true,
      cast: [{ id: 'guard', actor: 'shadow-soldier', x: 216, y: 200, facing: 'south', visible: false }],
    },
    {
      type: 'parallel',
      actions: [{ type: 'appear', target: 'guard', x: 488, y: 488, facing: 'south' }],
    },
  ]) as never, subset), /人物出场坐标越界/);

  // 4. 镜头已在入口，演员却在远离镜头的室内角落 appear 后长距离绕回入口（直写与 parallel）
  const hqId = 'berkelen-knights-headquarters-8ee0e218';
  const hqMap = maps.get(hqId)!;
  const hqSubset = new Map([[hqId, hqMap]]);
  const makeHqCampaign = (presentation: PerformanceAction[]) => ({
    start: { map: hqId, x: 200, y: 408, facing: 'south', actor: 'kiyan' },
    events: [],
    quests: [],
    placements: [],
    scripts: {
      sample: {
        entry: 'n1',
        nodes: [{ id: 'n1', presentation, commands: [], exit: { type: 'end' } }],
      },
    },
  });

  assert.throws(() => validateStoryPerformance(world, makeHqCampaign([
    { type: 'stage', map: hqId, x: 88, y: 152, facing: 'south', playerVisible: false, cast: [] },
    { type: 'camera-point', x: 168, y: 408, motion: 'pan' },
    { type: 'appear', target: 'player', x: 88, y: 152, facing: 'south' },
    { type: 'face', target: 'player', facing: 'north' },
    { type: 'walk', target: 'player', x: 200, y: 408, speedPxPerSecond: 133.3 },
  ]) as never, hqSubset), /人物出场位置偏离当前镜头并触发长距离折返走位/);

  assert.throws(() => validateStoryPerformance(world, makeHqCampaign([
    { type: 'stage', map: hqId, x: 88, y: 152, facing: 'south', playerVisible: false, cast: [] },
    { type: 'camera-point', x: 168, y: 408, motion: 'pan' },
    { type: 'parallel', actions: [{ type: 'appear', target: 'player', x: 88, y: 152, facing: 'north' }] },
    { type: 'parallel', actions: [{ type: 'walk', target: 'player', x: 200, y: 408, speedPxPerSecond: 133.3 }] },
  ]) as never, hqSubset), /人物出场位置偏离当前镜头并触发长距离折返走位/);
});
