import { MAX_STORY_CALL_DEPTH, STORY_TRIGGER_SOURCES, validateStoryGraph } from './story-graph.ts';
import type { StoryCommand, StoryEvent, StoryGraph, StoryNode, StoryNodeRef, StoryTriggerSource } from './story-graph.ts';
import type { StoryCondition } from './story-condition.ts';
import { validateStoryStageSnapshot, type StoryStage, type StoryStageSnapshot } from './story-performance.ts';
import { encounterSpawnId } from './story-world.ts';
import { freezeSnapshot, storyDevMode } from './dev-mode.ts';

/** 一次连续执行最多推进的剧情节点数，防止条件环让播放停不下来。 */
const MAX_STORY_EXECUTION_STEPS = 1000;
const STORY_EXECUTION_TRACE_SIZE = 12;
/** 遭遇结果记账只保留最近这么多次，避免快照无限增长。 */
export const ENCOUNTER_RESULT_HISTORY_LIMIT = 64;

export class StoryExecutionBudgetError extends Error {
  readonly details: {
    run: string; event?: string; map?: string; mapVisit?: number; skipping?: boolean;
    recent: StoryNodeRef[]; next?: StoryNodeRef;
  };

  constructor(details: StoryExecutionBudgetError['details']) {
    super('剧情连续节点超过执行预算');
    this.details = details;
  }
}

export interface StoryOccurrence { id: string; sequence: number; source: StoryTriggerSource; key?: string; map?: string; mapVisit?: number; entity?: string }
interface StoryRun {
  id: string;
  script?: string;
  eventId?: string;
  occurrence: string;
  occurrenceSource?: StoryTriggerSource;
  occurrenceSequence?: number;
  cursor: StoryNodeRef;
  stack?: StoryNodeRef[];
  status: 'running' | 'waiting' | 'deferred' | 'completed';
  stage?: StoryStageSnapshot;
  waiting?: { encounter: string; outcomes: Record<string, StoryNodeRef> };
}
interface StoryPendingOccurrence { occurrence: StoryOccurrence; nextEventIndex: number }
export interface StoryRuntimeSnapshot {
  /** 2 = 运行中的完整快照；3 = 存档检查点，演员外观已剥离。 */
  version: 2 | 3;
  sequence: number;
  runs: StoryRun[];
  completedEvents: string[];
  handledOccurrences: [string, string][];
  encounterResults: string[];
  pendingOccurrences: StoryPendingOccurrence[];
  occurrenceSequences: [string, number][];
}
export interface StoryPlaybackContext {
  signal: AbortSignal;
  epoch: number;
  runId: string;
  stage?: StoryStage | StoryStageSnapshot;
}
export interface StoryNodeCommit {
  commands: StoryCommand[];
  checkpoint: StoryRuntimeSnapshot;
  eventId?: string;
  node: StoryNodeRef;
  runId: string;
  stage?: StoryStageSnapshot;
}
/** commit 同步原子写入领域状态和 checkpoint；prepare 只预备资源，不修改游戏状态。 */
export interface StoryRuntimePort {
  prepare(node: StoryNode, context: StoryPlaybackContext): Promise<void>;
  capture(): unknown;
  currentMap?(): string | undefined;
  executionContext?(): { mapVisit: number; skipping: boolean };
  present(node: StoryNode, context: StoryPlaybackContext): Promise<{ choice?: string; stage?: StoryStageSnapshot }>;
  finish(context: StoryPlaybackContext): Promise<void>;
  /** 把节点命令落到真实状态；分支节点在求值前调用，普通节点后面紧跟 `commit`。 */
  apply(commit: StoryNodeCommit): void;
  /** 运行时收尾：认领最终检查点、确认表现层、确认命令回执。 */
  commit(commit: StoryNodeCommit): void;
  afterCommit?(commit: StoryNodeCommit, context: StoryPlaybackContext): Promise<void>;
  recover?(context: StoryPlaybackContext): Promise<void>;
  checkpoint?(snapshot: StoryRuntimeSnapshot): void;
  rollback(baseline: unknown, context: StoryPlaybackContext): void;
  evaluate(condition: StoryCondition): boolean;
  validOccurrence?(occurrence: StoryOccurrence): boolean;
  /** 当前世界中处于进行态的遭遇表；用于解析 `mapFromStage` 遭遇的实际运行地图。 */
  activeEncounters?(): ReadonlyMap<string, { map: string; status: string; spawns: readonly { id: string; enemyId: string }[] }>;
  /** 遭遇刷怪是否已在会话里确认阵亡（例如击杀同帧触发任务切图演出，世界帧尚未走完 `completedEncounters`）。 */
  isEncounterSpawnDefeated?(encounterId: string, spawnId: string): boolean;
  /** 调试焦点：返回 false 的自动事件不参与这次发生；显式 `start` 不经过此判断。 */
  eventAllowed?(event: StoryEvent): boolean;
  onBusy?(busy: boolean): void;
}
interface PendingWork { work: (signal: AbortSignal, epoch: number) => Promise<boolean>; resolve: (value: boolean) => void; reject: (error: unknown) => void }
const emptySnapshot = (): StoryRuntimeSnapshot => ({ version: 2, sequence: 0, runs: [], completedEvents: [], handledOccurrences: [], encounterResults: [], pendingOccurrences: [], occurrenceSequences: [] });
const clone = <T>(value: T): T => structuredClone(value);

