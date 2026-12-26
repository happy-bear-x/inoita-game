import type { Bag, BagRollback } from './bag.ts';
import type { BattleCharacter, BattleCharacterState } from './character-stats.ts';
import type { Campaign } from './campaign.ts';
import type { ChestVisitsState } from './chests.ts';
import type { CombatCooldownStore } from './combat-cooldowns.ts';
import type { FrenzyAnimationMemory } from './frenzy-animation.ts';
import type { GroundLootState, GroundLootStore } from './ground-loot.ts';
import type { EquipmentSlot } from './items.ts';
import type { LootPity, LootPityState } from './loot-pity.ts';
import type { PartyRoster } from './party.ts';
import type { QuestBook, QuestBookCheckpoint, QuestCommand, QuestContext, QuestSettlement } from './quest-book.ts';
import type { QuestItemGenerationState } from './quest-item-spawns.ts';
import type { EnemyState, SessionEnemyStore } from './session-enemies.ts';
import type { SessionQuestCoordinator } from './session-quests.ts';
import { validateSessionStoryLinks } from './session-state-validation.ts';
import type { ShopVisitsState } from './shop.ts';
import type { SkillConfigurationState } from './skill-configuration.ts';
import { boundedHealth } from './status-hud.ts';
import type { EntityPlacement } from './content.ts';
import type { StoryCondition } from './story-condition.ts';
import type { StoryCommand, StoryEvent } from './story-graph.ts';
import type { StoryPlayerState } from './story-interface.ts';
import {
  ENCOUNTER_RESULT_HISTORY_LIMIT,
  findSupersededWaitingEncounters,
  type StoryRuntimeSnapshot,
} from './story-runtime.ts';
import type { StoryWorldSnapshot, StoryWorldState } from './story-world.ts';

/** 剧情命令会改到的会话子系统；批次开始时只抓这些的旧值。 */
export type StorySubsystem = 'bag' | 'hero' | 'skills' | 'party' | 'lootPity' | 'storyWorld' | 'enemies' | 'groundLoot'
  | 'questBook' | 'coins' | 'receipts' | 'reservedDrops' | 'playerState' | 'runtimeSnapshot';

/** `atomic` 能回滚的子系统：剧情命令会碰到的全集，再加上商店货架、宝箱与任务地面生成点。 */
export type AtomicSubsystem = StorySubsystem | 'shops' | 'chests' | 'questItemGenerators';

/** 一次剧情命令提交的回执：`StoryDirector` 在分支求值失败时用它恢复到提交前。 */
export interface StoryCommitReceipt {
  /** 丢掉旧值；普通调用方在返回前已经调用。 */
  finalize(): void;
  /** 恢复这次碰到的子系统；已 finalize 后为空操作。 */
  rollback(): void;
}

export interface StoryCommandBaseline {
  restoreBag?: BagRollback;
  hero?: BattleCharacterState;
  skills?: SkillConfigurationState;
  restoreParty?: () => void;
  departures?: Map<string, () => void>;
  quests?: QuestBookCheckpoint;
  world?: StoryWorldSnapshot;
  /** 完成遭遇被历史上限裁掉时，同一批次会删除它的一次性敌人状态；回滚必须一起恢复。 */
  enemies?: [string, EnemyState][];
  /** 选择标识的写入次数；和世界快照一起回滚，避免取消演出后留下假的“又选了一次”。 */
  choiceWrites?: [string, number][];
  loot?: GroundLootState;
  coins?: number;
  /** 任务 id → 捕获时的最新一张收据。 */
  receipts?: [string, QuestSettlement][];
  reservedDrops?: { unlockMisses: number; claimed: string[] };
  lootPity?: LootPityState;
  playerState?: Readonly<StoryPlayerState>;
  runtime?: StoryRuntimeSnapshot;
  shops?: ShopVisitsState;
  chests?: ChestVisitsState;
  questItemGenerators?: QuestItemGenerationState;
}

