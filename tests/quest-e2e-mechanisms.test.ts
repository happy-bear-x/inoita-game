import assert from 'node:assert/strict';
import test from 'node:test';
import { moneyGain } from '../src/domain/economy.ts';
import { claimStoryTrigger } from '../src/domain/story-trigger-occupancy.ts';
import { buildStoryTriggerIndex } from '../src/domain/story-trigger-index.ts';
import { createQuestE2EHarness } from './support/quest-e2e-harness.ts';
import { createMiniQuestWorld } from './support/quest-mini-world.ts';

const miniContent = createMiniQuestWorld();

test('主线接取、商人让位、交付弹窗挂起后续剧情、按职业发奖与交完恢复开店', async () => {
  for (const [classId, expectedArmor, forbiddenArmor] of [
    ['dark-knight', 'berkel-plate-armor', 'berkel-leather-armor'],
    ['assassin', 'berkel-leather-armor', 'berkel-plate-armor'],
  ] as const) {
    const h = createQuestE2EHarness(miniContent, { classId });
    try {
      const qmEntity = miniContent.maps.get('camp')!.entities.find(e => e.characterId === 'npc-qm')!;
      assert.equal(await h.interactWithEntity(qmEntity, 'camp'), 'shop');
      assert.equal(h.log.shopsOpened.length, 1);

      const startGate = h.pauseOnPopup('start');
      const acceptPromise = h.fireStoryEvent(miniContent.campaign.events.find(e => e.id === 'ev-accept-main')!);
      for (let i = 0; i < 20 && !startGate.isOpen(); i++) await new Promise<void>(r => setImmediate(r));

      assert.equal(startGate.isOpen(), true, '接取弹窗应处于打开阻塞状态');
      assert.equal(h.session.status('q-main-hunt'), 'active', '弹窗打开瞬间任务状态必须已提交为进行中');
      assert.equal(h.session.itemCount('west-mine-key'), 1, '接取赠送物品应已入包');
      assert.equal(
        h.visibleEntities('camp').some(e => e.characterId === 'npc-qm'),
        false,
        '军需商人在主线未完成期间被剧情暂时移走',
      );
      await startGate.confirm();
      await acceptPromise;

      await assert.rejects(() => h.interactByIdentity('quartermaster', 'npc-qm'), /找不到目标角色/);

      const popupsBeforeGate = h.log.popups.length;
      await h.interactByIdentity('barricade', 'npc-barricade');
      assert.equal(h.session.status('q-hidden-gate'), 'completed');
      assert.equal(h.session.itemCount('west-mine-key'), 0);
      assert.equal(h.log.popups.length, popupsBeforeGate, '日志外任务交付绝不弹出面板');

      const mainQuest = miniContent.campaign.quests.find(q => q.id === 'q-main-hunt')!;
      const reagentDef = miniContent.battle.enemies.find(e => e.id === 'enemy-reagents-1')!;
      h.setCurrentMap('wilds');
      const r1 = h.session.settleEnemyDefeat({
        key: 'wilds-reagent-1',
        spawn: { id: 'wilds-reagent-1', enemyId: 'enemy-reagents-1', x: 96, y: 80 },
        enemy: reagentDef,
        map: 'wilds',
        x: 96,
        y: 80,
        lootLevel: 1,
        enemyLevel: reagentDef.level ?? 1,
        elite: false,
        earnsExperience: true,
        pressureMode: false,
        drops: miniContent.drops,
        stats: miniContent.stats,
        random: () => 0,
        landing: (x, y) => ({ x, y }),
      });
      r1?.notify();
      assert.equal(
        h.session.settleEnemyDefeat({
          key: 'wilds-reagent-1',
          spawn: { id: 'wilds-reagent-1', enemyId: 'enemy-reagents-1', x: 96, y: 80 },
          enemy: reagentDef,
          map: 'wilds',
          x: 96,
          y: 80,
          lootLevel: 1,
          enemyLevel: reagentDef.level ?? 1,
          elite: false,
          earnsExperience: true,
          pressureMode: false,
          drops: miniContent.drops,
          stats: miniContent.stats,
          random: () => 0,
          landing: (x, y) => ({ x, y }),
        }),
        undefined,
      );
      h.collectAllGroundLootOnMap('wilds');
      assert.ok(h.log.instants.some(msg => msg.includes('1/2')), '应产生任务进度瞬时提示');

      await h.fulfillQuestGoals(mainQuest);
      assert.equal(h.session.status('q-main-hunt'), 'ready');
      assert.ok(h.log.instants.some(msg => msg.includes('清剿荒原魔物')), '应产生任务可交付瞬时提示');
      assert.equal(
        h.visibleEntities('camp').some(e => e.characterId === 'npc-qm'),
        true,
        '任务进入待交付后，同图交付人自动恢复现身',
      );

      const completeGate = h.pauseOnPopup('complete');
      const deliverPromise = h.interactByIdentity('quartermaster', 'npc-qm');
      for (let i = 0; i < 20 && !completeGate.isOpen(); i++) await new Promise<void>(r => setImmediate(r));

      assert.equal(completeGate.isOpen(), true);
      assert.equal(h.session.status('q-main-hunt'), 'completed');
      assert.equal(h.session.itemCount('ectoplasm'), 0, '交接材料已扣除');
      assert.equal(h.session.itemCount(expectedArmor), 1, '发放主角本职业专属护甲');
      assert.equal(h.session.itemCount(forbiddenArmor), 0, '过滤非本职业护甲');
      assert.equal(h.session.storyWorld.hasFlag('after-main-fired'), false, '完成弹窗关闭前后续任务剧情严禁提前开演');

      await completeGate.confirm();
      await deliverPromise;
      assert.equal(h.session.storyWorld.hasFlag('after-main-fired'), true, '确认关闭完成弹窗后自动放行后续任务剧情');

      h.session.accept('q-side-tusk-b');
      assert.equal(await h.interactWithEntity(qmEntity, 'camp'), 'shop');
      assert.equal(h.log.shopsOpened.length, 2);
    } finally {
      h.dispose();
    }
  }
});

