import type { Campaign, CampaignQuest } from '../domain/campaign.ts';
import type { Facing, QuestStatus } from '../domain/content.ts';
import type { StoryCondition } from '../domain/story-condition.ts';
import type { StoryCommand, StoryEvent, StoryNode, StoryNodeRef, StoryScript } from '../domain/story-graph.ts';
import type { StoryWorldCommand } from '../domain/story-world.ts';
import {
  MAX_WALK_NODES,
  choiceRefs,
  cloneState,
  conditionHolds,
  conditionReferencesFlag,
  entryChoices,
  eventRefs,
  eventTouchesTargetQuest,
  persistentWorldCommand,
  positiveQuestRefs,
  type ContentIndex,
  type DerivedHistory,
  type EventInfo,
  type HistoryState,
  type PlanNode,
  type Producer,
  type QuestJumpMode,
  type StageLanding,
} from './quest-jump-index.ts';

export interface QuestJumpReplayHost {
  readonly campaign: Campaign;
  readonly index: ContentIndex;
  readonly questId: string;
  readonly mode: QuestJumpMode;
  readonly target: CampaignQuest;
  readonly targetAccept: Producer | undefined;
  readonly acceptNodeId: string | undefined;
  readonly producers: ReadonlyMap<string, string>;
  readonly choicePins: ReadonlyMap<string, string>;
  readonly flagPins: ReadonlyMap<string, boolean>;
  readonly warnings: string[];
  readonly targetChoiceNames: ReadonlySet<string>;
  readonly prerequisiteChoiceNames: ReadonlySet<string>;
  acceptMap: string | undefined;
  readyPostLanding: StageLanding | undefined;
  intakeCommands: StoryCommand[];
  readonly nodeMaps: Map<string, string>;
  readonly eventMap: Map<string, string>;
  conditionConflicts(condition: StoryCondition | undefined): boolean;
  eventPresupposesTargetCompletion(event: StoryEvent | undefined, includeActive?: boolean): boolean;
}

export function replayPlanOrder(host: QuestJumpReplayHost, order: PlanNode[]): HistoryState {
  host.acceptMap = undefined;
  const state: HistoryState = {
    status: new Map(),
    opened: new Set(),
    ready: new Set(),
    delivered: new Set(),
    completedEvents: new Set(),
    choices: new Map(host.choicePins),
    flags: new Map(host.flagPins),
    items: new Map([...host.index.itemIds].map(id => [id, 0])),
    world: [],
    currentMap: host.campaign.start.map,
    placements: new Map(),
    warnings: host.warnings,
  };
  const equipment = new Map<string, StoryCommand>(host.index.equipmentCleanup);
  const inParty = new Set<string>();
  const readyProducerId = host.producers.get(host.questId + ':ready');
  const pendingPlannedEvents = new Set<string>();
  for (const node of order) if (node.kind === 'event' && node.event) pendingPlannedEvents.add(node.event.id);
  for (const node of order) {
    if (node.kind === 'event' && node.event) {
      pendingPlannedEvents.delete(node.event.id);
      if (node.optional && !conditionHolds(node.event.condition, state)) continue;
      const map = triggerMap(host, node.event, state);
      state.currentMap = map;
      const result = replayScript(host, node.event.script, state, node.event.condition, map, equipment, inParty);
      const landingMap = result.landing?.map ?? map;
      host.nodeMaps.set(node.id, landingMap);
      host.eventMap.set(node.event.id, landingMap);
      state.currentMap = landingMap;
      state.completedEvents.add(node.event.id);
      if (host.acceptNodeId === node.id) host.acceptMap = map;
      if (readyProducerId === node.id && result.landing) host.readyPostLanding = result.landing;
    } else if (node.kind === 'script' && node.script) {
      const map = state.currentMap;
      const result = replayScript(host, node.script, state, undefined, map, equipment, inParty);
      const landingMap = result.landing?.map ?? map;
      host.nodeMaps.set(node.id, landingMap);
      state.currentMap = landingMap;
      if (host.acceptNodeId === node.id) host.acceptMap = map;
      if (readyProducerId === node.id && result.landing) host.readyPostLanding = result.landing;
    } else if (node.kind === 'accept') {
      applyAccept(host, state, node.quest!);
      host.nodeMaps.set(node.id, state.currentMap);
      if (host.acceptNodeId === node.id) host.acceptMap = state.currentMap;
    } else if (node.kind === 'ready') {
      applyReady(state, node.quest!);
      host.nodeMaps.set(node.id, state.currentMap);
    } else if (node.kind === 'deliver') {
      applyDeliver(host, state, node.quest!);
      host.nodeMaps.set(node.id, state.currentMap);
    }
    replayAutoQuestEvents(host, state, host.index.questWorldEvents, pendingPlannedEvents, equipment, inParty, false);
  }
  replayAutoQuestEvents(host, state, host.index.questAutoEvents, pendingPlannedEvents, equipment, inParty, true);
  for (const companion of host.index.companions) {
    state.world.push({ type: inParty.has(companion) ? 'party-join' : 'party-leave', companion });
  }
  state.world.push(...equipment.values());
  if (!host.acceptMap) host.acceptMap = host.mode === 'available' ? acceptMapForAvailable(host, state) : state.currentMap;
  if (host.acceptMap) state.currentMap = host.acceptMap;
  return state;
}