export interface AtomicFrame {
  touched: Set<AtomicSubsystem>;
  baseline: StoryCommandBaseline;
  groundMaps?: Map<string, () => void>;
}

/** 命令静态会碰到的子系统；比运行时实际改动多抓是安全的，少抓会漏回滚。 */
export function storyCommandSubsystems(command: StoryCommand): readonly StorySubsystem[] {
  switch (command.type) {
    case 'interaction': case 'talk': return ['questBook'];
    case 'quest': {
      switch (command.command.type) {
        case 'fact': case 'refresh': case 'reset': case 'script-ready':
          return ['questBook'];
        case 'accept': return ['questBook', 'bag', 'reservedDrops'];
        case 'complete': case 'script-complete': return ['questBook', 'bag', 'hero', 'skills', 'coins', 'receipts', 'reservedDrops'];
        case 'reset-side-quests': return ['questBook', 'bag'];
      }
      return ['questBook'];
    }
    case 'item-give': return ['bag', 'reservedDrops'];
    case 'item-take': return ['bag'];
    case 'money-give': case 'money-take': return ['coins'];
    case 'exp-give': return ['hero', 'skills', 'party'];
    case 'item-drop': return ['groundLoot'];
    case 'flag': case 'choice': case 'travel': case 'encounter': return ['storyWorld'];
    case 'world': return command.command.kind === 'encounter-result' ? ['storyWorld', 'enemies'] : ['storyWorld'];
    case 'party-join': case 'party-leave': return ['party', 'bag', 'lootPity'];
    case 'party-control': return ['party'];
    case 'health': case 'mana': return ['hero', 'party', 'playerState'];
    case 'equip': case 'unequip-destroy': return ['bag'];
  }
}

export interface ActorStoryCommandContext {
  bag: Bag;
  hero?: BattleCharacter;
  party?: PartyRoster;
  fallback?: StoryPlayerState;
  fallbackClassId?: string;
  lootPity: LootPity;
}

export function applyActorStoryCommand(command: StoryCommand, context: ActorStoryCommandContext): void {
  const { bag, hero, party, fallback, fallbackClassId, lootPity } = context;
  if (command.type === 'party-join') {
    if (!party) throw new Error('剧情队伍能力尚未装配');
    party.joinStory(command.companion);
    lootPity.counters(`story-${command.companion}`);
    return;
  }
  if (command.type === 'health' || command.type === 'mana') {
    const actor = command.member === 'player' ? hero : party?.get(command.member);
    const player = actor?.player ?? (command.member === 'player' ? fallback : undefined);
    if (!player) throw new Error('剧情人物状态对象不存在');
    if (command.value !== 'full' && (!Number.isSafeInteger(command.value) || command.value < 0)) throw new Error('剧情人物状态数值无效');
    if (command.type === 'health') {
      const value = command.value === 'full' ? player.maxHealth : command.value;
      if (actor) actor.setHealth(value);
      else fallback!.health = boundedHealth(value, player.maxHealth);
    } else {
      const value = command.value === 'full' ? player.maxMana : command.value;
      if (actor) actor.setMana(value);
      else fallback!.mana = Math.min(value, player.maxMana);
    }
    return;
  }
  if (command.type === 'party-control') {
    if (party) {
      if (!party.switchControl(command.member)) throw new Error('剧情不能切换到未上阵或已倒下的成员');
    } else if (command.member !== 'player' || (hero?.player.health ?? fallback?.health ?? 0) <= 0) {
      throw new Error('剧情操控角色不存在或已倒下');
    }
    return;
  }
  if (command.type === 'unequip-destroy') {
    if (command.member !== 'player' && !party?.get(command.member)) {
      if (command.ifPresent) return;
      throw new Error('剧情装备拥有者不存在');
    }
    const targets = Object.entries(bag.equipmentItems(bag.equipmentFor(command.member)))
      .filter(([, item]) => item === command.item)
      .map(([slot]) => [slot as EquipmentSlot, bag.equipmentFor(command.member)[slot as EquipmentSlot]] as const);
    for (const [slot, id] of targets) {
      if (!id) continue;
      if (bag.equipmentFor(command.member)[slot] === id) bag.unequipForStory(slot, command.member);
      if (bag.get(id)) bag.take(id, 1);
    }
    return;
  }
  if (command.type === 'equip') {
    if (command.member !== 'player' && !party?.get(command.member) && command.ifPresent) return;
    const actor = command.member === 'player' ? hero : party?.get(command.member);
    const classId = actor?.classId ?? (command.member === 'player' ? fallbackClassId : undefined);
    const level = actor?.player.level ?? fallback?.level;
    if (!classId) throw new Error('剧情装备拥有者不存在');
    if (command.create) {
      if (bag.equipmentFor(command.member)[command.slot]) bag.unequipForStory(command.slot, command.member);
      bag.addEquipped(command.item, command.slot, command.member, classId, level);
      return;
    }
    const entry = bag.entries.find(value => value.item === command.item);
    if (!entry) throw new Error('剧情指定装备不在背包中');
    bag.equipForStory(entry.id, command.slot, command.member, classId, level);
  }
}