test('两条进行中任务共享同种材料时，交完第一条立即使第二条退回进行中防双花', async () => {
  const h = createQuestE2EHarness(miniContent);
  try {
    h.session.applyStoryCommands([
      { type: 'item-give', item: 'ectoplasm', quantity: 2 },
      { type: 'quest', command: { type: 'script-complete', quest: 'q-main-hunt' } },
      { type: 'item-give', item: 'ectoplasm', quantity: 1 },
    ]);
    await h.settle();

    await h.interactByIdentity('captain', 'npc-captain');
    await h.interactByIdentity('quartermaster', 'npc-qm');
    assert.equal(h.session.status('q-side-tusk-a'), 'ready');
    assert.equal(h.session.status('q-side-tusk-b'), 'ready');

    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-side-tusk-a'), 'completed');
    assert.equal(h.session.itemCount('ectoplasm'), 0);
    assert.equal(h.session.status('q-side-tusk-b'), 'active');

    const moneyAfterFirst = h.session.money;
    await h.interactByIdentity('quartermaster', 'npc-qm');
    assert.equal(h.session.status('q-side-tusk-b'), 'active', '缺少材料时交互只播未完成提示，不能完成');
    assert.equal(h.session.money, moneyAfterFirst);
  } finally {
    h.dispose();
  }
});

test('确认门取消重开、跨章清空未完成支线与多轮融合器重复交付', async () => {
  const h = createQuestE2EHarness(miniContent);
  try {
    for (let cycle = 1; cycle <= 2; cycle++) {
      assert.equal(h.session.status('q-repeat-forger'), 'available');
      await h.interactByIdentity('forger', 'npc-forger');
      assert.equal(h.session.status('q-repeat-forger'), 'active');
      assert.equal(await h.interactByIdentity('forger', 'npc-forger'), 'crafting');

      await h.fulfillQuestGoals(miniContent.campaign.quests.find(q => q.id === 'q-repeat-forger')!);
      assert.equal(h.session.status('q-repeat-forger'), 'ready');
      await h.interactByIdentity('forger', 'npc-forger');
      assert.equal(h.session.questBook.completedCycles('q-repeat-forger'), cycle);
      assert.equal(h.session.status('q-repeat-forger'), 'available', '可重复任务交付后重置回可接取');
    }

    h.session.applyStoryCommands([
      { type: 'item-give', item: 'ectoplasm', quantity: 2 },
      { type: 'quest', command: { type: 'script-complete', quest: 'q-main-hunt' } },
      { type: 'quest', command: { type: 'accept', quest: 'q-side-tusk-a' } },
      { type: 'quest', command: { type: 'accept', quest: 'q-repeat-forger' } },
      { type: 'item-give', item: 'ectoplasm', quantity: 1 },
    ]);
    await h.settle();
    assert.equal(h.session.status('q-gate-confirm'), 'ready');
    assert.equal(h.session.status('q-side-tusk-a'), 'ready');
    assert.equal(h.session.status('q-repeat-forger'), 'ready');

    assert.equal(h.session.complete('q-gate-confirm'), false);

    h.queueChoices('option-1');
    await h.interactByIdentity('sealstone', 'npc-seal');
    assert.equal(h.session.status('q-gate-confirm'), 'ready');
    assert.equal(h.session.status('q-side-tusk-a'), 'ready');

    h.queueChoices('option-0');
    await h.interactByIdentity('sealstone', 'npc-seal');
    await h.settleActiveEncounters();

    assert.equal(h.session.status('q-gate-confirm'), 'completed');
    assert.equal(h.session.storyWorld.hasFlag('seal-cleared'), true);
    assert.equal(h.session.status('q-side-tusk-a'), 'available', '未交付支线在跨章重置后退回可接取');
    assert.equal(h.session.status('q-repeat-forger'), 'available');
  } finally {
    h.dispose();
  }
});