const EMPTY_EVENT_IDS: ReadonlySet<string> = new Set();

function replaysQuestReset(info: EventInfo): boolean {
  return info.commands.some(cmd => cmd.type === 'quest' && (cmd.command.type === 'reset' || cmd.command.type === 'reset-side-quests'));
}

export function settleAutoQuestEvents(host: QuestJumpReplayHost, state: HistoryState): void {
  const equipment = new Map<string, StoryCommand>();
  const inParty = new Set<string>();
  replayAutoQuestEvents(host, state, host.index.questAutoEvents, EMPTY_EVENT_IDS, equipment, inParty, true, result => {
    for (const command of result.commands) {
      if (command.type === 'party-join' || command.type === 'party-leave') state.world.push(command);
    }
  });
  state.world.push(...equipment.values());
}

function replayAutoQuestEvents(
  host: QuestJumpReplayHost,
  state: HistoryState,
  candidates: readonly EventInfo[],
  pendingPlannedEvents: ReadonlySet<string>,
  equipment: Map<string, StoryCommand>,
  inParty: Set<string>,
  fixedPoint: boolean,
  onReplay?: (result: { commands: StoryCommand[]; landing?: StageLanding }) => void,
): void {
  const targetAcceptId = host.targetAccept?.kind === 'event' ? host.targetAccept.event?.id : undefined;
  for (let changed = true; changed;) {
    changed = false;
    for (const info of candidates) {
      const ev = info.event;
      if (state.completedEvents.has(ev.id) || pendingPlannedEvents.has(ev.id) || ev.id === targetAcceptId) continue;
      if (info.hasQuestCommands && replaysQuestReset(info)) continue;
      if (!conditionHolds(ev.condition, state)) continue;
      if (host.conditionConflicts(ev.condition) || eventTouchesTargetQuest(host.questId, info)
        || host.eventPresupposesTargetCompletion(ev, host.mode !== 'ready')) continue;
      const evMap = triggerMap(host, ev, state);
      const prevMap = state.currentMap;
      state.currentMap = evMap;
      const result = replayScript(host, ev.script, state, ev.condition, evMap, equipment, inParty);
      state.currentMap = prevMap;
      state.completedEvents.add(ev.id);
      onReplay?.(result);
      changed = fixedPoint;
    }
  }
}

