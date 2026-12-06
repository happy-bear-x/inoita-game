import type { Campaign, CampaignQuest } from '../domain/campaign.ts';
import type { Facing, QuestStatus } from '../domain/content.ts';
import { evaluateStoryCondition, type StoryCondition } from '../domain/story-condition.ts';
import type { StoryCommand, StoryEvent, StoryNode, StoryNodeRef } from '../domain/story-graph.ts';
import {
  MAX_WALK_NODES,
  fallbackHistory,
  indexFor,
  positiveQuestRefs,
  reachableNodes,
  simpleActiveBeat,
  type ContentIndex,
  type DerivedHistory,
  type HistoryState,
  type PlanNode,
  type Producer,
  type QuestJumpMode,
  type ReplayedPlacement,
  type StageLanding,
} from './quest-jump-index.ts';
import {
  appendAutoWorldEvents,
  buildHistoryResult,
  fillIntakeCommands,
  recordPlacement,
  replayPlanOrder,
  settleAutoQuestEvents,
  triggerMap,
} from './quest-jump-replay.ts';
import { ensureVisibilityAndPassageEvents } from './quest-jump-visibility.ts';

export type { DerivedHistory, QuestJumpMode, ReplayedPlacement };

export function deriveQuestJumpHistory(campaign: Campaign, questId: string, mode: QuestJumpMode): DerivedHistory {
  try {
    return new Planner(campaign, questId, mode).run();
  } catch (error) {
    return fallbackHistory(campaign, questId, error);
  }
}

class Planner {
  campaign: Campaign;
  index: ContentIndex;
  questId: string;
  mode: QuestJumpMode;
  target: CampaignQuest;
  nodes: Map<string, PlanNode>;
  nodeCounter: number;
  producers: Map<string, string>;
  choicePins: Map<string, string>;
  flagPins: Map<string, boolean>;
  plannedStatus: Map<string, QuestStatus>;
  plannedEvents: Set<string>;
  warnings: string[];
  targetAccept: Producer | undefined;
  acceptNodeId: string | undefined;
  readyPostLanding: StageLanding | undefined;
  acceptMap: string | undefined;
  choiceResolving = new Set<string>();
  resolvingNodes = new Set<string>();
  targetChoiceNames = new Set<string>();
  targetChoiceValues = new Map<string, string>();
  prerequisiteChoiceNames = new Set<string>();
  eventMap = new Map<string, string>();
  intakeCommands: StoryCommand[] = [];
  nodeMaps = new Map<string, string>();

  constructor(campaign: Campaign, questId: string, mode: QuestJumpMode) {
    this.campaign = campaign;
    this.index = indexFor(campaign);
    this.questId = questId;
    this.mode = mode;
    const target = this.index.quests.get(questId);
    if (!target) throw new Error('未找到任务：' + questId);
    this.target = target;
    this.nodes = new Map();
    this.nodeCounter = 0;
    this.producers = new Map();
    this.choicePins = new Map();
    this.flagPins = new Map();
    this.plannedStatus = new Map();
    this.plannedEvents = new Set();
    this.warnings = [];
    this.targetAccept = this.acceptProducer();
  }

  run(): DerivedHistory {
    for (const event of this.index.startEvents) this.ensureEvent(event.id);
    if (this.mode === 'available') this.planAvailable();
    else {
      this.acceptNodeId = this.ensureAccepted(this.questId, undefined, undefined);
      if (this.mode === 'ready') this.planReady();
    }
    const order = this.topologicalOrder();
    const state = replayPlanOrder(this, order);
    appendAutoWorldEvents(this, state);
    ensureVisibilityAndPassageEvents(this, state);
    settleAutoQuestEvents(this, state);
    fillIntakeCommands(this, state);
    return buildHistoryResult(this, state);
  }

  triggerMap(event: StoryEvent, state: HistoryState): string {
    return triggerMap(this, event, state);
  }

  recordPlacement(
    state: HistoryState,
    entity: { id: string; map: string; x: number; y: number; facing?: Facing; characterId?: string; actor?: string },
  ): void {
    recordPlacement(state, entity);
  }