interface PreparedStory {
  graph: StoryGraph;
  nodes: ReadonlyMap<string, StoryNode>;
  eventIndex: ReadonlyMap<StoryTriggerSource, readonly StoryEvent[]>;
  eventIds: ReadonlySet<string>;
}
const preparedStories = new WeakMap<StoryGraph, PreparedStory>();

/** 内容身份稳定；播放器、存档校验和预演共用隔离后的只读脚本与索引。 */
function prepareStory(source: StoryGraph): PreparedStory {
  const cached = preparedStories.get(source);
  if (cached) return cached;
  validateStoryGraph(source);
  const graph = clone({ version: source.version, scripts: source.scripts, events: source.events });
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  };
  freeze(graph);
  const nodes = new Map<string, StoryNode>();
  const eventIndex = new Map<StoryTriggerSource, StoryEvent[]>();
  const eventIds = new Set<string>();
  for (const [script, definition] of Object.entries(graph.scripts))
    for (const node of definition.nodes) nodes.set(JSON.stringify([script, node.id]), node);
  for (const event of graph.events) {
    eventIds.add(event.id);
    const list = eventIndex.get(event.source) ?? [];
    list.push(event); eventIndex.set(event.source, list);
  }
  for (const list of eventIndex.values()) {
    list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)); Object.freeze(list);
  }
  const prepared = { graph, nodes, eventIndex, eventIds };
  preparedStories.set(source, prepared);
  return prepared;
}

/** 一个前台导演；提交后的节点与等待遭遇都可以独立恢复。 */
export interface SupersededWaitingEncounter {
  runId: string;
  eventId?: string;
  encounterId: string;
  commands: StoryCommand[];
}

function battleEventTargetEnemy(event: StoryEvent | undefined): string | undefined {
  if (!event || event.source !== 'battle' || !event.key) return undefined;
  if (event.key.startsWith('defeat:')) return event.key.slice('defeat:'.length);
  if (event.key.startsWith('health-below-30:')) return event.key.slice('health-below-30:'.length);
  return undefined;
}

/**
 * 找出已被后续剧情（`defeat:` / `health-below-30:` 战斗事件，或全部遭遇怪已确认击杀后紧接着的任务切图事件）
 * 接管收尾、却仍停在 `waiting` 的遭遇运行。在对应事件完成或读档恢复时同步按 `won` 结清，避免永久挂起阻塞检查点。
 */
export function findSupersededWaitingEncounters(
  graph: StoryGraph,
  runtime: Pick<StoryRuntimeSnapshot, 'runs' | 'completedEvents'>,
  encounters?: ReadonlyMap<string, { map: string; status: string; spawns: readonly { id: string; enemyId: string }[] }>,
  isSpawnDefeated?: (encounterId: string, spawnId: string) => boolean,
): SupersededWaitingEncounter[] {
  if (!runtime.runs.some(run => run.status === 'waiting')) return [];
  const completedSet = new Set(runtime.completedEvents);
  const settledIds = new Set<string>();
  const settled: SupersededWaitingEncounter[] = [];
  while (true) {
    const completedBattles: { enemyId: string; map?: string }[] = [];
    for (const event of graph.events) {
      if (!completedSet.has(event.id)) continue;
      const enemyId = battleEventTargetEnemy(event);
      if (enemyId) completedBattles.push({ enemyId, map: event.map });
    }
    if (!completedBattles.length && !isSpawnDefeated) break;
    let progressed = false;
    for (const run of runtime.runs) {
      if (settledIds.has(run.id) || run.status !== 'waiting' || !run.waiting || run.stack?.length) continue;
      const waitNode = graph.scripts[run.cursor.script]?.nodes.find(entry => entry.id === run.cursor.node);
      if (waitNode?.exit.type !== 'waitEncounter') continue;
      const encounterId = run.waiting.encounter;
      const worldEncounter = encounters?.get(encounterId);
      if (encounters && (!worldEncounter || worldEncounter.status !== 'active')) continue;
      const encounterMap = worldEncounter?.map ?? waitNode.exit.encounter.map;
      const spawns = worldEncounter?.spawns ?? waitNode.exit.encounter.spawns;
      const allSpawnsDead =
        !!isSpawnDefeated && spawns.length > 0 && spawns.every(spawn => isSpawnDefeated(encounterId, spawn.id));
      const matchedBattle = completedBattles.some(
        battle => (!battle.map || battle.map === encounterMap) && spawns.some(spawn => spawn.enemyId === battle.enemyId),
      );
      if (!allSpawnsDead && !matchedBattle) continue;
      const wonRef = run.waiting.outcomes.won;
      const wonNode = wonRef ? graph.scripts[wonRef.script]?.nodes.find(entry => entry.id === wonRef.node) : undefined;
      if (!wonNode || wonNode.presentation.length > 0 || wonNode.exit.type !== 'end') continue;
      settledIds.add(run.id);
      if (run.eventId) completedSet.add(run.eventId);
      settled.push({
        runId: run.id,
        eventId: run.eventId,
        encounterId,
        commands: [
          ...clone(wonNode.commands),
          { type: 'world', command: { kind: 'encounter-result', id: encounterId, result: 'won' } },
        ],
      });
      progressed = true;
    }
    if (!progressed) break;
  }
  return settled;
}

