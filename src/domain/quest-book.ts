import type { QuestGroupDefinition, QuestReward, QuestRewardReceipt, QuestStatus } from './content.ts';
import { evaluateStoryCondition, storyConditionReferences, type StoryCondition, type StoryConditionContext } from './story-condition.ts';
import { moneyGain } from './economy.ts';

export const ACCEPTED_QUEST_STATUSES: readonly QuestStatus[] = ['active', 'ready', 'completed'];

export function sideQuestIds(groups: readonly QuestGroupDefinition[]): ReadonlySet<string> {
  return new Set(groups.filter(group => group.kind === 'side').flatMap(group => group.questIds));
}

export function questInJournal(definition: QuestRules): boolean {
  return definition.journal !== false && definition.completion !== 'internal';
}

interface QuestItemAmount { item: string; quantity: number }
interface QuestHandoverItem extends QuestItemAmount { removal?: 'quantity' | 'all-matching' }
export interface QuestGoal {
  id: string;
  kind: 'talk' | 'item' | 'interact' | 'defeat' | 'recruit';
  target: string;
  characterId?: string;
  quantity: number;
  label?: string;
}
/** QuestDefinition adds presentation fields to this single set of domain rules. */
export interface QuestRules {
  id: string;
  goals: QuestGoal[];
  availableWhen?: StoryCondition;
  completion: 'talk' | 'all' | 'story' | 'internal';
  /** 对象交互交给此剧情事件；完成状态由剧情命令提交。 */
  interactionEvent?: string;
  /** 缺省 true；false 表示日志外任务：不进任务日志，也不弹任务面板与任务提示。 */
  journal?: boolean;
  repeat?: boolean;
  onAcceptItems?: QuestItemAmount[];
  handoverItems?: QuestHandoverItem[];
  rewards?: QuestReward;
  itemCompletion?: 'all' | 'equipped-item-shortcut';
}
export interface QuestContext extends StoryConditionContext {
  itemCount(item: string): number;
  equippedItemCount?(item: string): number;
  classId?: string;
}
export interface QuestProgress {
  status: QuestStatus;
  cycle: number;
  completedCycles: number;
  goals: Record<string, number>;
}
const QUEST_BOOK_STATE_VERSION = 5;
export interface QuestBookState {
  version: typeof QUEST_BOOK_STATE_VERSION;
  quests: [string, QuestProgress][];
  /** 接取时追加，完成或重置时由尾项补位；包含进行中与待交付任务。 */
  runningQuestIds: string[];
  /** Each producer emits facts in ascending order; history takes one number per producer. */
  factSequences: [string, number][];
}
export interface QuestFact {
  kind: 'talk' | 'interact' | 'defeat' | 'recruit';
  target: string;
  characterId?: string;
  quantity?: number;
  occurrence: { source: string; sequence: number };
}
export type QuestCommand =
  | { type: 'accept'; quest: string; cycle?: number; source?: 'interaction' | 'script' }
  | { type: 'complete' | 'script-ready' | 'script-complete' | 'reset'; quest: string; cycle?: number }
  | { type: 'fact'; fact: QuestFact }
  /** 重置所有已接取的支线任务，收回其交付物。 */
  | { type: 'reset-side-quests' }
  | { type: 'refresh' };
export interface QuestSettlement { quest: string; cycle: number; reward: QuestRewardReceipt }
interface QuestPlan {
  readonly baseRevision: number;
  readonly changed: boolean;
  readonly nextState: QuestBookState;
  readonly itemGrants: readonly QuestItemAmount[];
  readonly itemRemovals: readonly QuestItemAmount[];
  readonly rewards: readonly QuestSettlement[];
}
interface QuestRestorePlan { readonly baseRevision: number; readonly nextState: QuestBookState }
interface QuestPlanContext {
  readonly definitions: ReadonlyMap<string, QuestRules>;
  readonly questDependents: ReadonlyMap<string, ReadonlySet<string>>;
  readonly sideQuests: ReadonlySet<string>;
  readonly context: QuestContext;
  readonly view: QuestEvaluationView;
  readonly states: Map<string, QuestProgress>;
  readonly runningIds: string[];
  readonly factSequences: Map<string, number>;
  readonly grants: Map<string, number>;
  readonly removals: Map<string, number>;
  readonly balances: Map<string, number>;
  readonly rewards: QuestSettlement[];
  readonly write: (id: string, patch: Partial<QuestProgress>) => void;
  readonly removeRunning: (id: string) => void;
  readonly count: (item: string) => number;
  readonly add: (map: Map<string, number>, item: string, quantity: number) => void;
  readonly grant: (item: string, quantity: number) => void;
  readonly refreshAll: () => void;
  readonly refreshAffected: (seed: Iterable<string>, flags?: QuestRefreshFlags) => void;
  readonly refreshQuest: (id: string, flags?: QuestRefreshFlags) => void;
  readonly settle: (quest: QuestRules, state: QuestProgress) => void;
}

