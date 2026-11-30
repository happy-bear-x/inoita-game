import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoryApp } from '../src/app.ts';
import { AutoSaver } from '../src/application/auto-save.ts';
import { InputRouter } from '../src/application/input-router.ts';
import { prepareCheckpointGame } from '../src/application/saved-game.ts';
import { SCENE_KEYS } from '../src/application/scene-keys.ts';
import type { StoryWorldViewSnapshot } from '../src/application/world-snapshot.ts';
import { BattleCharacter } from '../src/domain/character-stats.ts';
import { CombatConditions } from '../src/domain/combat-conditions.ts';
import { CombatThreatSystem } from '../src/domain/combat-threat-system.ts';
import type { SaveGame } from '../src/domain/save-game.ts';
import { Session } from '../src/domain/session.ts';
import { SessionCheckpoint } from '../src/domain/session-checkpoint.ts';
import { newStorySession } from '../src/domain/story-class.ts';
import { StoryDirector, type StoryUI, type StoryWorldPort } from '../src/domain/story-director.ts';
import type { StoryNode } from '../src/domain/story-graph.ts';
import { createSessionLifecycle, type LifecycleWorldScene, type SessionSceneHandle } from '../src/session-lifecycle.ts';
import { GameUI } from '../src/ui/game-ui.ts';
import { headlessContent } from './helpers/story-playthrough.ts';
import { createFakePhaserScene, createTestWorldCombat } from './support/world-combat-fixture.ts';
import { buildTestWorldScene, loadWorldSceneClass } from './support/world-scene-fixture.ts';

const WorldScene = await loadWorldSceneClass();

function stubLifecycleHooks(overrides: Partial<Parameters<typeof createSessionLifecycle>[1]> = {}): Parameters<typeof createSessionLifecycle>[1] {
  return {
    lifetime: { current: new AbortController() },
    worldScene: () => undefined,
    currentScene: () => undefined,
    gmOn: () => false,
    runtimeDiagnostics: () => ({}),
    prepareStory: async () => {},
    prepareMenuCore: async () => {},
    refreshMenuWhenReady() {},
    cancelCommonPreload() {},
    clearMenuPreparations() {},
    recordSceneChange() {},
    remeasureRefreshAfterStart() {},
    startAutoSave() {},
    stopAutoSave() {},
    autoSaver: () => undefined,
    ...overrides,
  };
}

