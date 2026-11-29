import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import type Phaser from 'phaser';
import { resolveBasicAttack } from '../src/domain/basic-attack.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { ActorDefinition } from '../src/domain/content.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import type { WardrobeCatalog } from '../src/domain/wardrobe.ts';
import { classEffects, effectAssets } from '../src/rendering/combat-asset-descriptors.ts';
import { installTextureLoader } from '../src/rendering/scene-assets.ts';
import { CombatSkillAssetManager } from '../src/scenes/combat-skill-assets.ts';
import {
  isAbortError,
  isStaleAppearanceError,
  StaleAppearanceError,
  WorldOutfits,
  type WardrobePort,
} from '../src/scenes/world-outfits.ts';

const battle = JSON.parse(readFileSync(new URL('../public/content/battle.json', import.meta.url), 'utf8')) as BattleCatalog;
const items = JSON.parse(readFileSync(new URL('../public/content/items.json', import.meta.url), 'utf8')) as ItemCatalog;
const wardrobe = JSON.parse(readFileSync(new URL('../public/content/wardrobe.json', import.meta.url), 'utf8')) as WardrobeCatalog;
const darkKnight = battle.classes.find(character => character.id === 'dark-knight')!;
const darkKnightActor = darkKnight.actor;
const attack = resolveBasicAttack(battle, { actor: darkKnight.actor, basicAttack: darkKnight.basicAttack });

function effectFrames(learned: readonly string[]): Map<string, Set<string>> {
  const assets = effectAssets(classEffects(battle, darkKnight, attack, undefined, new Set(learned)));
  return new Map(assets.map(asset => [asset.key, new Set(asset.kind === 'atlas' ? asset.frames ?? [] : [])]));
}

function gainedFrames(base: Map<string, Set<string>>, extended: Map<string, Set<string>>): number {
  let gained = 0;
  for (const [key, frames] of extended)
    for (const frame of frames) if (!base.get(key)?.has(frame)) gained++;
  return gained;
}

test('a newly learned skill contributes its effects to the combat asset plan',()=>{
  const base = effectFrames(['dark-strike']);
  const withGuardian = effectFrames(['dark-strike', 'guardian-of-darkness']);
  assert.equal(base.has('effects-atlas:22'), false);
  assert.ok(withGuardian.has('effects-atlas:22'), '守护黑暗的特效必须进入素材计划');
  assert.ok(gainedFrames(base, withGuardian) > 0, '守护黑暗必须带来新的图集帧');

  const withArmor = effectFrames(['dark-strike', 'molten-armor']);
  assert.ok(withArmor.has('effects-atlas:22'), '熔岩护甲的特效必须进入素材计划');
  assert.ok(gainedFrames(base, withArmor) > 0, '熔岩护甲必须带来新的图集帧');
});

