import type { Campaign, CampaignQuest } from './campaign.ts';
import type { QuestGroupDefinition } from './content.ts';
import { storyConditionReferences } from './story-condition.ts';
import { storyExitTargets, type StoryNode } from './story-graph.ts';

/** 任务组在故事里的位置。数字是剧情事件在 `campaign.events` 里的下标。 */
export interface OrderedQuestGroup {
  definition: QuestGroupDefinition;
  kind: QuestGroupDefinition['kind'];
  /** 越小越靠前；没有剧情事件证据时排到所有事件之后。 */
  storyPosition: number;
  /** 支线解锁时依赖的主线组标题；没有真实依赖时沿用排序中最近的前一个主线组。 */
  anchorMainGroupTitle?: string;
}

interface QuestStoryEvents {
  accept: ReadonlyMap<string, number>;
  reference: ReadonlyMap<string, number>;
}

interface SortableGroup extends OrderedQuestGroup {
  /** 组内最早任务在 campaign.quests 里的位置，用作同位置时的次序。 */
  ownPosition: number;
  /** 任务组在 campaign.questGroups 里的原始位置，最后兜底。 */
  sourcePosition: number;
}

interface MainAnchor {
  position: number;
  title: string;
}

const LAST_POSITION = Number.MAX_SAFE_INTEGER;
const orderCache = new WeakMap<Campaign, OrderedQuestGroup[]>();

function isJournalVisible(quest: CampaignQuest): boolean {
  return quest.journal !== false && quest.completion !== 'internal';
}

function questEventPosition(questId: string, events: QuestStoryEvents): number | undefined {
  return events.accept.get(questId) ?? events.reference.get(questId);
}

/**
 * 把所有任务映射到第一次出现的剧情事件下标。`accept` 记录任务第一次被接取的事件，
 * 没有接取事件时退回任意任务命令或事件条件引用它的位置。
 */
