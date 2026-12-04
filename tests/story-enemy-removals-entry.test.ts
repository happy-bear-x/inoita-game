import assert from 'node:assert/strict';
import test from 'node:test';
import { BattleCharacter } from '../src/domain/character-stats.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { ActorDefinition, AnimationClip, WorldMap } from '../src/domain/content.ts';
import { Session } from '../src/domain/session.ts';
import { WorldEnemyRoster } from '../src/domain/world-enemies.ts';
import {
  loadBattleCatalog,
  loadCampaignCatalog,
  loadCharacterStatsCatalog,
  loadCompanionCatalog,
  loadItemCatalog,
} from './support/combat-test-harness.ts';
import { createTestWorldCombat } from './support/world-combat-fixture.ts';

function stripActorFiles(actor: ActorDefinition): ActorDefinition {
  const clips: ActorDefinition['clips'] = {};
  for (const [name, clip] of Object.entries(actor.clips) as [keyof ActorDefinition['clips'], AnimationClip | undefined][]) {
    if (!clip) continue;
    clips[name] = { ...clip, layers: clip.layers.map(layer => ({ ...layer, file: '' })) };
  }
  return { ...actor, clips };
}

function localBattleCatalog(base = loadBattleCatalog()): BattleCatalog {
  return {
    ...base,
    classes: base.classes.map(entry => ({ ...entry, actor: stripActorFiles(entry.actor) })),
    enemies: base.enemies.map(entry => ({ ...entry, actor: stripActorFiles(entry.actor) })),
  };
}

const items = loadItemCatalog(), battle = localBattleCatalog(), stats = loadCharacterStatsCatalog();
const campaign = loadCampaignCatalog(), companions = loadCompanionCatalog();

function mapWithCursedCreatures(): WorldMap {
  return {
    id: 'secret-sanctum-1-86626b1e', name: '秘密圣所', width: 320, height: 320, tileSize: 16,
    columns: 20, rows: 20, blocked: Array<boolean>(400).fill(false), ground: '', canopy: '',
    features: [], entities: [], exits: [],
    enemySpawns: Array.from({ length: 6 }, (_, index) => ({
      id: `spawn-${index}`, enemyId: 'enemy-cursed-creature-2', x: 32 + index * 16, y: 32,
    })),
  };
}

test('跨图剧情转场后挂载新图会消费待删敌人并清空记录', async () => {
  const hero = new BattleCharacter('dark-knight', stats, items);
  const session = new Session(campaign, undefined, undefined, items, hero, battle, stats, companions);
  const map = mapWithCursedCreatures();
  const roster = new WorldEnemyRoster(session, map, []);
  session.applyStoryCommands([
    { type: 'world', command: { kind: 'remove-enemy', enemyId: 'enemy-cursed-creature-2', map: map.id, all: true } },
  ]);

  const world = await createTestWorldCombat({ map, hero, session, roster, battleCatalog: battle, items, characterStats: stats });
  await world.combat.start();
  assert.equal(world.roster.enemies.length, 6, '新图先按怪物表挂载全部敌人');

  world.combat.applyStoryRemovals();
  assert.equal(world.roster.enemies.length, 0, 'event-89 要求清除的敌人不得出现在新图');
  assert.deepEqual(session.storyWorld.pendingEnemyRemovals, [], '待删记录当场消费，不滞留进存档');
  world.combat.destroy();
});
