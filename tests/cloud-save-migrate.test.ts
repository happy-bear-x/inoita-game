import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { migrateStoredSave } from '../tools/cloud-save-migrate.ts';

type Json = Record<string, unknown>;

function actor(id: string, extra: Json = {}): Json {
  return { id, actor: 'guard', x: 1, y: 2, facing: 'south', visible: true, ...extra };
}

function asRecord(value: unknown): Json {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Json;
}

function legacyStoredSave(): Json {
  const scene = {
    map: 'camp',
    actors: [
      actor('player', { memberId: 'player' }),
      actor('entity:gate', { worldEntityId: 'gate', authority: 'registered' }),
      actor('entity:wall', { worldEntityId: 'wall' }),
      actor('enemy:wolf-1', { enemyKey: 'wolf-1', enemyId: 'wolf' }),
      actor('story:extra'),
      actor('member:ally', { memberId: 'ally', worldEntityId: 'ally-copy', authority: 'story' }),
    ],
    visit: { generatedEntities: [{ id: 'quest-npc-1', actor: 'npc', x: 1, y: 1 }], roster: { enemies: [], sequence: 0, partySize: 1 }, breakableRolls: [] },
  };
  const game = {
    format: 1,
    summary: { classId: 'dark-knight', className: '黑暗骑士', portrait: 'p.png', level: 1, mapId: 'camp', mapName: '营地' },
    session: {
      storyWorld: { entities: [
        { id: 'story-created', map: 'camp', actor: 'guard', x: 1, y: 1 },
        { id: 'quest-npc-located-2', map: 'camp', actor: 'guard', x: 2, y: 2 },
      ] },
      runtime: { runs: [{ id: 'run-1', stage: {
        map: 'camp', scene: { map: 'camp', actors: [actor('entity:tent', { worldEntityId: 'tent' })] },
        scenes: [{ map: 'other', actors: [actor('enemy:bat', { enemyKey: 'bat' })] }],
        cast: [{ id: 'boss', actor: 'guard', worldEntityId: 'boss', x: 1, y: 1, facing: 'south', visible: true }],
        bindings: [],
      } }] },
    },
    world: { location: { map: 'camp', x: 1, y: 1, facing: 'south' }, generatedEntities: [{ id: 'quest-npc-3', actor: 'npc', x: 1, y: 1 }], scene },
  };
  return { version: 1, slot: 0, format: 1, bytes: 1, summary: game.summary, updatedAt: 1, game };
}

function migratedParts(stored: unknown): { record: Json; game: Json; scene: Json; actors: Json[] } {
  const record = asRecord(stored);
  const game = asRecord(record.game);
  const scene = asRecord(asRecord(game.world).scene);
  return { record, game, scene, actors: scene.actors as Json[] };
}

test('migration adds ref/placement while keeping the legacy fields readable', () => {
  const stored = legacyStoredSave();
  const { stored: migrated, changes } = migrateStoredSave(stored);
  assert.equal(changes, 13);
  const { record, game, actors } = migratedParts(migrated);
  assert.deepEqual(actors[0]!.ref, { source: 'party', memberId: 'player' });
  assert.equal(actors[0]!.memberId, 'player', '旧字段保留给旧客户端');
  assert.deepEqual(actors[1]!.ref, { source: 'world', map: 'camp', entityId: 'gate' });
  assert.equal(actors[1]!.worldEntityId, 'gate');
  assert.equal(actors[1]!.authority, 'registered');
  assert.equal(actors[2]!.authority, 'static', '缺少 authority 的地图实体在迁移时补静态来源');
  assert.deepEqual(actors[3]!.ref, { source: 'combat', map: 'camp', enemyKey: 'wolf-1' });
  assert.equal(actors[3]!.enemyKey, 'wolf-1');
  assert.deepEqual(actors[4]!.ref, { source: 'story', runId: 'scene', instanceId: 'story:extra' });
  assert.deepEqual(actors[5]!.ref, { source: 'party', memberId: 'ally' });
  assert.deepEqual(actors[5]!.placement, { map: 'camp', entityId: 'ally-copy' });
  assert.equal(game.format, 1, '格式号不变');
  assert.equal(record.bytes, Buffer.byteLength(JSON.stringify(game), 'utf8'));
});

test('migration covers stage scenes, casts and world entity lists', () => {
  const stored = legacyStoredSave();
  const { stored: migrated } = migrateStoredSave(stored);
  const { game } = migratedParts(migrated);
  const session = asRecord(game.session);
  const runtime = asRecord(session.runtime);
  const stage = asRecord((runtime.runs as Json[])[0]!.stage);
  const stageScene = asRecord(stage.scene);
  assert.deepEqual((stageScene.actors as Json[])[0]!.ref, { source: 'world', map: 'camp', entityId: 'tent' });
  assert.deepEqual(((stage.scenes as Json[])[0]!.actors as Json[])[0]!.ref,
    { source: 'combat', map: 'other', enemyKey: 'bat' });
  assert.equal((stage.cast as Json[])[0]!.authority, 'static');
  assert.equal((asRecord(game.world).generatedEntities as Json[])[0]!.authority, 'npc');
  const storyWorld = asRecord(session.storyWorld);
  assert.equal((storyWorld.entities as Json[])[0]!.authority, 'story');
  assert.equal((storyWorld.entities as Json[])[1]!.authority, 'registered');
  const visit = asRecord(asRecord(asRecord(game.world).scene).visit);
  assert.equal((visit.generatedEntities as Json[])[0]!.authority, 'npc');
});

test('migration is idempotent and rejects unknown outer versions', () => {
  const stored = legacyStoredSave();
  migrateStoredSave(stored);
  const second = migrateStoredSave(stored);
  assert.equal(second.changes, 0);
  assert.throws(() => migrateStoredSave({ version: 2, game: {} }), /外层版本不是 1/);
});
