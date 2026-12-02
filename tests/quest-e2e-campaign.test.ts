import assert from 'node:assert/strict';
import test from 'node:test';
import { moneyGain } from '../src/domain/economy.ts';
import { storyConditionReferences } from '../src/domain/story-condition.ts';
import {
  buildCampaignIndexes,
  createQuestE2EHarness,
  loadOfficialQuestContent,
  runContinuousCampaignPlaythrough,
} from './support/quest-e2e-harness.ts';

const official = loadOfficialQuestContent();
const { campaign } = official;
const indexes = buildCampaignIndexes(campaign);

/**
 * 第二部分：遍历全部 487 个正式任务，逐一在独立干净会话中驱动
 * 「前置推导 → 真实接取 → 真实目标达成 → 真实交付结算/弹窗阻塞校验 → 存读档防重与可重复任务二轮闭环」。
 * 任何一个任务配置或逻辑损坏，只精准红掉该任务所属的测试项。
 */
test('全部 487 个正式任务逐一独立跑通「接取 → 目标达成 → 交付结算」状态闭环', async t => {
  const verifiedQuestIds = new Set<string>();
  let repeatQuestsVerified = 0;
  let landmarkQuestsVerified = 0;
  let saveRoundtripsVerified = 0;
  const crossIslandQuestIds = new Set<string>();

  for (const group of campaign.questGroups) {
    await t.test(`[${group.kind === 'main' ? '主线组' : '支线组'}] ${group.title} (${group.id})`, async () => {
      // 每组重建独立干净会话（复用已解析的只读 official 内容与索引），开启完整舞台核验并杜绝跨组状态污染
      const h = createQuestE2EHarness(official, { validateStages: true });
      try {
        for (const questId of group.questIds) {
        const quest = indexes.questById.get(questId);
        assert.ok(quest, `任务组 ${group.id} 引用了不存在的任务 ${questId}`);
        verifiedQuestIds.add(questId);

        try {
          await h.prepareAndAdmitQuest(questId);
          for (const gift of quest.onAcceptItems ?? []) {
            assert.ok(
              h.session.itemCount(gift.item) >= gift.quantity || h.session.status(questId) === 'completed',
              `任务 ${questId}（${quest.title}）接取赠送物品 ${gift.item} 未入包`,
            );
          }

          const outcome = await h.completeQuest(quest);
          for (const transfer of h.log.crossIslandTransfers) {
            crossIslandQuestIds.add(transfer.questId ?? questId);
          }
          if (quest.journal === false) {
            assert.equal(
              h.log.popups.some(p => p.questId === questId),
              false,
              `日志外任务 ${questId}（${quest.title}）不应弹出任何任务面板`,
            );
          }

          if (outcome === 'terminal-landmark') {
            landmarkQuestsVerified++;
            // 验证终态日志外任务要么被下游事件/任务条件消费，要么自身携带真实战斗目标已完成就绪，要么战斗目标已被原版残血剧情事件接管收尾
            const referencedDownstream =
              campaign.events.some(ev => storyConditionReferences(ev.condition).quests.has(questId)) ||
              campaign.quests.some(other => storyConditionReferences(other.availableWhen).quests.has(questId));
            const supersededByLowHealthBattle =
              quest.goals.length > 0 &&
              quest.goals.every(
                g =>
                  g.kind === 'defeat' &&
                  campaign.events.some(
                    ev =>
                      ev.source === 'battle' &&
                      ev.key === `health-below-30:${g.target}` &&
                      h.director.runtime.eventStatus(ev.id) === 'completed',
                  ),
              );
            assert.ok(
              referencedDownstream || (quest.goals.length > 0 && h.session.status(questId) === 'ready') || supersededByLowHealthBattle,
              `终态日志外任务 ${questId} 既无下游引用也未达成目标或触发残血剧情接管`,
            );
            continue;
          }

          // 校验奖励收据与可重复周期
          if (quest.repeat) {
            repeatQuestsVerified++;
            assert.ok(h.session.questBook.completedCycles(questId) >= 1);
            // 可重复任务紧接着跑通第 2 轮完整闭环
            assert.equal(h.session.status(questId), 'available', `可重复任务 ${questId} 首轮完成后应回到 available`);
            await h.admitViaGiver(quest);
            assert.ok(['active', 'ready'].includes(h.session.status(questId)), `可重复任务 ${questId} 第二轮未激活`);
            await h.completeQuest(quest);
            assert.ok(h.session.questBook.completedCycles(questId) >= 2, `可重复任务 ${questId} 第二轮未完成`);
          } else {
            const scriptResetAfterComplete =
              h.session.status(questId) === 'available' && h.session.questBook.completedCycles(questId) >= 1;
            if (!scriptResetAfterComplete) {
              assert.equal(h.session.status(questId), 'completed');
              assert.equal(h.session.complete(questId), false, `一次性任务 ${questId} 不允许二次直接完成`);
            } else {
              assert.ok(h.session.questBook.completedCycles(questId) >= 1);
            }

            const receipt = h.session.rewardReceiptFor(questId);
            if (receipt) {
              assert.equal(receipt.money, moneyGain(quest.rewards?.money ?? 0), `任务 ${questId} 金币收据不一致`);
              assert.equal(receipt.experience, quest.rewards?.experience ?? 0, `任务 ${questId} 经验收据不一致`);
            }

            // 对抽样章节代表任务执行正式格式 1 存读档往返校验
            if (group.questIds[0] === questId && saveRoundtripsVerified < 24 && !scriptResetAfterComplete) {
              saveRoundtripsVerified++;
              const { restored } = h.roundtripSaveLoad({ validateStages: true });
              try {
                assert.equal(restored.session.status(questId), 'completed', `任务 ${questId} 读档后完成态丢失`);
                assert.equal(restored.session.complete(questId), false);
              } finally {
                restored.dispose();
              }
            }
          }
        } catch (error) {
          const detail = `[${group.id} ${group.title}] 任务 ${quest.id}「${quest.title}」(status=${h.session.status(quest.id)})`;
          if (error instanceof Error) {
            error.message = `${detail} -> ${error.message}`;
          }
          throw error;
        }
      }
      } finally {
        h.dispose();
      }
    });
  }

  // 兜底检查：确保 campaign.quests 里没有任何游离在 questGroups 之外的漏网任务
  const ungrouped = campaign.quests.filter(q => !verifiedQuestIds.has(q.id));
  assert.deepEqual(ungrouped.map(q => q.id), [], '存在未编入 questGroups 的漏测任务');
  assert.equal(verifiedQuestIds.size, campaign.quests.length, '必须 100% 覆盖 campaign.quests 全部任务');
  assert.ok(repeatQuestsVerified >= 11, `可重复任务双轮验证数量不足：${repeatQuestsVerified}`);
  assert.equal(landmarkQuestsVerified, 5, `终态日志外路标任务数量变化：${landmarkQuestsVerified}`);
  assert.equal(saveRoundtripsVerified, 24, `跨章节正式存读档往返覆盖数量不足：${saveRoundtripsVerified}`);
  // 跨岛专用通道仅允许命中真正横跨物理孤岛的任务（第1章跨岛路标「第1章路障」与战前战后分岛的「艾丽恩之家」），任何同岛锁门严禁走跨岛通道
  assert.deepEqual(
    [...crossIslandQuestIds].sort(),
    ['quest-180', 'quest-298'],
    `跨岛专用通道命中清单超出预期：[${[...crossIslandQuestIds].sort().join(', ')}]`,
  );
});