  primaryAcceptorFor(questId: string, consumerEventId?: string): Producer | undefined {
    const quest = this.index.quests.get(questId);
    if (!quest) return undefined;
    const candidates = (this.index.acceptors.get(questId) ?? [])
      .filter(candidate => candidate.kind !== 'event'
        || (candidate.event!.id !== consumerEventId && !this.conditionConflicts(candidate.event!.condition)));
    if (quest.offerScript) {
      const offered = candidates.find(entry => entry.script === quest.offerScript);
      if (offered) return offered;
    }
    return candidates[0];
  }

  primaryReadyProducerFor(questId: string, consumerEventId?: string): Producer | undefined {
    const quest = this.index.quests.get(questId);
    if (!quest || quest.completion !== 'story') return undefined;
    const candidates = (this.index.readyProducers.get(questId) ?? [])
      .filter(candidate => candidate.kind !== 'event'
        || (candidate.event!.id !== consumerEventId && !this.conditionConflicts(candidate.event!.condition)));
    return candidates[0];
  }

  primaryCompleterFor(questId: string, consumerEventId?: string): Producer | undefined {
    const quest = this.index.quests.get(questId);
    if (!quest) return undefined;
    if (quest.completeScript && this.campaign.scripts[quest.completeScript]) {
      return { kind: 'script', script: quest.completeScript };
    }
    const candidates = (this.index.completers.get(questId) ?? [])
      .filter(candidate => candidate.kind !== 'event'
        || (candidate.event!.id !== consumerEventId && !this.conditionConflicts(candidate.event!.condition)));
    return candidates[0];
  }

  private commandsForProducer(producer: Producer | undefined): StoryCommand[] {
    if (!producer) return [];
    if (producer.kind === 'event' && producer.event) return this.index.events.get(producer.event.id)?.commands ?? [];
    if (producer.kind === 'script' && producer.script) return this.index.commandsByScript.get(producer.script) ?? [];
    return [];
  }

  private producerCompletesTarget(producer: Producer | undefined): boolean {
    return this.commandsForProducer(producer).some(
      cmd => cmd.type === 'quest' && 'quest' in cmd.command && cmd.command.quest === this.questId
        && (cmd.command.type === 'complete' || cmd.command.type === 'script-complete'),
    );
  }

  private conditionPresupposesTargetCompletion(
    condition: StoryCondition | undefined,
    visited: Set<string>,
    consumerEventId?: string,
    includeActive = true,
  ): boolean {
    if (!condition) return false;
    for (const ref of positiveQuestRefs(condition)) {
      if (ref.status !== 'accepted' && ref.status !== 'active' && ref.status !== 'ready'
        && ref.status !== 'completed' && ref.status !== 'settled') {
        continue;
      }
      if (this.questPresupposesTargetCompletion(ref.quest, ref.status, visited, consumerEventId, includeActive)) return true;
    }
    return false;
  }

  private questPresupposesTargetCompletion(
    questId: string,
    status: string,
    visited: Set<string>,
    consumerEventId?: string,
    includeActive = true,
  ): boolean {
    if (questId === this.questId) return includeActive || status === 'completed' || status === 'settled';
    const visitKey = `${questId}:${status}:${includeActive ? 1 : 0}`;
    if (visited.has(visitKey)) return false;
    visited.add(visitKey);
    const quest = this.index.quests.get(questId);
    if (quest?.availableWhen && this.conditionPresupposesTargetCompletion(quest.availableWhen, visited, consumerEventId, includeActive)) {
      return true;
    }
    const acceptor = this.primaryAcceptorFor(questId, consumerEventId);
    if (this.producerCompletesTarget(acceptor)) return true;
    if (acceptor?.kind === 'event' && this.conditionPresupposesTargetCompletion(acceptor.event?.condition, visited, acceptor.event?.id, includeActive)) {
      return true;
    }
    if (status === 'ready' || status === 'completed' || status === 'settled') {
      const readyProd = this.primaryReadyProducerFor(questId, consumerEventId);
      if (this.producerCompletesTarget(readyProd)) return true;
      if (readyProd?.kind === 'event' && this.conditionPresupposesTargetCompletion(readyProd.event?.condition, visited, readyProd.event?.id, includeActive)) {
        return true;
      }
    }
    if (status === 'completed' || status === 'settled') {
      const completer = this.primaryCompleterFor(questId, consumerEventId);
      if (this.producerCompletesTarget(completer)) return true;
      if (completer?.kind === 'event' && this.conditionPresupposesTargetCompletion(completer.event?.condition, visited, completer.event?.id, includeActive)) {
        return true;
      }
    }
    return false;
  }

