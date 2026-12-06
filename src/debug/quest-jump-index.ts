import type { Campaign, CampaignQuest } from '../domain/campaign.ts';
import type { Facing, QuestStatus, TravelDestination } from '../domain/content.ts';
import { evaluateStoryCondition, type StoryCondition } from '../domain/story-condition.ts';
import {
  storyExitTargets,
  type StoryCommand,
  type StoryEvent,
  type StoryNode,
  type StoryNodeRef,
  type StoryScript,
} from '../domain/story-graph.ts';
import type { StoryWorldCommand } from '../domain/story-world.ts';

export type QuestJumpMode = 'available' | 'active' | 'ready';

export interface ReplayedPlacement {
  characterId?: string;
  actor?: string;
  entityId: string;
  map: string;
  x: number;
  y: number;
  facing?: Facing;
}

export interface DerivedHistory {
  intake: { event?: string; script?: string };
  progress: Map<string, QuestStatus>;
  completedQuests: Set<string>;
  completedEvents: Set<string>;
  choices: Map<string, string>;
  items: Map<string, number>;
  world: StoryCommand[];
  intakeCommands: StoryCommand[];
  stageMap: string;
  destination?: TravelDestination;
  placements: ReplayedPlacement[];
  warnings: string[];
}

export interface Producer {
  kind: 'event' | 'script' | 'synth';
  event?: StoryEvent;
  script?: string;
  after?: string;
}

export interface EventInfo {
  event: StoryEvent;
  index: number;
  commands: StoryCommand[];
  hasQuestCommands: boolean;
}

export interface ChoiceWriter {
  eventId: string;
  values: string[];
}

export interface ContentIndex {
  quests: Map<string, CampaignQuest>;
  mainQuestIds: Set<string>;
  corridorQuestIds: Set<string>;
  earliestMainMapIndex: Map<string, number>;
  chapterBoundaryIndices: number[];
  events: Map<string, EventInfo>;
  eventOrder: EventInfo[];
  questAutoEvents: EventInfo[];
  questWorldEvents: EventInfo[];
  nodes: Map<string, Map<string, StoryNode>>;
  commandsByScript: Map<string, StoryCommand[]>;
  acceptors: Map<string, Producer[]>;
  completers: Map<string, Producer[]>;
  readyProducers: Map<string, Producer[]>;
  choiceWriters: Map<string, ChoiceWriter[]>;
  startEvents: StoryEvent[];
  itemIds: Set<string>;
  companions: Set<string>;
  equipmentCleanup: Map<string, StoryCommand>;
}

export interface PlanNode {
  id: string;
  kind: 'event' | 'script' | 'accept' | 'ready' | 'deliver';
  order: number;
  event?: StoryEvent;
  script?: string;
  quest?: string;
  optional: boolean;
  deps: Set<string>;
}

export interface StageLanding {
  map: string;
  x: number;
  y: number;
  facing: Facing;
}

export interface HistoryState {
  status: Map<string, QuestStatus>;
  opened: Set<string>;
  ready: Set<string>;
  delivered: Set<string>;
  completedEvents: Set<string>;
  choices: Map<string, string>;
  flags: Map<string, boolean>;
  items: Map<string, number>;
  equipment: Map<string, StoryCommand>;
  inParty: Set<string>;
  world: StoryCommand[];
  currentMap: string;
  placements: Map<string, ReplayedPlacement>;
  warnings: string[];
}

export const SOURCE_RANK: Record<string, number> = {
  quest: 0, region: 1, near: 2, interaction: 3, choice: 4,
  'map-entry': 5, battle: 6, inventory: 7, event: 8, start: 9,
};

export const MAX_WALK_NODES = 4096;

const indexes = new WeakMap<Campaign, ContentIndex>();

export function indexFor(campaign: Campaign): ContentIndex {
  const cached = indexes.get(campaign);
  if (cached) return cached;
  const index = buildIndex(campaign);
  indexes.set(campaign, index);
  return index;
}