test('preparePlayerAppearance ignores unrelated bag or skill-level ticks and marks genuine changes as stale', async () => {
  const baseActor = { id: 'kiyan', clips: {} } as unknown as ActorDefinition;
  const nextActor = { id: 'kiyan-equipped', clips: {} } as unknown as ActorDefinition;
  let bagRevision = 1;
  let skillsVersion = 1;
  let equipment: Record<string, string> = {};
  let skillLevels: Record<string, number> = { 'dark-strike': 1 };
  let releasePrepare!: () => void;
  let activated = 0;

  const wardrobePort: WardrobePort = {
    async prepare() {
      await new Promise<void>(resolve => { releasePrepare = resolve; });
      return { actor: nextActor } as never;
    },
    activate() { activated += 1; },
    releasePreview() {},
    destroy() {},
  };

  const session = {
    character: { classId: 'dark-knight', appearance: baseActor },
    bag: {
      get revision() { return bagRevision; },
      equipmentItems: () => ({ ...equipment }),
    },
    skills: {
      get version() { return skillsVersion; },
      resetVersion: 0,
      draft: () => ({ levels: { ...skillLevels } }),
    },
  };
  const player = { actor: baseActor };
  let liveSession: unknown = session;
  let destroyed = false;
  const outfits = new WorldOutfits({
    app: {
      get session() { return liveSession; },
      wardrobe,
      items,
      world: { actors: { kiyan: darkKnightActor } },
      battleCatalog: battle,
    } as never,
    get destroyed() { return destroyed; },
    loadingWorld: false,
    map: { townPose: false },
    player,
    requestToken: new AbortController().signal,
    createWardrobe: () => wardrobePort,
    loadManualAssets: async () => ({ release() {} }),
    setPlayerClipIdle() {},
    refreshPlayerShape() {},
    onMemberAppearance() {},
    onEquipmentUpdated() {},
    syncControlledCharacter() {},
  });
  outfits.wardrobe = wardrobePort;

  // 1. 拾取道具（bag.revision++）或把已学技能升一级（skills.version++，已学集合不变）不应作废外观准备。
  const first = outfits.preparePlayerAppearance();
  bagRevision += 1;
  skillLevels = { 'dark-strike': 2 };
  skillsVersion += 1;
  releasePrepare();
  await first;
  assert.equal(activated, 1, '无关背包修订与技能升级不应中断主角外观准备');
  assert.equal(player.actor, nextActor);

  // 2. 装备真的改变时，应抛出 StaleAppearanceError 而不是普通下载失败。
  const second = outfits.preparePlayerAppearance();
  equipment = { 'main-hand': 'short-sword' };
  bagRevision += 1;
  releasePrepare();
  await assert.rejects(second, (error: unknown) => isStaleAppearanceError(error));

  // 3. 会话已替换（如回主菜单或压测换职业）时，应抛出 AbortError 而非 StaleAppearanceError。
  const third = outfits.preparePlayerAppearance();
  liveSession = { ...session };
  releasePrepare();
  await assert.rejects(third, (error: unknown) => isAbortError(error) && !isStaleAppearanceError(error));
  liveSession = session;

  // 4. 伙伴 full 准备在 loadManualAssets 阶段若装备变化抛 StaleAppearanceError，若场景关闭抛 AbortError。
  let releaseManual!: () => void;
  let releasedLeases = 0;
  let memberEquip: Record<string, string> = {};
  const member = {
    id: 'ally-1',
    classId: 'dark-knight',
    definition: { actor: 'kiyan' },
    skills: { version: 1, draft: () => ({ levels: { 'dark-strike': 1 } }) },
  };
  Object.assign(session, {
    party: { get: (id: string) => (id === 'ally-1' ? member : undefined), activeIds: ['player', 'ally-1'] },
    bag: {
      get revision() { return bagRevision; },
      equipmentFor: (id?: string) => (id === 'ally-1' ? { ...memberEquip } : { ...equipment }),
      equipmentItems: (value?: Record<string, string>) => ({ ...(value ?? equipment) }),
    },
  });
  const memberOutfits = new WorldOutfits({
    app: {
      get session() { return liveSession; },
      wardrobe,
      items,
      world: { actors: { kiyan: darkKnightActor } },
      battleCatalog: battle,
    } as never,
    get destroyed() { return destroyed; },
    loadingWorld: false,
    map: { townPose: false },
    player,
    requestToken: new AbortController().signal,
    createWardrobe: () => wardrobePort,
    loadManualAssets: async () => {
      await new Promise<void>(resolve => { releaseManual = resolve; });
      return { release() { releasedLeases += 1; } };
    },
    setPlayerClipIdle() {},
    refreshPlayerShape() {},
    onMemberAppearance() {},
    onEquipmentUpdated() {},
    syncControlledCharacter() {},
  });

  const staleMember = memberOutfits.preparePartyMember('ally-1', undefined, { full: true });
  memberEquip = { 'main-hand': 'short-sword' };
  releaseManual();
  await assert.rejects(staleMember, (error: unknown) => isStaleAppearanceError(error));
  assert.equal(releasedLeases, 1, '伙伴状态变化时已加载的临时租约立即释放');

  const abortedMember = memberOutfits.preparePartyMember('ally-1', undefined, { full: true });
  destroyed = true;
  releaseManual();
  await assert.rejects(abortedMember, (error: unknown) => isAbortError(error) && !isStaleAppearanceError(error));
  assert.equal(releasedLeases, 2, '场景关闭时已加载的临时租约立即释放');
});