function applyFactCommand(ctx: QuestPlanContext, fact: QuestFact): void {
  const { source, sequence } = fact.occurrence;
  if (!source || !fact.target) throw new Error('任务事实缺少来源或目标');
  integer(sequence, 1, '事实序号');
  integer(fact.quantity ?? 1, 1, '事实数量');
  if (sequence <= (ctx.factSequences.get(source) ?? 0)) return;
  ctx.factSequences.set(source, sequence);
  const affected = new Set<string>();
  for (const id of ctx.runningIds) {
    const quest = ctx.definitions.get(id), state = ctx.states.get(id);
    if (!quest || !state || state.status !== 'active' || quest.completion !== 'all') continue;
    let goals = state.goals;
    for (const goal of quest.goals) if (goal.kind === fact.kind && (fact.characterId !== undefined && goal.characterId !== undefined
      ? goal.characterId === fact.characterId : goal.target === fact.target)) {
      const value = Math.min(goal.quantity, goals[goal.id] + (fact.quantity ?? 1));
      if (goals[goal.id] === value) continue;
      if (goals === state.goals) goals = { ...goals };
      goals[goal.id] = value;
    }
    if (goals !== state.goals) { ctx.write(id, { goals }); affected.add(id); }
  }
  if (affected.size) ctx.refreshAffected(affected);
}

function resetSideQuestsCommand(ctx: QuestPlanContext, withDependents: (ids: Iterable<string>) => string[]): void {
  const affected = new Set<string>();
  for (let index = 0; index < ctx.runningIds.length;) {
    const id = ctx.runningIds[index];
    if (!ctx.sideQuests.has(id)) { index++; continue; }
    const quest = ctx.definitions.get(id)!, state = ctx.states.get(id)!;
    for (const item of quest.handoverItems ?? []) {
      const held = ctx.count(item.item);
      const quantity = item.removal === 'all-matching' ? held : Math.min(held, item.quantity);
      if (!quantity) continue;
      ctx.balances.set(item.item, held - quantity); ctx.add(ctx.removals, item.item, quantity);
    }
    integer(state.cycle + 1, 0, '任务周期');
    ctx.write(id, { cycle: state.cycle + 1, status: 'locked', goals: initialProgress(quest).goals });
    ctx.removeRunning(id);
    affected.add(id);
  }
  if (affected.size) ctx.refreshAffected(withDependents(affected), { items: true });
}

function withQuestDependents(questDependents: ReadonlyMap<string, ReadonlySet<string>>, ids: Iterable<string>): string[] {
  const seed = new Set(ids);
  for (const id of seed) for (const dependent of questDependents.get(id) ?? []) seed.add(dependent);
  return [...seed];
}

function runSingleQuestCommand(
  ctx: QuestPlanContext,
  action: Exclude<QuestCommand, { type: 'refresh' | 'fact' | 'reset-side-quests' }>,
  quest: QuestRules,
  state: QuestProgress,
): void {
  switch (action.type) {
    case 'accept': {
      if (quest.completion === 'internal' && action.source !== 'script') throw new Error('内部任务只能由剧情授予');
      if (state.status === 'active') break;
      if (state.status === 'ready') { ctx.write(quest.id, { status: 'active' }); break; }
      const goals = state.status === 'completed' ? initialProgress(quest).goals : state.goals;
      if (state.status !== 'completed' && state.status !== 'available'
        && !(quest.completion === 'internal' && action.source === 'script' && state.status === 'locked'))
        throw new Error('任务尚不可接取');
      const cycle = state.cycle + (state.status === 'completed' ? 1 : 0);
      integer(cycle, 0, '任务周期');
      ctx.write(quest.id, { status: 'active', goals, cycle });
      if (!ctx.runningIds.includes(quest.id)) ctx.runningIds.push(quest.id);
      for (const item of quest.onAcceptItems ?? []) ctx.grant(item.item, item.quantity);
      if (quest.completion === 'talk') ctx.write(quest.id, { status: 'ready' });
      break;
    }
    case 'complete':
      if (quest.interactionEvent) throw new Error('任务由剧情事件处理交互与结算');
      if (state.status !== 'ready') throw new Error('任务目标尚未达成');
      ctx.settle(quest, state); break;
    case 'script-ready': {
      if (state.status === 'ready') break;
      if (quest.completion === 'all') throw new Error('常规任务通过目标进度达成');
      const started = !['active', 'ready'].includes(state.status);
      const goals = started ? initialProgress(quest).goals : state.goals;
      if (started && !ctx.runningIds.includes(quest.id)) ctx.runningIds.push(quest.id);
      const cycle = state.cycle + (state.status === 'completed' ? 1 : 0);
      integer(cycle, 0, '任务周期');
      ctx.write(quest.id, { status: 'ready', goals, cycle }); break;
    }
    case 'script-complete':
      if (state.status === 'completed') break;
      ctx.settle(quest, state); break;
    case 'reset': integer(state.cycle + 1, 0, '任务周期');
      ctx.write(quest.id, { cycle: state.cycle + 1, status: 'locked', goals: initialProgress(quest).goals });
      ctx.removeRunning(quest.id); break;
  }
  ctx.refreshQuest(quest.id, action.type === 'accept' || action.type === 'complete' || action.type === 'script-complete'
    ? { items: true } : {});
}