export interface LeaveCompanionContext {
  party?: PartyRoster;
  cooldowns: CombatCooldownStore;
  frenzyAnimations: FrenzyAnimationMemory;
  lootPity: LootPity;
  performanceLogging: boolean;
  storyCommandDepth: number;
  performanceBaseline: StoryCommandBaseline;
}

export function leaveStoryCompanionWithBaseline(
  companion: string,
  baseline: StoryCommandBaseline,
  context: LeaveCompanionContext,
): void {
  const { party, cooldowns, frenzyAnimations, lootPity, performanceLogging, storyCommandDepth, performanceBaseline } = context;
  if (!party) throw new Error('剧情队伍能力尚未装配');
  const actorId = `story-${companion}`;
  if (party.get(actorId)) {
    const remember = (state: StoryCommandBaseline) => {
      const departures = state.departures ??= new Map();
      if (departures.has(actorId)) return;
      const cooldownRestore = cooldowns.checkpointActor(actorId);
      const animationRestore = frenzyAnimations.checkpointActor(actorId);
      departures.set(actorId, () => { cooldownRestore(); animationRestore(); });
    };
    remember(baseline);
    if (performanceLogging && !storyCommandDepth) remember(performanceBaseline);
  }
  party.leaveStory(companion);
  lootPity.removeMember(actorId);
}

export interface StoryCommandExecutionContext {
  readonly campaignStartMap: string;
  readonly bag: Bag;
  readonly hero?: BattleCharacter;
  readonly party?: PartyRoster;
  readonly fallbackPlayer?: StoryPlayerState;
  readonly fallbackClassId?: string;
  readonly questBook: QuestBook;
  readonly storyWorld: StoryWorldState;
  readonly enemyStore: SessionEnemyStore;
  readonly cooldowns: CombatCooldownStore;
  readonly frenzyAnimations: FrenzyAnimationMemory;
  readonly lootPity: LootPity;
  readonly choiceWrites: Map<string, number>;
  readonly baseline: StoryCommandBaseline;
  readonly leaveBaselineState: {
    performanceLogging: boolean;
    storyCommandDepth: number;
    performanceBaseline: StoryCommandBaseline;
  };
  groundLoot(): GroundLootStore;
  getCoins(): number;
  gainMoney(amount: number): void;
  spendMoney(amount: number): void;
  gainExperience(amount: number): void;
  noteReservedGrant(item: string): void;
  bumpChoiceWriteRevision(): void;
  refresh(): void;
  applyQuestCommand(command: QuestCommand): void;
}