test('可选接取脚本拒绝后重接、交互目标记满去重、残血变身捕捉与穿戴快捷满足', async () => {
  const h = createQuestE2EHarness(miniContent);
  try {
    h.session.applyStoryCommands([{ type: 'flag', flag: 'unlock-optional', value: true }]);
    await h.settle();

    h.queueChoices('no');
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-optional-offer'), 'available');

    h.queueChoices('yes');
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-optional-offer'), 'active');
    assert.equal(h.log.popups.filter(p => p.questId === 'q-optional-offer' && p.kind === 'start').length, 1);

    const horns = miniContent.maps.get('wilds')!.entities.filter(e => e.actor === 'horn');
    const instantsBefore = h.log.instants.length;
    await h.interactWithEntity(horns[0]!, 'wilds');
    assert.equal(h.session.quests.get('q-optional-offer')?.goals.horn, 1);
    assert.deepEqual(h.log.instants.slice(instantsBefore), ['任务进度：警戒号角 1/2']);
    await h.interactWithEntity(horns[1]!, 'wilds');
    assert.equal(h.session.status('q-optional-offer'), 'ready');
    assert.deepEqual(h.log.instants.slice(instantsBefore), ['任务进度：警戒号角 1/2', '任务完成：可选侦察委托']);
    await h.interactWithEntity(horns[0]!, 'wilds');
    assert.equal(h.session.quests.get('q-optional-offer')?.goals.horn, 2);
    assert.deepEqual(h.log.instants.slice(instantsBefore), ['任务进度：警戒号角 1/2', '任务完成：可选侦察委托'], '已记满目标重复交互不再发提示');

    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-optional-offer'), 'completed');
    assert.equal(h.log.popups.filter(p => p.questId === 'q-optional-offer' && p.kind === 'complete').length, 1);

    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-wolf-capture'), 'active');
    await h.fulfillQuestGoals(miniContent.campaign.quests.find(q => q.id === 'q-wolf-capture')!);
    assert.equal(h.session.status('q-wolf-capture'), 'ready');
    assert.equal(
      h.visibleEntities('wilds').some(e => e.id.startsWith('quest-target:')),
      false,
      'removeAfterInteraction 捕获后立即从 wilds 移除临时捕捉实体',
    );
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-wolf-capture'), 'completed');

    h.session.hero!.addExperience(100_000);
    h.session.bag.add('berkel-plate-armor', 1);
    const armorInstance = h.session.bag.entries.find(e => e.item === 'berkel-plate-armor')!;
    h.session.bag.equip(armorInstance.id, 'body', 'player');
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-equip-shortcut'), 'ready', '穿戴后续目标装备应直接满足整条有序物品目标');
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-equip-shortcut'), 'completed');
  } finally {
    h.dispose();
  }
});