function buildIndex(campaign: Campaign): ContentIndex {
  const quests = new Map(campaign.quests.map(quest => [quest.id, quest]));
  const nodes = new Map(Object.entries(campaign.scripts).map(([name, script]) =>
    [name, new Map(script.nodes.map(node => [node.id, node]))]));
  const commandCache = new Map<string, StoryCommand[]>();
  const commandsFor = (script: string): StoryCommand[] => {
    const cached = commandCache.get(script);
    if (cached) return cached;
    const commands = reachableCommands(campaign.scripts, nodes, script);
    commandCache.set(script, commands);
    return commands;
  };

  const events = new Map<string, EventInfo>();
  const eventOrder: EventInfo[] = [];
  campaign.events.forEach((event, order) => {
    const commands = commandsFor(event.script);
    const info: EventInfo = {
      event, index: order, commands,
      hasQuestCommands: commands.some(command => command.type === 'quest'),
    };
    events.set(event.id, info);
    eventOrder.push(info);
  });

  const eventScripts = new Set(campaign.events.map(event => event.script));
  const acceptors = new Map<string, Producer[]>();
  const completers = new Map<string, Producer[]>();
  const readyProducers = new Map<string, Producer[]>();
  const choiceWriters = new Map<string, ChoiceWriter[]>();

  for (const info of eventOrder) {
    for (const command of info.commands) {
      if (command.type === 'quest' && 'quest' in command.command) {
        const id = command.command.quest;
        if (command.command.type === 'accept'
          && !conditionRequiresQuest(info.event.condition, id)) pushMap(acceptors, id, { kind: 'event', event: info.event });
        if ((command.command.type === 'complete' || command.command.type === 'script-complete')
          && !conditionRequiresQuest(info.event.condition, id, new Set(['completed', 'settled']))) {
          pushMap(completers, id, { kind: 'event', event: info.event });
        }
        if (command.command.type === 'script-ready') pushMap(readyProducers, id, { kind: 'event', event: info.event });
      }
    }
    const writers = new Map<string, string[]>();
    for (const node of reachableNodes(campaign.scripts, nodes, info.event.script)) {
      if (node.exit.type === 'choice') {
        for (const value of Object.keys(node.exit.cases)) pushMap(writers, node.exit.choice, value);
      }
      for (const command of node.commands) {
        if (command.type === 'choice') pushMap(writers, command.choice, command.value);
      }
    }
    for (const [choice, values] of writers) pushMap(choiceWriters, choice, { eventId: info.event.id, values });
  }

  for (const script of Object.keys(campaign.scripts)) {
    if (eventScripts.has(script)) continue;
    const commands = commandsFor(script);
    for (const command of commands) {
      if (command.type !== 'quest' || !('quest' in command.command)) continue;
      const id = command.command.quest;
      if (command.command.type === 'accept') pushMap(acceptors, id, { kind: 'script', script, after: nextAfter(script, id) });
      if (command.command.type === 'complete' || command.command.type === 'script-complete') {
        pushMap(completers, id, { kind: 'script', script });
      }
      if (command.command.type === 'script-ready') pushMap(readyProducers, id, { kind: 'script', script });
    }
  }

  for (const [id, producers] of acceptors) acceptors.set(id, sortProducers(producers, quests.get(id)));
  for (const [id, producers] of completers) completers.set(id, sortProducers(producers, quests.get(id)));
  for (const [id, producers] of readyProducers) readyProducers.set(id, sortProducers(producers, quests.get(id)));
  for (const [choice, writers] of choiceWriters) {
    choiceWriters.set(choice, [...writers].sort((left, right) => {
      const leftInfo = events.get(left.eventId);
      const rightInfo = events.get(right.eventId);
      const repeatDiff = Number(!!leftInfo?.event.repeat) - Number(!!rightInfo?.event.repeat);
      if (repeatDiff !== 0) return repeatDiff;
      return (leftInfo?.index ?? 0) - (rightInfo?.index ?? 0);
    }));
  }

  const itemIds = new Set<string>();
  for (const quest of campaign.quests) {
    for (const entry of [...quest.onAcceptItems ?? [], ...quest.handoverItems ?? []]) itemIds.add(entry.item);
  }
  const companions = new Set<string>();
  const equipmentCleanup = new Map<string, StoryCommand>();
  for (const commands of commandCache.values()) {
    for (const command of commands) {
      if (command.type === 'item-give' || command.type === 'item-take') itemIds.add(command.item);
      if (command.type === 'party-join' || command.type === 'party-leave') companions.add(command.companion);
      if (command.type === 'equip') {
        equipmentCleanup.set(
          command.member + '/' + command.item,
          { type: 'unequip-destroy', member: command.member, item: command.item, ifPresent: true },
        );
      }
    }
  }

  const mainQuestIds = new Set<string>();
  for (const group of campaign.questGroups) {
    if (group.kind === 'main') for (const qid of group.questIds) mainQuestIds.add(qid);
  }
  const corridorQuestIds = new Set<string>(mainQuestIds);
  for (const info of eventOrder) {
    const advancesMain = info.commands.some(
      c => c.type === 'quest' && 'quest' in c.command && mainQuestIds.has(c.command.quest),
    );
    if (advancesMain) {
      for (const ref of positiveQuestRefs(info.event.condition)) corridorQuestIds.add(ref.quest);
    }
  }
  const earliestMainMapIndex = new Map<string, number>();
  const recordMainMap = (mapId: string | undefined, idx: number) => {
    if (!mapId) return;
    const prev = earliestMainMapIndex.get(mapId);
    if (prev === undefined || idx < prev) earliestMainMapIndex.set(mapId, idx);
  };
  const chapterBoundaryIndices: number[] = [];
  for (const info of eventOrder) {
    if (info.commands.some(c => c.type === 'quest' && c.command.type === 'reset-side-quests')) {
      chapterBoundaryIndices.push(info.index);
    }
    if (info.event.repeat) continue;
    recordMainMap(info.event.map, info.index);
    if (info.event.place?.type === 'fixed') recordMainMap(info.event.place.map, info.index);
    for (const node of reachableNodes(campaign.scripts, nodes, info.event.script)) {
      if (node.stage) recordMainMap(node.stage.map, info.index);
      for (const act of node.presentation) {
        if (act.type === 'stage') recordMainMap(act.map, info.index);
      }
      for (const cmd of node.commands) {
        if (cmd.type === 'travel') recordMainMap(cmd.destination.map, info.index);
        else if (cmd.type === 'world' && cmd.command.kind === 'travel') recordMainMap(cmd.command.destination.map, info.index);
        else if (cmd.type === 'quest' && 'quest' in cmd.command && mainQuestIds.has(cmd.command.quest)) {
          const mq = quests.get(cmd.command.quest);
          for (const place of [mq?.places?.available, mq?.places?.active, mq?.places?.ready]) {
            if (place?.type === 'fixed') recordMainMap(place.map, info.index);
            else if (place?.type === 'alternatives') for (const spot of place.spots) recordMainMap(spot.map, info.index);
          }
        }
      }
    }
  }

  const questAutoEvents = eventOrder.filter(info =>
    !info.event.repeat && info.event.source === 'quest'
    && positiveQuestRefs(info.event.condition).length > 0 && !replaysQuestReset(info));
  const questWorldEvents = questAutoEvents.filter(info => !info.hasQuestCommands);

  return {
    quests, mainQuestIds, corridorQuestIds, earliestMainMapIndex, chapterBoundaryIndices,
    events, eventOrder, questAutoEvents, questWorldEvents, nodes, commandsByScript: commandCache,
    acceptors, completers, readyProducers, choiceWriters,
    startEvents: campaign.events.filter(event => event.source === 'start'),
    itemIds, companions, equipmentCleanup,
  };
}

