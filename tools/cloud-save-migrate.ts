import { Buffer } from 'node:buffer';
import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import type { PlacementAuthority } from '../src/domain/content.ts';
import { validateSceneSnapshot } from '../src/domain/scene-snapshot.ts';

/**
 * 把旧形状的云存档补成新代码可读的形状。
 *
 * 迁移是追加式的：保留 worldEntityId/memberId/enemyKey，同时写入 ref（以及
 * memberId+worldEntityId 组合需要的 placement）。这样新代码读 ref，旧客户端
 * 仍能读旧字段，切换期间不会把现有云存档锁死。格式号保持 1。
 */

type JsonRecord = Record<string, unknown>;

interface MigrationResult {
  stored: unknown;
  changes: number;
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function inferAuthority(id: string): PlacementAuthority {
  if (id.startsWith('quest-npc-located-')) return 'registered';
  if (id.startsWith('quest-npc-')) return 'npc';
  if (id.startsWith('story-') || id.startsWith('quest-target:')) return 'story';
  return 'static';
}

function migrateActor(actor: JsonRecord, map: string): number {
  if (actor.ref !== undefined) return 0;
  const id = nonempty(actor.id) ? actor.id : '';
  const memberId = nonempty(actor.memberId) ? actor.memberId : undefined;
  const worldEntityId = nonempty(actor.worldEntityId) ? actor.worldEntityId : undefined;
  const enemyKey = nonempty(actor.enemyKey) ? actor.enemyKey : undefined;
  const ref = memberId
    ? { source: 'party', memberId }
    : enemyKey
      ? { source: 'combat', map, enemyKey }
      : worldEntityId
        ? { source: 'world', map, entityId: worldEntityId }
        : { source: 'story', runId: 'scene', instanceId: id };
  actor.ref = ref;
  if (memberId && worldEntityId) actor.placement = { map, entityId: worldEntityId };
  const worldId = ref.source === 'world' ? ref.entityId : worldEntityId;
  if (worldId !== undefined && actor.authority === undefined) actor.authority = inferAuthority(worldId);
  return 1;
}

function migrateScene(scene: unknown, file: string): number {
  if (!isRecord(scene)) return 0;
  const map = nonempty(scene.map) ? scene.map : '';
  if (!Array.isArray(scene.actors)) return 0;
  let changes = 0;
  for (const actor of scene.actors) {
    if (!isRecord(actor)) continue;
    changes += migrateActor(actor, map);
  }
  try {
    validateSceneSnapshot(scene);
  } catch (error) {
    throw new Error(`${file} 场景迁移后仍无法通过新代码校验：${error instanceof Error ? error.message : String(error)}`);
  }
  return changes;
}

function backfillAuthority(entity: JsonRecord): number {
  const id = nonempty(entity.id) ? entity.id : '';
  if (!id || entity.authority !== undefined) return 0;
  if (!nonempty(entity.actor)) return 0;
  entity.authority = inferAuthority(id);
  return 1;
}

function backfillEntityList(list: unknown): number {
  if (!Array.isArray(list)) return 0;
  let changes = 0;
  for (const entity of list) if (isRecord(entity)) changes += backfillAuthority(entity);
  return changes;
}

function migrateStage(stage: unknown, file: string): number {
  if (!isRecord(stage)) return 0;
  let changes = migrateScene(stage.scene, file);
  if (Array.isArray(stage.scenes)) {
    for (const scene of stage.scenes) changes += migrateScene(scene, file);
  }
  if (Array.isArray(stage.cast)) {
    for (const member of stage.cast) {
      if (!isRecord(member) || !nonempty(member.worldEntityId) || member.authority !== undefined) continue;
      member.authority = inferAuthority(member.worldEntityId);
      changes += 1;
    }
  }
  return changes;
}

/** 纯转换：游戏记录本身，不处理外层 StoredSave。 */
export function migrateSaveGame(game: unknown, file = 'game'): number {
  if (!isRecord(game)) throw new Error(`${file} 存档内容无效`);
  const world = game.world;
  let changes = 0;
  if (isRecord(world)) {
    changes += migrateScene(world.scene, `${file}.world.scene`);
    changes += backfillEntityList(world.generatedEntities);
    if (isRecord(world.scene) && isRecord(world.scene.visit)) changes += backfillEntityList(world.scene.visit.generatedEntities);
  }
  if (isRecord(game.session)) {
    const runtime = game.session.runtime;
    if (isRecord(runtime) && Array.isArray(runtime.runs)) {
      for (const run of runtime.runs) if (isRecord(run)) changes += migrateStage(run.stage, `${file}.session.runtime`);
    }
    const storyWorld = game.session.storyWorld;
    if (isRecord(storyWorld)) changes += backfillEntityList(storyWorld.entities);
  }
  return changes;
}

/** 纯转换：云存档外层 StoredSave；bytes 随 JSON 大小重算。 */
export function migrateStoredSave(stored: unknown, file = 'save'): MigrationResult {
  if (!isRecord(stored) || stored.version !== 1) throw new Error(`${file} 外层版本不是 1`);
  if (!isRecord(stored.game)) throw new Error(`${file} 缺少 game`);
  const changes = migrateSaveGame(stored.game, file);
  if (changes > 0) stored.bytes = Buffer.byteLength(JSON.stringify(stored.game), 'utf8');
  return { stored, changes };
}

function argValue(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dataDir = path.resolve(argValue(args, '--data-dir') ?? '.cloud-save');
  const dryRun = args.includes('--dry-run');
  const savesRoot = path.join(dataDir, 'saves');
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const backupRoot = path.join(dataDir, `saves.backup-${stamp}`);
  await cp(savesRoot, backupRoot, { recursive: true, errorOnExist: true });
  console.log(`备份完成：${backupRoot}`);

  const accounts = await readdir(savesRoot, { withFileTypes: true });
  let files = 0, migrated = 0, actors = 0, skipped = 0;
  for (const account of accounts) {
    if (!account.isDirectory()) continue;
    const dir = path.join(savesRoot, account.name);
    for (const entry of await readdir(dir)) {
      if (!entry.endsWith('.json')) continue;
      const file = path.join(dir, entry);
      files += 1;
      const raw = await readFile(file, 'utf8');
      let stored: unknown;
      try {
        stored = JSON.parse(raw);
      } catch {
        throw new Error(`${file} 不是合法 JSON`);
      }
      const result = migrateStoredSave(stored, file);
      if (result.changes === 0) {
        skipped += 1;
        continue;
      }
      migrated += 1;
      actors += result.changes;
      if (!dryRun) {
        await mkdir(dir, { recursive: true });
        const temp = `${file}.tmp-${process.pid}`;
        await writeFile(temp, JSON.stringify(result.stored), { encoding: 'utf8', mode: 0o600 });
        await rename(temp, file);
      }
      console.log(`${dryRun ? '待迁移' : '已迁移'} ${account.name}/${entry}：${result.changes} 处`);
    }
  }
  console.log(`完成：${files} 个槽位，${migrated} 个写入，${actors} 处身份字段，${skipped} 个已是最新${dryRun ? '（dry-run，未写盘）' : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