/** Command Pattern 单条剧情命令分发执行器。 */
export function executeStoryCommand(command: StoryCommand, ctx: StoryCommandExecutionContext): void {
  if (command.type === 'quest' || command.type === 'interaction' || command.type === 'talk') ctx.refresh();
  switch (command.type) {
    case 'quest':
      ctx.applyQuestCommand(command.command);
      return;
    case 'interaction':
      if (!command.target || !command.instance) throw new Error('剧情交互目标无效');
      ctx.applyQuestCommand({
        type: 'fact',
        fact: {
          kind: 'interact',
          target: command.target,
          occurrence: { source: 'interaction', sequence: ctx.questBook.factSequence('interaction') + 1 },
        },
      });
      return;
    case 'talk':
      if (!command.target) throw new Error('剧情对话目标无效');
      ctx.applyQuestCommand({
        type: 'fact',
        fact: {
          kind: 'talk',
          target: command.target,
          occurrence: { source: 'talk', sequence: ctx.questBook.factSequence('talk') + 1 },
        },
      });
      return;
    case 'item-give':
    case 'item-take':
      if (!Number.isSafeInteger(command.quantity) || command.quantity <= 0) throw new Error('剧情物品数量无效');
      if (command.type === 'item-give') {
        ctx.bag.add(command.item, command.quantity);
        ctx.noteReservedGrant(command.item);
      } else if (
        !(command.allowPartial && ctx.bag.count(command.item) === 0)
        && !ctx.bag.remove(
          command.item,
          command.allowPartial ? Math.min(command.quantity, ctx.bag.count(command.item)) : command.quantity,
        )
      ) {
        throw new Error('剧情物品不足');
      }
      return;
    case 'money-give':
    case 'money-take':
      if (!Number.isSafeInteger(command.amount) || command.amount <= 0) throw new Error('剧情金币数量无效');
      if (command.type === 'money-take') {
        const coins = ctx.getCoins();
        if (command.amount > coins && !command.allowPartial) throw new Error('剧情金币不足');
        ctx.spendMoney(Math.min(command.amount, coins));
      } else {
        ctx.gainMoney(command.amount);
      }
      return;
    case 'exp-give':
      if (!Number.isSafeInteger(command.amount) || command.amount <= 0) throw new Error('剧情经验数量无效');
      ctx.gainExperience(command.amount);
      return;
    case 'item-drop':
      if (
        !ctx.bag.catalog.items[command.item]
        || !Number.isSafeInteger(command.quantity)
        || command.quantity <= 0
        || !Number.isFinite(command.x)
        || !Number.isFinite(command.y)
      ) {
        throw new Error('剧情地面物品无效');
      }
      ctx.groundLoot().add(
        command.map ?? ctx.storyWorld.currentLocation?.map ?? ctx.campaignStartMap,
        command.x,
        command.y,
        [{ kind: 'item', item: command.item, quantity: command.quantity }],
      );
      return;
    case 'flag':
      ctx.storyWorld.apply({ kind: 'flag', id: command.flag, value: command.value ?? true });
      return;
    case 'choice':
      ctx.storyWorld.apply({ kind: 'choice', id: command.choice, value: command.value });
      ctx.choiceWrites.set(command.choice, (ctx.choiceWrites.get(command.choice) ?? 0) + 1);
      ctx.bumpChoiceWriteRevision();
      return;
    case 'world':
      ctx.storyWorld.apply(command.command);
      if (command.command.kind === 'encounter-result') {
        ctx.enemyStore.forgetEncounters(ctx.storyWorld.consumePrunedEncounters());
      }
      return;
    case 'travel':
      ctx.storyWorld.apply({ kind: 'travel', destination: command.destination });
      return;
    case 'encounter':
      ctx.storyWorld.apply({ kind: 'encounter', encounter: command.encounter });
      return;
    case 'party-leave':
      leaveStoryCompanionWithBaseline(command.companion, ctx.baseline, {
        party: ctx.party,
        cooldowns: ctx.cooldowns,
        frenzyAnimations: ctx.frenzyAnimations,
        lootPity: ctx.lootPity,
        ...ctx.leaveBaselineState,
      });
      return;
    case 'party-join':
    case 'party-control':
    case 'health':
    case 'mana':
    case 'equip':
    case 'unequip-destroy':
      applyActorStoryCommand(command, {
        bag: ctx.bag,
        hero: ctx.hero,
        party: ctx.party,
        fallback: ctx.fallbackPlayer,
        fallbackClassId: ctx.fallbackClassId,
        lootPity: ctx.lootPity,
      });
      return;
    default:
      throw new Error('未知剧情游戏命令');
  }
}