  eventPresupposesTargetCompletion(event: StoryEvent | undefined, includeActive = true): boolean {
    if (!event) return false;
    if (this.producerCompletesTarget({ kind: 'event', event })) return true;
    if (!event.condition) return false;
    return this.conditionPresupposesTargetCompletion(event.condition, new Set(), event.id, includeActive);
  }

  private acceptProducer(): Producer | undefined {
    const candidates = this.index.acceptors.get(this.questId) ?? [];
    if (this.target.offerScript) {
      const offered = candidates.find(candidate => candidate.script === this.target.offerScript);
      if (offered) return offered;
    }
    return candidates.find(candidate => candidate.kind !== 'event' || !this.eventPresupposesTargetCompletion(candidate.event)) ?? candidates[0];
  }

  private planAvailable(): void {
    this.resolveCondition(this.target.availableWhen, undefined, undefined);
    const accept = this.targetAccept;
    if (!accept) return;
    if (accept.kind === 'event') {
      this.resolveCondition(accept.event!.condition, undefined, accept.event!.id);
      this.analyzeScriptCommands(accept.event!.script, accept.event!.id);
      const encEnemies = new Set<string>();
      for (const node of reachableNodes(this.campaign.scripts, this.index.nodes, accept.event!.script)) {
        if (node.exit.type === 'waitEncounter') for (const sp of node.exit.encounter.spawns) encEnemies.add(sp.enemyId);
        for (const cmd of node.commands) if (cmd.type === 'encounter') for (const sp of cmd.encounter.spawns) encEnemies.add(sp.enemyId);
      }
      if (encEnemies.size > 0) {
        for (const comp of this.index.completers.get(this.questId) ?? []) {
          if (comp.kind !== 'event' || !comp.event) continue;
          for (const ref of positiveQuestRefs(comp.event.condition)) {
            if (ref.quest === this.questId || this.plannedStatus.has(ref.quest)) continue;
            const peer = this.index.quests.get(ref.quest);
            if (peer?.goals.some(g => g.kind === 'defeat' && encEnemies.has(g.target))) {
              this.ensureAccepted(ref.quest, undefined, accept.event!.id);
            }
          }
        }
      }
    } else if (accept.script) {
      if (accept.after) this.ensureCompleted(accept.after, undefined, undefined);
      this.analyzeScriptCommands(accept.script, undefined);
    }
  }

  private planReady(): void {
    if (this.target.completion === 'talk') return;
    if (this.target.completion === 'all') {
      this.ensureReady(this.questId, undefined, undefined);
      this.addActiveBeats();
      return;
    }
    const readyProducers = this.index.readyProducers.get(this.questId) ?? [];
    if (readyProducers.length) {
      this.ensureReady(this.questId, undefined, undefined);
      this.addActiveBeats();
      return;
    }
    const completers = this.index.completers.get(this.questId) ?? [];
    const completer = completers.find(candidate => candidate.event?.id !== this.targetAccept?.event?.id);
    if (completer?.kind === 'event') this.resolveCondition(completer.event!.condition, undefined, completer.event!.id);
    else if (completer?.kind === 'script') this.analyzeScriptCommands(completer.script!, undefined);
    this.ensureReady(this.questId, undefined, undefined, true);
    this.addActiveBeats();
  }