export function replayScript(
  host: QuestJumpReplayHost,
  script: string,
  state: HistoryState,
  condition: StoryCondition | undefined,
  entryMap: string,
  equipment: Map<string, StoryCommand>,
  inParty: Set<string>,
): { commands: StoryCommand[]; landing?: StageLanding } {
  const commands: StoryCommand[] = [];
  const nodes: Map<string, Map<string, StoryNode>> = host.index.nodes;
  const start: StoryScript | undefined = host.campaign.scripts[script];
  if (!start) {
    host.warnings.push('缺少脚本：' + script);
    return { commands };
  }
  for (const choice of entryChoices(condition)) applyChoice(state, choice, commands);
  let map = entryMap;
  let landing: StageLanding | undefined;
  let afterReady = false;
  let readyLanding: StageLanding | undefined;
  const stack: StoryNodeRef[] = [];
  let cursor: StoryNodeRef | undefined = { script, node: start.entry };
  const seen = new Set<string>();
  for (let count = 0; cursor; count++) {
    if (count >= MAX_WALK_NODES) {
      host.warnings.push('脚本未结束：' + script);
      break;
    }
    const key = cursor.script + '/' + cursor.node;
    if (seen.has(key)) {
      host.warnings.push('脚本出现循环：' + key);
      break;
    }
    seen.add(key);
    const node: StoryNode | undefined = nodes.get(cursor.script)?.get(cursor.node);
    if (!node) {
      host.warnings.push('脚本节点缺失：' + key);
      break;
    }
    for (const action of node.presentation) {
      if (action.type !== 'stage') continue;
      map = action.map;
      landing = { map, x: action.x, y: action.y, facing: action.facing ?? 'south' };
      if (afterReady) readyLanding = landing;
    }
    for (const command of node.commands) {
      if (command.type === 'quest' && 'quest' in command.command) {
        applyQuestCommand(host, state, command.command);
        if (command.command.type === 'script-ready') afterReady = true;
      } else if (command.type === 'world') {
        const resolved = persistentWorldCommand(command.command, map);
        if (resolved) {
          const action = { type: 'world' as const, command: resolved };
          commands.push(action);
          state.world.push(action);
          applyWorldSideEffect(state, resolved);
          if (resolved.kind === 'place') recordPlacement(state, resolved.entity);
        }
        if (command.command.kind === 'place' && (command.command.scope === 'visit' || !command.command.mapFromStage)) {
          const placeMap = command.command.mapFromStage ? map : command.command.entity.map;
          recordPlacement(state, { ...command.command.entity, map: placeMap });
        }
      } else if (command.type === 'flag') {
        state.flags.set(command.flag, command.value ?? true);
        commands.push(command);
        state.world.push(command);
      } else if (command.type === 'choice') {
        applyChoice(state, command, commands);
      } else if (command.type === 'item-give' || command.type === 'item-take') {
        const delta = command.type === 'item-give' ? command.quantity : -command.quantity;
        state.items.set(command.item, Math.max(0, (state.items.get(command.item) ?? 0) + delta));
        commands.push(command);
      } else if (command.type === 'party-join') {
        inParty.add(command.companion);
        commands.push(command);
      } else if (command.type === 'party-leave') {
        inParty.delete(command.companion);
        commands.push(command);
      } else if (command.type === 'equip' || command.type === 'unequip-destroy') {
        equipment.set(command.member + '/' + command.item, command);
      } else if (command.type === 'travel') {
        map = command.destination.map;
        landing = { ...command.destination, facing: command.destination.facing ?? 'south' };
      }
    }
    cursor = advanceScriptExit(host, node.exit, state, commands, stack);
  }
  if (afterReady && readyLanding) landing = readyLanding;
  return { commands, landing };
}

function advanceScriptExit(
  host: QuestJumpReplayHost,
  exit: StoryNode['exit'],
  state: HistoryState,
  commands: StoryCommand[],
  stack: StoryNodeRef[],
): StoryNodeRef | undefined {
  switch (exit.type) {
    case 'next': return exit.target;
    case 'call': stack.push(exit.then); return exit.target;
    case 'branch': return conditionHolds(exit.condition, state) ? exit.then : exit.otherwise;
    case 'choice': {
      const pinned = host.choicePins.get(exit.choice);
      const current = state.choices.get(exit.choice);
      const value = (pinned && exit.cases[pinned] ? pinned : undefined)
        ?? (current && exit.cases[current] ? current : undefined)
        ?? Object.keys(exit.cases)[0];
      if (!value) return exit.otherwise;
      applyChoice(state, { type: 'choice', choice: exit.choice, value }, commands);
      return exit.cases[value] ?? exit.otherwise;
    }
    case 'waitEncounter': return exit.outcomes.won ?? Object.values(exit.outcomes)[0];
    case 'end': return stack.pop();
    case 'defer': return undefined;
  }
}

