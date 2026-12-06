import assert from 'node:assert/strict';
import test from 'node:test';
import { createGmActions } from '../src/debug/gm-actions.ts';
import { playthrough } from './helpers/story-playthrough.ts';

function gmFor(h: ReturnType<typeof playthrough>) {
  return createGmActions({
    session: h.session,
    campaign: h.session.campaign,
    director: h.director,
    status: () => ({ mode: 'game', ready: true }),
    report: async () => true,
  });
}

test('GM complete current quest plays the event on its declared map', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-52'), true, '净化石的守护灵可接取');
    assert.notEqual(h.session.storyWorld.currentLocation?.map, 'mines-lowest-floor-22a46945',
      '玩家不在矿井，演出要落在事件写明的舞台');
    const result = gmFor(h).completeCurrentQuest('quest-52');
    assert.equal(result.ok, true, result.reason);
    await h.idle();
    assert.ok(h.stageMaps.includes('mines-lowest-floor-22a46945'),
      `舞台应落在事件声明的矿井，实际：${h.stageMaps.join(', ')}`);
    assert.equal(h.session.storyWorld.currentLocation?.map, 'mines-lowest-floor-22a46945',
      '演出结束后正式世界应停在事件声明的矿井地图');
  } finally {
    h.director.dispose();
  }
});

test('GM complete current quest lands the formal world on a retainPlayerPosition completion stage map', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-30'), true, '可接取 quest-30');
    assert.equal(h.session.accept('quest-31'), true, '可接取 quest-31');
    assert.notEqual(h.session.storyWorld.currentLocation?.map, 'spider-s-lair-2-ba4a24b9',
      '玩家当前不在蜘蛛洞穴');
    const result = gmFor(h).completeCurrentQuest('quest-31');
    assert.equal(result.ok, true, result.reason);
    await h.idle();
    assert.ok(h.stageMaps.includes('spider-s-lair-2-ba4a24b9'),
      `舞台应落在蜘蛛洞穴，实际：${h.stageMaps.join(', ')}`);
    assert.equal(h.session.storyWorld.currentLocation?.map, 'spider-s-lair-2-ba4a24b9',
      'retainPlayerPosition 结算演出结束后，正式世界也要落到演出地图而非退回旧图');
  } finally {
    h.director.dispose();
  }
});

test('event-400 plays on the concrete stage of whichever sealed room finishes last without warping', async () => {
  const rooms = [
    ['sealed-room-north-83f01435', 'quest-344', 200, 232],
    ['sealed-room-south-52aee6b4', 'quest-342', 200, 168],
    ['sealed-room-west-a0be4dae', 'quest-343', 200, 200],
    ['sealed-room-east-eeb848fc', 'quest-341', 24, 152],
  ] as const;
  for (const [lastMap, lastQuest, x, y] of rooms) {
    const h = playthrough();
    try {
      h.director.holdTriggers();
      for (const [, questId] of rooms) {
        h.session.applyStoryCommands([{ type: 'quest', command: { type: 'accept', quest: questId } }]);
        if (questId !== lastQuest) {
          h.session.applyStoryCommands([{ type: 'quest', command: { type: 'script-complete', quest: questId } }]);
        }
      }
      h.session.applyStoryCommands([{ type: 'travel', destination: { map: lastMap, x, y, facing: 'south' } }]);
      h.landPlayer();
      h.director.releaseTriggers();
      h.session.applyStoryCommands([{ type: 'quest', command: { type: 'script-complete', quest: lastQuest } }]);
      await h.idle();
      assert.equal(h.director.runtime.eventStatus('event-400'), 'completed', `${lastMap} 应触发并完成 event-400`);
      assert.equal(h.stageMaps.at(-1), lastMap, `event-400 舞台应落在最后完成的封印室 ${lastMap}`);
      assert.equal(h.session.storyWorld.currentLocation?.map, lastMap, `event-400 结束后不应把玩家传离 ${lastMap}`);
    } finally {
      h.director.dispose();
    }
  }
});

