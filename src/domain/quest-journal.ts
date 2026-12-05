import type { QuestGroupDefinition } from './content.ts';
import type { Campaign, CampaignQuest } from './campaign.ts';
import { ACCEPTED_QUEST_STATUSES, questInJournal, type QuestProgress } from './quest-book.ts';
import { orderQuestGroups } from './quest-groups.ts';

interface QuestJournalEntry {
  quest: CampaignQuest;
  state: Readonly<QuestProgress>;
}

interface QuestJournalGroup {
  definition: QuestGroupDefinition;
  ready: boolean;
  entries: QuestJournalEntry[];
}

/**
 * 运行中的任务组保留同组已交付的步骤，整组离开运行池后不再显示。
 */
export function questJournal(campaign: Campaign, states: ReadonlyMap<string, Readonly<QuestProgress>>): QuestJournalGroup[] {
  const definitions = new Map(campaign.quests.map(quest => [quest.id, quest]));
  return orderQuestGroups(campaign).flatMap(({ definition }) => {
    const entries = definition.questIds.flatMap(id => {
      const state = states.get(id), quest = definitions.get(id);
      if (!quest || !state) return [];
      return questInJournal(quest) && ACCEPTED_QUEST_STATUSES.includes(state.status) ? [{ quest, state }] : [];
    }).reverse();
    if (!entries.length) return [];
    if (!entries.some(entry => entry.state.status === 'active' || entry.state.status === 'ready')) return [];
    return [{ definition, entries, ready: entries.some(entry => entry.state.status === 'ready') }];
  });
}

/** 完成段锁定为灰色；进行中的目标使用当前玩法状态，不改任务结算。 */
export function questJournalText(group: QuestJournalGroup, actorName: (id: string) => string): string {
  return group.entries.map(({ quest, state }) => {
    if (state.status === 'completed') return `&C$G[完成]&N${quest.description}&C`;
    if (quest.completion === 'talk') {
      const targets = quest.descriptionTargets?.map(target => target.label ?? actorName(target.target));
      const delivery = quest.delivery ?? quest.giver;
      const description = targets?.length ? targets.join('、') : delivery ? actorName(delivery) : undefined;
      return `${quest.description}${state.status === 'ready' ? '$S' : '$R'}&N${description ? `与${description}进行对话` : quest.guidance.active}$B`;
    }
    if (!quest.goals.length) return `${quest.description}${state.status === 'ready' ? '$S' : '$R'}&N${quest.guidance.active}$B`;
    const progress = quest.goals.map(goal => {
      const count = Math.min(state.goals[goal.id] ?? 0, goal.quantity), complete = count >= goal.quantity;
      const label = goal.label ?? quest.guidance.counterLabel ?? (goal.kind === 'talk' ? actorName(goal.target) : goal.target);
      return `${complete ? '$S' : '$R'}&N${label}: ${count}/${goal.quantity}$B`;
    }).join('');
    return quest.description + progress;
  }).join('&N$G-----------------------------------------$B&N');
}
