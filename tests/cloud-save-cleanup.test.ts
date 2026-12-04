import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SAVE_FORMAT } from '../src/domain/save-game.ts';
import { cleanupCloudSaves, REMOVED_ITEM_IDS } from '../tools/cloud-save-cleanup.ts';

const summary = {
  classId: 'dark-knight', className: '黑暗骑士', portrait: 'portrait.png',
  level: 3, mapId: 'camp-1', mapName: '营地',
};

function savedGame() {
  return {
    format: SAVE_FORMAT - 1,
    summary,
    world: {},
    session: {
      money: 7,
      bag: {
        instances: [
          { id: 'scroll-a', item: REMOVED_ITEM_IDS[0], quantity: 1, locked: false },
          { id: 'potion', item: 'healing-potion-s', quantity: 3, locked: false },
          { id: 'scroll-b', item: REMOVED_ITEM_IDS[1], quantity: 2, locked: false },
        ],
        pouches: { consumable: ['scroll-a', 'potion', 'scroll-b'], material: [] },
        allCells: ['scroll-a', 'potion', 'scroll-b'],
        pinnedItems: { all: ['scroll-a', 'potion'], consumable: ['potion'] },
        worn: { 'main-hand': 'scroll-a' },
        companionEquipment: [['ally', { 'off-hand': 'scroll-b' }]],
        retiredEquipment: [['retired', { 'main-hand': 'scroll-b' }]],
        shortcuts: [
          ['player', [{ kind: 'item', id: 'scroll-a' }, { kind: 'skill', id: 'fireball' }, null]],
          ['ally', [{ kind: 'item', id: 'potion' }, null]],
        ],
        serial: 3,
        recipes: [],
      },
    },
  };
}

function storedSave(game: unknown) {
  return {
    version: 1, slot: 0, format: 1, bytes: Buffer.byteLength(JSON.stringify(game), 'utf8'),
    summary, updatedAt: 1, game,
  };
}

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'inoita-cloud-cleanup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const saveDir = path.join(root, 'saves', 'account-key');
  await mkdir(saveDir, { recursive: true });
  return { root, saveDir };
}

test('dry run reports what it would clean without touching files', async t => {
  const { root, saveDir } = await fixture(t);
  const file = path.join(saveDir, '0.json');
  await writeFile(file, JSON.stringify(storedSave(savedGame())));

  const before = await readFile(file, 'utf8');
  const report = await cleanupCloudSaves({ dataDir: root });
  assert.deepEqual(report, {
    scanned: 1, invalid: 0, changed: 1, unchanged: 0,
    removedItems: 2, removedReferences: 9, upgraded: 1, applied: false,
  });
  assert.equal(await readFile(file, 'utf8'), before, '默认只读，文件保持不变');
});

test('apply removes the two scrolls from the bag, shortcuts and equipment, then bumps the format', async t => {
  const { root, saveDir } = await fixture(t);
  const file = path.join(saveDir, '0.json');
  await writeFile(file, JSON.stringify(storedSave(savedGame())));

  const report = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.equal(report.changed, 1);
  assert.equal(report.upgraded, 1);
  assert.equal(report.removedItems, 2);
  assert.equal(report.removedReferences, 9);

  const record = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(record.format, SAVE_FORMAT, '外层版本升到当前格式');
  assert.equal(record.game.format, SAVE_FORMAT, '游戏内版本升到当前格式');
  assert.equal(record.bytes, Buffer.byteLength(JSON.stringify(record.game), 'utf8'));
  const bag = record.game.session.bag;
  assert.deepEqual(bag.instances.map((instance: { id: string }) => instance.id), ['potion'], '只留下正常物品');
  assert.deepEqual(bag.pouches.consumable, [null, 'potion', null], '格位保留，废卷轴位置清空');
  assert.deepEqual(bag.allCells, [null, 'potion', null]);
  assert.deepEqual(bag.pinnedItems.all, ['potion'], '固定列表直接删掉废卷轴');
  assert.deepEqual(bag.worn, {});
  assert.deepEqual(bag.companionEquipment, [['ally', {}]]);
  assert.deepEqual(bag.retiredEquipment, [['retired', {}]]);
  assert.deepEqual(bag.shortcuts[0][1], [null, { kind: 'skill', id: 'fireball' }, null], '技能快捷位不动');
  assert.deepEqual(bag.shortcuts[1][1], [{ kind: 'item', id: 'potion' }, null]);
  assert.equal(record.game.session.money, 7, '其他会话字段原样保留');

  const after = await readFile(file, 'utf8');
  const again = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.equal(again.changed, 0, '重复执行不再改写');
  assert.equal(again.unchanged, 1);
  assert.equal(await readFile(file, 'utf8'), after, '幂等');
});