test('restoreCheckpoint prepares a fresh session atomically, merges ancient swords, preserves caches and checkpoint', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions, maps } = headlessContent;
  const selected = storyClasses.classes[0]!;
  const actor = world.actors[campaign.start.actor];
  const currentSession = newStorySession(campaign, actor, selected, items, stats, battle, companions);
  const map = world.maps.find(value => value.id === campaign.start.map)!;
  currentSession.enterMap(map.id);
  currentSession.bag.add('mercenary-emblem-priest');
  const member = currentSession.party!.recruit(
    currentSession.bag.entries.find(entry => entry.item === 'mercenary-emblem-priest')!.id,
    () => 0,
  ).member;
  currentSession.party!.deployFirstAvailable(member.id);
  // 模拟检查点抓到「主角倒下但控制权未切、队友存活」的极端快照，恢复时应自动切到存活队友。
  currentSession.hero!.setHealth(0);
  currentSession.legendaryWeapons.markPulled(map.id, 'sword-before');

  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  const worldSnapshot: StoryWorldViewSnapshot = {
    location: { map: map.id, x: 32, y: 48, facing: 'east' },
    generatedEntities: [],
    audio: { music: 'theme-a', ambience: null },
  };
  assert.equal(checkpoint.capture(currentSession, { mapId: map.id, mapName: map.name, savedAt: 1_700_000_000_000 }, worldSnapshot), true);

  // 检查点后又拔了一把剑、改了金币、最后全灭。
  currentSession.legendaryWeapons.markPulled(map.id, 'sword-after');
  currentSession.gainMoney(999);
  member.setHealth(0);

  const events: string[] = [];
  let triggerShutdown: (() => void) | undefined;
  let startedOptions: Record<string, unknown> | undefined;
  let restoredAudio: unknown;
  let stageActive = true;

  const worldHandle: SessionSceneHandle = {
    sys: { isActive: () => true, isPaused: () => false, settings: { key: SCENE_KEYS.world } },
    events: { once(_event, done) { triggerShutdown = done; } },
    scene: { start() {} },
  };

  const app = {
    mode: 'game',
    suspended: false,
    pressureMode: false,
    saveSlot: 3,
    checkpoint,
    session: currentSession,
    campaign,
    world,
    items,
    storyClasses,
    characterStats: stats,
    battleCatalog: battle,
    companions,
    storyInterface: { assets: {}, portraits: {} },
    storyAssetPreparation: { clear() {} },
    storyUI: { bind() {}, close() {}, diagnosticState: () => ({}) },
    audio: {
      enterStory() {},
      restoreStoryAudio(state: unknown) { restoredAudio = state; },
    },
    content: {
      storyClasses: async () => storyClasses,
      map: async (file: string) => {
        events.push(`map:${file}`);
        return maps.get(map.id);
      },
      clearSessionCaches(keep?: string) { events.push(`clear-caches:${keep ?? ''}`); },
    },
    releaseResidentCombat() { events.push('release-resident-combat'); },
    clearMapHistory() { events.push('clear-map-history'); },
    clearMapPrefetch() {},
    clearStoryPrefetch() {},
    ui: {
      ready: true,
      playerActor: '',
      questItemName: () => '',
      loading(label: string) { events.push(`loading:${label}`); },
      setMode(mode: string) { events.push(`mode:${mode}`); },
      resetInput() { events.push('reset-input'); },
      lock() {},
      closeDialogue() {},
      skipDialogue() {},
    },
    game: {
      scene: {
        getScene(key: string) {
          if (key === SCENE_KEYS.storyStage) {
            return { sys: { isActive: () => stageActive, isPaused: () => false, isSleeping: () => false } };
          }
          return undefined;
        },
        stop(key: string) {
          events.push(`stop:${key}`);
          if (key === SCENE_KEYS.storyStage) stageActive = false;
        },
        start(key: string, data: Record<string, unknown>) {
          events.push(`start:${key}`);
          startedOptions = data;
        },
      },
    },
  } as unknown as StoryApp;

  const lifecycle = createSessionLifecycle(app, stubLifecycleHooks({
    worldScene: () => ({ loadingWorld: false, discardWorldWork() { events.push('discard'); } } as unknown as LifecycleWorldScene),
    currentScene: () => worldHandle,
    stopAutoSave() { events.push('stop-autosave'); },
    startAutoSave() { events.push('start-autosave'); },
  }));

  const pending = lifecycle.restoreCheckpoint();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(triggerShutdown, '准备期通过后才停止旧场景');
  assert.equal(stageActive, false, '应同步停掉残留剧情舞台');
  triggerShutdown!();
  await pending;

  assert.notEqual(app.session, currentSession, '返回检查点必须装配全新会话实例');
  assert.equal(app.session.money, 0, '检查点之后的金币已回滚');
  assert.equal(app.session.party!.controlledId, member.id, '受控主角已倒下时自动切到存活队友');
  assert.equal(app.session.legendaryWeapons.isPulled(map.id, 'sword-before'), true);
  assert.equal(app.session.legendaryWeapons.isPulled(map.id, 'sword-after'), true, '合并当前会话新拔出的古老武器');
  assert.equal(app.saveSlot, 3, '保留当前手动存档槽指向');
  assert.equal(app.checkpoint.available, true, '恢复检查点后必须保留原检查点');
  assert.equal(events.includes('release-resident-combat'), false, '同职业恢复保留常驻战斗资源缓存');
  assert.equal(events.includes('clear-map-history'), false, '同职业恢复保留地图纹理历史缓存');
  assert.equal(startedOptions?.fromCheckpoint, true);
  assert.equal(startedOptions?.resumeStory, true);
  assert.equal(startedOptions?.suppressEntry, true);
  (startedOptions?.onReady as (() => void) | undefined)?.();
  assert.deepEqual(restoredAudio, worldSnapshot.audio);
});

test('restoreCheckpoint leaves live session, scene, and defeat flow untouched when preparation fails', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const selected = storyClasses.classes[0]!;
  const currentSession = newStorySession(campaign, world.actors[campaign.start.actor], selected, items, stats, battle, companions);
  const map = world.maps.find(value => value.id === campaign.start.map)!;
  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  checkpoint.capture(currentSession, { mapId: map.id, mapName: map.name, savedAt: 1 }, {
    location: { map: map.id, x: 16, y: 16, facing: 'south' },
    generatedEntities: [],
  });
  let stopped = false;
  const ui = new GameUI();
  ui.mode = 'game';
  ui.ready = true;
  const app = {
    mode: 'game',
    suspended: false,
    pressureMode: false,
    checkpoint,
    session: currentSession,
    campaign,
    world,
    items,
    storyClasses,
    characterStats: stats,
    battleCatalog: battle,
    companions,
    ui,
    content: {
      storyClasses: async () => storyClasses,
      map: async () => { throw new Error('网络中断，无法读取地图'); },
    },
    game: {
      scene: {
        getScene() { return undefined; },
        stop() { stopped = true; },
        start() { assert.fail('准备失败不能启动新场景'); },
      },
    },
  } as unknown as StoryApp;

  const worldHandle: SessionSceneHandle = {
    sys: { isActive: () => true, isPaused: () => false, settings: { key: SCENE_KEYS.world } },
    events: { once() {} },
    scene: { start() {} },
  };
  const lifecycle = createSessionLifecycle(app, stubLifecycleHooks({
    worldScene: () => ({ loadingWorld: false, discardWorldWork() { stopped = true; } } as unknown as LifecycleWorldScene),
    currentScene: () => worldHandle,
  }));

  ui.showDefeat({ restore: () => lifecycle.restoreCheckpoint(), load: () => true });
  ui.selectDefeatAction('checkpoint');
  await ui.confirmDefeat();

  assert.equal(stopped, false, '准备失败时旧场景和会话都不得被停掉或修改');
  assert.equal(app.session, currentSession);
  assert.equal(ui.defeated, true, '阵亡界面保持可重试与可读档');
  assert.match(ui.defeatState?.error ?? '', /网络中断/);
});