  private addActiveBeats(): void {
    if (this.mode !== 'ready') return;
    const acceptId = this.acceptNodeId;
    if (!acceptId) return;
    let previous = acceptId;
    for (const info of this.index.eventOrder) {
      const event = info.event;
      if (event.repeat || event.id === this.targetAccept?.event?.id) continue;
      if (!simpleActiveBeat(event.condition, this.questId)) continue;
      const node = this.ensureEvent(event.id, true);
      if (!node) continue;
      this.edge(previous, node.id);
      previous = node.id;
    }
    const ready = this.producers.get(this.questId + ':ready');
    if (ready && ready !== previous) this.edge(previous, ready);
  }

  private analyzeScriptCommands(script: string, consumerEventId: string | undefined, consumerNodeId?: string): void {
    const seen = new Set<string>();
    const stack: StoryNodeRef[] = [];
    let cursor: StoryNodeRef | undefined = { script, node: this.campaign.scripts[script].entry };
    for (let count = 0; cursor; count++) {
      if (count >= MAX_WALK_NODES) { this.warnings.push('接取脚本未结束：' + script); break; }
      const key = cursor.script + '/' + cursor.node;
      if (seen.has(key)) { this.warnings.push('接取脚本出现循环：' + key); break; }
      seen.add(key);
      const node: StoryNode | undefined = this.index.nodes.get(cursor.script)?.get(cursor.node);
      if (!node) { this.warnings.push('接取脚本节点缺失：' + key); break; }
      for (const command of node.commands) {
        if (command.type !== 'quest' || !('quest' in command.command)) continue;
        const id = command.command.quest;
        if (id === this.questId) {
          if (command.command.type === 'accept') this.markPlannedAccepted(id);
          continue;
        }
        if (command.command.type === 'complete') {
          this.ensureReady(id, consumerNodeId, consumerEventId);
          this.plannedStatus.set(id, 'completed');
        } else if (command.command.type === 'script-complete') {
          this.ensureAccepted(id, consumerNodeId, consumerEventId);
          this.plannedStatus.set(id, 'completed');
        } else if (command.command.type === 'script-ready') {
          this.ensureAccepted(id, consumerNodeId, consumerEventId);
          this.plannedStatus.set(id, 'ready');
        } else if (command.command.type === 'accept') {
          this.resolveCondition(this.index.quests.get(id)?.availableWhen, consumerNodeId, consumerEventId);
          this.markPlannedAccepted(id);
        }
      }
      const exit: StoryNode['exit'] = node.exit;
      switch (exit.type) {
        case 'next': cursor = exit.target; break;
        case 'call': stack.push(exit.then); cursor = exit.target; break;
        case 'branch': cursor = this.plannedConditionHolds(exit.condition) ? exit.then : exit.otherwise; break;
        case 'choice': {
          const pinned = this.choicePins.get(exit.choice);
          const value = pinned && exit.cases[pinned] ? pinned : Object.keys(exit.cases)[0];
          cursor = value ? exit.cases[value] : exit.otherwise;
          break;
        }
        case 'waitEncounter': cursor = exit.outcomes.won ?? Object.values(exit.outcomes)[0]; break;
        case 'end': cursor = stack.pop(); break;
        case 'defer': cursor = undefined; break;
      }
    }
  }

  private plannedConditionHolds(condition: StoryCondition | undefined): boolean {
    return evaluateStoryCondition(condition, {
      questStatus: id => this.plannedStatus.get(id) ?? 'available',
      questCompletedCycles: id => this.plannedStatus.get(id) === 'completed' ? 1 : 0,
      eventStatus: id => this.plannedEvents.has(id) ? 'completed' : 'idle',
      choice: id => this.choicePins.get(id),
      flag: id => this.flagPins.get(id) ?? false,
      world: () => undefined,
    });
  }

