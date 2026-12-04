import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { ActorDefinition } from '../src/domain/content.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import type { WardrobeCatalog } from '../src/domain/wardrobe.ts';
import { isAbortError, WorldOutfits, type WardrobePort } from '../src/scenes/world-outfits.ts';

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../public/content/${name}.json`, import.meta.url), 'utf8')) as T;
const battle = read<BattleCatalog>('battle'), items = read<ItemCatalog>('items'), wardrobe = read<WardrobeCatalog>('wardrobe');
const actor = battle.classes.find(character => character.id === 'dark-knight')!.actor;
const member = {
  id: 'ally-1',
  classId: 'dark-knight',
  definition: { actor: actor.id },
  skills: { version: 1, draft: () => ({ levels: { 'dark-strike': 1 } }) },
};

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function harness() {
  const stats = { prepareCalls: 0, destroyed: 0, appearances: 0 };
  let releasePrepare!: () => void;
  const prepared = { id: 'ally-1-outfit', clips: {} } as unknown as ActorDefinition;
  const wardrobePort: WardrobePort = {
    prepare() {
      stats.prepareCalls += 1;
      return new Promise(resolve => { releasePrepare = () => resolve({ actor: prepared } as never); });
    },
    activate() {},
    releasePreview() {},
    destroy() { stats.destroyed += 1; },
  };
  const session = {
    party: { get: (id: string) => id === 'ally-1' ? member : undefined, activeIds: ['player'] },
    bag: { equipmentFor: () => ({}), equipmentItems: () => ({}) },
  };
  const outfits = new WorldOutfits({
    app: { session, wardrobe, items, world: { actors: { [actor.id]: actor } }, battleCatalog: battle } as never,
    destroyed: false,
    loadingWorld: false,
    map: { townPose: false },
    player: undefined,
    requestToken: new AbortController().signal,
    createWardrobe: () => wardrobePort,
    loadManualAssets: async () => ({ release() {} }),
    setPlayerClipIdle() {},
    refreshPlayerShape() {},
    onMemberAppearance() { stats.appearances += 1; },
    onEquipmentUpdated() {},
    syncControlledCharacter() {},
  });
  return { outfits, stats, releasePrepare: () => releasePrepare() };
}

test('cancelling one caller does not reject another caller waiting on the same appearance load', async () => {
  const { outfits, stats, releasePrepare } = harness();
  const owner = new AbortController();
  const cancelled = outfits.preparePartyMember('ally-1', owner.signal, { full: true });
  const waiting = outfits.preparePartyMember('ally-1', undefined, { full: true });
  await tick();
  owner.abort();
  releasePrepare();
  await assert.rejects(cancelled, error => isAbortError(error));
  await waiting;
  assert.equal(stats.prepareCalls, 1, '同一次加载只执行一遍');
  assert.equal(stats.appearances, 1, '未取消的调用方拿到并激活外观');
});

test('a live caller that requests pin keeps the shared appearance after another caller cancels', async () => {
  const { outfits, stats, releasePrepare } = harness();
  const owner = new AbortController();
  const unpinned = outfits.preparePartyMember('ally-1', owner.signal, { full: true });
  const pinned = outfits.preparePartyMember('ally-1', undefined, { full: true, pin: true });
  await tick();
  owner.abort();
  releasePrepare();
  await assert.rejects(unpinned, error => isAbortError(error));
  await pinned;
  assert.equal(stats.destroyed, 0, '仍有存活调用方要求固定，外观不能被销毁');
  assert.ok(outfits.equipmentAppearance('ally-1'), '固定后的外观仍可读取');
});