test('StoryDirector does not run unlocked projection or overwrite checkpoint mid-cutscene or after idle restore', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const selected = storyClasses.classes[0]!;
  const ui: StoryUI = {
    async dialogue() {},
    async choice(_prompt, options) { return options[0]!; },
    async questPopup() {},
    closeDialogue() {},
    skipDialogue() {},
  };
  const nodes: StoryNode[] = [
    {
      id: 'first',
      presentation: [],
      commands: [{ type: 'flag', flag: 'step-1' }, { type: 'health', member: 'player', value: 'full' }],
      exit: { type: 'next', target: { script: 'two-step', node: 'second' } },
    },
    {
      id: 'second',
      presentation: [],
      commands: [{ type: 'flag', flag: 'step-2' }],
      exit: { type: 'end' },
    },
  ];
  const customCampaign = {
    ...campaign,
    scripts: { ...campaign.scripts, 'two-step': { entry: 'first', nodes } },
    events: [{ id: 'ev-two-step', source: 'start' as const, script: 'two-step' }],
  };
  const session = newStorySession(customCampaign, world.actors[campaign.start.actor], selected, items, stats, battle, companions);
  const log: string[] = [];
  let busyAtCheckpoint: boolean[] = [];
  const worldPort: StoryWorldPort = {
    capture: () => undefined,
    restore: async () => {},
    project: async () => { log.push(`project:${session.flags.has('step-2') ? 'end' : 'mid'}`); },
    checkpoint: () => {
      log.push(`checkpoint:${session.flags.has('step-2') ? 'end' : 'mid'}`);
      busyAtCheckpoint.push(director.busy);
    },
    settle: () => { log.push('settle'); },
  };
  const director = new StoryDirector(customCampaign, session, ui, () => {}, undefined, worldPort);
  try {
    await director.start();
    assert.deepEqual(log, ['project:mid', 'settle', 'checkpoint:end'], '多节点演出中途的投影不得抓检查点，收尾解锁后只抓一次');
    assert.deepEqual(busyAtCheckpoint, [false], '检查点抓取时导演已交还操作权');

    // 会话恢复到无 running 运行的状态后，retry() 不能再触发二次投影和覆写检查点。
    log.length = 0;
    busyAtCheckpoint = [];
    const saved = session.capturePersistentState();
    session.restoreState(saved);
    assert.equal(await director.retry(), false);
    assert.deepEqual(log, [], '无 running 剧情的恢复后 retry() 不得二次投影或覆写检查点');

    // 治疗师复活与旅馆休息完成后，在导演解锁后触发检查点。
    session.bag.add('mercenary-emblem-priest');
    const ally = session.party!.recruit(session.bag.entries.find(e => e.item === 'mercenary-emblem-priest')!.id, () => 0).member;
    session.party!.deployFirstAvailable(ally.id);
    ally.setHealth(0);
    session.gainMoney(500);
    const healerActor = world.actors['soul-healer-20ef01d8'];
    await director.visitHealer(healerActor, () => { ally.setHealth(ally.player.maxHealth); });
    assert.deepEqual(log, ['checkpoint:end']);
    assert.deepEqual(busyAtCheckpoint, [false], '治疗师复活后在解锁态触发检查点');
  } finally {
    director.dispose();
  }
});

test('captureCheckpoint enforces calm, non-cutscene, non-jump guards and supports calm periodic refresh', () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  let settledForSave = 0;
  let calm = true;
  let healthy = true;
  let busy = false;
  let storyJumpActive = false;
  let now = 1000;
  const capturedAppearances: boolean[] = [];

  const scene = buildTestWorldScene(WorldScene, {
    map: { id: campaign.start.map, name: '测试营地', exits: [] },
    player: { container: { x: 16, y: 16 } },
    movement: { position: () => ({ x: 16, y: 16 }) },
    combat: {
      get canCheckpoint() { return calm; },
      get isHealthyForPeriodicCheckpoint() { return healthy; },
      settleForSave() { settledForSave++; },
    },
    app: {
      pressureMode: false,
      get storyJumpActive() { return storyJumpActive; },
      session,
      checkpoint,
      director: { get busy() { return busy; } },
    },
    sceneOverrides: {
      time: { get now() { return now; } },
      captureStoryWorld(includeAppearance = true) {
        capturedAppearances.push(includeAppearance);
        return { location: { map: campaign.start.map, x: 16, y: 16, facing: 'south' }, generatedEntities: [] };
      },
    },
  });

  // 1. 首次安全抓取成功：调用 settleForSave 并剥离外观（includeActorAppearance=false）
  assert.equal(scene.captureCheckpoint({ reason: 'entry' }), true);
  assert.equal(settledForSave, 1);
  assert.deepEqual(capturedAppearances, [false]);
  assert.equal(checkpoint.summary?.mapName, '测试营地');

  // 2. 交战中不覆写已有安全点，但置 checkpointPending 等待脱战
  calm = false;
  assert.equal(scene.captureCheckpoint({ reason: 'story' }), false);
  assert.equal(scene.checkpointPending, true);

  // 3. 剧情导演忙碌、舞台遮罩或 GM 跳转期间拒绝抓取
  calm = true;
  busy = true;
  assert.equal(scene.captureCheckpoint({ reason: 'story' }), false);
  busy = false;
  scene.stageOccluded = true;
  assert.equal(scene.captureCheckpoint({ reason: 'story' }), false);
  scene.stageOccluded = false;
  storyJumpActive = true;
  assert.equal(scene.captureCheckpoint({ reason: 'story' }), false);
  storyJumpActive = false;

  // 4. 定时刷新：60 秒内不刷；60 秒后无进度变化也不刷；有进度但血量/状态不健康也不刷；健康且有进度才刷
  now = 30_000;
  assert.equal((scene as unknown as { shouldRefreshPeriodicCheckpoint(): boolean }).shouldRefreshPeriodicCheckpoint(), false);
  now = 70_000;
  assert.equal((scene as unknown as { shouldRefreshPeriodicCheckpoint(): boolean }).shouldRefreshPeriodicCheckpoint(), false, '挂机无进度变化不刷检查点');
  session.gainMoney(50);
  healthy = false;
  now = 140_000;
  assert.equal((scene as unknown as { shouldRefreshPeriodicCheckpoint(): boolean }).shouldRefreshPeriodicCheckpoint(), false, '濒死或带毒时不定时刷检查点');
  healthy = true;
  assert.equal((scene as unknown as { shouldRefreshPeriodicCheckpoint(): boolean }).shouldRefreshPeriodicCheckpoint(), true);
  assert.equal(scene.captureCheckpoint({ reason: 'periodic' }), true);
  assert.equal(settledForSave, 2);
});