test('a save already on the current format still gets cleaned', async t => {
  const { root, saveDir } = await fixture(t);
  const game = savedGame();
  game.format = SAVE_FORMAT;
  await writeFile(path.join(saveDir, '1.json'), JSON.stringify(storedSave(game)));
  const report = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.equal(report.changed, 1);
  assert.equal(report.upgraded, 0, '版本已是最新，只清引用');
  assert.equal(report.removedItems, 2);
});

test('a save from an older-than-previous format is skipped instead of upgraded', async t => {
  const { root, saveDir } = await fixture(t);
  const file = path.join(saveDir, '4.json');
  const game = savedGame();
  game.format = 0;
  await writeFile(file, JSON.stringify(storedSave(game)));
  const before = await readFile(file, 'utf8');

  const preview = await cleanupCloudSaves({ dataDir: root });
  assert.deepEqual(preview, {
    scanned: 0, invalid: 1, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: false,
  });
  assert.equal(await readFile(file, 'utf8'), before, '预览不改 format 0 存档');

  const applied = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.deepEqual(applied, {
    scanned: 0, invalid: 1, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: true,
  });
  assert.equal(await readFile(file, 'utf8'), before, 'apply 也不升级 format 0 存档');
});

test('a save from a future format is skipped instead of downgraded', async t => {
  const { root, saveDir } = await fixture(t);
  const file = path.join(saveDir, '3.json');
  const game = savedGame();
  game.format = SAVE_FORMAT + 1;
  await writeFile(file, JSON.stringify(storedSave(game)));
  const before = await readFile(file, 'utf8');

  const preview = await cleanupCloudSaves({ dataDir: root });
  assert.deepEqual(preview, {
    scanned: 0, invalid: 1, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: false,
  });
  assert.equal(await readFile(file, 'utf8'), before, '预览不改未来格式存档');

  const applied = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.deepEqual(applied, {
    scanned: 0, invalid: 1, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: true,
  });
  assert.equal(await readFile(file, 'utf8'), before, 'apply 也不降级未来格式存档');
});

test('malformed and non-slot files are left untouched', async t => {
  const { root, saveDir } = await fixture(t);
  const broken = path.join(saveDir, '2.json');
  const outside = path.join(root, 'accounts', 'account-key.json');
  await writeFile(broken, '{not json');
  await mkdir(path.dirname(outside), { recursive: true });
  await writeFile(outside, '{"version":1}');
  await writeFile(path.join(saveDir, 'notes.txt'), 'keep me');

  const report = await cleanupCloudSaves({ dataDir: root, apply: true });
  assert.deepEqual(report, {
    scanned: 0, invalid: 1, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: true,
  });
  assert.equal(await readFile(broken, 'utf8'), '{not json');
  assert.equal(await readFile(outside, 'utf8'), '{"version":1}');
  assert.equal(await readFile(path.join(saveDir, 'notes.txt'), 'utf8'), 'keep me');
});

test('a missing saves directory is an empty report', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'inoita-cloud-cleanup-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(await cleanupCloudSaves({ dataDir: root }), {
    scanned: 0, invalid: 0, changed: 0, unchanged: 0,
    removedItems: 0, removedReferences: 0, upgraded: 0, applied: false,
  });
});