function nextAfter(script: string, questId: string): string | undefined {
  const match = /^next:([^:]+):(.+)$/.exec(script);
  return match?.[2] === questId ? match[1] : undefined;
}

function sortProducers(producers: Producer[], quest: CampaignQuest | undefined): Producer[] {
  return [...producers].sort((left, right) => {
    if (quest?.offerScript) {
      if (left.script === quest.offerScript) return -1;
      if (right.script === quest.offerScript) return 1;
    }
    const leftRank = left.kind === 'event' ? SOURCE_RANK[left.event!.source] ?? 99 : 100 + scriptRank(left.script, quest);
    const rightRank = right.kind === 'event' ? SOURCE_RANK[right.event!.source] ?? 99 : 100 + scriptRank(right.script, quest);
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (left.kind === 'event' && right.kind === 'event') {
      return left.event!.id.localeCompare(right.event!.id, undefined, { numeric: true });
    }
    return (left.script ?? '').localeCompare(right.script ?? '');
  });
}

function scriptRank(script: string | undefined, quest: CampaignQuest | undefined): number {
  if (!script) return 9;
  if (quest && script.startsWith('next:') && script.endsWith(':' + quest.id)) return 0;
  if (script.startsWith('next:') || script.startsWith('offer:')) return 1;
  if (script.startsWith('complete:')) return 2;
  return 3;
}