test('AutoSaver.watchQuests and WorldScene.noticeQuestChanges stay silent across session restoration', () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  session.accept('grafton-mission');
  const before = session.capturePersistentState();
  session.enemyDefeated({ id: 'earl', enemyId: 'enemy-earl-grafton-1', x: 0, y: 0 });
  const readyState = session.capturePersistentState();
  assert.equal(session.complete('grafton-mission'), true);

  let autoSaveRequests = 0;
  const saver = new AutoSaver<SaveGame>({
    capture: () => undefined,
    write() {},
    enabled: () => true,
  });
  saver.request = () => { autoSaveRequests++; };
  const unwatch = saver.watchQuests(session);

  const instants: string[] = [];
  const scene = buildTestWorldScene(WorldScene, {
    app: { session, ui: { showInstant(text: string) { instants.push(text); } } },
  });
  scene.noticeQuestChanges(); // 建立已完成态基线

  // 回滚到 ready（可交付）状态：既不能误触发自动存档，也不能误弹「任务完成」提示。
  session.restoreState(readyState);
  scene.noticeQuestChanges();
  // 再回滚到 active 状态：也不能误判成刚接取任务去覆写自动存档。
  session.restoreState(before);
  scene.noticeQuestChanges();

  assert.equal(autoSaveRequests, 0, '会话恢复回滚任务状态不得触发自动存档覆写');
  assert.deepEqual(instants, [], '会话恢复回滚到可交付状态不得弹虚假任务完成提示');
  unwatch();
});

test('WorldCombat same-map restore rebinds replaced CompanionMember instances and skips premature reviveMember', async () => {
  const { campaign, items, battle, stats, companions } = headlessContent;
  const hero = new BattleCharacter('dark-knight', stats, items);
  const session = new Session(campaign, undefined, undefined, items, hero, battle, stats, companions);
  session.bag.add('mercenary-emblem-priest');
  const originalAlly = session.party!.recruit(
    session.bag.entries.find(entry => entry.item === 'mercenary-emblem-priest')!.id,
    () => 0,
  ).member;
  session.party!.deployFirstAvailable(originalAlly.id);
  const actorDef = battle.classes.find(entry => entry.id === 'dark-knight')!.actor;
  const baseScene = createFakePhaserScene();
  const baseAdd = baseScene.add as unknown as { sprite: (...args: unknown[]) => Record<string, unknown> };
  const phaserScene = createFakePhaserScene({
    add: {
      ...baseAdd,
      sprite: (...args: unknown[]) => {
        const sprite = baseAdd.sprite(...args);
        const anims = sprite.anims as Record<string, unknown>;
        anims.getProgress = () => 0;
        anims.isPlaying = false;
        return sprite;
      },
    },
  });
  const worldCombat = await createTestWorldCombat({
    phaserScene,
    hero,
    session,
    battleCatalog: battle,
    items,
    characterStats: stats,
    appOverrides: { world: { actors: { [originalAlly.definition.actor]: actorDef, [actorDef.id]: actorDef } } as never },
  });
  try {
    await worldCombat.combat.start();
    // 记录满血且带技能冷却的快照
    const playerCooldowns = session.cooldowns.forActor('player');
    playerCooldowns.start('dark-strike', 20);
    const savedSession = session.capturePersistentState();
    const savedCombat = worldCombat.combat.captureState();

    // 模拟伙伴与主角阵亡，再通过 session.restoreState 重建伙伴实例
    hero.setHealth(0);
    originalAlly.setHealth(0);
    session.restoreState(savedSession);
    const replacedAlly = session.party!.get(originalAlly.id)!;
    assert.notEqual(replacedAlly, originalAlly, 'restoreState 会创建新的 CompanionMember 实例');

    // 先跑带 restoring 标志的剧情投影，再跑 combat.restoreState
    await worldCombat.combat.projectStoryEnemies(new AbortController().signal, { restoring: true });
    assert.ok((playerCooldowns.snapshot()['dark-strike']?.remainingMs ?? 0) > 0, 'restoring 投影不得调用 reviveMember 洗掉已恢复的冷却');
    await worldCombat.combat.restoreState(savedCombat, new AbortController().signal);

    // 验证 WorldCombat 内部持有的伙伴载体已切到新实例（captureStoryActors 读到的是活着的 replacedAlly）
    const capturedActors = worldCombat.combat.captureStoryActors(false);
    const allyActor = capturedActors.find(actor => actor.memberId === originalAlly.id);
    assert.equal(allyActor?.visible, true, '同图恢复后伙伴载体必须绑定新实例而不是 0 血旧对象');
  } finally {
    worldCombat.combat.destroy();
  }
});