test('跳过剧情在选项和任务弹窗前停下，未提交前取消演出完整回滚，弹窗报错重试不丢奖不双发', async () => {
  const h1 = createQuestE2EHarness(miniContent);
  try {
    h1.session.applyStoryCommands([{ type: 'flag', flag: 'unlock-optional', value: true }]);
    h1.setPauseDialogue(true);
    const runOffer = h1.interactByIdentity('captain', 'npc-captain');
    for (let i = 0; i < 15 && h1.ui.pending === null; i++) await new Promise<void>(r => setImmediate(r));
    assert.ok(h1.ui.pending !== null, '首句对白正在等待翻页');

    const startPopupGate = h1.pauseOnPopup('start');
    h1.queueChoices('yes');
    h1.setPauseDialogue(false);
    h1.pressSkip();
    for (let i = 0; i < 20 && !startPopupGate.isOpen(); i++) await new Promise<void>(r => setImmediate(r));
    assert.ok(h1.log.skipPhases.includes('choice'), '跳过应在选项处暂停报告 choice 阶段');
    assert.ok(h1.log.skipPhases.includes('quest-popup'), '跳过应在任务弹窗处暂停报告 quest-popup 阶段');
    await startPopupGate.confirm();
    await runOffer;
    assert.equal(h1.session.status('q-optional-offer'), 'active');
  } finally {
    h1.dispose();
  }

  const h2 = createQuestE2EHarness(miniContent);
  try {
    h2.setPauseDialogue(true);
    const runAccept = h2.fireStoryEvent(miniContent.campaign.events.find(e => e.id === 'ev-accept-main')!);
    for (let i = 0; i < 15 && h2.ui.pending === null; i++) await new Promise<void>(r => setImmediate(r));
    h2.director.cancel();
    h2.setPauseDialogue(false);
    await runAccept;
    assert.equal(h2.session.status('q-main-hunt'), 'available');
    assert.equal(
      h2.visibleEntities('camp').some(e => e.characterId === 'npc-qm'),
      true,
      '未提交前取消演出不应把军需商人移走',
    );
  } finally {
    h2.dispose();
  }

  let injectedOnce = false;
  const h3 = createQuestE2EHarness(miniContent, {
    onStageAction() {
      if (!injectedOnce && h3.session.status('q-main-hunt') === 'completed') {
        injectedOnce = true;
        throw new Error('模拟舞台贴图加载失败');
      }
    },
  });
  try {
    h3.setExpectErrors(true);
    await h3.fireStoryEvent(miniContent.campaign.events.find(e => e.id === 'ev-accept-main')!);
    await h3.fulfillQuestGoals(miniContent.campaign.quests.find(q => q.id === 'q-main-hunt')!);
    const moneyBefore = h3.session.money;
    await h3.interactByIdentity('quartermaster', 'npc-qm');

    assert.equal(injectedOnce, true);
    assert.equal(h3.ui.failed, true, 'GameUI 应进入错误重试遮罩状态');
    assert.equal(h3.session.money, moneyBefore + moneyGain(120), '已完成任务的金币奖励不得丢失');
    assert.equal(h3.session.storyWorld.hasFlag('after-main-fired'), false, '抛错节点尚未提交');

    h3.setExpectErrors(false);
    h3.log.errors.length = 0;
    await h3.pressRetry();
    assert.equal(h3.ui.failed, false);
    assert.equal(h3.session.storyWorld.hasFlag('after-main-fired'), true, '点击重试后恢复完成后续剧情');
    assert.equal(h3.session.money, moneyBefore + moneyGain(120), '重试绝不二次发放奖励');
    assert.equal(
      h3.session.captureState().receipts.filter(r => r.quest === 'q-main-hunt').length,
      1,
      '奖励收据严格只有一份',
    );
  } finally {
    h3.dispose();
  }
});

test('触发区占用记录与已完成任务经正式格式 1 存读档恢复后不重播、不重复结算', async () => {
  const h = createQuestE2EHarness(miniContent);
  try {
    const campChars = h.visibleEntities('camp').map(entity => ({
      entity,
      container: { visible: true },
    }));
    const index = buildStoryTriggerIndex(miniContent.campaign, 'camp', campChars);
    const occupiedRegions = new Set<string>();
    const firstClaim = claimStoryTrigger(
      index.regionEvents,
      occupiedRegions,
      ev => ev.id === 'ev-accept-main',
      ev => ev.id,
    );
    assert.equal(firstClaim?.event.id, 'ev-accept-main');
    h.setTriggerContacts({ regions: [...occupiedRegions], characters: ['ent-seal'], nearEvents: ['ev-seal-prompt'] });

    await h.fireStoryEvent(miniContent.campaign.events.find(e => e.id === 'ev-accept-main')!);
    assert.deepEqual(h.triggerContacts.regions, ['ev-accept-main'], '真实走入区域触发框后自动登记区域占用');
    await h.fulfillQuestGoals(miniContent.campaign.quests.find(q => q.id === 'q-main-hunt')!);
    await h.interactByIdentity('quartermaster', 'npc-qm');
    h.setTriggerContacts({ regions: ['ev-accept-main'], characters: ['ent-seal'], nearEvents: ['ev-seal-prompt'] });
    const settledMoney = h.session.money;

    const { restored } = h.roundtripSaveLoad();
    try {
      assert.deepEqual(restored.triggerContacts.regions, ['ev-accept-main'], '正式读档保留区域接触占用表');
      assert.deepEqual(restored.triggerContacts.nearEvents, ['ev-seal-prompt'], '正式读档保留近身事件占用表');

      const restoredOccupied = new Set(restored.triggerContacts.regions);
      const duplicateClaim = claimStoryTrigger(
        index.regionEvents,
        restoredOccupied,
        ev => ev.id === 'ev-accept-main',
        ev => ev.id,
      );
      assert.equal(duplicateClaim, null, '未离开触发区域时读档不会再次触发');

      claimStoryTrigger(index.regionEvents, restoredOccupied, () => false, ev => ev.id);
      assert.equal(restoredOccupied.size, 0);

      assert.equal(restored.session.status('q-main-hunt'), 'completed');
      assert.equal(restored.session.complete('q-main-hunt'), false);
      assert.equal(restored.session.money, settledMoney);
    } finally {
      restored.dispose();
    }
  } finally {
    h.dispose();
  }
});