function applyQuestCommand(
  host: QuestJumpReplayHost,
  state: HistoryState,
  command: Extract<StoryCommand, { type: 'quest' }>['command'],
): void {
  if (!('quest' in command)) return;
  const id = command.quest;
  const quest = host.index.quests.get(id);
  const status = state.status.get(id) ?? 'available';
  if (command.type === 'accept') {
    if (quest?.completion === 'talk') applyReady(state, id);
    else applyAccept(host, state, id);
    if (!state.opened.has(id)) state.opened.add(id);
    return;
  }
  if (command.type === 'script-ready') {
    if (!state.opened.has(id)) applyAccept(host, state, id);
    applyReady(state, id);
    return;
  }
  if (command.type === 'complete' || command.type === 'script-complete') {
    if (command.type === 'complete' && status !== 'ready' && status !== 'active') {
      host.warnings.push('完成命令前任务未接取：' + id);
    }
    if (!state.opened.has(id)) applyAccept(host, state, id);
    if (command.type === 'complete' && !state.ready.has(id)) applyReady(state, id);
    applyDeliver(host, state, id);
    return;
  }
  if (command.type === 'reset') {
    state.status.set(id, 'available');
    return;
  }
  if (command.type === 'reset-side-quests') {
    for (const [qid, value] of state.status) {
      if (value === 'active' || value === 'ready') {
        const q = host.index.quests.get(qid);
        if (q && q.journal !== false && q.completion !== 'internal') state.status.set(qid, 'available');
      }
    }
  }
}

function applyAccept(host: QuestJumpReplayHost, state: HistoryState, id: string): void {
  const quest = host.index.quests.get(id);
  if (!quest) return;
  const before = state.status.get(id) ?? 'available';
  if (before === 'available' || before === 'locked' || before === 'completed') {
    const status: QuestStatus = quest.completion === 'talk' ? 'ready' : 'active';
    state.status.set(id, status);
    state.opened.add(id);
    if (status === 'ready') state.ready.add(id);
    if (before === 'available' || before === 'completed') {
      for (const entry of quest.onAcceptItems ?? []) {
        state.items.set(entry.item, (state.items.get(entry.item) ?? 0) + entry.quantity);
      }
    }
  } else {
    state.opened.add(id);
  }
}

function applyReady(state: HistoryState, id: string): void {
  if (!state.opened.has(id)) state.opened.add(id);
  state.status.set(id, 'ready');
  state.ready.add(id);
}

function applyDeliver(host: QuestJumpReplayHost, state: HistoryState, id: string): void {
  const quest = host.index.quests.get(id);
  if (!quest) return;
  if (!state.opened.has(id)) state.opened.add(id);
  state.status.set(id, quest.repeat ? 'available' : 'completed');
  state.delivered.add(id);
  for (const entry of quest.handoverItems ?? []) {
    if (entry.removal === 'all-matching') state.items.set(entry.item, 0);
    else state.items.set(entry.item, Math.max(0, (state.items.get(entry.item) ?? 0) - entry.quantity));
  }
  for (const entry of quest.rewards?.items ?? []) {
    if (host.index.itemIds.has(entry.item)) state.items.set(entry.item, (state.items.get(entry.item) ?? 0) + entry.quantity);
  }
}

function applyChoice(state: HistoryState, command: Extract<StoryCommand, { type: 'choice' }>, commands: StoryCommand[]): void {
  state.choices.set(command.choice, command.value);
  commands.push(command);
}

function applyWorldSideEffect(state: HistoryState, command: StoryWorldCommand): void {
  if (command.kind === 'flag') state.flags.set(command.id, command.value);
  if (command.kind === 'choice') state.choices.set(command.id, command.value);
  if (command.kind === 'travel') state.currentMap = command.destination.map;
}

export function recordPlacement(
  state: HistoryState,
  entity: { id: string; map: string; x: number; y: number; facing?: Facing; characterId?: string; actor?: string },
): void {
  state.placements.set(entity.id, {
    entityId: entity.id,
    characterId: entity.characterId,
    actor: entity.actor,
    map: entity.map,
    x: entity.x,
    y: entity.y,
    facing: entity.facing,
  });
}