export function reachableNodes(
  scripts: Record<string, StoryScript>,
  nodes: Map<string, Map<string, StoryNode>>,
  name: string,
): StoryNode[] {
  const result: StoryNode[] = [];
  const seen = new Set<string>();
  const start = scripts[name];
  if (!start) return result;
  const stack: StoryNodeRef[] = [{ script: name, node: start.entry }];
  while (stack.length) {
    const cursor = stack.pop()!;
    const key = cursor.script + '/' + cursor.node;
    if (seen.has(key)) continue;
    seen.add(key);
    const node = nodes.get(cursor.script)?.get(cursor.node);
    if (!node) continue;
    result.push(node);
    const targets = storyExitTargets(node.exit);
    for (let i = targets.length - 1; i >= 0; i--) stack.push(targets[i]!);
  }
  return result;
}

export function reachableCommands(
  scripts: Record<string, StoryScript>,
  nodes: Map<string, Map<string, StoryNode>>,
  name: string,
): StoryCommand[] {
  const commands: StoryCommand[] = [];
  for (const node of reachableNodes(scripts, nodes, name)) commands.push(...node.commands);
  return commands;
}

export function pushMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

export function conditionRequiresQuest(
  condition: StoryCondition | undefined,
  questId: string,
  statuses: Set<string> = new Set(['active', 'ready', 'completed', 'settled']),
): boolean {
  let found = false;
  visitCondition(condition, value => {
    if (value.type === 'quest' && value.quest === questId && statuses.has(value.status)) found = true;
  });
  return found;
}

export function visitCondition(condition: StoryCondition | undefined, visit: (value: StoryCondition) => void): void {
  if (!condition) return;
  visit(condition);
  switch (condition.type) {
    case 'all': case 'any': condition.conditions.forEach(child => visitCondition(child, visit)); break;
    case 'not': visitCondition(condition.condition, visit); break;
    default: break;
  }
}

export function positiveQuestRefs(condition: StoryCondition | undefined, insideNot = false): { quest: string; status: string }[] {
  if (!condition) return [];
  switch (condition.type) {
    case 'all': case 'any': return condition.conditions.flatMap(child => positiveQuestRefs(child, insideNot));
    case 'not': return positiveQuestRefs(condition.condition, true);
    case 'quest': return insideNot ? [] : [{ quest: condition.quest, status: condition.status }];
    default: return [];
  }
}

function replaysQuestReset(info: EventInfo): boolean {
  return info.hasQuestCommands && info.commands.some(
    cmd => cmd.type === 'quest' && (cmd.command.type === 'reset' || cmd.command.type === 'reset-side-quests'),
  );
}

export function eventTouchesQuest(info: EventInfo, questId: string): boolean {
  if (positiveQuestRefs(info.event.condition).some(ref => ref.quest === questId)) return true;
  return info.commands.some(cmd => cmd.type === 'quest' && 'quest' in cmd.command && cmd.command.quest === questId);
}

export function eventRefs(condition: StoryCondition | undefined, insideNot = false): { event: string; status: string }[] {
  if (!condition) return [];
  switch (condition.type) {
    case 'all': case 'any': return condition.conditions.flatMap(child => eventRefs(child, insideNot));
    case 'not': return eventRefs(condition.condition, true);
    case 'event': return insideNot ? [] : [{ event: condition.event, status: condition.status }];
    default: return [];
  }
}