test('底座五项硬核对反作弊自证：隐身人物、动态路障封框、禁用刷怪点、无来源物品与锁死出口均立即拦截，纯几何清障不依赖英文名且不误伤路人', async () => {
  const h = createQuestE2EHarness(miniContent);
  try {
    h.session.applyStoryCommands([
      { type: 'world', command: { kind: 'actor-visibility', map: 'camp', actor: 'captain', characterId: 'npc-captain', visible: false } },
    ]);
    assert.throws(() => h.locateEntity('captain', 'npc-captain', ['camp']), /找不到目标角色/);

    const blockedRegion = { x: 0, y: 0, width: 16, height: 16 };
    h.session.applyStoryCommands([
      {
        type: 'world',
        command: {
          kind: 'place',
          entity: { id: 'wall-1', map: 'camp', actor: 'sealstone', x: 8, y: 8, visible: true },
        },
      },
      {
        type: 'world',
        command: {
          kind: 'place',
          entity: { id: 'wall-2', map: 'camp', actor: 'sealstone', x: 24, y: 8, visible: true },
        },
      },
      {
        type: 'world',
        command: {
          kind: 'place',
          entity: { id: 'wall-3', map: 'camp', actor: 'sealstone', x: 8, y: 24, visible: true },
        },
      },
      {
        type: 'world',
        command: {
          kind: 'place',
          entity: { id: 'wall-4', map: 'camp', actor: 'sealstone', x: 24, y: 24, visible: true },
        },
      },
    ]);
    assert.throws(() => h.assertRegionReachable('camp', blockedRegion, 'blocked-corner'), /不可达或被动态路障堵死/);

    assert.throws(() => h.locateSpawnedEnemy('enemy-earl-grafton-1', ['wilds']), /WorldEnemyRoster 中均找不到已启用的敌人/);

    const fakeQuest = {
      ...miniContent.campaign.quests.find(q => q.id === 'q-side-tusk-a')!,
      goals: [{ id: 'impossible', kind: 'item' as const, target: 'royal-dagger', quantity: 1, label: '不存在来源物品' }],
      handoverItems: [],
    };
    await assert.rejects(() => h.fulfillQuestGoals(fakeQuest), /均无可用合法来源/);
  } finally {
    h.dispose();
  }

  const lockedContent = {
    ...miniContent,
    campaign: {
      ...miniContent.campaign,
      exitRules: [
        {
          map: 'camp',
          id: 'camp-to-wilds',
          condition: { type: 'flag' as const, flag: 'wilds-exit-unlocked', value: true },
        },
      ],
    },
  };
  const hLocked = createQuestE2EHarness(lockedContent);
  try {
    assert.equal(hLocked.reachableMapsFrom('camp').has('wilds'), false, '出口锁死时 wilds 必须不可达');
    assert.throws(
      () => hLocked.travelToMapEntrance('wilds'),
      /禁止穿墙换图/,
      '出口被 exitRules 锁死时严禁通过普通换图穿墙进入 wilds',
    );
    assert.throws(
      () => hLocked.crossIslandToMap('wilds', 'test-locked-door'),
      /同岛出口被锁死，严禁当作跨岛任务穿墙/,
      '同岛出口锁死绝不能冒充跨岛任务绕过',
    );
    assert.throws(
      () => hLocked.locateEntity('horn', 'npc-horn', ['wilds']),
      /找不到目标角色/,
      '出口锁死时严禁穿墙定位不可达地图上的人物/机关',
    );
    assert.throws(
      () => hLocked.locateSpawnedEnemy('enemy-reagents-1', ['wilds']),
      /可达候选地图.*找不到已启用的敌人/,
      '出口被 exitRules 锁死时严禁穿墙跨图定位敌人',
    );
    const lockedQuest = lockedContent.campaign.quests.find(q => q.id === 'q-side-tusk-a')!;
    await assert.rejects(
      () => hLocked.fulfillQuestGoals(lockedQuest),
      /可达掉落表.*未能真实获得|无可用合法来源/,
      '出口被 exitRules 锁死时严禁穿墙跨图刷取任务物品',
    );
  } finally {
    hLocked.dispose();
  }

  const orphanMap = {
    ...miniContent.maps.get('wilds')!,
    id: 'orphan-island',
    name: '无桥孤岛',
    exits: [],
  };
  const orphanContent = {
    ...miniContent,
    maps: new Map([...miniContent.maps, ['orphan-island', orphanMap]]),
  };
  const hOrphan = createQuestE2EHarness(orphanContent);
  try {
    assert.throws(
      () => hOrphan.crossIslandToMap('orphan-island', 'test-orphan'),
      /没有任何正式剧情切图桥接，严禁跨岛/,
      '无任何正式剧情桥接的孤岛必须被跨岛通道拒绝',
    );
  } finally {
    hOrphan.dispose();
  }

  const geoContent = {
    ...miniContent,
    campaign: {
      ...miniContent.campaign,
      scripts: {
        ...miniContent.campaign.scripts,
        's-clear-seal-wall': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'world' as const, command: { kind: 'actor-visibility' as const, map: 'camp', actor: 'sealstone', visible: false } }],
              exit: { type: 'end' as const },
            },
          ],
        },
        's-hide-bystander': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'world' as const, command: { kind: 'actor-visibility' as const, map: 'camp', actor: 'captain', characterId: 'npc-captain', visible: false } }],
              exit: { type: 'end' as const },
            },
          ],
        },
        's-enter-corner': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'flag' as const, flag: 'corner-reached', value: true }],
              exit: { type: 'end' as const },
            },
          ],
        },
      },
      events: [
        ...miniContent.campaign.events,
        { id: 'ev-hide-bystander', source: 'event' as const, key: 'hide-bystander', map: 'camp', script: 's-hide-bystander' },
        { id: 'ev-clear-seal-wall', source: 'event' as const, key: 'clear-seal-wall', map: 'camp', script: 's-clear-seal-wall' },
        { id: 'ev-enter-corner', source: 'region' as const, map: 'camp', region: { x: 0, y: 0, width: 16, height: 16 }, script: 's-enter-corner' },
      ],
    },
  };
  const hGeo = createQuestE2EHarness(geoContent);
  try {
    hGeo.session.applyStoryCommands([
      { type: 'world', command: { kind: 'place', entity: { id: 'seal-w1', map: 'camp', actor: 'sealstone', x: 8, y: 8, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'seal-w2', map: 'camp', actor: 'sealstone', x: 24, y: 8, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'seal-w3', map: 'camp', actor: 'sealstone', x: 8, y: 24, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'seal-w4', map: 'camp', actor: 'sealstone', x: 24, y: 24, visible: true } } },
    ]);
    await hGeo.fireStoryEvent(geoContent.campaign.events.find(e => e.id === 'ev-enter-corner')!);
    assert.equal(hGeo.session.storyWorld.hasFlag('corner-reached'), true, '纯几何判定应自动识别并触发非关键字清障事件');
    assert.equal(
      hGeo.visibleEntities('camp').some(e => e.characterId === 'npc-captain'),
      true,
      '纯几何判定绝不误触发隐藏旁观村民的无关事件',
    );
  } finally {
    hGeo.dispose();
  }
});