test('CombatSkillAssetManager retries stale appearance races immediately without logging errors or backing off', async () => {
  const prevDiag = globalThis.storyDiagnostics;
  const recorded: Array<{ kind: string; details: unknown }> = [];
  globalThis.storyDiagnostics = {
    record(kind: string, details: unknown) { recorded.push({ kind, details }); },
  } as never;

  const events = new EventEmitter();
  const textureEvents = new EventEmitter();
  const textures = {
    on: textureEvents.on.bind(textureEvents),
    off: textureEvents.off.bind(textureEvents),
    exists: () => true,
    get: () => ({ has: () => true }),
    remove: () => {},
  };
  const phaserScene = {
    events,
    textures,
    anims: { exists: () => false, remove: () => {} },
    load: new EventEmitter(),
  } as unknown as Phaser.Scene;
  const detachLoader = installTextureLoader(phaserScene);

  try {
    let prepareCalls = 0;
    let delayedCalls = 0;
    const skillLevels: Record<string, number> = { 'dark-strike': 1, 'guardian-of-darkness': 1 };
    const manager = new CombatSkillAssetManager({
      phaserScene,
      now: 1000,
      battleCatalog: battle,
      wardrobe,
      items,
      hero: {
        classId: 'dark-knight',
        bag: {
          revision: 1,
          equipmentFor: () => ({}),
          equipmentItems: () => ({}),
        },
      } as never,
      skills: {
        version: 2,
        resetVersion: 0,
        draft: () => ({ levels: { ...skillLevels } }),
      } as never,
      party: () => undefined,
      activeParty: () => ['player'],
      playerActor: () => darkKnightActor,
      actorForMember: () => undefined,
      isClosed: () => false,
      async preparePlayerAppearance() {
        prepareCalls += 1;
        if (prepareCalls === 1) throw new StaleAppearanceError('人物状态已改变');
      },
      async preparePartyMember() {},
      onBeforeRefresh() {},
      onReleaseAllyVisualLease() {},
      scheduleDelayed() {
        delayedCalls += 1;
        return { remove() {} };
      },
    });

    manager.scheduleRefresh();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(prepareCalls, 2, '合法状态替换竞态应立刻补跑一轮而不是卡进退避');
    assert.equal(delayedCalls, 0, '不应启动指数退避定时器');
    assert.deepEqual(recorded, [], '不应把合法状态替换记入 skill-asset-refresh-failed');
    assert.equal(manager.preparedSkillsFor('player')?.has('guardian-of-darkness'), true);

    // 场景关闭/会话替换抛出 AbortError 时，既不记错误也不继续重排补载循环。
    skillLevels['hellfire'] = 1;
    let abortCalls = 0;
    const abortingManager = new CombatSkillAssetManager({
      phaserScene,
      now: 2000,
      battleCatalog: battle,
      wardrobe,
      items,
      hero: {
        classId: 'dark-knight',
        bag: {
          revision: 2,
          equipmentFor: () => ({}),
          equipmentItems: () => ({}),
        },
      } as never,
      skills: {
        version: 3,
        resetVersion: 0,
        draft: () => ({ levels: { ...skillLevels } }),
      } as never,
      party: () => undefined,
      activeParty: () => ['player'],
      playerActor: () => darkKnightActor,
      actorForMember: () => undefined,
      isClosed: () => false,
      async preparePlayerAppearance() {
        abortCalls += 1;
        throw new DOMException('场景已关闭', 'AbortError');
      },
      async preparePartyMember() {},
      onBeforeRefresh() {},
      onReleaseAllyVisualLease() {},
      scheduleDelayed() {
        delayedCalls += 1;
        return { remove() {} };
      },
    });
    abortingManager.scheduleRefresh();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(abortCalls, 1, 'AbortError 应直接终止本轮而不触发重排');
    assert.equal(delayedCalls, 0);
    assert.deepEqual(recorded, []);
    abortingManager.dispose();
    manager.dispose();
  } finally {
    detachLoader();
    globalThis.storyDiagnostics = prevDiag;
  }
});