/**
 * 第三部分：新开局一镜到底全战役连贯通关验证（零调试跳转、零清包、零反推补条件、开启完整舞台核验）。
 * 从 campaign.start 单一会话出发，真实验证跨地图多任务并发持单、同一人物连续交接、
 * 必经区域触发门与退回路障通行、跨章清支线边界及正式格式 1 存读档实例接力通关全部 487 个正式任务。
 */
test('新开局一镜到底跨地图并发持单、同人连续交接与跨章存读档接力通关全部 487 个正式任务', async () => {
  const report = await runContinuousCampaignPlaythrough(official, { validateStages: true });

  assert.equal(report.acceptedCount, campaign.quests.length, '一镜到底连贯通关必须 100% 自然接取全部 487 个正式任务');
  assert.equal(
    report.completedCount + report.terminalLandmarkIds.length,
    campaign.quests.length,
    '一镜到底连贯通关必须结清全部非路标任务并保留全部终态日志外任务',
  );
  assert.deepEqual(
    [...report.terminalLandmarkIds].sort(),
    ['quest-178', 'quest-296', 'quest-297', 'quest-459', 'quest-472'],
    `一镜到底连贯通关终态日志外任务集合不一致：[${report.terminalLandmarkIds.join(', ')}]`,
  );
  assert.ok(
    report.peakConcurrentRunningQuests >= 10,
    `跨地图多任务并发持单峰值不足：${report.peakConcurrentRunningQuests}`,
  );
  assert.ok(
    report.peakConcurrentJournalQuests >= 5,
    `任务日志可见并发持单峰值不足：${report.peakConcurrentJournalQuests}`,
  );
  assert.ok(
    report.sameNpcSequentialHandoffs >= 5,
    `同一人物头顶槽位连续交接次数不足：${report.sameNpcSequentialHandoffs}`,
  );
  assert.ok(
    report.crossMapDeliveries >= 150,
    `跨地图异地接取与交付数量不足：${report.crossMapDeliveries}`,
  );
  assert.ok(
    report.saveLoadRelays >= 10,
    `跨章节正式格式 1 存读档实例接力次数不足：${report.saveLoadRelays}`,
  );
});