test('正式地图触发竞争与进图事件：同点区域事件压制近身事件、跨图共用机关不串触发、进图事件自动派发', async () => {
  const triggerContent = {
    ...miniContent,
    campaign: {
      ...miniContent.campaign,
      scripts: {
        ...miniContent.campaign.scripts,
        's-region-first': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'flag' as const, flag: 'region-fired', value: true }],
              exit: { type: 'end' as const },
            },
          ],
        },
        's-near-second': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'flag' as const, flag: 'near-fired', value: true }],
              exit: { type: 'end' as const },
            },
          ],
        },
        's-wilds-horn-near': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'flag' as const, flag: 'wilds-horn-fired', value: true }],
              exit: { type: 'end' as const },
            },
          ],
        },
        's-wilds-entry': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'flag' as const, flag: 'wilds-entry-fired', value: true }],
              exit: { type: 'end' as const },
            },
          ],
        },
      },
      events: [
        ...miniContent.campaign.events,
        {
          id: 'ev-camp-overlap-region',
          source: 'region' as const,
          map: 'camp',
          region: { x: 104, y: 72, width: 16, height: 16 },
          script: 's-region-first',
        },
        {
          id: 'ev-camp-overlap-near',
          source: 'near' as const,
          map: 'camp',
          near: 'forger',
          nearCharacterId: 'npc-forger',
          script: 's-near-second',
        },
        {
          id: 'ev-wilds-horn-near',
          source: 'near' as const,
          map: 'wilds',
          near: 'horn',
          nearCharacterId: 'npc-horn',
          script: 's-wilds-horn-near',
        },
        {
          id: 'ev-wilds-entry',
          source: 'map-entry' as const,
          key: 'wilds',
          map: 'wilds',
          script: 's-wilds-entry',
        },
      ],
    },
  };

  const h = createQuestE2EHarness(triggerContent);
  try {
    const step1 = await h.stepWorldTriggersAt('camp', { x: 112, y: 80 });
    assert.deepEqual(step1, { kind: 'region', eventId: 'ev-camp-overlap-region', played: true });
    assert.equal(h.session.storyWorld.hasFlag('region-fired'), true);
    assert.equal(h.session.storyWorld.hasFlag('near-fired'), false, '移动触发区域事件时不会自动触发近身事件');

    const step2 = await h.stepWorldTriggersAt('camp', { x: 112, y: 80 });
    assert.equal(step2, null, '近身事件不靠走路隐式触发');
    const forgerEntity = h.visibleEntities('camp').find(entity => entity.characterId === 'npc-forger')!;
    assert.equal(await h.director.interact(forgerEntity, triggerContent.world.actors[forgerEntity.actor]!), true);
    await h.settle();
    assert.equal(h.session.storyWorld.hasFlag('near-fired'), true, '主动按键交互触发近身事件');

    const campHorn = { id: 'camp-horn', map: 'camp', actor: 'horn', characterId: 'npc-horn', x: 24, y: 120, visible: true };
    h.session.applyStoryCommands([
      {
        type: 'world',
        command: {
          kind: 'place',
          entity: campHorn,
        },
      },
    ]);
    assert.equal(h.session.hasNearEvent(campHorn, 'camp'), false, '限定了 wilds 地图的近身事件严禁在 camp 同编号机关上就绪');
    await h.director.interact(campHorn, triggerContent.world.actors.horn!);
    await h.settle();
    assert.equal(h.session.storyWorld.hasFlag('wilds-horn-fired'), false);

    h.travelToMapEntrance('wilds');
    await h.settle();
    assert.equal(h.session.storyWorld.hasFlag('wilds-entry-fired'), true, '进入新地图时应自动派发 map-entry 进图事件');
  } finally {
    h.dispose();
  }
});