test('InputRouter passes keyboard input through to the load page when defeat modal yields to load', () => {
  const ui = new GameUI();
  ui.mode = 'game';
  ui.ready = true;
  let menuKeys = 0;
  let modalKeys = 0;
  let menuOpen = false;
  const router = new InputRouter({ textInputFocused: () => false });

  router.register('menu', () => { menuKeys++; return true; }, {
    active: () => menuOpen,
    exclusive: () => menuOpen,
  });
  router.register('modal', () => {
    if (menuOpen) return false;
    modalKeys++;
    return true;
  }, {
    active: () => ui.mode === 'game',
    exclusive: () => ui.suspended || ui.worldRebuildCover || !!ui.defeatState || !!ui.quest || !!ui.loadingState || !!ui.choices,
  });

  ui.showDefeat({
    restore: () => {},
    load: () => { menuOpen = true; return true; },
  });

  // 阵亡面板可见时，modal 独占键盘。
  router.dispatch({ key: 'Escape' } as KeyboardEvent);
  assert.equal(modalKeys, 1);
  assert.equal(menuKeys, 0);

  // 点击「读取存档」后，ui.defeated 仍为 true，但 ui.defeatState 隐藏，按键必须落入 menu 层的读档页。
  ui.selectDefeatAction('load');
  assert.equal(ui.defeated, true);
  assert.equal(ui.defeatState, undefined);
  router.dispatch({ key: 'Escape' } as KeyboardEvent);
  assert.equal(menuKeys, 1, '阵亡读档页必须收到键盘按键');
});

test('isHealthyForPeriodicCheckpoint rejects active threat and harmful periodic effects while allowing visual buffs', () => {
  const conditions = new CombatConditions();
  const unit = headlessContent.battle.skills['blood-curse'].action!.combatUnits!
    .filter(item => item.effect === 'buff')
    .find(item => item.buff === 'blood-curse')!;
  assert.equal(conditions.hasHarmfulPeriodic('player'), false);

  // 圣骑士「圣徒之牺牲」只有 visual 周期表现，不应被误判成持续掉血而挡住定时检查点。
  const holySacrifice = headlessContent.battle.skills['holy-sacrifice'].action!.combatUnits!
    .filter(item => item.effect === 'buff')
    .find(item => item.buff === 'holy-sacrifice')!;
  conditions.applyBuff('player', holySacrifice.buff!, 1, holySacrifice.ranks[0]!.effect, 'player');
  assert.equal(conditions.hasHarmfulPeriodic('player'), false, '纯 visual 周期增益不得阻止定时检查点');

  conditions.applyBuff('player', unit.buff!, 1, unit.ranks[0]!.effect, 'enemy-1');
  assert.equal(conditions.hasHarmfulPeriodic('player'), true, '中毒/诅咒等持续伤害状态应阻止定时刷新检查点');

  const box = { x: -8, y: -8, width: 16, height: 16 };
  const playerActor = { id: 'player', team: 'party' as const, active: true, level: 10, sightRangeUnits: 20, tracksThreat: false, position: { x: 0, y: 0 }, bounds: box };
  const enemyActor = { id: 'enemy-1', team: 'hostile' as const, active: true, level: 10, sightRangeUnits: 20, tracksThreat: true, position: { x: 16, y: 0 }, bounds: box };
  const threat = new CombatThreatSystem({
    actor: id => (id === 'player' ? playerActor : id === 'enemy-1' ? enemyActor : undefined),
    actors: () => [playerActor, enemyActor],
    currentTarget: () => undefined,
    logicTick: () => 1,
    generationRate: () => 1000,
    reductionRate: () => 0,
    normalDamage: () => ({ physical: 10, magic: 0 }),
    tauntSource: () => undefined,
    applyTaunt() {},
  });
  assert.equal(threat.active, false);
  threat.damage('player', 'enemy-1', 10);
  assert.equal(threat.active, true, '仇恨账本非空时应视为未彻底脱战');
});