export function triggerMap(host: QuestJumpReplayHost, event: StoryEvent, state: HistoryState): string {
  if (event.map) return event.map;
  if (event.place?.type === 'fixed') return event.place.map;
  if (event.place?.type === 'alternatives') {
    const firstStage = firstStageMap(host, event.script);
    return event.place.spots.find(spot => spot.map === state.currentMap)?.map
      ?? event.place.spots.find(spot => spot.map === firstStage)?.map
      ?? event.place.spots[0]?.map
      ?? state.currentMap;
  }
  if (event.place?.type !== 'current') {
    const firstStage = firstStageMap(host, event.script);
    if (firstStage) return firstStage;
  }
  if (event.source === 'start') return host.campaign.start.map;
  if (event.source === 'quest') {
    for (const ref of positiveQuestRefs(event.condition)) {
      const quest = host.index.quests.get(ref.quest);
      const identities = [quest?.deliveryCharacterId, quest?.delivery, quest?.giverCharacterId, quest?.giver]
        .filter((value): value is string => !!value);
      for (const placement of state.placements.values()) {
        if (identities.some(id => placement.characterId === id || placement.actor === id)) return placement.map;
      }
      for (const stage of ['ready', 'active', 'available'] as const) {
        const place = quest?.places?.[stage];
        if (place?.type === 'fixed') return place.map;
        if (place?.type === 'alternatives') return place.spots[0].map;
      }
    }
  }
  if (event.source === 'event') {
    for (const ref of eventRefs(event.condition)) {
      const map = host.eventMap.get(ref.event);
      if (map) return map;
    }
  }
  if (event.source === 'choice') {
    for (const ref of choiceRefs(event.condition)) {
      const writer = host.index.choiceWriters.get(ref.choice)?.[0];
      const map = writer && host.eventMap.get(writer.eventId);
      if (map) return map;
    }
  }
  return firstStageMap(host, event.script) ?? state.currentMap;
}

function firstStageMap(host: QuestJumpReplayHost, script: string): string | undefined {
  const definition = host.campaign.scripts[script];
  if (!definition) return undefined;
  for (const node of definition.nodes) {
    for (const action of node.presentation) if (action.type === 'stage') return action.map;
  }
  return undefined;
}

function acceptMapForAvailable(host: QuestJumpReplayHost, state: HistoryState): string | undefined {
  const accept = host.targetAccept;
  if (accept?.kind === 'event') return triggerMap(host, accept.event!, state);
  const places = host.target.places?.available;
  if (places?.type === 'fixed') return places.map;
  if (places?.type === 'alternatives') return undefined;
  return state.currentMap;
}

export function appendAutoWorldEvents(host: QuestJumpReplayHost, state: HistoryState): void {
  const targets = targetIdentities(host);
  if (!targets.size) return;
  const autoState = cloneState(state);
  for (const choice of host.targetChoiceNames) {
    if (!host.prerequisiteChoiceNames.has(choice)) autoState.choices.delete(choice);
  }
  for (const info of host.index.eventOrder) {
    const event = info.event;
    if (event.repeat || state.completedEvents.has(event.id)) continue;
    if (event.source !== 'event' && event.source !== 'quest' && event.source !== 'choice' && event.source !== 'start') continue;
    if (info.hasQuestCommands) continue;
    if (!conditionHolds(event.condition, autoState)) continue;
    if (!eventAffects(host, event, targets)) continue;
    const map = triggerMap(host, event, autoState);
    const previousMap = state.currentMap;
    const beforeChoices = new Map(state.choices);
    const beforeFlags = new Map(state.flags);
    state.currentMap = map;
    replayScript(host, event.script, state, event.condition, map, new Map(), new Set());
    state.currentMap = previousMap;
    state.completedEvents.add(event.id);
    autoState.completedEvents.add(event.id);
    for (const [key, value] of state.choices) if (beforeChoices.get(key) !== value) autoState.choices.set(key, value);
    for (const [key, value] of state.flags) if (beforeFlags.get(key) !== value) autoState.flags.set(key, value);
  }
}

