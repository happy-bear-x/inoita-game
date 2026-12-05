import type { Campaign, CampaignQuest } from './campaign.ts';
import type { QuestGroupDefinition } from './content.ts';
import { storyConditionReferences } from './story-condition.ts';

/** 任务组在故事里的位置。主线取组内最早任务，支线取解锁它的主线任务。 */
export interface OrderedQuestGroup {
  definition: QuestGroupDefinition;
  kind: QuestGroupDefinition['kind'];
  /** 越小越靠前。支线有主线依赖时用被依赖任务的位置，否则用组内最早任务的位置。 */
  storyPosition: number;
  /** 支线解锁时依赖的主线组标题；没有真实依赖时沿用排序中最近的前一个主线组。 */
  anchorMainGroupTitle?: string;
}

interface SortableGroup extends OrderedQuestGroup {
  /** 组内最早任务在 campaign.quests 里的位置，用作同位置时的次序。 */
  ownPosition: number;
  /** 任务组在 campaign.questGroups 里的原始位置，最后兜底。 */
  sourcePosition: number;
}

const LAST_POSITION = Number.MAX_SAFE_INTEGER;

function earliestQuestPosition(definition: QuestGroupDefinition, questPosition: ReadonlyMap<string, number>): number {
  let earliest = LAST_POSITION;
  for (const questId of definition.questIds) {
    const position = questPosition.get(questId);
    if (position !== undefined && position < earliest) earliest = position;
  }
  return earliest;
}

/**
 * 找支线组直接依赖的那条主线任务。只认主线依赖：依赖别的支线时退回组内最早位置，
 * 避免为了排序把支线之间的引用链也展开成第二套剧情图。
 */
function mainAnchor(
  definition: QuestGroupDefinition,
  questById: ReadonlyMap<string, CampaignQuest>,
  groupByQuestId: ReadonlyMap<string, QuestGroupDefinition>,
  questPosition: ReadonlyMap<string, number>,
): { position: number; title: string } | undefined {
  const ownQuestIds = new Set(definition.questIds);
  let anchor: { position: number; title: string } | undefined;
  for (const questId of definition.questIds) {
    const quest = questById.get(questId);
    if (!quest) continue;
    for (const referencedId of storyConditionReferences(quest.availableWhen).quests) {
      if (ownQuestIds.has(referencedId)) continue;
      const group = groupByQuestId.get(referencedId);
      const position = questPosition.get(referencedId);
      if (!group || group.kind !== 'main' || position === undefined) continue;
      if (!anchor || position > anchor.position) anchor = { position, title: group.title };
    }
  }
  return anchor;
}

/**
 * 全战役任务组的统一故事顺序。玩家任务日志和 GM 任务目录都消费这份顺序，
 * 保证“什么时候能接到”只有一个口径。
 */
export function orderQuestGroups(campaign: Campaign): OrderedQuestGroup[] {
  const questPosition = new Map(campaign.quests.map((quest, position) => [quest.id, position]));
  const questById = new Map(campaign.quests.map(quest => [quest.id, quest]));
  const groupByQuestId = new Map<string, QuestGroupDefinition>();
  for (const group of campaign.questGroups) {
    for (const questId of group.questIds) groupByQuestId.set(questId, group);
  }

  const ordered: SortableGroup[] = campaign.questGroups.map((definition, sourcePosition) => {
    const ownPosition = earliestQuestPosition(definition, questPosition);
    const anchor = definition.kind === 'side'
      ? mainAnchor(definition, questById, groupByQuestId, questPosition)
      : undefined;
    return {
      definition,
      kind: definition.kind,
      storyPosition: anchor?.position ?? ownPosition,
      ownPosition,
      sourcePosition,
      ...(anchor ? { anchorMainGroupTitle: anchor.title } : {}),
    };
  });

  ordered.sort((left, right) =>
    left.storyPosition - right.storyPosition
    || Number(right.kind === 'main') - Number(left.kind === 'main')
    || left.ownPosition - right.ownPosition
    || left.sourcePosition - right.sourcePosition);

  // 没有直接主线依赖的支线，用排序中最近的前一个主线组当浏览锚点。
  let previousMainTitle: string | undefined;
  for (const group of ordered) {
    if (group.kind === 'main') previousMainTitle = group.definition.title;
    else group.anchorMainGroupTitle ??= previousMainTitle;
  }

  return ordered.map(({ definition, kind, storyPosition, anchorMainGroupTitle }) =>
    ({ definition, kind, storyPosition, ...(anchorMainGroupTitle ? { anchorMainGroupTitle } : {}) }));
}