/** 批次回滚基线：仅记录不可变状态根，无需复制条目。 */
export interface QuestBookCheckpoint {
  readonly states: ReadonlyMap<string, QuestProgress>;
  readonly runningIds: readonly string[];
  readonly factSequences: ReadonlyMap<string, number>;
}

interface QuestRefreshChanges {
  /** 变化的条件键，格式见 `conditionKey`（`quest:`、`event:`、`choice:`、`flag:`、`world:`）。 */
  keys?: Iterable<string>;
  /** 背包修订号变了：进行中任务的物品目标要重算。 */
  bagChanged?: boolean;
  /** 操控角色变了：装备判定捷径要按新的操控角色重算。 */
  ownerChanged?: boolean;
}
interface QuestRefreshFlags { items?: boolean; equipped?: boolean }
interface QuestEvaluationView {
  conditionContext: StoryConditionContext;
  itemCount(item: string): number;
  equippedItemCount?(item: string): number;
  /** 剧情跳转期间强制保持可接取的任务；不参与状态快照。 */
  forcedAvailable?: ReadonlySet<string>;
  /** 剧情跳转期间强制钉住的完整任务进度；优先于普通的可用/完成度重算。 */
  forcedProgress?: ReadonlyMap<string, QuestProgress>;
}
function integer(value: number, minimum: number, description: string): void {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${description}无效`);
}
const EMPTY_IDS: ReadonlySet<string> = new Set();
/** 重算一条任务的可接取状态与物品目标（全量刷新、增量刷新及 plan 共用）。 */
function evaluateProgress(quest: QuestRules, state: QuestProgress, view: QuestEvaluationView): QuestProgress {
  const forced = view.forcedProgress?.get(quest.id);
  if (forced) return forced;
  const available = quest.completion !== 'internal'
    && (evaluateStoryCondition(quest.availableWhen, view.conditionContext) || view.forcedAvailable?.has(quest.id) === true);
  // 只有「可接取 ⇄ 锁定」会翻转；已接取任务不会因条件失效退回。
  let status = state.status;
  if (status === 'available' && !available) status = 'locked';
  else if (status === 'locked' && available) status = 'available';
  let goals = state.goals;
  if (['active', 'ready'].includes(status) && quest.completion === 'all') {
    for (const goal of quest.goals) if (goal.kind === 'item') {
      const value = Math.min(goal.quantity, view.itemCount(goal.target));
      if (goals[goal.id] === value) continue;
      if (goals === state.goals) goals = { ...goals };
      goals[goal.id] = value;
    }
    let ready = true;
    for (const goal of quest.goals) {
      if (goals[goal.id] >= goal.quantity) continue;
      if (goal.kind === 'item' && quest.itemCompletion === 'equipped-item-shortcut' && (view.equippedItemCount?.(goal.target) ?? 0) > 0) break;
      ready = false; break;
    }
    status = ready ? 'ready' : 'active';
  }
  if (status === state.status && goals === state.goals) return state;
  return frozenProgress({ ...state, status, goals });
}
/** 冻结进度以支持写时复制，未改动条目可跨批次按引用共享。 */
function frozenProgress(progress: QuestProgress): QuestProgress {
  return Object.freeze({ ...progress, goals: Object.freeze({ ...progress.goals }) });
}
function initialProgress(quest: QuestRules): QuestProgress {
  return frozenProgress({ status: 'locked', cycle: 0, completedCycles: 0, goals: Object.fromEntries(quest.goals.map(goal => [goal.id, 0])) });
}
function sameProgress(a: Readonly<QuestProgress>, b: Readonly<QuestProgress>): boolean {
  if (a === b) return true;
  if (a.status !== b.status || a.cycle !== b.cycle || a.completedCycles !== b.completedCycles) return false;
  const keys = Object.keys(a.goals);
  return keys.length === Object.keys(b.goals).length && keys.every(key => a.goals[key] === b.goals[key]);
}
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
function sameNumbers(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}
interface PlanEntry {
  states: Map<string, QuestProgress>;
  runningIds: string[];
  factSequences: Map<string, number>;
  changed: boolean;
  progressChanged: boolean;
  releasedForced: string[];
  snapshot?: QuestBookState;
}
/** 递归冻结；依赖“自底向上先冻子对象再冻父对象”的不变量短路。 */
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    if (Object.isFrozen(value)) return value;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

interface PreparedDefinitions {
  definitions: ReadonlyMap<string, QuestRules>;
  conditionUsers: ReadonlyMap<string, ReadonlySet<string>>;
  dependents: ReadonlyMap<string, ReadonlySet<string>>;
}
const definitionCache = new WeakMap<readonly QuestRules[], PreparedDefinitions>();

/** 克隆、深冻结并校验任务定义，按内容数组身份缓存。 */
function preparedDefinitions(definitions: readonly QuestRules[]): PreparedDefinitions {
  const cached = definitionCache.get(definitions);
  if (cached) return cached;
  const prepared = new Map(definitions.map(quest => [quest.id, freeze(structuredClone(quest))]));
  if (prepared.size !== definitions.length) throw new Error('任务标识重复');
  for (const quest of prepared.values()) {
    if (!quest.id) throw new Error('任务标识为空');
    if (new Set(quest.goals.map(goal => goal.id)).size !== quest.goals.length) throw new Error(`任务 ${quest.id} 目标标识重复`);
    if (quest.completion === 'all' && !quest.goals.length) throw new Error(`任务 ${quest.id} 缺少完成目标`);
    if (quest.itemCompletion === 'equipped-item-shortcut' && (quest.completion !== 'all' || quest.goals.some(goal => goal.kind !== 'item')))
      throw new Error('装备判定捷径只适用于物品目标任务');
    if (quest.completion === 'talk' && quest.goals.length) throw new Error('对话任务的说明对象应放在 descriptionTargets');
    for (const goal of quest.goals) {
      if (!goal.id || !goal.target) throw new Error(`任务 ${quest.id} 目标标识为空`);
      integer(goal.quantity, 1, '目标数量');
    }
    for (const item of [...quest.onAcceptItems ?? [], ...quest.handoverItems ?? [], ...quest.rewards?.items ?? []]) {
      if (!item.item) throw new Error('物品标识为空');
      integer(item.quantity, 1, '物品数量');
    }
    if (quest.rewards) { integer(quest.rewards.experience, 0, '经验奖励'); integer(quest.rewards.money, 0, '金币奖励'); }
    for (const referenced of storyConditionReferences(quest.availableWhen).quests)
      if (!prepared.has(referenced)) throw new Error(`任务 ${quest.id} 引用未知任务 ${referenced}`);
  }
  const conditionUsers = new Map<string, Set<string>>(), dependents = new Map<string, Set<string>>();
  const addUser = (key: string, id: string): void => {
    const users = conditionUsers.get(key);
    if (users) users.add(id); else conditionUsers.set(key, new Set([id]));
  };
  const addDependent = (prerequisite: string, id: string): void => {
    const users = dependents.get(prerequisite);
    if (users) users.add(id); else dependents.set(prerequisite, new Set([id]));
  };
  for (const quest of prepared.values()) {
    const references = storyConditionReferences(quest.availableWhen);
    for (const id of references.quests) { addUser(`quest:${id}`, quest.id); addDependent(id, quest.id); }
    for (const id of references.events) addUser(`event:${id}`, quest.id);
    for (const id of references.choices) addUser(`choice:${id}`, quest.id);
    for (const id of references.flags) addUser(`flag:${id}`, quest.id);
    for (const key of references.world) addUser(`world:${key}`, quest.id);
  }
  const result: PreparedDefinitions = { definitions: prepared, conditionUsers, dependents };
  definitionCache.set(definitions, result);
  return result;
}

export class QuestBook {
  private readonly definitions: ReadonlyMap<string, QuestRules>;
  private readonly conditionUsers: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly questDependents: ReadonlyMap<string, ReadonlySet<string>>;
  private states: Map<string, QuestProgress>;
  private runningIds: string[] = [];
  private factSequences = new Map<string, number>();
  private revision = 0;
  private progressRevision = 0;
  private readonly plans = new WeakMap<QuestPlan, PlanEntry>();
  private readonly restores = new WeakMap<QuestRestorePlan, QuestBookState>();
  private readonly context: () => QuestContext;
  private readonly sideQuests: ReadonlySet<string>;
  /** 仅存活于内存的调试覆盖，不进状态快照与存档。 */
  private readonly forcedAvailable = new Set<string>();
  private readonly forcedProgress = new Map<string, QuestProgress>();

  constructor(definitions: readonly QuestRules[], context: () => QuestContext, sideQuests: ReadonlySet<string>) {
    this.context = context;
    this.sideQuests = sideQuests;
    const prepared = preparedDefinitions(definitions);
    this.definitions = prepared.definitions;
    this.conditionUsers = prepared.conditionUsers;
    this.questDependents = prepared.dependents;
    this.states = new Map([...this.definitions].map(([id, quest]) => [id, initialProgress(quest)]));
    this.commit(this.plan({ type: 'refresh' }));
  }
  get version(): number { return this.progressRevision; }
  get stateVersion(): number { return this.revision; }
  definition(id: string): QuestRules | undefined { return this.definitions.get(id); }
  state(id: string): Readonly<QuestProgress> | undefined { return this.states.get(id); }
  status(id: string): QuestStatus { return this.states.get(id)?.status ?? 'locked'; }
  accepted(id: string): boolean { return ACCEPTED_QUEST_STATUSES.includes(this.status(id)); }
  completedCycles(id: string): number { return this.states.get(id)?.completedCycles ?? 0; }
  journalVisible(id: string): boolean { const definition = this.definitions.get(id); return !!definition && questInJournal(definition); }
  forceAvailable(id: string, enabled: boolean): void {
    if (enabled) this.forcedAvailable.add(id); else this.forcedAvailable.delete(id);
    this.commit(this.plan({ type: 'refresh' }));
  }
  clearForcedAvailable(): void {
    this.forcedAvailable.clear();
    this.commit(this.plan({ type: 'refresh' }));
  }
  forceProgress(id: string, progress: QuestProgress): void {
    this.forcedProgress.set(id, structuredClone(progress));
    this.commit(this.plan({ type: 'refresh' }));
  }
  clearDebugOverrides(): void {
    this.forcedAvailable.clear();
    this.forcedProgress.clear();
    this.commit(this.plan({ type: 'refresh' }));
  }
  get runningQuestIds(): readonly string[] { return [...this.runningIds]; }
  captureState(): QuestBookState {
    return structuredClone({
      version: QUEST_BOOK_STATE_VERSION, quests: [...this.states], runningQuestIds: this.runningIds,
      factSequences: [...this.factSequences]
    });
  }
  factSequence(source: string): number { return this.factSequences.get(source) ?? 0; }
  checkpoint(): QuestBookCheckpoint {
    return { states: this.states, runningIds: [...this.runningIds], factSequences: new Map(this.factSequences) };
  }
  /** 换回检查点状态根，并单调递增版本号以使既有未提交计划失效。 */
  rollbackTo(checkpoint: QuestBookCheckpoint): void {
    this.states = new Map(checkpoint.states); this.runningIds = [...checkpoint.runningIds];
    this.factSequences = new Map(checkpoint.factSequences); this.revision++; this.progressRevision++;
  }

  conditionUsersFor(key: string): ReadonlySet<string> { return this.conditionUsers.get(key) ?? EMPTY_IDS; }

  /** 按变化键、背包或角色变更做增量刷新。 */
  refreshChanges(changes: QuestRefreshChanges): void {
    const seed = new Set<string>();
    for (const key of changes.keys ?? []) for (const id of this.conditionUsersFor(key)) seed.add(id);
    if (changes.bagChanged || changes.ownerChanged) for (const id of this.runningIds) seed.add(id);
    if (seed.size) this.refreshAffected(seed, { items: changes.bagChanged, equipped: changes.ownerChanged });
  }

  refreshAffected(seed: Iterable<string>, flags: QuestRefreshFlags = {}): void {
    const queue = [...seed];
    if (flags.items || flags.equipped) for (const id of this.runningIds) if (!queue.includes(id)) queue.push(id);
    const queued = new Set(queue);
    const context = this.context();
    // 写时复制：检查点与计划沙盒共享状态根，首次真正改动时才浅拷贝容器。
    let next: Map<string, QuestProgress> | undefined;
    const current = (id: string): QuestProgress | undefined => next?.get(id) ?? this.states.get(id);
    const view: QuestEvaluationView = {
      conditionContext: this.conditionContextFor(context, { get: current }),
      itemCount: item => { const value = context.itemCount(item); integer(value, 0, '背包物品数量'); return value; },
      equippedItemCount: context.equippedItemCount, forcedAvailable: this.forcedAvailable,
      forcedProgress: this.forcedProgress
    };
    let steps = 0;
    while (queue.length && steps++ < this.definitions.size * 2) {
      const id = queue.shift()!; queued.delete(id);
      const quest = this.definitions.get(id), before = current(id);
      if (!quest || !before) continue;
      const after = evaluateProgress(quest, before, view);
      if (sameProgress(before, after)) continue;
      (next ??= new Map(this.states)).set(id, after);
      if (after.status !== before.status || after.completedCycles !== before.completedCycles)
        for (const dependent of this.questDependents.get(id) ?? [])
          if (!queued.has(dependent)) { queued.add(dependent); queue.push(dependent); }
    }
    if (next) { this.states = next; this.revision++; this.progressRevision++; }
  }
  private conditionContextFor(context: QuestContext, states: { get(id: string): QuestProgress | undefined }): StoryConditionContext {
    return {
      questStatus: id => states.get(id)?.status ?? 'locked', questCompletedCycles: id => states.get(id)?.completedCycles ?? 0,
      eventStatus: id => context.eventStatus(id), choice: id => context.choice(id), flag: id => context.flag(id), world: key => context.world(key)
    };
  }

  plan(command: QuestCommand | readonly QuestCommand[], options: { stateIsCurrent?: boolean } = {}): QuestPlan {
    // 写时复制：仅拷贝容器，条目不可变可跨批次按引用共享。
    const states = new Map(this.states), runningIds = [...this.runningIds], factSequences = new Map(this.factSequences);
    const actions = Array.isArray(command) ? command : [command];
    const context = this.context();
    const dirty = new Set<string>();
    const write = (id: string, patch: Partial<QuestProgress>): void => {
      const current = states.get(id)!;
      const merged = { ...current, ...patch };
      if (sameProgress(current, merged)) return;
      states.set(id, frozenProgress(merged));
      dirty.add(id);
    };
    const grants = new Map<string, number>(), removals = new Map<string, number>();
    const balances = new Map<string, number>(), rewards: QuestSettlement[] = [];
    const removeRunning = (id: string): void => {
      const index = runningIds.indexOf(id);
      if (index < 0) return;
      const last = runningIds.pop()!;
      if (index < runningIds.length) runningIds[index] = last;
    };
    const count = (item: string): number => {
      const value = balances.get(item) ?? context.itemCount(item); integer(value, 0, '背包物品数量'); return value;
    };
    const add = (map: Map<string, number>, item: string, quantity: number): void => {
      const value = (map.get(item) ?? 0) + quantity;
      integer(value, 0, '物品总量'); map.set(item, value);
    };
    const grant = (item: string, quantity: number): void => { add(grants, item, quantity); const value = count(item) + quantity; integer(value, 0, '物品总量'); balances.set(item, value); };
    const conditionContext: StoryConditionContext = this.conditionContextFor(context, states);
    const forcedProgress = new Map(this.forcedProgress);
    const view: QuestEvaluationView = {
      conditionContext, itemCount: count, equippedItemCount: context.equippedItemCount,
      forcedAvailable: this.forcedAvailable, forcedProgress
    };
    const refreshAll = (): void => {
      for (let pass = 0; pass <= states.size; pass++) {
        let availabilityChanged = false;
        for (const [id, quest] of this.definitions) {
          const state = states.get(id)!;
          const after = evaluateProgress(quest, state, view);
          if (after === state) continue;
          if (['available', 'locked'].includes(state.status) && ['available', 'locked'].includes(after.status)
            && state.status !== after.status) availabilityChanged = true;
          write(id, { status: after.status, goals: after.goals });
        }
        if (!availabilityChanged) break;
      }
    };
    const refreshAffected = (seed: Iterable<string>, flags: QuestRefreshFlags = {}): void => {
      const queue = [...seed];
      if (flags.items || flags.equipped) for (const id of runningIds) if (!queue.includes(id)) queue.push(id);
      const queued = new Set(queue);
      let steps = 0;
      while (queue.length && steps++ < this.definitions.size * 2) {
        const id = queue.shift()!; queued.delete(id);
        const quest = this.definitions.get(id), before = states.get(id);
        if (!quest || !before) continue;
        const after = evaluateProgress(quest, before, view);
        if (sameProgress(before, after)) continue;
        write(id, { status: after.status, goals: after.goals });
        if (after.status !== before.status || after.completedCycles !== before.completedCycles)
          for (const dependent of this.questDependents.get(id) ?? [])
            if (!queued.has(dependent)) { queued.add(dependent); queue.push(dependent); }
      }
    };
    const refreshQuest = (id: string, flags: QuestRefreshFlags = {}): void => {
      refreshAffected(withQuestDependents(this.questDependents, [id]), flags);
    };
    const settle = (quest: QuestRules, state: QuestProgress): void => {
      const required = new Map<string, number>();
      for (const item of quest.handoverItems ?? []) {
        const amount = item.removal === 'all-matching' ? count(item.item) : item.quantity;
        add(required, item.item, amount);
      }
      for (const [item, quantity] of required) if (count(item) < quantity) throw new Error(`交付物品 ${item} 不足`);
      for (const [item, quantity] of required) { balances.set(item, count(item) - quantity); add(removals, item, quantity); }
      const reward = quest.rewards;
      const receipt: QuestRewardReceipt = {
        experience: reward?.experience ?? 0, money: moneyGain(reward?.money ?? 0),
        items: (reward?.items ?? []).filter(item => !item.classIds || !!context.classId && item.classIds.includes(context.classId))
          .map(({ item, quantity }) => ({ item, quantity }))
      };
      rewards.push({ quest: quest.id, cycle: state.cycle, reward: receipt });
      receipt.items.forEach(item => grant(item.item, item.quantity));
      integer(state.completedCycles + 1, 0, '任务完成周期');
      removeRunning(quest.id);
      if (quest.repeat) {
        integer(state.cycle + 1, 0, '任务周期');
        write(quest.id, { completedCycles: state.completedCycles + 1, cycle: state.cycle + 1, status: 'locked', goals: initialProgress(quest).goals });
      } else write(quest.id, { completedCycles: state.completedCycles + 1, status: 'completed' });
    };
    const ctx: QuestPlanContext = {
      definitions: this.definitions, questDependents: this.questDependents, sideQuests: this.sideQuests,
      context, view, states, runningIds, factSequences, grants, removals, balances, rewards,
      write, removeRunning, count, add, grant, refreshAll, refreshAffected, refreshQuest, settle,
    };
    if (!options.stateIsCurrent) refreshAll();
    const releasedForced = new Set<string>();
    for (const action of actions) {
      if (action.type === 'refresh') { refreshAll(); continue; }
      if (action.type === 'fact') { applyFactCommand(ctx, action.fact); continue; }
      if (action.type === 'reset-side-quests') { resetSideQuestsCommand(ctx, ids => withQuestDependents(this.questDependents, ids)); continue; }
      const quest = this.definitions.get(action.quest), state = states.get(action.quest);
      if (!quest || !state) throw new Error(`未知任务 ${action.quest}`);
      if (action.cycle !== undefined && action.cycle !== state.cycle) throw new Error(`任务 ${action.quest} 周期已改变`);
      // 正式任务命令优先于调试钉住；必须在写入前移除本地副本中的覆盖，以免后续刷新写回 ready。
      releasedForced.add(action.quest);
      forcedProgress.delete(action.quest);
      runSingleQuestCommand(ctx, action, quest, state);
    }
    const progressChanged = !sameList(runningIds, this.runningIds)
      || [...dirty].some(id => !sameProgress(states.get(id)!, this.states.get(id)!));
    const changed = progressChanged || !sameNumbers(factSequences, this.factSequences);
    const delta = new Map([...new Set([...grants.keys(), ...removals.keys()])].map(item => [item, (grants.get(item) ?? 0) - (removals.get(item) ?? 0)]));
    const entry: PlanEntry = { states, runningIds, factSequences, changed, progressChanged, releasedForced: [...releasedForced] };
    // nextState 为惰性 getter，此处仅浅冻计划对象以免提前物化整份快照。
    const plan: QuestPlan = Object.freeze({
      baseRevision: this.revision, changed,
      itemGrants: Object.freeze([...delta].filter(([, quantity]) => quantity > 0).map(([item, quantity]) => Object.freeze({ item, quantity }))),
      itemRemovals: Object.freeze([...delta].filter(([, quantity]) => quantity < 0).map(([item, quantity]) => Object.freeze({ item, quantity: -quantity }))),
      rewards: Object.freeze(rewards.map(reward => Object.freeze(reward))),
      get nextState(): QuestBookState {
        return entry.snapshot ??= freeze({ version: QUEST_BOOK_STATE_VERSION, quests: [...states], runningQuestIds: [...runningIds], factSequences: [...factSequences] });
      }
    });
    this.plans.set(plan, entry); return plan;
  }
  commit(plan: QuestPlan): void {
    const entry = this.plans.get(plan);
    if (!entry || plan.baseRevision !== this.revision) throw new Error('任务计划已失效');
    this.plans.delete(plan);
    if (!entry.changed) return;
    // 直接接管计划那份容器：条目不可变，所以没有「谁还会再写它」的问题，连浅拷贝都不用做。
    this.states = entry.states; this.runningIds = entry.runningIds;
    this.factSequences = entry.factSequences; this.revision++;
    if (entry.progressChanged) this.progressRevision++;
    for (const id of entry.releasedForced) this.forcedProgress.delete(id);
  }
  prepareRestore(input: QuestBookState, sessionSequences?: readonly (readonly [string, number])[]): QuestRestorePlan {
    const next = structuredClone(input);
    if (next.version !== QUEST_BOOK_STATE_VERSION) throw new Error('任务快照版本不支持');
    if (new Set(next.quests.map(([id]) => id)).size !== next.quests.length) throw new Error('任务快照标识重复');
    const states = new Map(next.quests);
    for (const [id, state] of states) {
      const quest = this.definitions.get(id);
      if (!quest) throw new Error(`任务快照引用未知任务 ${id}`);
      if (!['locked', 'available', 'active', 'ready', 'completed'].includes(state.status)) throw new Error('任务快照状态无效');
      integer(state.cycle, 0, '任务周期'); integer(state.completedCycles, 0, '任务完成周期');
      for (const goal of Object.keys(state.goals)) if (!quest.goals.some(value => value.id === goal)) throw new Error(`任务快照引用未知目标 ${goal}`);
      for (const goal of quest.goals) {
        const count = state.goals[goal.id];
        if (count === undefined) throw new Error(`任务快照缺少目标 ${goal.id}`);
        integer(count, 0, '任务目标进度'); if (count > goal.quantity) throw new Error('任务目标进度超出数量');
      }
    }
    for (const [id, quest] of this.definitions) if (!states.has(id)) states.set(id, initialProgress(quest));
    if (!Array.isArray(next.runningQuestIds) || new Set(next.runningQuestIds).size !== next.runningQuestIds.length)
      throw new Error('任务运行池标识重复或结构无效');
    const running = new Set(next.runningQuestIds);
    for (const id of running) if (!states.has(id) || !['active', 'ready'].includes(states.get(id)!.status))
      throw new Error(`任务运行池引用无效：${id}`);
    for (const [id, state] of states) if (['active', 'ready'].includes(state.status) && !running.has(id))
      throw new Error(`任务运行池缺少任务：${id}`);
    const sequences = new Map<string, number>();
    const merge = (entries: readonly (readonly [string, number])[], minimum: number) => {
      if (!Array.isArray(entries)) throw new Error('任务事实序号无效');
      const seen = new Set<string>();
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 2) throw new Error('任务事实序号无效');
        const [source, sequence] = entry;
        if (typeof source !== 'string' || !source) throw new Error('任务事实来源为空');
        if (seen.has(source)) throw new Error('任务事实来源重复');
        seen.add(source); integer(sequence, minimum, '事实序号');
        if (sequence > (sequences.get(source) ?? 0)) sequences.set(source, sequence);
      }
    };
    merge(next.factSequences, 1);
    if (sessionSequences !== undefined) merge(sessionSequences, 0);
    next.factSequences = [...sequences];
    next.quests = [...states];
    const plan: QuestRestorePlan = freeze({ baseRevision: this.revision, nextState: next });
    this.restores.set(plan, next); return plan;
  }
  /** 仅用于同源已校验内部状态快速接管；外部快照必须走 prepareRestore。 */
  installTrustedState(state: QuestBookState): void {
    if (state.version !== QUEST_BOOK_STATE_VERSION) throw new Error('任务快照版本不支持');
    const states = new Map(state.quests);
    for (const id of states.keys()) if (!this.definitions.has(id)) throw new Error(`任务快照引用未知任务 ${id}`);
    for (const [id, quest] of this.definitions) if (!states.has(id)) states.set(id, initialProgress(quest));
    // 就地冻结以满足不可变共享不变量。
    for (const progress of states.values()) freeze(progress);
    this.states = states; this.runningIds = [...state.runningQuestIds];
    this.factSequences = new Map(state.factSequences); this.revision++; this.progressRevision++;
  }
  commitRestore(plan: QuestRestorePlan): void {
    const next = this.restores.get(plan);
    if (!next || plan.baseRevision !== this.revision) throw new Error('任务恢复计划已失效');
    this.restores.delete(plan);
    const states = new Map(structuredClone(next.quests));
    for (const progress of states.values()) freeze(progress);
    this.states = states; this.runningIds = [...next.runningQuestIds];
    this.factSequences = new Map(next.factSequences); this.revision++; this.progressRevision++;
  }
  restoreState(state: QuestBookState): void { this.commitRestore(this.prepareRestore(state)); }
}