  conditionConflicts(condition: StoryCondition | undefined): boolean {
    if (!condition) return false;
    switch (condition.type) {
      case 'all': return condition.conditions.some(child => this.conditionConflicts(child));
      case 'any': return condition.conditions.every(child => this.conditionConflicts(child));
      case 'not': return false;
      case 'choice': {
        const target = this.targetChoiceValues.get(condition.choice);
        if (target !== undefined) return target !== condition.value;
        const pinned = this.choicePins.get(condition.choice);
        return pinned !== undefined && pinned !== condition.value;
      }
      default: return false;
    }
  }

  private resolveCondition(
    condition: StoryCondition | undefined,
    consumerNodeId: string | undefined,
    consumerEventId: string | undefined,
  ): void {
    if (!condition) return;
    switch (condition.type) {
      case 'always': return;
      case 'all': for (const child of condition.conditions) this.resolveCondition(child, consumerNodeId, consumerEventId); return;
      case 'any': {
        const branch = condition.conditions.find(child => this.satisfiable(child)) ?? condition.conditions[0];
        if (branch) this.resolveCondition(branch, consumerNodeId, consumerEventId);
        return;
      }
      case 'not': this.resolveNegative(condition.condition); return;
      case 'quest': {
        if (condition.status === 'accepted' || condition.status === 'active') this.ensureAccepted(condition.quest, consumerNodeId, consumerEventId);
        else if (condition.status === 'ready') this.ensureReady(condition.quest, consumerNodeId, consumerEventId);
        else if (condition.status === 'completed' || condition.status === 'settled') this.ensureCompleted(condition.quest, consumerNodeId, consumerEventId);
        return;
      }
      case 'event': if (condition.status === 'completed') this.ensureEvent(condition.event, false, consumerNodeId); return;
      case 'choice': this.ensureChoice(condition.choice, condition.value, consumerNodeId, consumerEventId); return;
      case 'flag': this.flagPins.set(condition.flag, condition.value ?? true); return;
      case 'world': this.warnings.push('不支持世界条件：' + condition.key); return;
    }
  }

  private resolveNegative(condition: StoryCondition): void {
    if (condition.type === 'flag') { this.flagPins.set(condition.flag, !(condition.value ?? true)); return; }
    if (condition.type === 'quest') {
      const produced = this.producers.get(condition.quest + ':accepted');
      if (produced && (condition.status === 'accepted' || condition.status === 'active')) {
        this.warnings.push('否定条件与历史冲突：' + condition.quest + ' 已接取');
      }
      return;
    }
    if (condition.type === 'event') {
      if (this.nodes.has('event:' + condition.event)) this.warnings.push('否定条件与历史冲突：' + condition.event + ' 已进入历史');
      return;
    }
    this.warnings.push('无法处理的否定条件：' + condition.type);
  }

  private satisfiable(condition: StoryCondition | undefined): boolean {
    if (!condition) return true;
    switch (condition.type) {
      case 'always': return condition.value;
      case 'all': return condition.conditions.every(child => this.satisfiable(child));
      case 'any': return condition.conditions.some(child => this.satisfiable(child));
      case 'not': case 'quest': case 'choice': case 'flag': return true;
      case 'event': return this.index.events.has(condition.event);
      case 'world': return false;
    }
    return false;
  }

  private wouldCycle(fromId: string, toId: string | undefined): boolean {
    if (!toId) return false;
    if (fromId === toId || this.resolvingNodes.has(fromId)) return true;
    const seen = new Set<string>();
    const stack = [fromId];
    while (stack.length) {
      const current = stack.pop()!;
      if (current === toId) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      const node = this.nodes.get(current);
      if (!node) continue;
      for (const dep of node.deps) stack.push(dep);
    }
    return false;
  }

  private eventBlockedForHistory(event: StoryEvent | undefined): boolean {
    if (!event) return false;
    if (event.id === this.targetAccept?.event?.id) return this.mode === 'available';
    return this.eventPresupposesTargetCompletion(event, this.mode !== 'ready');
  }