export { encounterSpawnId };

export class StoryRuntime {
  private readonly graph: StoryGraph;
  private readonly port: StoryRuntimePort;
  private readonly nodes: ReadonlyMap<string, StoryNode>;
  private readonly eventIndex: ReadonlyMap<StoryTriggerSource, readonly StoryEvent[]>;
  /** 可信检查点的廉价校验查这张表，不再线性扫事件。 */
  private readonly eventIds: ReadonlySet<string>;
  private state: StoryRuntimeSnapshot = emptySnapshot();
  /** 按数组引用缓存的完成事件集合；状态不可变，数组换了才重建。 */
  private completedEventCache?: { events: readonly string[]; values: Set<string> };
  private queue: PendingWork[] = [];
  private controller = new AbortController();
  private epoch = 0;
  private draining = false;
  /**
   * 「这次 drain 真的接过游戏」——只有确认要执行节点时才为真。
   *
   * 入队的通知大多筛不到事件（每只普通怪死亡都会报一次 `defeat:`，而内容里只有十几条
   * 击败事件），队列非空并不等于剧情要接管。上锁会重置输入、停移动、把主角切回待机并隐藏
   * 操作界面，所以它必须跟着「要播」走，而不是跟着「有活干」走。
   */
  private playing = false;
  private active?: { baseline: unknown; context: StoryPlaybackContext };
  private pending?: { work: PendingWork; epoch: number };
  private static nodeKey(ref: StoryNodeRef): string { return JSON.stringify([ref.script, ref.node]); }
  constructor(graph: StoryGraph, port: StoryRuntimePort) {
    const prepared = prepareStory(graph);
    this.graph = prepared.graph; this.nodes = prepared.nodes;
    this.eventIndex = prepared.eventIndex; this.eventIds = prepared.eventIds;
    this.port = port;
  }
  get busy(): boolean { return this.playing; }
  /**
   * 进入「接管游戏」状态。筛选阶段不调用；只有确定要执行节点时才调用。
   * 一次 drain 至多进入一次，因此队列里几经反复也只有一对 `onBusy`。
   */
  private enterPlayback(): void {
    if (this.playing) return;
    this.playing = true;
    this.port.onBusy?.(true);
  }
  /**
   * 退出「接管游戏」状态。**必须先翻标志再回调**：端口回调（`StoryDirector.release`）
   * 会读 `runtime.busy` 决定要不要真的解锁，顺序反了锁就永远放不掉。
   */
  private leavePlayback(): void {
    if (!this.playing) return;
    this.playing = false;
    this.port.onBusy?.(false);
  }
  eventStatus(id: string): 'completed' | 'running' | 'waiting' | 'idle' {
    const run = [...this.state.runs].reverse().find(run => run.eventId === id && ['running', 'waiting'].includes(run.status));
    if (run) return run.status as 'running' | 'waiting';
    return this.completedEvents().has(id) ? 'completed' : 'idle';
  }
  /** 按数组引用缓存完成事件集合；`completedEvents` 每次变化都会换一根新数组。 */
  private completedEvents(): Set<string> {
    const cached = this.completedEventCache;
    if (cached?.events === this.state.completedEvents) return cached.values;
    const values = new Set(this.state.completedEvents);
    this.completedEventCache = { events: this.state.completedEvents, values };
    return values;
  }
  /** 状态不可变，快照直接共享引用；开发/测试模式在这里递归冻结，写坏快照会立刻报错。 */
  snapshot(): StoryRuntimeSnapshot { return freezeSnapshot(this.state); }
  /** 运行时自己的写入口：状态已经由本类产出，只冻结引用，不再校验。 */
  private install(snapshot: StoryRuntimeSnapshot): StoryRuntimeSnapshot {
    this.state = freezeSnapshot(snapshot);
    return this.state;
  }
  /**
   * 内部可信检查点：只接收引用，不克隆。
   *
   * 每次只查版本、顶层数组、运行 ID 与完成事件是否存在/重复；这些是 O(运行数 + 事件数) 的廉价检查。
   * 开发/测试模式再跑一遍读档级全量校验，把内部 bug 尽早暴露；生产热路径不承担这份成本。
   */
  adoptTrusted(snapshot: StoryRuntimeSnapshot): StoryRuntimeSnapshot {
    if ((snapshot.version !== 2 && snapshot.version !== 3) || !Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 0)
      throw new Error('剧情检查点版本或序号无效');
    for (const key of ['runs', 'completedEvents', 'handledOccurrences', 'encounterResults', 'pendingOccurrences', 'occurrenceSequences'] as const)
      if (!Array.isArray(snapshot[key])) throw new Error(`剧情检查点 ${key} 不是数组`);
    const ids = new Set<string>();
    for (const run of snapshot.runs) {
      if (!run?.id || ids.has(run.id) || !['running', 'waiting', 'deferred', 'completed'].includes(run.status))
        throw new Error('剧情运行标识或状态无效');
      ids.add(run.id);
      if (!run.cursor || !this.nodes.has(StoryRuntime.nodeKey(run.cursor)))
        throw new Error(`剧情检查点节点不存在：${run.cursor?.script}/${run.cursor?.node}`);
    }
    const completed = new Set<string>();
    for (const id of snapshot.completedEvents) {
      if (!id || completed.has(id) || !this.eventIds.has(id)) throw new Error(`已完成事件不存在或重复：${id}`);
      completed.add(id);
    }
    if (storyDevMode()) this.validateRestoreSnapshot(snapshot);
    return this.install(snapshot);
  }
  /** 这个运行当前走到哪个脚本；供演出提前准备它可能跨到的地图。 */
  runScript(id: string): string | undefined { return this.state.runs.find(run => run.id === id)?.cursor.script; }
  prepareRestore(snapshot: StoryRuntimeSnapshot): StoryRuntimeSnapshot {
    const result = clone(snapshot);
    this.validateRestoreSnapshot(result);
    return result;
  }
  /** 读档级全量校验；只给外部存档/检查点入口和开发模式的内部检查点用。 */
  private validateRestoreSnapshot(result: StoryRuntimeSnapshot): void {
    if ((result.version !== 2 && result.version !== 3) || !Number.isSafeInteger(result.sequence) || result.sequence < 0) throw new Error('剧情检查点版本或序号无效');
    const ids = new Set<string>();
    const activeEvents = new Set<string>();
    for (const run of result.runs) {
      if (!run.id || ids.has(run.id) || !['running', 'waiting', 'deferred', 'completed'].includes(run.status)) throw new Error('剧情运行标识或状态无效');
      ids.add(run.id);
      if (!this.nodes.has(StoryRuntime.nodeKey(run.cursor))) throw new Error(`剧情检查点节点不存在：${run.cursor.script}/${run.cursor.node}`);
      if (run.script && !this.graph.scripts[run.script]) throw new Error(`剧情检查点入口脚本不存在：${run.script}`);
      if (run.stack) {
        if (run.stack.length > MAX_STORY_CALL_DEPTH) throw new Error('剧情调用层级超过限制');
        for (const reference of run.stack) if (!this.nodes.has(StoryRuntime.nodeKey(reference))) throw new Error('剧情返回节点不存在');
      }
      if (run.eventId && !this.eventIds.has(run.eventId)) throw new Error(`剧情检查点事件不存在：${run.eventId}`);
      if (run.eventId && ['running', 'waiting'].includes(run.status)) {
        if (activeEvents.has(run.eventId)) throw new Error('剧情检查点事件重复运行：' + run.eventId);
        activeEvents.add(run.eventId);
      }
      if (run.occurrenceSequence !== undefined && (!Number.isSafeInteger(run.occurrenceSequence) || run.occurrenceSequence < 0)) throw new Error('剧情运行发生序号无效');
      if (run.stage) validateStoryStageSnapshot(run.stage);
      if (run.status === 'waiting' && (!run.waiting || !run.waiting.encounter)) throw new Error('等待战斗的剧情缺少遭遇实例');
      if (run.waiting) {
        if (run.status !== 'waiting' || !Object.keys(run.waiting.outcomes).length) throw new Error('剧情等待状态与结果不一致');
        for (const ref of Object.values(run.waiting.outcomes)) if (!this.nodes.has(StoryRuntime.nodeKey(ref))) throw new Error('遭遇恢复节点不存在');
      }
    }
    for (const pending of result.pendingOccurrences) {
      if (!pending.occurrence.id || !(STORY_TRIGGER_SOURCES as readonly string[]).includes(pending.occurrence.source)
        || pending.occurrence.mapVisit !== undefined && (!Number.isSafeInteger(pending.occurrence.mapVisit) || pending.occurrence.mapVisit < 0)
        || !Number.isSafeInteger(pending.occurrence.sequence) || pending.occurrence.sequence < 0 || !Number.isSafeInteger(pending.nextEventIndex) || pending.nextEventIndex < 0
        || pending.nextEventIndex > (this.eventIndex.get(pending.occurrence.source)?.length ?? 0)) throw new Error('剧情待处理候选无效');
    }
    if (new Set(result.pendingOccurrences.map(value => this.occurrenceKey(value.occurrence))).size !== result.pendingOccurrences.length) throw new Error('剧情待处理发生标识重复');
    for (const [event, occurrence] of result.handledOccurrences) if (!occurrence || !this.eventIds.has(event)) throw new Error('剧情触发记账引用不存在');
    if (result.encounterResults.length > ENCOUNTER_RESULT_HISTORY_LIMIT || result.encounterResults.some(id => !id)) throw new Error('剧情遭遇结果记账无效');
    if (new Set(result.occurrenceSequences.map(([key]) => key)).size !== result.occurrenceSequences.length
      || result.occurrenceSequences.some(([key, sequence]) => !key || !Number.isSafeInteger(sequence) || sequence < 0)) throw new Error('剧情触发发生序号无效');
    for (const id of result.completedEvents) if (!this.eventIds.has(id)) throw new Error(`已完成事件不存在：${id}`);
    if (new Set(result.completedEvents).size !== result.completedEvents.length || new Set(result.encounterResults).size !== result.encounterResults.length) throw new Error('剧情检查点记账重复');
  }
  restore(snapshot: StoryRuntimeSnapshot): void {
    const next = this.prepareRestore(snapshot);
    // Explicit restoration replaces the old baseline; cancel only its pending playback.
    this.active = undefined; this.cancel(); this.install(next);
  }
  cancel(): void {
    const active = this.active; this.active = undefined;
    this.controller.abort();
    try { if (active) this.port.rollback(active.baseline, active.context); }
    finally {
      this.pending?.work.resolve(false); this.pending = undefined;
      this.epoch++; this.controller = new AbortController();
      for (const pending of this.queue.splice(0)) pending.resolve(false);
      // `leavePlayback` 只在真的在播放时才通知端口，因此取消一次纯筛选不会放掉别人的锁。
      this.draining = false; this.leavePlayback();
    }
  }
  private enqueue(work: PendingWork['work']): Promise<boolean> {
    const result = new Promise<boolean>((resolve, reject) => this.queue.push({ work, resolve, reject }));
    void this.drain(); return result;
  }
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    const epoch = this.epoch, signal = this.controller.signal;
    try {
      while (this.queue.length && this.current(epoch, signal)) {
        const pending = this.queue.shift()!; this.pending = { work: pending, epoch };
        try { pending.resolve(await pending.work(signal, epoch)); }
        catch (error) {
          if (!this.current(epoch, signal) || this.isAbort(error)) pending.resolve(false);
          else {
            pending.reject(error);
            // Keep occurrences in the checkpoint; recovery first resumes the failed node.
            for (const queued of this.queue.splice(0)) queued.resolve(false);
            break;
          }
        }
        finally { if (this.pending?.epoch === epoch) this.pending = undefined; }
      }
    } finally {
      if (this.epoch === epoch) {
        this.draining = false;
        try { this.port.checkpoint?.(this.snapshot()); } finally { this.leavePlayback(); }
      }
    }
  }
  private current(epoch: number, signal: AbortSignal): boolean { return epoch === this.epoch && !signal.aborted; }
  private isAbort(error: unknown): boolean { return error instanceof DOMException && error.name === 'AbortError'; }
  private guard(epoch: number, signal: AbortSignal): void { if (!this.current(epoch, signal)) throw new DOMException('剧情已取消', 'AbortError'); }
  private handled(event: StoryEvent, occurrence: Pick<StoryOccurrence, 'id' | 'source'> & { sequence?: number }): boolean {
    const watermark = this.state.occurrenceSequences.find(([key]) => key === JSON.stringify([event.id, occurrence.source]))?.[1];
    return (occurrence.sequence !== undefined && watermark !== undefined && occurrence.sequence <= watermark)
      || this.state.handledOccurrences.some(([id, source]) => id === event.id && source === occurrence.id)
      || (!event.repeat && this.completedEvents().has(event.id))
      || this.state.runs.some(run => run.eventId === event.id && ['running', 'waiting'].includes(run.status));
  }
  private occurrenceKey(occurrence: StoryOccurrence): string { return JSON.stringify([occurrence.source, occurrence.id]); }
  dispatch(occurrence: StoryOccurrence): Promise<boolean> {
    if (!occurrence.id || !Number.isSafeInteger(occurrence.sequence) || occurrence.sequence < 0) return Promise.reject(new Error('剧情触发必须有本次发生的标识和递增序号'));
    const key = this.occurrenceKey(occurrence);
    if (!this.state.pendingOccurrences.some(pending => this.occurrenceKey(pending.occurrence) === key))
      this.install({ ...this.state, pendingOccurrences: [...this.state.pendingOccurrences, { occurrence: clone(occurrence), nextEventIndex: 0 }] });
    return this.enqueue((signal, epoch) => this.processOccurrence(key, signal, epoch));
  }
  private async processOccurrence(key: string, signal: AbortSignal, epoch: number): Promise<boolean> {
    const pending = this.state.pendingOccurrences.find(pending => this.occurrenceKey(pending.occurrence) === key);
    if (!pending) return false;
    const occurrence = pending.occurrence, events = this.eventIndex.get(occurrence.source) ?? [];
    let played = false;
    for (let index = pending.nextEventIndex; index < events.length; index++) {
      this.guard(epoch, signal);
      if (this.port.validOccurrence?.(occurrence) === false) break;
      const event = events[index];
      // 存储剩余候选；当前节点由 runs 独立恢复。
      this.install({
        ...this.state, pendingOccurrences: this.state.pendingOccurrences.map(pending =>
          this.occurrenceKey(pending.occurrence) === key ? { ...pending, nextEventIndex: index + 1 } : pending)
      });
      // 调试焦点只影响自动派发；显式 start/script 不经过这里。被过滤的事件也推进游标，
      // 之后解除过滤时同一发生不会回头补演。
      if (this.port.eventAllowed?.(event) === false) continue;
      // 地图实体上报已选定的近身事件；旧检查点里的靠近通知只带人物编号。
      const expectedKey = event.source === 'near' && occurrence.entity !== undefined ? event.id : event.key ?? (event.source === 'near' ? event.nearCharacterId ?? event.near : event.source === 'region' ? event.id : undefined);
      if ((expectedKey !== undefined && expectedKey !== occurrence.key) || (event.map !== undefined && event.map !== occurrence.map)
        || (event.entity !== undefined && event.entity !== occurrence.entity) || this.handled(event, occurrence)
        || (event.condition && !this.port.evaluate(event.condition))) continue;
      // 走到这里说明这次通知真的匹配到了事件：从这一刻起剧情要接管游戏。
      this.enterPlayback();
      const run = this.createRun(event.script, event.id, occurrence.id, occurrence);
      played = await this.execute(run.id, signal, epoch) || played;
      // 一次选择只执行一条选择事件；新的选择会作为新的发生排进队列。
      // 否则同一次发生会继续扫描后面的候选，把玩家刚选出的下一条分支也顺手跑掉。
      if (occurrence.source === 'choice') break;
    }
    this.install({ ...this.state, pendingOccurrences: this.state.pendingOccurrences.filter(pending => this.occurrenceKey(pending.occurrence) !== key) });
    return played;
  }
  /** `node` 供测试从任意节点开演；正常触发始终从脚本 entry 开始。 */
  start(script: string, eventId?: string, occurrence = `manual:${this.state.sequence + 1}`, node?: string): Promise<boolean> {
    const graph = this.graph.scripts[script];
    if (!graph) return Promise.reject(new Error(`未找到剧情：${script}`));
    if (node !== undefined && !graph.nodes.some(entry => entry.id === node))
      return Promise.reject(new Error(`未找到剧情节点：${script}/${node}`));
    return this.enqueue(async (signal, epoch) => {
      const event = eventId ? this.graph.events.find(event => event.id === eventId) : undefined;
      if (eventId && !event) throw new Error(`未找到剧情事件：${eventId}`);
      const recovering = this.state.runs.find(run => run.status === 'running' && (run.script ?? run.cursor.script) === script && run.eventId === eventId);
      if (recovering) { this.enterPlayback(); return this.execute(recovering.id, signal, epoch); }
      if (event && this.handled(event, { id: occurrence, source: event.source })) return false;
      this.enterPlayback();
      return this.execute(this.createRun(script, eventId, occurrence, undefined, node).id, signal, epoch);
    });
  }
  resume(): Promise<boolean> {
    return this.enqueue(async (signal, epoch) => {
      // 只有真的有节点在跑才需要接管（重试失败节点就是这种情况）。空恢复——比如读档进场——
      // 不该闪一次锁；待处理的候选由下面的 `processOccurrence` 在自己匹配时进入。
      if (this.state.runs.some(run => run.status === 'running')) this.enterPlayback();
      await this.port.recover?.({ signal, epoch, runId: 'recovery' }); this.guard(epoch, signal);
      let played = false;
      for (const run of [...this.state.runs]) if (run.status === 'running') played = await this.execute(run.id, signal, epoch) || played;
      for (const pending of [...this.state.pendingOccurrences]) played = await this.processOccurrence(this.occurrenceKey(pending.occurrence), signal, epoch) || played;
      return played;
    });
  }
  private createRun(script: string, eventId: string | undefined, occurrence: string, source?: StoryOccurrence, entryNode?: string): StoryRun {
    let sequence = this.state.sequence, id: string;
    do { id = `story:${++sequence}`; } while (this.state.runs.some(run => run.id === id));
    const run: StoryRun = {
      id, script, eventId, occurrence, occurrenceSource: source?.source, occurrenceSequence: source?.sequence,
      cursor: { script, node: entryNode ?? this.graph.scripts[script].entry }, status: 'running'
    };
    this.install({ ...this.state, sequence, runs: [...this.state.runs, run] }); return run;
  }
  private publish(commit: StoryNodeCommit): void {
    this.port.apply(commit);
    this.port.commit(commit);
    this.install(commit.checkpoint);
  }
  /**
   * 空结束节点只有出口：没有表现、命令和舞台，执行它唯一的结果就是把事件记为完成。
   * 内容里大量把最后一段人物动作写成 `next → 空 done`；把空节点折进前一个节点的提交，
   * 人物入队/退场和事件完成才不会落在两次提交之间、被中途存档切成两半。
   */
  private emptyEndNode(ref: StoryNodeRef): boolean {
    const node = this.nodes.get(StoryRuntime.nodeKey(ref));
    return node !== undefined && node.exit.type === 'end' && !node.stage
      && node.presentation.length === 0 && node.commands.length === 0;
  }
  private async execute(id: string, signal: AbortSignal, epoch: number): Promise<boolean> {
    let run = this.state.runs.find(candidate => candidate.id === id)!;
    const recent: StoryNodeRef[] = [];
    for (let steps = 0; steps < MAX_STORY_EXECUTION_STEPS; steps++) {
      this.guard(epoch, signal);
      if (run.status !== 'running') return steps > 0;
      recent[steps % STORY_EXECUTION_TRACE_SIZE] = run.cursor;
      run = await this.executeNode(run, signal, epoch);
    }
    if (run.status !== 'running') return true;
    const offset = MAX_STORY_EXECUTION_STEPS % STORY_EXECUTION_TRACE_SIZE;
    throw new StoryExecutionBudgetError({
      run: id, event: run.eventId, map: this.port.currentMap?.(), ...this.port.executionContext?.(),
      recent: [...recent.slice(offset), ...recent.slice(0, offset)].map(ref => ({ ...ref })), next: { ...run.cursor },
    });
  }

  private async executeNode(run: StoryRun, signal: AbortSignal, epoch: number): Promise<StoryRun> {
    const node = this.nodes.get(StoryRuntime.nodeKey(run.cursor))!;
    const context: StoryPlaybackContext = { signal, epoch, runId: run.id, stage: node.stage ?? run.stage };
    await this.port.prepare(node, context); this.guard(epoch, signal);
    const baseline = this.port.capture(); this.active = { baseline, context };
    try {
      const result = await this.port.present(node, context); this.guard(epoch, signal);
      await this.port.finish(context); this.guard(epoch, signal);
      if (result.stage) validateStoryStageSnapshot(result.stage);
      const commands = clone(node.commands);
      for (const command of commands) if (command.type === 'world' && (command.command.kind === 'place' || command.command.kind === 'remove-character' || command.command.kind === 'enemy-location') && command.command.mapFromStage) {
        const map = result.stage?.map ?? run.stage?.map ?? this.port.currentMap?.();
        if (!map) throw new Error('剧情物件缺少当前地图');
        if (command.command.kind === 'place') command.command.entity.map = map;
        else if (command.command.kind === 'enemy-location') { if (command.command.location) command.command.location.map = map; }
        else command.command.map = map;
        delete command.command.mapFromStage;
      }
      // 只替换这一条 run，其余运行和顶层字段保持引用；快照不再整份深拷贝。
      let nextRun: StoryRun = { ...run, stage: result.stage ?? run.stage };
      switch (node.exit.type) {
        case 'next': {
          nextRun.cursor = node.exit.target;
          // 有调用栈时下一节点可能只是弹栈返回，不能当作事件结束。
          if (!nextRun.stack?.length && this.emptyEndNode(node.exit.target)) nextRun.status = 'completed';
          break;
        }
        case 'call': {
          const stack = [...nextRun.stack ?? [], node.exit.then];
          if (stack.length > MAX_STORY_CALL_DEPTH) throw new Error('剧情调用层级超过限制');
          nextRun.stack = stack; nextRun.cursor = node.exit.target; break;
        }
        case 'branch': nextRun.cursor = node.exit.then; break;
        case 'choice': {
          if (result.choice === undefined) throw new Error('剧情选择没有返回结果');
          const target = node.exit.cases[result.choice] ?? node.exit.otherwise;
          if (!target) throw new Error(`剧情选择未配置出口：${result.choice}`);
          commands.push({ type: 'choice', choice: node.exit.choice, value: result.choice }); nextRun.cursor = target; break;
        }
        case 'waitEncounter': {
          const encounter = clone(node.exit.encounter);
          if (encounter.mapFromStage) { encounter.map = nextRun.stage?.map ?? this.port.currentMap?.() ?? encounter.map; delete encounter.mapFromStage; }
          encounter.definitionId ??= encounter.id;
          encounter.id = `${run.id}:${node.id}:${encounter.id}`; encounter.status = 'active';
          commands.push({ type: 'encounter', encounter });
          nextRun.status = 'waiting'; nextRun.waiting = { encounter: encounter.id, outcomes: node.exit.outcomes }; break;
        }
        case 'defer': nextRun.status = 'deferred'; break;
        case 'end': {
          // 返回栈来自共享快照，先切出新数组再退一层。
          const stack = nextRun.stack;
          if (stack?.length) { nextRun.stack = stack.slice(0, -1); nextRun.cursor = stack[stack.length - 1]!; break; }
          nextRun.status = 'completed'; break;
        }
      }
      let completedEvents = this.state.completedEvents;
      // 空结束节点已经折进这一提交，完成条件只看最终状态，不再要求出口类型是 `end`。
      if (nextRun.status === 'completed' && run.eventId && !this.completedEvents().has(run.eventId))
        completedEvents = [...completedEvents, run.eventId];
      let handledOccurrences = this.state.handledOccurrences;
      if (run.eventId && nextRun.status !== 'running' && !handledOccurrences.some(([event, occurrence]) => event === run.eventId && occurrence === run.occurrence))
        handledOccurrences = [...handledOccurrences.filter(([event]) => event !== run.eventId), [run.eventId, run.occurrence]];
      let occurrenceSequences = this.state.occurrenceSequences;
      if (run.eventId && run.occurrenceSource !== undefined && run.occurrenceSequence !== undefined && nextRun.status !== 'running') {
        const sourceKey = JSON.stringify([run.eventId, run.occurrenceSource]);
        occurrenceSequences = [...occurrenceSequences.filter(([key]) => key !== sourceKey), [sourceKey, run.occurrenceSequence]];
      }
      let runs = this.state.runs.map(candidate => candidate.id === run.id ? nextRun : candidate);
      if (nextRun.status === 'completed' || nextRun.status === 'deferred') runs = runs.filter(candidate =>
        candidate.id === run.id || candidate.status === 'running' || candidate.status === 'waiting'
        || (run.eventId ? candidate.eventId !== run.eventId : candidate.eventId !== undefined || candidate.cursor.script !== nextRun.cursor.script));
      let encounterResults = this.state.encounterResults;
      if (nextRun.status === 'completed' && run.eventId) {
        const superseded = findSupersededWaitingEncounters(
          this.graph,
          { runs, completedEvents },
          this.port.activeEncounters?.(),
          this.port.isEncounterSpawnDefeated,
        );
        if (superseded.length) {
          const settledIds = new Set(superseded.map(entry => entry.runId));
          runs = runs.filter(candidate => !settledIds.has(candidate.id));
          for (const entry of superseded) {
            commands.push(...entry.commands);
            if (entry.eventId && !completedEvents.includes(entry.eventId)) {
              completedEvents = [...completedEvents, entry.eventId];
            }
            const resultId = `result:${entry.encounterId}:won`;
            if (!encounterResults.includes(resultId)) {
              encounterResults = [...encounterResults, resultId].slice(-ENCOUNTER_RESULT_HISTORY_LIMIT);
            }
          }
        }
      }
      const stage = nextRun.stage;
      if (nextRun.status !== 'running' || commands.some(command => command.type === 'travel' || command.type === 'world' && command.command.kind === 'travel')) delete nextRun.stage;
      const next: StoryRuntimeSnapshot = freezeSnapshot({ ...this.state, runs, completedEvents, handledOccurrences, occurrenceSequences, encounterResults });
      let commit: StoryNodeCommit = { commands, checkpoint: next, eventId: run.eventId, node: run.cursor, runId: run.id, stage };
      if (node.exit.type === 'branch') {
        // 命令先落地，再读真实状态求值；分支游标替换成一条新的 run 对象。
        this.port.apply(commit);
        const takeThen = this.port.evaluate(node.exit.condition);
        nextRun = { ...nextRun, cursor: takeThen ? node.exit.then : node.exit.otherwise };
        const final = freezeSnapshot({ ...next, runs: next.runs.map(candidate => candidate.id === run.id ? nextRun : candidate) });
        commit = { ...commit, checkpoint: final };
        this.port.commit(commit);
        this.state = final;
      } else {
        this.publish(commit);
      }
      this.active = undefined;
      await this.port.afterCommit?.(commit, context); this.guard(epoch, signal);
      return nextRun;
    } catch (error) {
      if (this.current(epoch, signal) && this.active) { this.active = undefined; this.port.rollback(baseline, context); }
      throw error;
    }
  }
  encounterResult(encounter: string, outcome: string, resultId: string): Promise<boolean> {
    if (!resultId) return Promise.reject(new Error('剧情遭遇结果必须有本次发生的标识'));
    return this.enqueue(async (signal, epoch) => {
      if (this.state.encounterResults.includes(resultId)) return false;
      const run = this.state.runs.find(run => run.status === 'waiting' && run.waiting?.encounter === encounter);
      if (!run) return false;
      const target = run.waiting!.outcomes[outcome];
      if (!target) throw new Error(`剧情遭遇未配置结果：${outcome}`);
      const nextRun: StoryRun = { ...run, cursor: target, status: 'running' };
      delete nextRun.waiting;
      const next: StoryRuntimeSnapshot = freezeSnapshot({
        ...this.state,
        runs: this.state.runs.map(candidate => candidate.id === run.id ? nextRun : candidate),
        encounterResults: [...this.state.encounterResults, resultId].slice(-ENCOUNTER_RESULT_HISTORY_LIMIT)
      });
      const commands: StoryCommand[] = outcome === 'won' || outcome === 'lost' ? [{ type: 'world', command: { kind: 'encounter-result', id: encounter, result: outcome } }] : [];
      this.enterPlayback();
      this.publish({ commands, checkpoint: next, eventId: run.eventId, node: run.cursor, runId: run.id });
      return this.execute(run.id, signal, epoch);
    });
  }
}
