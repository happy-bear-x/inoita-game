import type { Campaign, CampaignQuest } from '../domain/campaign.ts';
import type { QuestGroupDefinition, QuestStatus } from '../domain/content.ts';
import type { QuestProgress } from '../domain/quest-book.ts';
import { orderQuestGroups } from '../domain/quest-groups.ts';

/** 任务目录里的静态任务：内容定义加上 GM 面板要显示的日志外/内部标记。 */
export interface QuestCatalogQuest {
  quest: CampaignQuest;
  /** `journal: false`：不显示在玩家的任务日志里。 */
  hidden: boolean;
  /** `completion: 'internal'`：只由剧情脚本推进。 */
  internal: boolean;
}

/** 一组任务的静态顺序和支线解锁锚点，按 `campaign` 对象构建一次后复用。 */
export interface QuestCatalogIndexGroup {
  definition: QuestGroupDefinition;
  kind: QuestGroupDefinition['kind'];
  quests: readonly QuestCatalogQuest[];
  /** 支线组显示用的解锁锚点：真实主线依赖，或排序中最近的前一个主线组。 */
  anchorMainGroupTitle?: string;
}

/** 内容派生的任务目录索引：组顺序、组内顺序和支线锚点都已完成。 */
export interface QuestCatalogIndex {
  groups: readonly QuestCatalogIndexGroup[];
}

/** 当前状态投影后的一行任务。 */
export interface QuestCatalogEntry {
  quest: CampaignQuest;
  progress: Readonly<QuestProgress>;
  status: QuestStatus;
  hidden: boolean;
  internal: boolean;
}

/** 一组任务的状态计数，供 GM 面板显示「已完成数/总数」和标签。 */
export interface QuestCatalogSummary {
  total: number;
  journalVisible: number;
  hidden: number;
  available: number;
  active: number;
  ready: number;
  completed: number;
}

/** 当前状态投影后的任务组。 */
export interface QuestCatalogGroup {
  definition: QuestGroupDefinition;
  kind: QuestGroupDefinition['kind'];
  entries: QuestCatalogEntry[];
  summary: QuestCatalogSummary;
  /** 组内任意任务待交付。 */
  ready: boolean;
  /** 组内任意任务进行中或待交付。 */
  current: boolean;
  /** 支线组解锁时参考的主线组标题；没有主线引用时为空。 */
  anchorMainGroupTitle?: string;
}

/**
 * 构建全量任务目录：包含所有任务组和任务，不按主线/支线分栏，也不隐藏日志外任务。
 * 组顺序和支线锚点统一来自 `orderQuestGroups`；玩家任务日志按 `campaign.quests` 位置单独排序。
 */
export function buildQuestCatalog(campaign: Campaign): QuestCatalogIndex {
  const quests = new Map(campaign.quests.map(quest => [quest.id, quest]));
  return {
    groups: orderQuestGroups(campaign).map(({ definition, kind, anchorMainGroupTitle }) => ({
      definition,
      kind,
      quests: definition.questIds.flatMap(questId => {
        const quest = quests.get(questId);
        return quest
          ? [{ quest, hidden: quest.journal === false, internal: quest.completion === 'internal' }]
          : [];
      }),
      ...(anchorMainGroupTitle ? { anchorMainGroupTitle } : {}),
    })),
  };
}

/**
 * 把当前任务状态套到静态目录上。组顺序、组内顺序和支线锚点都直接复用索引，不重新计算内容顺序。
 */
export function projectQuestCatalog(
  index: QuestCatalogIndex,
  quests: ReadonlyMap<string, QuestProgress>,
): QuestCatalogGroup[] {
  return index.groups.map(group => {
    const entries = group.quests.map((staticQuest): QuestCatalogEntry => {
      const progress = quests.get(staticQuest.quest.id) ?? lockedProgress(staticQuest.quest);
      return {
        quest: staticQuest.quest,
        progress,
        status: progress.status,
        hidden: staticQuest.hidden,
        internal: staticQuest.internal,
      };
    });
    const summary = summarize(entries);
    return {
      definition: group.definition,
      kind: group.kind,
      entries,
      summary,
      ready: summary.ready > 0,
      current: summary.active > 0 || summary.ready > 0,
      anchorMainGroupTitle: group.anchorMainGroupTitle,
    };
  });
}

function lockedProgress(quest: CampaignQuest): QuestProgress {
  return {
    status: 'locked',
    cycle: 0,
    completedCycles: 0,
    goals: Object.fromEntries(quest.goals.map(goal => [goal.id, 0])),
  };
}

function summarize(entries: readonly QuestCatalogEntry[]): QuestCatalogSummary {
  const summary: QuestCatalogSummary = {
    total: entries.length,
    journalVisible: 0,
    hidden: 0,
    available: 0,
    active: 0,
    ready: 0,
    completed: 0,
  };
  for (const entry of entries) {
    if (!entry.hidden && !entry.internal) summary.journalVisible++;
    if (entry.hidden) summary.hidden++;
    switch (entry.status) {
      case 'locked': break;
      case 'available': summary.available++; break;
      case 'active': summary.active++; break;
      case 'ready': summary.ready++; break;
      case 'completed': summary.completed++; break;
    }
  }
  return summary;
}