  private ensureChoice(
    choice: string,
    value: string,
    consumerNodeId: string | undefined,
    consumerEventId: string | undefined,
  ): void {
    const targetValue = this.targetChoiceValues.get(choice);
    if (targetValue !== undefined) {
      if (targetValue !== value) this.warnings.push('选择值冲突：' + choice + ' 目标要求 ' + targetValue + '，前置要求 ' + value);
      return;
    }
    const pinned = this.choicePins.get(choice);
    if (pinned && pinned !== value) this.warnings.push('选择值冲突：' + choice + ' 需要 ' + pinned + ' 和 ' + value);
    this.choicePins.set(choice, value);
    if (consumerEventId && consumerEventId === this.targetAccept?.event?.id) {
      this.targetChoiceNames.add(choice);
      this.targetChoiceValues.set(choice, value);
      return;
    }
    this.prerequisiteChoiceNames.add(choice);
    if (this.choiceResolving.has(choice)) return;
    const writers = (this.index.choiceWriters.get(choice) ?? []).filter(writer => {
      if (!writer.values.includes(value) || writer.eventId === consumerEventId) return false;
      const ev = this.index.events.get(writer.eventId)?.event;
      if (!ev || this.conditionConflicts(ev.condition) || this.eventBlockedForHistory(ev)) return false;
      return !this.wouldCycle('event:' + writer.eventId, consumerNodeId);
    });
    if (!writers.length) return;
    this.choiceResolving.add(choice);
    try { this.ensureEvent(writers[0].eventId, false, consumerNodeId); }
    finally { this.choiceResolving.delete(choice); }
  }

  private ensureEvent(eventId: string, optional = false, consumerNodeId?: string): PlanNode | undefined {
    const info = this.index.events.get(eventId);
    if (this.mode === 'available' && eventId === this.targetAccept?.event?.id) return undefined;
    if (info && this.eventBlockedForHistory(info.event)) return undefined;
    const id = 'event:' + eventId;
    let node = this.nodes.get(id);
    if (!node) {
      if (!info) { this.warnings.push('缺少事件：' + eventId); return undefined; }
      if (this.conditionConflicts(info.event.condition)) {
        this.warnings.push('事件条件与已固定选择冲突：' + eventId);
        return undefined;
      }
      node = { id, kind: 'event', order: info.index, event: info.event, optional, deps: new Set() };
      this.nodes.set(id, node);
      this.plannedEvents.add(eventId);
      this.resolvingNodes.add(id);
      try {
        this.resolveCondition(info.event.condition, id, eventId);
        this.analyzeScriptCommands(info.event.script, eventId, id);
      } finally { this.resolvingNodes.delete(id); }
    } else if (!optional) node.optional = false;
    if (consumerNodeId) this.edge(id, consumerNodeId);
    return node;
  }

  private ensureScript(
    script: string,
    producerOf: 'accepted' | 'ready' | 'completed',
    questId: string,
    consumerNodeId?: string,
  ): PlanNode | undefined {
    if (!this.campaign.scripts[script]) { this.warnings.push('缺少脚本：' + script); return undefined; }
    const id = 'script:' + script + ':' + producerOf + ':' + questId;
    let node = this.nodes.get(id);
    if (!node) {
      node = { id, kind: 'script', order: Number.MAX_SAFE_INTEGER - 4, script, quest: questId, optional: false, deps: new Set() };
      this.nodes.set(id, node);
      this.resolvingNodes.add(id);
      try { this.analyzeScriptCommands(script, undefined, id); }
      finally { this.resolvingNodes.delete(id); }
    }
    if (consumerNodeId) this.edge(id, consumerNodeId);
    return node;
  }