test('prepareCheckpointGame rejects dead-only snapshots and validates scene consistency', () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  const map = world.maps.find(value => value.id === campaign.start.map)!;
  const saved = session.capturePersistentState();
  saved.hero!.health = 0;
  assert.throws(
    () => prepareCheckpointGame(
      {
        session: saved,
        summary: { mapId: map.id, mapName: map.name, savedAt: 1 },
        world: { location: { map: map.id, x: 16, y: 16, facing: 'south' }, generatedEntities: [] },
      },
      { campaign, world, storyClasses, items, characterStats: stats, battleCatalog: battle, companions },
    ),
    /没有可战斗的队员/,
  );
});

test('restoreCheckpoint clears a held director game lock and showCombatDefeat cancels an in-flight cutscene', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions, maps } = headlessContent;
  const selected = storyClasses.classes[0]!;
  const actor = world.actors[campaign.start.actor];
  const currentSession = newStorySession(campaign, actor, selected, items, stats, battle, companions);
  const map = world.maps.find(value => value.id === campaign.start.map)!;
  currentSession.enterMap(map.id);

  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  checkpoint.capture(
    currentSession,
    { mapId: map.id, mapName: map.name, savedAt: 100 },
    { location: { map: map.id, x: 16, y: 16, facing: 'south' }, generatedEntities: [] },
  );

  // 1. 模拟演出准备阶段全灭：showCombatDefeat 必须取消在途导演，释放 'game' 锁。
  let cancelled = 0;
  const ui = new GameUI();
  ui.mode = 'game';
  ui.ready = true;
  ui.lock(true, 'game');
  const defeatScene = buildTestWorldScene(WorldScene, {
    map: { id: map.id },
    destroyed: false,
    app: {
      checkpoint,
      director: { busy: true, cancel() { cancelled++; ui.lock(false, 'game'); } },
      ui,
    },
  });
  defeatScene.handleCombatDefeat();
  assert.equal(cancelled, 1, '演出准备期全灭应立刻中止导演');
  assert.equal(ui.controls.lockOwners.includes('game'), false);
  assert.equal(ui.controls.lockOwners.includes('defeat'), true);

  // 2. 即使旧导演持有 'game' 锁且未能在 dispose 后回调解锁，restoreCheckpoint 结束后也绝不能残留 'game' 锁。
  ui.lock(true, 'game');
  let triggerShutdown: (() => void) | undefined;
  const worldHandle: SessionSceneHandle = {
    sys: { isActive: () => true, isPaused: () => false, settings: { key: SCENE_KEYS.world } },
    events: { once(_event, done) { triggerShutdown = done; } },
    scene: { start() {} },
  };
  const app = {
    mode: 'game',
    suspended: false,
    pressureMode: false,
    checkpoint,
    session: currentSession,
    director: { dispose() {} },
    campaign,
    world,
    items,
    storyClasses,
    characterStats: stats,
    battleCatalog: battle,
    companions,
    storyInterface: { assets: {}, portraits: {} },
    storyAssetPreparation: { clear() {} },
    storyUI: { bind() {}, close() {}, diagnosticState: () => ({}) },
    content: {
      storyClasses: async () => storyClasses,
      map: async () => maps.get(map.id),
      clearSessionCaches() {},
    },
    releaseResidentCombat() {},
    clearMapHistory() {},
    clearMapPrefetch() {},
    clearStoryPrefetch() {},
    ui,
    game: {
      scene: {
        getScene: () => undefined,
        stop() { triggerShutdown?.(); },
        start() { ui.loaded(); },
      },
    },
  } as unknown as StoryApp;

  const lifecycle = createSessionLifecycle(app, stubLifecycleHooks({
    currentScene: () => worldHandle,
    worldScene: () => ({ discardWorldWork() {}, loadingWorld: false } as unknown as LifecycleWorldScene),
  }));
  await lifecycle.restoreCheckpoint();
  assert.equal(ui.controls.lockOwners.includes('game'), false, '恢复检查点后不得残留旧局的 game 输入锁');
  assert.equal(ui.locked, false, '恢复检查点并 loaded 后输入必须完全可操作');
});

test('restored checkpoint baseline prevents Frame-1 periodic overwrite at uptime >= 60s and refreshes promptly after idle progress', () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  checkpoint.capture(
    session,
    { mapId: campaign.start.map, mapName: '起始营地', savedAt: 12345 },
    { location: { map: campaign.start.map, x: 16, y: 16, facing: 'south' }, generatedEntities: [] },
  );

  let now = 120_000; // Phaser game uptime 已超过 60 秒
  const scene = buildTestWorldScene(WorldScene, {
    map: { id: campaign.start.map, name: '起始营地', exits: [] },
    player: { container: { x: 16, y: 16 } },
    movement: { position: () => ({ x: 16, y: 16 }) },
    combat: {
      canCaptureCheckpointSnapshot: true,
      canCheckpoint: true,
      isHealthyForPeriodicCheckpoint: true,
      settleForSave() {},
    },
    app: {
      pressureMode: false,
      storyJumpActive: false,
      session,
      checkpoint,
      director: { busy: false },
    },
    sceneOverrides: {
      time: { get now() { return now; } },
      captureStoryWorld: () => ({ location: { map: campaign.start.map, x: 16, y: 16, facing: 'south' }, generatedEntities: [] }),
    },
  });

  // 模拟 open({ fromCheckpoint: true }) 建立的基线
  const internal = scene as unknown as {
    resetPeriodicCheckpointBaseline(): void;
    shouldRefreshPeriodicCheckpoint(): boolean;
  };
  internal.resetPeriodicCheckpointBaseline();

  // 首帧（now = 120_000）绝不能把保留的原检查点覆写掉
  assert.equal(internal.shouldRefreshPeriodicCheckpoint(), false, '恢复后首帧不得立即触发定时覆写');
  assert.equal(checkpoint.summary?.savedAt, 12345);

  // 站桩满 60 秒（now = 180_000）无进度变化不刷；随后产生新进度并在 1 秒后即可立刻刷新，不必再等 60 秒
  now = 180_000;
  assert.equal(internal.shouldRefreshPeriodicCheckpoint(), false);
  session.gainMoney(25);
  now = 180_500;
  assert.equal(internal.shouldRefreshPeriodicCheckpoint(), false, '1 秒复检节流期内跳过');
  now = 181_000;
  assert.equal(internal.shouldRefreshPeriodicCheckpoint(), true, '站桩满 60 秒后产生新进度，1 秒后应立即允许定时刷新');
});