function questStoryEvents(campaign: Campaign): QuestStoryEvents {
  const accept = new Map<string, number>(), reference = new Map<string, number>();
  const nodes = new Map<string, StoryNode>();
  for (const [scriptName, script] of Object.entries(campaign.scripts)) {
    for (const node of script.nodes) nodes.set(`${scriptName}\u0000${node.id}`, node);
  }

  const scriptCache = new Map<string, ReadonlyMap<string, boolean>>();
  const scriptReferences = (scriptName: string): ReadonlyMap<string, boolean> => {
    const cached = scriptCache.get(scriptName);
    if (cached) return cached;
    const references = new Map<string, boolean>();
    const seen = new Set<string>();
    const stack = [{ script: scriptName, node: campaign.scripts[scriptName]!.entry }];
    while (stack.length) {
      const current = stack.pop()!;
      const key = `${current.script}\u0000${current.node}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const node = nodes.get(key);
      if (!node) continue;
      for (const command of node.commands) {
        if (command.type !== 'quest' || !('quest' in command.command)) continue;
        const questId = command.command.quest;
        references.set(questId, (references.get(questId) ?? false) || command.command.type === 'accept');
      }
      for (const target of storyExitTargets(node.exit)) {
        if (campaign.scripts[target.script]) stack.push(target);
      }
    }
    scriptCache.set(scriptName, references);
    return references;
  };

  for (const [eventIndex, event] of campaign.events.entries()) {
    if (campaign.scripts[event.script]) {
      for (const [questId, hasAccept] of scriptReferences(event.script)) {
        if (!reference.has(questId)) reference.set(questId, eventIndex);
        if (hasAccept && !accept.has(questId)) accept.set(questId, eventIndex);
      }
    }
    for (const questId of storyConditionReferences(event.condition).quests) {
      if (!reference.has(questId)) reference.set(questId, eventIndex);
    }
  }
  return { accept, reference };
}

/**
 * 任务组第一次出现的剧情事件。优先看日志内任务，避免日志外路障/战斗任务
 * 把整组提前；没有日志内事件时再看全组。
 */
function groupEventPosition(
  definition: QuestGroupDefinition,
  questById: ReadonlyMap<string, CampaignQuest>,
  events: QuestStoryEvents,
): number | undefined {
  const quests = definition.questIds.flatMap(id => {
    const quest = questById.get(id);
    return quest ? [quest] : [];
  });
  for (const pool of [quests.filter(isJournalVisible), quests]) {
    let earliest: number | undefined;
    for (const quest of pool) {
      const position = questEventPosition(quest.id, events);
      if (position !== undefined && (earliest === undefined || position < earliest)) earliest = position;
    }
    if (earliest !== undefined) return earliest;
  }
  return undefined;
}

/** 支线直接依赖的主线任务里故事位置最靠后的那条；支线之间的依赖由下方递归解析。 */
function directMainAnchor(
  definition: QuestGroupDefinition,
  questById: ReadonlyMap<string, CampaignQuest>,
  groupByQuestId: ReadonlyMap<string, QuestGroupDefinition>,
  events: QuestStoryEvents,
  mainGroupPosition: ReadonlyMap<string, number>,
): MainAnchor | undefined {
  const ownQuestIds = new Set(definition.questIds);
  let anchor: MainAnchor | undefined;
  for (const questId of definition.questIds) {
    const quest = questById.get(questId);
    if (!quest) continue;
    for (const referencedId of storyConditionReferences(quest.availableWhen).quests) {
      if (ownQuestIds.has(referencedId)) continue;
      const group = groupByQuestId.get(referencedId);
      if (!group || group.kind !== 'main') continue;
      const position = questEventPosition(referencedId, events) ?? mainGroupPosition.get(group.id);
      if (position === undefined) continue;
      if (!anchor || position > anchor.position) anchor = { position, title: group.title };
    }
  }
  return anchor;
}

/** 按任务在 campaign.quests 里的先后找前一个主线组，给没有事件证据的支线兜底。 */
function previousMainGroup(
  definition: QuestGroupDefinition,
  questPosition: ReadonlyMap<string, number>,
  mainGroupsByPosition: readonly QuestGroupDefinition[],
): QuestGroupDefinition | undefined {
  const own = earliestQuestPosition(definition, questPosition);
  let previous: QuestGroupDefinition | undefined;
  for (const group of mainGroupsByPosition) {
    if (earliestQuestPosition(group, questPosition) > own) break;
    previous = group;
  }
  return previous;
}

function earliestQuestPosition(definition: QuestGroupDefinition, questPosition: ReadonlyMap<string, number>): number {
  let earliest = LAST_POSITION;
  for (const questId of definition.questIds) {
    const position = questPosition.get(questId);
    if (position !== undefined && position < earliest) earliest = position;
  }
  return earliest;
}

function computeQuestGroupOrder(campaign: Campaign): OrderedQuestGroup[] {
  const questPosition = new Map(campaign.quests.map((quest, position) => [quest.id, position]));
  const questById = new Map(campaign.quests.map(quest => [quest.id, quest]));
  const groupByQuestId = new Map<string, QuestGroupDefinition>();
  for (const group of campaign.questGroups) {
    for (const questId of group.questIds) groupByQuestId.set(questId, group);
  }

  const events = questStoryEvents(campaign);
  const ownEvent = new Map<string, number | undefined>();
  for (const group of campaign.questGroups) {
    ownEvent.set(group.id, groupEventPosition(group, questById, events));
  }
  const storyPositionById = new Map<string, number>();
  for (const group of campaign.questGroups) {
    if (group.kind !== 'main') continue;
    storyPositionById.set(group.id,
      ownEvent.get(group.id) ?? campaign.events.length + earliestQuestPosition(group, questPosition));
  }
  const mainGroupsByPosition = campaign.questGroups
    .filter(group => group.kind === 'main')
    .sort((left, right) =>
      earliestQuestPosition(left, questPosition) - earliestQuestPosition(right, questPosition));

  const anchorTitleById = new Map<string, string>();
  const resolving = new Set<string>();
  const resolveSidePosition = (definition: QuestGroupDefinition): number => {
    const ownEventPosition = ownEvent.get(definition.id);
    if (ownEventPosition !== undefined) {
      const anchor = directMainAnchor(definition, questById, groupByQuestId, events, storyPositionById);
      if (anchor) anchorTitleById.set(definition.id, anchor.title);
      return ownEventPosition;
    }
    const cached = storyPositionById.get(definition.id);
    if (cached !== undefined) return cached;
    if (resolving.has(definition.id))
      return campaign.events.length + earliestQuestPosition(definition, questPosition);
    resolving.add(definition.id);

    let latest: number | undefined;
    const anchor = directMainAnchor(definition, questById, groupByQuestId, events, storyPositionById);
    if (anchor) {
      latest = anchor.position;
      anchorTitleById.set(definition.id, anchor.title);
    }
    const ownQuestIds = new Set(definition.questIds);
    for (const questId of definition.questIds) {
      const quest = questById.get(questId);
      if (!quest) continue;
      for (const referencedId of storyConditionReferences(quest.availableWhen).quests) {
        if (ownQuestIds.has(referencedId)) continue;
        const referencedGroup = groupByQuestId.get(referencedId);
        if (!referencedGroup || referencedGroup.kind !== 'side') continue;
        const position = resolveSidePosition(referencedGroup);
        if (latest === undefined || position > latest) latest = position;
      }
    }
    if (latest === undefined) {
      const previous = previousMainGroup(definition, questPosition, mainGroupsByPosition);
      if (previous) {
        latest = storyPositionById.get(previous.id);
        anchorTitleById.set(definition.id, previous.title);
      }
    }
    const resolved = latest ?? campaign.events.length + earliestQuestPosition(definition, questPosition);
    resolving.delete(definition.id);
    storyPositionById.set(definition.id, resolved);
    return resolved;
  };
  for (const group of campaign.questGroups) {
    if (group.kind === 'side') storyPositionById.set(group.id, resolveSidePosition(group));
  }

  const ordered: SortableGroup[] = campaign.questGroups.map((definition, sourcePosition) => ({
    definition,
    kind: definition.kind,
    storyPosition: storyPositionById.get(definition.id)!,
    ownPosition: earliestQuestPosition(definition, questPosition),
    sourcePosition,
    ...(anchorTitleById.has(definition.id) ? { anchorMainGroupTitle: anchorTitleById.get(definition.id) } : {}),
  }));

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

/** 全战役任务组的统一故事顺序；结果按 campaign 对象缓存，任务状态变化不会重复扫描剧情图。 */
export function orderQuestGroups(campaign: Campaign): OrderedQuestGroup[] {
  const cached = orderCache.get(campaign);
  if (cached) return cached;
  const ordered = computeQuestGroupOrder(campaign);
  orderCache.set(campaign, ordered);
  return ordered;
}