  private ensureAccepted(questId: string, consumerNodeId?: string, consumerEventId?: string): string | undefined {
    if (questId === this.questId && this.mode === 'available') return undefined;
    const key = questId + ':accepted';
    const existing = this.producers.get(key);
    if (existing) {
      this.markPlannedAccepted(questId);
      if (consumerNodeId && !this.wouldCycle(existing, consumerNodeId)) this.edge(existing, consumerNodeId);
      return existing;
    }
    const quest = this.index.quests.get(questId);
    if (!quest) { this.warnings.push('缺少任务：' + questId); return undefined; }
    const candidates = (this.index.acceptors.get(questId) ?? []).filter(candidate => {
      if (candidate.kind !== 'event') return true;
      const ev = candidate.event!;
      if (ev.id === consumerEventId || this.conditionConflicts(ev.condition) || this.eventBlockedForHistory(ev)) return false;
      return !this.wouldCycle('event:' + ev.id, consumerNodeId);
    });
    const candidate = quest.offerScript ? candidates.find(entry => entry.script === quest.offerScript) ?? candidates[0] : candidates[0];
    let node: PlanNode | undefined;
    if (candidate?.kind === 'event') {
      this.producers.set(key, 'event:' + candidate.event!.id);
      node = this.ensureEvent(candidate.event!.id);
    } else if (candidate?.script) {
      this.producers.set(key, 'script:' + candidate.script + ':accepted:' + questId);
      node = this.ensureScript(candidate.script, 'accepted', questId);
      if (node) {
        this.resolvingNodes.add(node.id);
        try {
          if (candidate.after) this.ensureCompleted(candidate.after, node.id, undefined);
          this.resolveCondition(quest.availableWhen, node.id, undefined);
        } finally { this.resolvingNodes.delete(node.id); }
      }
    }
    if (!node) {
      node = this.synthetic('accept', questId);
      this.producers.set(key, node.id);
      this.resolveCondition(quest.availableWhen, node.id, undefined);
    }
    this.markPlannedAccepted(questId);
    if (consumerNodeId) this.edge(node.id, consumerNodeId);
    return node.id;
  }

  private markPlannedAccepted(questId: string): void {
    const quest = this.index.quests.get(questId);
    this.plannedStatus.set(questId, quest?.completion === 'talk' ? 'ready' : 'active');
  }

  private ensureReady(questId: string, consumerNodeId?: string, consumerEventId?: string, forceSynthetic = false): string | undefined {
    const key = questId + ':ready';
    const existing = this.producers.get(key);
    if (existing) {
      this.plannedStatus.set(questId, 'ready');
      if (consumerNodeId && !this.wouldCycle(existing, consumerNodeId)) this.edge(existing, consumerNodeId);
      return existing;
    }
    const accept = this.ensureAccepted(questId, undefined, consumerEventId);
    const quest = this.index.quests.get(questId);
    if (!quest || !accept) return accept;
    if (quest.completion === 'talk') {
      this.producers.set(key, accept);
      this.plannedStatus.set(questId, 'ready');
      if (consumerNodeId && !this.wouldCycle(accept, consumerNodeId)) this.edge(accept, consumerNodeId);
      return accept;
    }
    if (!forceSynthetic && quest.completion === 'story') {
      const candidates = (this.index.readyProducers.get(questId) ?? []).filter(candidate => {
        if (candidate.kind !== 'event') return true;
        const ev = candidate.event!;
        if (ev.id === consumerEventId || this.conditionConflicts(ev.condition) || this.eventBlockedForHistory(ev)) return false;
        return !this.wouldCycle('event:' + ev.id, consumerNodeId);
      });
      const candidate = candidates[0];
      if (candidate) {
        if (candidate.kind === 'event') this.producers.set(key, 'event:' + candidate.event!.id);
        else this.producers.set(key, 'script:' + candidate.script + ':ready:' + questId);
        const node = candidate.kind === 'event' ? this.ensureEvent(candidate.event!.id) : this.ensureScript(candidate.script!, 'ready', questId);
        if (node) {
          this.edge(accept, node.id);
          this.plannedStatus.set(questId, 'ready');
          if (consumerNodeId) this.edge(node.id, consumerNodeId);
          return node.id;
        }
      }
    }
    const node = this.synthetic('ready', questId);
    this.edge(accept, node.id);
    this.producers.set(key, node.id);
    this.plannedStatus.set(questId, 'ready');
    if (consumerNodeId) this.edge(node.id, consumerNodeId);
    return node.id;
  }