/** 构造正式读档时“已被后续剧情结清的过期 waiting 遭遇”修补命令与新运行时快照。 */
export function buildSupersededEncounterRepair(
  campaign: Campaign,
  storyWorld: StoryWorldState,
  runtimeSnapshot: StoryRuntimeSnapshot,
  isEncounterSpawnDefeated: (encounterId: string, spawnId: string) => boolean,
): {
  commands: StoryCommand[];
  nextRuntime: StoryRuntimeSnapshot;
  runs: string[];
  events: string[];
} | undefined {
  const encounters = new Map<string, { map: string; status: string; spawns: readonly { id: string; enemyId: string }[] }>();
  for (const encounter of storyWorld.activeEncounters) encounters.set(encounter.id, encounter);
  const superseded = findSupersededWaitingEncounters(campaign, runtimeSnapshot, encounters, isEncounterSpawnDefeated);
  if (!superseded.length) return undefined;
  const settledIds = new Set(superseded.map(entry => entry.runId));
  let completedEvents = [...runtimeSnapshot.completedEvents];
  let encounterResults = [...runtimeSnapshot.encounterResults];
  const commands: StoryCommand[] = [];
  for (const entry of superseded) {
    commands.push(...entry.commands);
    if (entry.eventId && !completedEvents.includes(entry.eventId)) {
      completedEvents = [...completedEvents, entry.eventId];
      commands.push({ type: 'flag', flag: entry.eventId });
    }
    const resultId = `result:${entry.encounterId}:won`;
    if (!encounterResults.includes(resultId)) {
      encounterResults = [...encounterResults, resultId].slice(-ENCOUNTER_RESULT_HISTORY_LIMIT);
    }
  }
  return {
    commands,
    nextRuntime: {
      ...runtimeSnapshot,
      runs: runtimeSnapshot.runs.filter(run => !settledIds.has(run.id)),
      completedEvents,
      encounterResults,
    },
    runs: superseded.map(entry => entry.runId),
    events: superseded.flatMap(entry => (entry.eventId ? [entry.eventId] : [])),
  };
}

const nearEventsCache = new WeakMap<Campaign, ReadonlyMap<string, readonly StoryEvent[]>>();

function nearEventsByActor(campaign: Campaign): ReadonlyMap<string, readonly StoryEvent[]> {
  const cached = nearEventsCache.get(campaign);
  if (cached) return cached;
  const groups = new Map<string, StoryEvent[]>();
  for (const event of campaign.events) {
    if (event.source !== 'near' || !event.near) continue;
    const list = groups.get(event.near);
    if (list) list.push(event);
    else groups.set(event.near, [event]);
  }
  for (const list of groups.values()) list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  nearEventsCache.set(campaign, groups);
  return groups;
}

/** 首次触发优先于可重复回放；运行中的事件不重复命中。 */
export function resolveNearStoryEvent(
  campaign: Campaign,
  runtimeSnapshot: StoryRuntimeSnapshot,
  completed: () => ReadonlySet<string>,
  entity: Pick<EntityPlacement, 'id' | 'actor' | 'characterId'>,
  mapId: string | undefined,
  onHasCandidates: () => void,
  evaluateCondition: (condition: StoryCondition) => boolean,
): StoryEvent | undefined {
  const candidates = nearEventsByActor(campaign).get(entity.actor);
  if (!candidates?.length) return undefined;
  onHasCandidates();
  const runs = runtimeSnapshot.runs;
  const doneSet = completed();
  let replay: StoryEvent | undefined;
  for (const event of candidates) {
    if (event.map !== undefined && event.map !== mapId) continue;
    if (event.entity !== undefined && event.entity !== entity.id) continue;
    if (event.nearCharacterId !== undefined && event.nearCharacterId !== entity.characterId) continue;
    if (runs.some(run => run.eventId === event.id && (run.status === 'running' || run.status === 'waiting'))) continue;
    const done = doneSet.has(event.id);
    if (done && !event.repeat) continue;
    if (event.condition && !evaluateCondition(event.condition)) continue;
    if (!done) return event;
    replay ??= event;
  }
  return replay;
}