test('正式世界交互选目标竞争与柜台距离：同坐标目标未满先选目标、记满自动切交付人，无资格摆设与超柜台距离严禁交互', async () => {
  const propActor = {
    ...miniContent.world.actors.sealstone!,
    id: 'silent_prop',
    name: '石柱',
    description: '',
  };
  const campBase = miniContent.maps.get('camp')!;
  const stackedContent = {
    ...miniContent,
    world: {
      ...miniContent.world,
      actors: {
        ...miniContent.world.actors,
        silent_prop: propActor,
      },
    },
    maps: new Map([
      ...miniContent.maps,
      [
        'camp',
        {
          ...campBase,
          entities: [
            ...campBase.entities,
            { id: 'stacked-horn', actor: 'horn', characterId: 'npc-horn', objective: 'horn', x: 64, y: 64, flip: false },
            { id: 'silent-pillar', actor: 'silent_prop', x: 24, y: 120, flip: false },
          ],
        },
      ],
    ]),
  };
  const h = createQuestE2EHarness(stackedContent);
  try {
    h.session.applyStoryCommands([{ type: 'flag', flag: 'unlock-optional', value: true }]);
    await h.settle();

    assert.equal(h.selectInteractionTargetAt('camp', { x: 24, y: 136 }), null);
    const pillar = h.visibleEntities('camp').find(e => e.id === 'silent-pillar')!;
    await assert.rejects(() => h.interactWithEntity(pillar, 'camp'), /无任何正式交互资格/);

    h.queueChoices('yes');
    await h.interactByIdentity('captain', 'npc-captain');
    assert.equal(h.session.status('q-optional-offer'), 'active');

    assert.equal(h.selectInteractionTargetAt('camp', { x: 64, y: 80 })?.entity.id, 'stacked-horn');
    const captainEnt = h.visibleEntities('camp').find(e => e.characterId === 'npc-captain')!;
    await assert.rejects(() => h.interactWithEntity(captainEnt, 'camp'), /被其他高优先级对象抢占/);

    const stackedHornEnt = h.visibleEntities('camp').find(e => e.id === 'stacked-horn')!;
    await h.interactWithEntity(stackedHornEnt, 'camp');
    assert.equal(h.session.quests.get('q-optional-offer')?.goals.horn, 1);

    const wildsHorn = stackedContent.maps.get('wilds')!.entities.find(e => e.actor === 'horn')!;
    await h.interactWithEntity(wildsHorn, 'wilds');
    assert.equal(h.session.status('q-optional-offer'), 'ready');

    assert.equal(h.selectInteractionTargetAt('camp', { x: 64, y: 80 })?.entity.id, 'ent-captain', '目标记满后同点自动切换选中交付人');
    await h.interactWithEntity(captainEnt, 'camp');
    assert.equal(h.session.status('q-optional-offer'), 'completed');
  } finally {
    h.dispose();
  }
});