function targetIdentities(host: QuestJumpReplayHost): Set<string> {
  const identities = new Set<string>();
  for (const value of [host.target.giverCharacterId, host.target.deliveryCharacterId, host.target.giver, host.target.delivery]) {
    if (value) identities.add(value);
  }
  const accept = host.targetAccept;
  const script = accept?.kind === 'event' ? accept.event!.script : accept?.script;
  if (script) {
    for (const node of host.campaign.scripts[script]?.nodes ?? []) {
      for (const action of node.presentation) {
        if (action.type === 'stage') {
          for (const cast of action.cast) {
            for (const value of [cast.worldEntityId, cast.characterId, cast.id]) if (value) identities.add(value);
          }
        }
      }
    }
  }
  return identities;
}

function eventAffects(host: QuestJumpReplayHost, event: StoryEvent, identities: Set<string>): boolean {
  for (const command of host.index.events.get(event.id)?.commands ?? []) {
    if (command.type !== 'world') continue;
    const value = command.command;
    if (value.kind === 'place' && (identities.has(value.entity.id)
      || (value.entity.characterId !== undefined && identities.has(value.entity.characterId))
      || (value.entity.actor !== undefined && identities.has(value.entity.actor)))) return true;
    if (value.kind === 'remove-character' && identities.has(value.characterId)) return true;
    if ((value.kind === 'show' || value.kind === 'hide' || value.kind === 'remove') && identities.has(value.id)) return true;
  }
  const targetPlacements = [...host.campaign.placements, ...host.campaign.mapEntryPlacements ?? []]
    .filter(placement => placementCoversTarget(host, placement));
  for (const command of host.index.events.get(event.id)?.commands ?? []) {
    if (command.type === 'flag') {
      for (const placement of targetPlacements) if (conditionReferencesFlag(placement.condition, command.flag)) return true;
    }
    if (command.type === 'world' && command.command.kind === 'flag') {
      for (const placement of targetPlacements) if (conditionReferencesFlag(placement.condition, command.command.id)) return true;
    }
  }
  return false;
}

function placementCoversTarget(host: QuestJumpReplayHost, placement: { id: string; characterId?: string; actor?: string }): boolean {
  return (placement.characterId !== undefined
    && (placement.characterId === host.target.giverCharacterId || placement.characterId === host.target.deliveryCharacterId))
    || (placement.actor !== undefined
      && (placement.actor === host.target.giver || placement.actor === host.target.delivery));
}

export function fillIntakeCommands(host: QuestJumpReplayHost, state: HistoryState): void {
  if (host.acceptNodeId) return;
  const accept = host.targetAccept;
  if (!accept) {
    host.intakeCommands = [];
    return;
  }
  const script = accept.kind === 'event' ? accept.event!.script : accept.script!;
  const clone = cloneState(state);
  clone.currentMap = host.acceptMap ?? acceptMapForAvailable(host, clone) ?? clone.currentMap;
  const result = replayScript(
    host, script, clone, accept.kind === 'event' ? accept.event!.condition : undefined,
    clone.currentMap, new Map(), new Set(),
  );
  host.intakeCommands = result.commands;
}

export function buildHistoryResult(host: QuestJumpReplayHost, state: HistoryState): DerivedHistory {
  const accept = host.targetAccept;
  const intake: { event?: string; script?: string } = accept?.kind === 'event'
    ? { event: accept.event!.id, script: accept.event!.script }
    : { script: accept?.script };
  const stageMap = host.mode === 'ready'
    ? readyMap(host, state)
    : host.acceptMap ?? acceptMapForAvailable(host, state) ?? state.currentMap;
  return {
    intake,
    progress: state.status,
    completedQuests: state.delivered,
    completedEvents: state.completedEvents,
    choices: state.choices,
    items: state.items,
    world: state.world,
    intakeCommands: host.intakeCommands,
    stageMap,
    destination: host.mode === 'ready' ? host.readyPostLanding : undefined,
    placements: [...state.placements.values()],
    warnings: [...new Set(state.warnings)],
  };
}

function readyMap(host: QuestJumpReplayHost, state: HistoryState): string {
  const ready = host.producers.get(host.questId + ':ready');
  if (ready && host.nodeMaps.has(ready)) return host.nodeMaps.get(ready)!;
  return host.acceptMap ?? acceptMapForAvailable(host, state) ?? state.currentMap;
}