export interface ApplyStoryCommandsHost {
  readonly campaign: Campaign;
  readonly bag: Bag;
  readonly hero?: BattleCharacter;
  readonly party?: PartyRoster;
  readonly fallbackClassId?: string;
  readonly questBook: QuestBook;
  readonly questCoordinator: SessionQuestCoordinator;
  readonly storyWorld: StoryWorldState;
  readonly enemyStore: SessionEnemyStore;
  readonly cooldowns: CombatCooldownStore;
  readonly frenzyAnimations: FrenzyAnimationMemory;
  readonly lootPity: LootPity;
  readonly choiceWrites: Map<string, number>;
  readonly leaveBaselineState: () => {
    performanceLogging: boolean;
    storyCommandDepth: number;
    performanceBaseline: StoryCommandBaseline;
  };
  groundLoot(): GroundLootStore;
  getCoins(): number;
  gainMoney(amount: number): void;
  spendMoney(amount: number): void;
  gainExperience(amount: number): void;
  noteReservedGrant(item: string): void;
  bumpChoiceWriteRevision(): void;
  getPlayerState(): Readonly<StoryPlayerState> | undefined;
  setPlayerState(value: Readonly<StoryPlayerState> | undefined): void;
  getRuntimeSnapshot(): StoryRuntimeSnapshot;
  adoptRuntime(snapshot: StoryRuntimeSnapshot): void;
  restoreRuntimeSnapshot(snapshot: StoryRuntimeSnapshot): void;
  getPendingNotification(): boolean;
  setPendingNotification(value: boolean): void;
  batchNotifications<T>(operation: () => T): T;
  emit(): void;
  refresh(): void;
  questContext(): QuestContext;
  applyQuestCommand(command: QuestCommand): void;
  recordPerformance(touched: Iterable<StorySubsystem>): void;
  captureBaseline(touched: ReadonlySet<StorySubsystem>): StoryCommandBaseline;
  restoreBaseline(touched: ReadonlySet<StorySubsystem>, baseline: StoryCommandBaseline): void;
  runDeferredStoryScope(deferFinalize: boolean, operation: () => void): void;
}