test('captureCheckpoint enforces structural snapshot readiness even when no checkpoint exists and allows manual-save during menu lock', () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  let snapshotReady = false;
  let calm = false;

  const ui = new GameUI();
  ui.mode = 'game';
  ui.ready = true;
  ui.lock(true, 'story-menu'); // 模拟手动存档页打开时的菜单锁

  const scene = buildTestWorldScene(WorldScene, {
    map: { id: campaign.start.map, name: '测试营地', exits: [] },
    player: { container: { x: 16, y: 16 } },
    movement: { position: () => ({ x: 16, y: 16 }) },
    combat: {
      get canCaptureCheckpointSnapshot() { return snapshotReady; },
      get canCheckpoint() { return snapshotReady && calm; },
      settleForSave() {},
    },
    app: {
      pressureMode: false,
      storyJumpActive: false,
      session,
      checkpoint,
      ui,
      director: { busy: false },
    },
    sceneOverrides: {
      time: { now: 1000 },
      captureStoryWorld: () => ({ location: { map: campaign.start.map, x: 16, y: 16, facing: 'south' }, generatedEntities: [] }),
    },
  });

  // 1. 即使尚无任何检查点，结构未就绪（如 pendingAllies / restoring）也严禁拍出半成品快照
  assert.equal(scene.captureCheckpoint({ reason: 'entry' }), false);
  assert.equal(checkpoint.available, false);
  assert.equal(scene.checkpointPending, true);

  // 2. 结构就绪且脱战后，即使当前持有 story-menu 锁，manual-save 也能正常更新检查点
  snapshotReady = true;
  calm = true;
  assert.equal(scene.captureCheckpoint({ reason: 'manual-save' }), true);
  assert.equal(checkpoint.available, true);
  assert.equal(scene.checkpointPending, false);
});

test('WorldScene.restoreStoryWorld does not clear StoryDirector pending projection', async () => {
  let acknowledged = 0;
  const scene = buildTestWorldScene(WorldScene, {
    map: { id: 'home', exits: [] },
    loadingWorld: false,
    characters: [],
    app: {
      director: { acknowledgeWorldRestored() { acknowledged++; } },
    },
    sceneOverrides: {
      discardWorldWork() {},
      async projectStoryWorld() {},
      syncControlledCharacter() {},
      restoreTriggerContacts() {},
    },
  });
  await scene.restoreStoryWorld(
    { location: { map: 'home', x: 16, y: 16, facing: 'south' }, generatedEntities: [] },
    new AbortController().signal,
  );
  assert.equal(acknowledged, 0, 'restoreStoryWorld 不得反向清掉 StoryDirector.recover() 随后要跑的投影');
});

test('StoryDirector.release awaits visitorProjectionPending before run() invokes world.checkpoint()', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!, items, stats, battle, companions);
  const ui: StoryUI = {
    dialogue: async () => {},
    choice: async () => ({ label: 'ok', value: 'ok' }),
    questPopup: async () => {},
    closeDialogue() {},
    skipDialogue() {},
  };
  const order: string[] = [];
  let finishProject!: () => void;
  const worldPort: StoryWorldPort = {
    capture: () => ({}),
    restore: async () => {},
    project: async () => {
      order.push('project:start');
      await new Promise<void>(resolve => { finishProject = resolve; });
      order.push('project:end');
    },
    checkpoint: () => { order.push('checkpoint'); },
  };
  const director = new StoryDirector(campaign, session, ui, () => {}, undefined, worldPort);
  const runPromise = director.run(async () => {
    // 模拟交互过程中触发待交付 NPC 释放，并请求结束后更新检查点
    (director as unknown as { visitorProjectionPending: boolean; manualCheckpoint: boolean }).visitorProjectionPending = true;
    (director as unknown as { manualCheckpoint: boolean }).manualCheckpoint = true;
  });
  await new Promise<void>(resolve => setTimeout(resolve, 10));
  assert.deepEqual(order, ['project:start'], '异步投影尚未完成前不得并发调用 checkpoint');
  finishProject();
  await runPromise;
  assert.deepEqual(order, ['project:start', 'project:end', 'checkpoint'], '必须等投影完成后再抓取检查点');
  director.dispose();
});