test('跨图出口物理路障与同图传送阵先后顺序：出口未上锁但被在场守卫物理封死严禁换图，同图传送阵入口被堵严禁借传送终点绕后', async () => {
  const exitGuardContent = {
    ...miniContent,
    campaign: {
      ...miniContent.campaign,
      scripts: {
        ...miniContent.campaign.scripts,
        's-open-exit-wall': {
          entry: 'n',
          nodes: [
            {
              id: 'n',
              presentation: [],
              commands: [{ type: 'world' as const, command: { kind: 'actor-visibility' as const, map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', visible: false } }],
              exit: { type: 'end' as const },
            },
          ],
        },
      },
      events: [
        ...miniContent.campaign.events,
        {
          id: 'ev-open-exit-wall',
          source: 'event' as const,
          key: 'open-exit-wall',
          map: 'camp',
          condition: { type: 'flag' as const, flag: 'exit-pass-granted', value: true },
          script: 's-open-exit-wall',
        },
      ],
    },
  };
  const hExit = createQuestE2EHarness(exitGuardContent);
  try {
    hExit.session.applyStoryCommands([
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-1', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 136, y: 56, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-2', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 136, y: 72, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-3', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 136, y: 88, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-4', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 136, y: 104, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-5', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 152, y: 56, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'ew-6', map: 'camp', actor: 'barricade', characterId: 'npc-exit-wall', x: 152, y: 104, visible: true } } },
    ]);
    assert.equal(hExit.reachableMapsFrom('camp').has('wilds'), false, '出口被动态碰撞体物理封死时 wilds 必须不可达');
    assert.throws(() => hExit.travelToMapEntrance('wilds'), /禁止穿墙换图/);
    assert.throws(() => hExit.locateSpawnedEnemy('enemy-reagents-1', ['wilds']), /找不到已启用的敌人/);

    hExit.session.applyStoryCommands([{ type: 'flag', flag: 'exit-pass-granted', value: true }]);
    const wildsHorn = exitGuardContent.maps.get('wilds')!.entities[0]!;
    await hExit.interactByIdentity('horn', 'npc-horn', ['wilds']);
    assert.equal(hExit.reachableMapsFrom('camp').has('wilds'), true);
    assert.ok(wildsHorn);
  } finally {
    hExit.dispose();
  }

  const campOrig = miniContent.maps.get('camp')!;
  const blockedVault = [...campOrig.blocked];
  for (let cx = 0; cx <= 3; cx++) blockedVault[3 * 10 + cx] = true;
  for (let cy = 0; cy <= 3; cy++) blockedVault[cy * 10 + 3] = true;
  const teleporterCamp = {
    ...campOrig,
    blocked: blockedVault,
    entities: [
      ...campOrig.entities,
      { id: 'vault-horn', actor: 'horn', characterId: 'npc-vault-horn', objective: 'horn', x: 24, y: 24, flip: false },
    ],
    exits: [
      ...campOrig.exits,
      {
        id: 'camp-self-warp',
        x: 16,
        y: 128,
        width: 16,
        height: 16,
        destination: 'camp',
        spawn: { x: 40, y: 24 },
        facing: 'south' as const,
        exitFacing: 'south' as const,
      },
    ],
  };
  const warpContent = {
    ...miniContent,
    maps: new Map([...miniContent.maps, ['camp', teleporterCamp]]),
  };
  const hWarp = createQuestE2EHarness(warpContent);
  try {
    const vaultHorn = teleporterCamp.entities.find(e => e.id === 'vault-horn')!;
    assert.doesNotThrow(() => hWarp.assertEntityApproachable('camp', vaultHorn, 'warp-open'));

    hWarp.session.applyStoryCommands([
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-1', map: 'camp', actor: 'sealstone', x: 8, y: 120, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-2', map: 'camp', actor: 'sealstone', x: 24, y: 120, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-3', map: 'camp', actor: 'sealstone', x: 40, y: 120, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-4', map: 'camp', actor: 'sealstone', x: 8, y: 136, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-5', map: 'camp', actor: 'sealstone', x: 24, y: 136, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-6', map: 'camp', actor: 'sealstone', x: 40, y: 136, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-7', map: 'camp', actor: 'sealstone', x: 8, y: 152, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-8', map: 'camp', actor: 'sealstone', x: 24, y: 152, visible: true } } },
      { type: 'world', command: { kind: 'place', entity: { id: 'wp-9', map: 'camp', actor: 'sealstone', x: 40, y: 152, visible: true } } },
    ]);
    assert.throws(() => hWarp.assertEntityApproachable('camp', vaultHorn, 'warp-blocked'), /不可接近或被路障隔绝/);
  } finally {
    hWarp.dispose();
  }
});
