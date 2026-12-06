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

test('GM complete current quest resolves a world-relative stage to its declared map', async () => {
  const h = playthrough();
  try {
    assert.equal(h.session.accept('quest-52'), true, '净化石的守护灵可接取');
    assert.notEqual(h.session.storyWorld.currentLocation?.map, 'mines-lowest-floor-22a46945',
      '玩家不在矿井，演出不能沿用当前地图');
    const result = gmFor(h).completeCurrentQuest('quest-52');
    assert.equal(result.ok, true, result.reason);
    await h.idle();
    assert.ok(h.stageMaps.includes('mines-lowest-floor-22a46945'),
      `舞台应落在事件声明的矿井，实际：${h.stageMaps.join(', ')}`);
  } finally {
    h.director.dispose();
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