/** 两阶段剧情命令提交与回执编排：按命令表懒抓基线，支持导演分支求值失败回滚。 */
export function applySessionStoryCommands(
  host: ApplyStoryCommandsHost,
  commands: readonly StoryCommand[],
  checkpoint?: StoryRuntimeSnapshot,
  options: { deferFinalize?: boolean } = {},
): StoryCommitReceipt {
  if (!commands.length) {
    if (!checkpoint) return { finalize() {}, rollback() {} };
    const prev = host.getRuntimeSnapshot();
    let active = true;
    host.adoptRuntime(checkpoint);
    const next = host.getRuntimeSnapshot();
    if (next.runs !== prev.runs || next.completedEvents !== prev.completedEvents) host.emit();
    return {
      finalize: () => { active = false; },
      rollback: () => {
        if (!active) return;
        active = false;
        host.restoreRuntimeSnapshot(prev);
        host.emit();
      },
    };
  }
  host.refresh();
  const touched = new Set<StorySubsystem>();
  for (const command of commands) for (const subsystem of storyCommandSubsystems(command)) touched.add(subsystem);
  touched.add('questBook');
  if (checkpoint) touched.add('runtimeSnapshot');
  if (!options.deferFinalize) host.recordPerformance(touched);
  const baseline = host.captureBaseline(touched);
  const pending = host.getPendingNotification();
  let active = true;
  const receipt: StoryCommitReceipt = {
    finalize: () => { active = false; },
    rollback: () => {
      if (!active) return;
      active = false;
      host.restoreBaseline(touched, baseline);
      host.setPendingNotification(pending);
      host.emit();
    },
  };
  host.runDeferredStoryScope(!!options.deferFinalize, () => {
    host.batchNotifications(() => {
      try {
        const currentPlayer = host.getPlayerState();
        const playerState = currentPlayer ? { ...currentPlayer } : undefined;
        const execCtx: StoryCommandExecutionContext = {
          campaignStartMap: host.campaign.start.map,
          bag: host.bag,
          hero: host.hero,
          party: host.party,
          fallbackPlayer: playerState,
          fallbackClassId: host.fallbackClassId,
          questBook: host.questBook,
          storyWorld: host.storyWorld,
          enemyStore: host.enemyStore,
          cooldowns: host.cooldowns,
          frenzyAnimations: host.frenzyAnimations,
          lootPity: host.lootPity,
          choiceWrites: host.choiceWrites,
          baseline,
          leaveBaselineState: host.leaveBaselineState(),
          groundLoot: () => host.groundLoot(),
          getCoins: () => host.getCoins(),
          gainMoney: amount => host.gainMoney(amount),
          spendMoney: amount => host.spendMoney(amount),
          gainExperience: amount => host.gainExperience(amount),
          noteReservedGrant: item => host.noteReservedGrant(item),
          bumpChoiceWriteRevision: () => host.bumpChoiceWriteRevision(),
          refresh: () => host.refresh(),
          applyQuestCommand: questCommand => host.applyQuestCommand(questCommand),
        };
        for (const command of commands) executeStoryCommand(command, execCtx);
        if (touched.has('playerState')) host.setPlayerState(playerState ? Object.freeze(playerState) : undefined);
        if (checkpoint) host.adoptRuntime(checkpoint);
        const runtime = host.getRuntimeSnapshot();
        if (runtime.runs.some(run => run.waiting) || commands.some(command => command.type === 'encounter')) {
          validateSessionStoryLinks(host.campaign, host.storyWorld.captureState(), runtime);
        }
        host.refresh();
        host.questCoordinator.recordProjection(
          host.questBook,
          host.bag.revision,
          host.party?.controlledId ?? 'player',
          () => host.questContext(),
        );
        host.emit();
      } catch (error) {
        host.restoreBaseline(touched, baseline);
        host.setPendingNotification(pending);
        throw error;
      }
    });
  });
  if (!options.deferFinalize) active = false;
  return receipt;
}

/** 按遭遇实例的插入顺序建立 id 与 definitionId 到最新状态的索引，确保重播遭遇时读取最新实例。 */
export function indexEncounterStatuses(
  statuses: ReadonlyMap<string, { status: 'prepared' | 'active' | 'won' | 'lost'; definitionId?: string }>,
): ReadonlyMap<string, 'prepared' | 'active' | 'won' | 'lost'> {
  const index = new Map<string, 'prepared' | 'active' | 'won' | 'lost'>();
  for (const [instanceId, entry] of statuses) {
    index.set(instanceId, entry.status);
    if (entry.definitionId) index.set(entry.definitionId, entry.status);
  }
  return index;
}

/** 构造“削弱任务目标变成同格可交互角色”的剧情摆放命令。 */
export function buildWeakenQuestTargetCommand(
  source: { id: string; map: string; x: number; y: number },
  match: {
    quest: { goals: readonly { id: string; characterId?: string }[] };
    change: { actor: string; goal: string; interactText?: string; changedText?: string };
  },
): StoryCommand {
  return {
    type: 'world',
    command: {
      kind: 'place',
      scope: 'visit',
      entity: {
        id: 'quest-target:' + source.id,
        map: source.map,
        actor: match.change.actor,
        characterId: match.quest.goals.find(goal => goal.id === match.change.goal)?.characterId,
        authority: 'story',
        captureSourceId: source.id,
        x: source.x,
        y: source.y,
        visible: true,
        hint: match.change.interactText || match.change.changedText,
      },
    },
  };
}