  private ensureCompleted(questId: string, consumerNodeId?: string, consumerEventId?: string): string | undefined {
    const key = questId + ':completed';
    const existing = this.producers.get(key);
    if (existing) {
      this.plannedStatus.set(questId, 'completed');
      if (consumerNodeId && !this.wouldCycle(existing, consumerNodeId)) this.edge(existing, consumerNodeId);
      return existing;
    }
    const quest = this.index.quests.get(questId);
    if (!quest) { this.warnings.push('缺少任务：' + questId); return undefined; }
    const accept = this.ensureAccepted(questId, undefined, consumerEventId);
    if (!accept) return undefined;
    const candidates = (this.index.completers.get(questId) ?? []).filter(candidate => {
      if (candidate.kind !== 'event') return true;
      const ev = candidate.event!;
      if (ev.id === consumerEventId || this.conditionConflicts(ev.condition) || this.eventBlockedForHistory(ev)) return false;
      return !this.wouldCycle('event:' + ev.id, consumerNodeId);
    });
    const explicit = quest.completeScript && this.campaign.scripts[quest.completeScript]
      ? { kind: 'script' as const, script: quest.completeScript } : undefined;
    const candidate = explicit ?? candidates[0];
    if (candidate) {
      if (candidate.kind === 'event') this.producers.set(key, 'event:' + candidate.event!.id);
      else this.producers.set(key, 'script:' + candidate.script + ':completed:' + questId);
      const node = candidate.kind === 'event' ? this.ensureEvent(candidate.event!.id) : this.ensureScript(candidate.script!, 'completed', questId);
      if (node) {
        this.edge(accept, node.id);
        this.plannedStatus.set(questId, 'completed');
        if (consumerNodeId) this.edge(node.id, consumerNodeId);
        return node.id;
      }
    }
    const ready = this.ensureReady(questId, undefined, consumerEventId, true);
    const node = this.synthetic('deliver', questId);
    if (ready) this.edge(ready, node.id); else this.edge(accept, node.id);
    this.producers.set(key, node.id);
    this.plannedStatus.set(questId, 'completed');
    if (consumerNodeId) this.edge(node.id, consumerNodeId);
    return node.id;
  }

  private synthetic(kind: 'accept' | 'ready' | 'deliver', questId: string): PlanNode {
    const id = 'synth:' + kind + ':' + questId + ':' + (++this.nodeCounter);
    const node: PlanNode = { id, kind, order: Number.MAX_SAFE_INTEGER - 3 + this.nodeCounter / 1000, quest: questId, optional: false, deps: new Set() };
    this.nodes.set(id, node);
    return node;
  }

  private edge(from: string, to: string | undefined): void {
    if (!to || from === to) return;
    const node = this.nodes.get(to);
    if (node) node.deps.add(from);
  }

  private topologicalOrder(): PlanNode[] {
    const remaining = new Map<string, Set<string>>();
    for (const [id, node] of this.nodes) remaining.set(id, new Set(node.deps));
    for (const deps of remaining.values()) for (const dep of [...deps]) if (!this.nodes.has(dep)) deps.delete(dep);
    const result: PlanNode[] = [];
    const ready: PlanNode[] = [];
    const pushReady = (node: PlanNode) => {
      ready.push(node);
      ready.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    };
    for (const [id, deps] of remaining) if (!deps.size) pushReady(this.nodes.get(id)!);
    while (ready.length) {
      const node = ready.shift()!;
      result.push(node);
      remaining.delete(node.id);
      for (const [id, deps] of remaining) if (deps.delete(node.id) && !deps.size) pushReady(this.nodes.get(id)!);
    }
    if (remaining.size) {
      this.warnings.push('历史依赖存在环，已按内容顺序处理：' + [...remaining.keys()].slice(0, 6).join('、'));
      const rest = [...remaining.keys()].map(id => this.nodes.get(id)!).sort((left, right) => left.order - right.order);
      result.push(...rest);
    }
    return result;
  }
}