test('restoreCheckpoint surfaces a recoverable error overlay if install throws after stopCurrent()', async () => {
  const { campaign, world, items, battle, stats, storyClasses, companions, maps } = headlessContent;
  const selected = storyClasses.classes[0]!;
  const actor = world.actors[campaign.start.actor];
  const currentSession = newStorySession(campaign, actor, selected, items, stats, battle, companions);
  const map = world.maps.find(value => value.id === campaign.start.map)!;
  currentSession.enterMap(map.id);

  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  checkpoint.capture(
    currentSession,
    { mapId: map.id, mapName: map.name, savedAt: 100 },
    { location: { map: map.id, x: 16, y: 16, facing: 'south' }, generatedEntities: [] },
  );

  const ui = new GameUI();
  ui.mode = 'game';
  ui.ready = true;
  ui.showDefeat({ restore: async () => {} });

  let triggerShutdown: (() => void) | undefined;
  const worldHandle: SessionSceneHandle = {
    sys: { isActive: () => true, isPaused: () => false, settings: { key: SCENE_KEYS.world } },
    events: { once(_event, done) { triggerShutdown = done; } },
    scene: { start() {} },
  };
  const app = {
    mode: 'game',
    suspended: false,
    pressureMode: false,
    checkpoint,
    session: currentSession,
    campaign,
    world,
    items,
    storyClasses,
    characterStats: stats,
    battleCatalog: battle,
    companions,
    storyInterface: { assets: {}, portraits: {} },
    storyAssetPreparation: { clear() {} },
    storyUI: { bind() {}, close() {}, diagnosticState: () => ({}) },
    content: {
      storyClasses: async () => storyClasses,
      map: async () => maps.get(map.id),
      clearSessionCaches() {},
    },
    releaseResidentCombat() {},
    clearMapHistory() {},
    clearMapPrefetch() {},
    clearStoryPrefetch() {},
    ui,
    game: {
      scene: {
        getScene: () => undefined,
        stop() {
          ui.closeDefeat(); // 模拟 WorldScene.shutdown 关闭阵亡面板
          triggerShutdown?.();
        },
        start() { throw new Error('重建场景失败'); },
      },
    },
  } as unknown as StoryApp;

  const lifecycle = createSessionLifecycle(app, stubLifecycleHooks({
    currentScene: () => worldHandle,
    worldScene: () => ({ discardWorldWork() {}, loadingWorld: false } as unknown as LifecycleWorldScene),
  }));
  await assert.rejects(() => lifecycle.restoreCheckpoint(), /重建场景失败/);
  assert.equal(ui.failed, true, '停旧场景后若重建失败必须切入错误态，避免黑屏死等加载页');
  assert.equal(ui.loadingState?.actionLabel, '返回主菜单');
  assert.ok(ui.loadingState?.retry);
});

test('WorldCombat.restoreState preserves partySyncPending when an active ally could not be spawned yet', async () => {
  const { campaign, items, battle, stats, companions } = headlessContent;
  const hero = new BattleCharacter('dark-knight', stats, items);
  const session = new Session(campaign, undefined, undefined, items, hero, battle, stats, companions);
  session.bag.add('mercenary-emblem-priest');
  const ally = session.party!.recruit(
    session.bag.entries.find(entry => entry.item === 'mercenary-emblem-priest')!.id,
    () => 0,
  ).member;
  session.party!.deployFirstAvailable(ally.id);
  const actorDef = battle.classes.find(entry => entry.id === 'dark-knight')!.actor;
  const baseScene = createFakePhaserScene();
  const baseAdd = baseScene.add as unknown as { sprite: (...args: unknown[]) => Record<string, unknown> };
  const phaserScene = createFakePhaserScene({
    add: {
      ...baseAdd,
      sprite: (...args: unknown[]) => {
        const sprite = baseAdd.sprite(...args);
        const anims = sprite.anims as Record<string, unknown>;
        anims.getProgress = () => 0;
        anims.isPlaying = false;
        return sprite;
      },
    },
  });
  const worldCombat = await createTestWorldCombat({
    phaserScene,
    hero,
    session,
    battleCatalog: battle,
    items,
    characterStats: stats,
    appOverrides: { world: { actors: { [ally.definition.actor]: actorDef, [actorDef.id]: actorDef } } as never },
  });
  try {
    await worldCombat.combat.start();
    const savedCombat = worldCombat.combat.captureState();
    // 模拟 syncAllies 在 restoreState 中因外观陈旧等原因被推迟（未生成目标伙伴并置 partySyncPending = true）
    const internal = worldCombat.combat as unknown as {
      allies: unknown[];
      partySyncPending: boolean;
      syncedPartyRevision: number;
      syncAllies(): Promise<void>;
    };
    internal.allies.length = 0;
    internal.partySyncPending = true;
    internal.syncAllies = async () => {
      internal.partySyncPending = true;
    };
    await worldCombat.combat.restoreState(savedCombat, new AbortController().signal);
    assert.equal(internal.partySyncPending, true, 'restoreState 不得在伙伴缺失时把 partySyncPending 洗成 false');
  } finally {
    worldCombat.combat.destroy();
  }
});