export function choiceRefs(condition: StoryCondition | undefined): { choice: string; value: string }[] {
  if (!condition) return [];
  switch (condition.type) {
    case 'all': case 'any': return condition.conditions.flatMap(choiceRefs);
    case 'not': return choiceRefs(condition.condition);
    case 'choice': return [{ choice: condition.choice, value: condition.value }];
    default: return [];
  }
}

export function entryChoices(condition: StoryCondition | undefined): Extract<StoryCommand, { type: 'choice' }>[] {
  return choiceRefs(condition).map(ref => ({ type: 'choice', choice: ref.choice, value: ref.value }));
}

export function conditionReferencesFlag(condition: StoryCondition | undefined, flag: string): boolean {
  let found = false;
  visitCondition(condition, value => {
    if (value.type === 'flag' && value.flag === flag) found = true;
  });
  return found;
}

export function persistentWorldCommand(command: StoryWorldCommand, map: string): StoryWorldCommand | undefined {
  switch (command.kind) {
    case 'place':
      if (command.scope === 'visit') return undefined;
      return command.mapFromStage ? { ...command, entity: { ...command.entity, map } } : command;
    case 'remove-character':
      if (!command.all) return undefined;
      return command.mapFromStage ? { ...command, map } : command;
    case 'enemy-location':
      if (command.scope === 'visit') return undefined;
      return command.mapFromStage && command.location ? { ...command, location: { ...command.location, map } } : command;
    case 'remove-enemy': return { ...command, map: command.map ?? map };
    case 'actor-visibility': case 'enemy-availability': case 'actor-appearance':
    case 'exit': case 'flag': case 'choice': case 'remove': case 'show': case 'hide': return command;
    default: return undefined;
  }
}

export function cloneState(state: HistoryState): HistoryState {
  return {
    status: new Map(state.status),
    opened: new Set(state.opened),
    ready: new Set(state.ready),
    delivered: new Set(state.delivered),
    completedEvents: new Set(state.completedEvents),
    choices: new Map(state.choices),
    flags: new Map(state.flags),
    items: new Map(state.items),
    equipment: new Map(state.equipment),
    inParty: new Set(state.inParty),
    world: [...state.world],
    currentMap: state.currentMap,
    placements: new Map(state.placements),
    warnings: [...state.warnings],
  };
}

export function conditionHolds(condition: StoryCondition | undefined, state: HistoryState): boolean {
  return evaluateStoryCondition(condition, {
    questStatus: id => state.status.get(id) ?? 'available',
    questCompletedCycles: id => state.delivered.has(id) ? 1 : 0,
    eventStatus: id => state.completedEvents.has(id) ? 'completed' : 'idle',
    choice: id => state.choices.get(id),
    flag: id => state.flags.get(id) ?? false,
    world: () => undefined,
  });
}

export function simpleActiveBeat(condition: StoryCondition | undefined, questId: string): boolean {
  if (!condition) return false;
  if (condition.type === 'all') {
    return condition.conditions.length > 0 && condition.conditions.every(child => simpleActiveBeat(child, questId));
  }
  return condition.type === 'quest' && condition.quest === questId && (condition.status === 'accepted' || condition.status === 'active');
}

export function fallbackHistory(campaign: Campaign, questId: string, error: unknown): DerivedHistory {
  const quest = campaign.quests.find(entry => entry.id === questId);
  const message = error instanceof Error ? error.message : String(error);
  const place = quest?.places?.available;
  const map = place?.type === 'fixed' ? place.map : place?.type === 'alternatives' ? place.spots[0]?.map : campaign.start.map;
  let intake: { event?: string; script?: string } = {};
  try {
    const candidate = indexFor(campaign).acceptors.get(questId)?.[0];
    if (candidate?.kind === 'event') intake = { event: candidate.event!.id, script: candidate.event!.script };
    else if (candidate?.script) intake = { script: candidate.script };
  } catch {
    // 索引不可用时保留空入口，交由后续条件补齐兜底。
  }
  return {
    intake,
    progress: new Map(),
    completedQuests: new Set(),
    completedEvents: new Set(),
    choices: new Map(),
    items: new Map(),
    world: [],
    intakeCommands: [],
    stageMap: map,
    placements: [],
    warnings: ['无法推导跳转历史：' + message],
  };
}