test('cross-map GM completion still dispatches global quest follow-up events after final-node travel', async () => {
  const sealed = playthrough();
  try {
    const gm = gmFor(sealed);
    for (const questId of ['quest-341', 'quest-342', 'quest-343', 'quest-344'] as const) {
      assert.equal(sealed.session.accept(questId), true, `可接取 ${questId}`);
    }
    for (const questId of ['quest-341', 'quest-342', 'quest-343', 'quest-344'] as const) {
      const result = gm.completeCurrentQuest(questId);
      assert.equal(result.ok, true, result.reason);
      await sealed.idle();
    }
    assert.equal(sealed.director.runtime.eventStatus('event-400'), 'completed',
      '跨图依次完成四间封印室后，event-399 尾节点 travel 不应冲掉排队的 event-400');
    assert.equal(sealed.session.storyWorld.currentLocation?.map, 'sealed-room-north-83f01435');
  } finally {
    sealed.director.dispose();
  }

  const snow = playthrough();
  try {
    const gm = gmFor(snow);
    for (const questId of ['quest-269', 'quest-270', 'quest-271', 'quest-272'] as const) {
      assert.equal(snow.session.accept(questId), true, `可接取 ${questId}`);
    }
    snow.session.applyStoryCommands([
      { type: 'quest', command: { type: 'script-complete', quest: 'quest-270' } },
      { type: 'quest', command: { type: 'script-complete', quest: 'quest-271' } },
    ]);
    await snow.idle();
    const result = gm.completeCurrentQuest('quest-272');
    assert.equal(result.ok, true, result.reason);
    await snow.idle();
    assert.equal(snow.director.runtime.eventStatus('event-299'), 'completed',
      '跨图完成 quest-272 后，event-298 尾节点 travel 不应冲掉后续总控事件 event-299');
    assert.equal(snow.session.status('quest-269'), 'completed');
    assert.ok(['active', 'ready'].includes(snow.session.status('quest-273')));
  } finally {
    snow.director.dispose();
  }
});

test('GM complete current quest triggers a completion event sourced from a region', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-339'), true, '消失的艾尔凡可接取');
    const result = gmFor(h).completeCurrentQuest('quest-339');
    assert.equal(result.ok, true, result.reason);
    await h.idle();

    assert.equal(h.director.runtime.eventStatus('event-388'), 'completed', '区域结算事件完整播放');
    assert.equal(h.session.status('quest-339'), 'completed');
    assert.ok(['active', 'ready'].includes(h.session.status('quest-415')), '事件脚本接取下一任务');
    assert.ok(h.session.storyWorld.entity('story-character-npc-58'), '事件把新人物放进地图');
  } finally {
    h.director.dispose();
  }
});

test('GM complete current quest keeps an unaccepted ready quest in the running pool', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.status('quest-302'), 'locked');
    const result = gmFor(h).completeCurrentQuest('quest-302');
    assert.equal(result.ok, true, result.reason);
    assert.equal(h.session.status('quest-302'), 'ready');
    assert.ok(h.session.questBook.runningQuestIds.includes('quest-302'), '待交付任务必须进入运行池');
    const state = h.session.captureState();
    assert.doesNotThrow(() => h.session.restoreState(state), '完成后的状态必须能正常读回');
  } finally {
    h.director.dispose();
  }
});

test('GM complete current quest reports a blocked trigger and refreshes the ready state', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-52'), true, '净化石的守护灵可接取');
    h.director.holdTriggers();
    let notifications = 0;
    const unsubscribe = h.session.subscribe(() => { notifications += 1; });
    const result = gmFor(h).completeCurrentQuest('quest-52');
    unsubscribe();

    assert.equal(result.ok, false, '剧情起不来时不能报告成功');
    assert.match(result.reason ?? '', /暂不可触发/);
    assert.equal(h.session.status('quest-52'), 'ready', '任务照常推进到待交付，便于稍后重试');
    assert.equal(notifications, 1, '就绪状态变化要通知会话刷新待交付人');
    assert.equal(h.director.runtime.eventStatus('event-66'), 'idle', '挂起期间不播放事件');

    h.director.releaseTriggers();
    const retry = gmFor(h).completeCurrentQuest('quest-52');
    assert.equal(retry.ok, true, retry.reason);
    await h.idle();
    assert.equal(h.director.runtime.eventStatus('event-66'), 'completed', '解除挂起后再次点击即可播放');
    assert.equal(h.session.status('quest-52'), 'completed');
  } finally {
    h.director.dispose();
  }
});

test('GM complete current quest plays the ready event and applies its world and next-quest changes', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-52'), true, '净化石的守护灵可接取');
    const result = gmFor(h).completeCurrentQuest('quest-52');
    assert.equal(result.ok, true, result.reason);
    await h.idle();

    assert.equal(h.director.runtime.eventStatus('event-66'), 'completed', '任务就绪事件完整播放');
    assert.equal(h.session.status('quest-52'), 'completed');
    assert.ok(['active', 'ready'].includes(h.session.status('quest-53')), '事件脚本接取下一任务');
    assert.ok(h.session.storyWorld.entity('story-character-npc-58'), '事件把新人物放进地图');
  } finally {
    h.director.dispose();
  }
});
