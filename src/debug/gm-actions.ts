/**
 * GM 动作层（面板、`globalThis.gm` 与无头测试共用）。
 * 硬约束：严禁依赖 Phaser 或 UI 模块；除编程错误外统一返回 `{ok, reason}`。
 */
import type { Campaign, CampaignQuest } from '../domain/campaign.ts';
import type { Session, SessionState } from '../domain/session.ts';
import type { StoryDirector } from '../domain/story-director.ts';
import type { TravelDestination } from '../domain/content.ts';
import type { ItemCategory } from '../domain/story-interface.ts';
import { buildQuestCatalog, projectQuestCatalog, type QuestCatalogGroup } from './quest-catalog.ts';
import { applyQuestStartPlan, planQuestStart, type QuestAcceptCandidate, type QuestStartMode, type QuestStartPlan } from './quest-jump.ts';
import { organizedDebugInventory } from '../domain/inventory.ts';
import { storyConditionReferences } from '../domain/story-condition.ts';
import { storyExitTargets, type StoryEvent, type StoryNode } from '../domain/story-graph.ts';
import { encounterSpawnId } from '../domain/world-enemies.ts';
import { buildStatusDigest, sendStatusReport } from '../application/status-report.ts';

interface GmResult { ok: boolean; reason?: string }

/** 跳转前快照；world/checkpoint 的字段由装配方解释，动作层不依赖 application。 */
export interface GmStoryJumpSnapshot {
  session: SessionState;
  world: unknown;
  checkpoint?: unknown;
}

/** 场景侧提供的剧情跳转能力；动作层只负责流程和状态，不碰 Phaser。 */
export interface GmStoryJumpPort {
  ready(): boolean;
  capture(): GmStoryJumpSnapshot;
  /** 挡住设置阶段的自动触发，并标记跳转事务进行中（暂停自动存档）。 */
  begin(): void;
  /** 状态设置和传送完成后恢复普通触发，让接取剧情能真正开演。 */
  releaseTriggers(): void;
  closeMenu(): void;
  travel(destination: TravelDestination): Promise<void>;
  /** 播放接取剧情；遇到剧情战斗等待时 Promise 会先 resolve，返回是否真的开始播放。 */
  play(accept: QuestAcceptCandidate): Promise<boolean>;
  /** 等这段接取剧情真正结束（含战斗等待后的续播）；没有这个方法时视为 play 返回即结束。 */
  settled?(accept: QuestAcceptCandidate): Promise<void>;
  restore(snapshot: GmStoryJumpSnapshot): Promise<void>;
  /** 交接后把当前现场记为新的回滚检查点。 */
  checkpoint?(): void;
  /** 结束跳转事务，恢复自动存档与触发。 */
  finish(): void;
  dispose(): void;
}

interface GmRescueResult extends GmResult { from?: unknown; to?: unknown; moved?: boolean }

export type GmItemFilter = 'all' | ItemCategory;

/** 人物页一行：面板只显示，不自己推算角色数值。 */
export interface GmCharacterState {
  id: string;
  name: string;
  level: number;
  experience: number;
  nextLevelExperience: number;
  health: number;
  maxHealth: number;
  mana: number;
  maxMana: number;
  alive: boolean;
  invincible: boolean;
  infiniteMana: boolean;
  oneHitKill: boolean;
  noCooldown: boolean;
}

/** 道具页一格：只列出能真正进背包的物品。 */
export interface GmItemEntry {
  id: string;
  name: string;
  category: ItemCategory;
  icon: string;
  stackable: boolean;
  level: number;
  owned: number;
}

interface GmLevelResult extends GmResult { level?: number; gained?: number }
interface GmSkillResult extends GmResult { learned?: number; maxed?: number }
interface GmGiveResult extends GmResult { item?: string; name?: string; requested?: number; total?: number }
interface GmMoneyResult extends GmResult { money?: number }

/**
 * 战斗侧能力。headless 没有场景时不注入，相关动作如实返回失败，
 * 不假装成功——agent 与面板看到的是同一份结论。
 */
export interface GmCombatPort {
  setInvincible(actorId: string, enabled: boolean): GmResult;
  isInvincible(actorId: string): boolean;
  setInfiniteMana(actorId: string, enabled: boolean): GmResult;
  isInfiniteMana(actorId: string): boolean;
  setOneHitKill(actorId: string, enabled: boolean): GmResult;
  isOneHitKill(actorId: string): boolean;
  /** 把倒下角色救回来并做表现收尾；没有战斗场景时省略。 */
  revive?(actorId: string): GmResult;
}

interface GmActionLogEntry {
  at: string;
  call: string;
  args: readonly unknown[];
  ok: boolean;
  reason?: string;
}

interface GmPorts {
  session: Session;
  campaign: Campaign;
  director?: StoryDirector;
  /** 运行态（模式、锁、就绪…）由装配方提供——动作层不依赖 UI，也不该知道 app 的存在。 */
  status?: () => Record<string, unknown>;
  /** 把当前操控者从墙里/障碍里搬到最近可站点；由装配方注入，动作层不碰 Phaser。 */
  rescue?: () => GmRescueResult;
  /** 无敌、复活这些要落到战斗场景的能力；headless 省略。 */
  combat?: GmCombatPort;
  /** 上报通道。默认走既有的报错收集端点；测试与 Node 里替换掉。 */
  report?: (payload: unknown) => Promise<boolean>;
  setNoclip?: (enabled: boolean) => GmResult;
  isNoclip?: () => boolean;
  setSpeedMultiplier?: (multiplier: number) => GmResult;
  getSpeedMultiplier?: () => number;
  /** 菜单显示对象的诊断快照；正式 UI 场景提供，headless 省略。 */
  ui?: () => unknown;
  /** 剧情跳转的场景侧能力；headless/纯 Node 测试可以省略。 */
  storyJump?: GmStoryJumpPort;
  /** 跳转交接后补一次自动存档请求；装配方接现有的 AutoSaver。 */
  requestAutoSave?: () => void;
}

const LOG_LIMIT = 40;
const MAX_GM_ITEM_QUANTITY = 999;
const MAX_GM_MONEY_GAIN = 100_000_000;
const GM_LEVEL_UP_SKILL_POINTS = 10;

export interface GmActions {
  digest(): Record<string, unknown>;
  rescue(): GmRescueResult;
  characters(): readonly GmCharacterState[];
  levelUp(id: string): GmLevelResult;
  maxSkills(id: string): GmSkillResult;
  restoreHealth(id: string): GmResult;
  restoreMana(id: string): GmResult;
  recoverParty(): GmResult;
  setInvincible(id: string, enabled: boolean): GmResult;
  setInfiniteMana(id: string, enabled: boolean): GmResult;
  setOneHitKill(id: string, enabled: boolean): GmResult;
  setNoCooldown(id: string, enabled: boolean): GmResult;
  setTenSkillPointsPerLevel(enabled: boolean): GmResult;
  isTenSkillPointsPerLevel(): boolean;
  items(filter?: GmItemFilter): readonly GmItemEntry[];
  giveItem(item: string, quantity?: number): GmGiveResult;
  gainMoney(amount: number): GmMoneyResult;
  money(): number;
  dispose(): void;
  completeCurrentQuest(questId?: string): GmResult;
  questCatalog(): QuestCatalogGroup[];
  previewQuestDebug(questId: string, mode?: QuestStartMode): GmResult & { plan?: QuestStartPlan };
  startStoryJump(target: string | QuestStartPlan, mode?: QuestStartMode): Promise<GmResult & { plan?: QuestStartPlan }>;
  setNoclip(enabled: boolean): GmResult;
  isNoclip(): boolean;
  setDoubleSpeed(enabled: boolean): GmResult;
  isDoubleSpeed(): boolean;
  actions(): readonly GmActionLogEntry[];
  report(): Promise<GmResult>;
}

interface GmActionContext {
  readonly ports: GmPorts;
  readonly session: Session;
  readonly campaign: Campaign;
  readonly director?: StoryDirector;
  readonly log: GmActionLogEntry[];
  readonly isDisposed: () => boolean;
  readonly record: (call: string, args: readonly unknown[], result: GmResult) => void;
  readonly run: <T extends GmResult>(call: string, args: readonly unknown[], work: () => T) => T;
  readonly runAsync: <T extends GmResult>(call: string, args: readonly unknown[], work: () => Promise<T>) => Promise<T>;
}

const memberOf = (session: Session, id: string) => id === 'player' ? session.hero : session.party?.get(id);
const activeIds = (session: Session): readonly string[] => session.party?.activeIds ?? (session.hero ? ['player'] : []);
const activeMember = (session: Session, id: string) => activeIds(session).includes(id) ? memberOf(session, id) : undefined;

function characterOf(ports: GmPorts, session: Session, id: string, member: NonNullable<ReturnType<typeof memberOf>>): GmCharacterState {
  const player = member.player;
  return {
    id, name: id === 'player' ? '主角' : session.party?.get(id)?.definition.name ?? id,
    level: player.level, experience: player.experience, nextLevelExperience: player.nextLevelExperience,
    health: player.health, maxHealth: player.maxHealth, mana: player.mana, maxMana: player.maxMana,
    alive: player.health > 0,
    invincible: ports.combat?.isInvincible(id) ?? false,
    infiniteMana: ports.combat?.isInfiniteMana(id) ?? false,
    oneHitKill: ports.combat?.isOneHitKill(id) ?? false,
    noCooldown: session.cooldowns.isFree(id),
  };
}

const completionEventCache = new WeakMap<Campaign, Map<string, StoryEvent[]>>();

/** 事件脚本里会结算某个任务的事件；区域、选择、近身等来源都算。 */
function questCompletionEvents(campaign: Campaign): ReadonlyMap<string, StoryEvent[]> {
  const cached = completionEventCache.get(campaign);
  if (cached) return cached;
  const nodes = new Map<string, StoryNode>();
  for (const [scriptName, script] of Object.entries(campaign.scripts)) {
    for (const node of script.nodes) nodes.set(`${scriptName}\u0000${node.id}`, node);
  }
  const result = new Map<string, StoryEvent[]>();
  const add = (event: StoryEvent, questId: string): void => {
    const list = result.get(questId);
    if (list) {
      if (!list.includes(event)) list.push(event);
    } else result.set(questId, [event]);
  };
  for (const event of campaign.events) {
    if (!campaign.scripts[event.script]) continue;
    const seen = new Set<string>();
    const stack = [{ script: event.script, node: campaign.scripts[event.script]!.entry }];
    const completed = new Set<string>();
    while (stack.length) {
      const current = stack.pop()!;
      const key = `${current.script}\u0000${current.node}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const node = nodes.get(key);
      if (!node) continue;
      for (const command of node.commands) {
        if (command.type !== 'quest' || !('quest' in command.command)) continue;
        const cmd = command.command;
        if (cmd.type === 'script-complete' || cmd.type === 'complete') completed.add(cmd.quest);
      }
      for (const target of storyExitTargets(node.exit)) {
        if (campaign.scripts[target.script]) stack.push(target);
      }
    }
    for (const questId of completed) add(event, questId);
  }
  for (const quest of campaign.quests) {
    const event = quest.interactionEvent ? campaign.events.find(candidate => candidate.id === quest.interactionEvent) : undefined;
    if (event) add(event, quest.id);
  }
  completionEventCache.set(campaign, result);
  return result;
}

/** 把任务直接置为正常剧情会到达的就绪状态，不触发自动剧情；调用方负责显式播放结算事件。 */
function installQuestReady(session: Session, quest: CampaignQuest): void {
  const snapshot = session.questBook.captureState();
  const entry = snapshot.quests.find(([id]) => id === quest.id);
  if (!entry) return;
  entry[1] = {
    ...entry[1],
    status: 'ready',
    goals: Object.fromEntries(quest.goals.map(goal => [goal.id, goal.quantity])),
  };
  session.questBook.installTrustedState(snapshot);
}

/** 事件脚本里第一张舞台的明确地图；只用于手动触发时给动态舞台兜底。 */
function firstStageMap(campaign: Campaign, scriptName: string): string | undefined {
  const nodes = new Map<string, StoryNode>();
  for (const [name, script] of Object.entries(campaign.scripts)) {
    for (const node of script.nodes) nodes.set(`${name}\u0000${node.id}`, node);
  }
  const seen = new Set<string>();
  const stack = [{ script: scriptName, node: campaign.scripts[scriptName]!.entry }];
  while (stack.length) {
    const current = stack.pop()!;
    const key = `${current.script}\u0000${current.node}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const node = nodes.get(key);
    if (!node) continue;
    if (node.stage?.map) return node.stage.map;
    for (const action of node.presentation) if (action.type === 'stage') return action.map;
    for (const target of storyExitTargets(node.exit)) {
      if (campaign.scripts[target.script]) stack.push(target);
    }
  }
  return undefined;
}

/**
 * 把任务推到正常剧情会到达的状态，并显式播放它的事件。
 * 事件地图优先用事件本身的触发地图，其次用脚本第一张舞台写明的具体地图；
 * 这样手动触发不会把依赖“当前地图”的演出留在地下城/旧图。
 */
function armReadyStoryEvent(
  session: Session, campaign: Campaign, director: StoryDirector, quest: CampaignQuest,
): boolean {
  if (quest.completion === 'internal') return false;
  const state = session.questBook.state(quest.id);
  if (!state) return false;
  const completedEvents = new Set(session.runtimeState.completedEvents);
  const eligible = (candidate: StoryEvent): boolean =>
    storyConditionReferences(candidate.condition).quests.has(quest.id)
    && !session.flags.has(candidate.id)
    && (candidate.repeat || !completedEvents.has(candidate.id))
    && (candidate.condition === undefined || session.evaluateCondition(candidate.condition))
    && director.allowsAutomaticEvent(candidate);
  const findCompletion = (): StoryEvent | undefined =>
    (questCompletionEvents(campaign).get(quest.id) ?? []).find(eligible);
  const findReadyEvent = (): StoryEvent | undefined =>
    campaign.events.find(candidate => candidate.source === 'quest' && eligible(candidate));

  let event = findCompletion() ?? findReadyEvent();
  if (!event && state.status !== 'ready') {
    installQuestReady(session, quest);
    event = findCompletion() ?? findReadyEvent();
  }
  if (!event) return false;
  const mapOverride = event.map ?? firstStageMap(campaign, event.script);
  void director.trigger({ id: event.id, script: event.script }, mapOverride)
    .catch(error => console.error('GM 完成任务剧情触发失败', error));
  return true;
}

function waitingStoryCombatState(session: Session) {
  const targets = new Set<string>();
  for (const [id, state] of session.quests) {
    if (state.status !== 'active' && state.status !== 'ready') continue;
    for (const goal of session.definition(id)?.goals ?? []) if (goal.kind === 'defeat') targets.add(goal.target);
  }
  if (!targets.size) return { encounters: [], driven: new Set<string>() };
  const encounters = session.storyWorld.activeEncounters.filter(encounter =>
    encounter.spawns.some(spawn => targets.has(spawn.enemyId)) &&
    session.runtimeState.runs.some(run => run.status === 'waiting' && run.waiting?.encounter === encounter.id));
  const enemyIds = new Set(encounters.flatMap(encounter => encounter.spawns.map(spawn => spawn.enemyId)));
  const driven = new Set<string>();
  for (const [id, state] of session.quests) {
    if (state.status !== 'active' && state.status !== 'ready') continue;
    if ((session.definition(id)?.goals ?? []).some(goal => goal.kind === 'defeat' && enemyIds.has(goal.target))) driven.add(id);
  }
  return { encounters, driven };
}

function createCharacterGmActions(ctx: GmActionContext): Pick<
  GmActions,
  'characters' | 'levelUp' | 'maxSkills' | 'restoreHealth' | 'restoreMana' | 'recoverParty'
  | 'setInvincible' | 'setInfiniteMana' | 'setOneHitKill' | 'setNoCooldown' | 'setTenSkillPointsPerLevel' | 'isTenSkillPointsPerLevel'
> {
  const { ports, session, run } = ctx;
  return {
    characters: () => activeIds(session).flatMap(id => {
      const member = memberOf(session, id);
      return member ? [characterOf(ports, session, id, member)] : [];
    }),
    levelUp: id => run('levelUp', [id], () => {
      const member = activeMember(session, id);
      if (!member) return { ok: false, reason: `没有上阵角色：${id}` };
      const player = member.player;
      if (player.health <= 0) return { ok: false, reason: '角色已倒下，请先回满 HP 复活' };
      if (player.nextLevelExperience <= 0) return { ok: false, reason: '已经满级' };
      const delta = player.nextLevelExperience - player.experience;
      if (delta <= 0) return { ok: false, reason: '经验数据不可用，无法计算到下一级' };
      const gained = member.addExperience(delta);
      if (gained <= 0) return { ok: false, reason: '升级未生效' };
      return { ok: true, level: member.player.level, gained };
    }),
    maxSkills: id => run('maxSkills', [id], () => {
      if (!activeMember(session, id)) return { ok: false, reason: `没有上阵角色：${id}` };
      let result: { learned: number; maxed: number };
      if (id === 'player') result = session.skills.maxAll();
      else {
        const companion = session.party?.get(id);
        if (!companion) return { ok: false, reason: `没有该角色：${id}` };
        const catalog = session.battleCatalog;
        if (!catalog) return { ok: false, reason: '当前会话没有战斗目录，无法拉满佣兵技能' };
        result = companion.skills.maxAll(catalog, companion.classId);
      }
      session.emit();
      return { ok: true, ...result };
    }),
    restoreHealth: id => run('restoreHealth', [id], () => {
      const member = activeMember(session, id);
      if (!member) return { ok: false, reason: `没有上阵角色：${id}` };
      if (member.player.health > 0) { member.setHealth(member.player.maxHealth); return { ok: true }; }
      const revive = ports.combat?.revive;
      if (!revive) return { ok: false, reason: '角色已倒下，当前会话无法完成复活' };
      return revive(id);
    }),
    restoreMana: id => run('restoreMana', [id], () => {
      const member = activeMember(session, id);
      if (!member) return { ok: false, reason: `没有上阵角色：${id}` };
      if (member.player.health <= 0) return { ok: false, reason: '角色已倒下，请先回满 HP 复活' };
      member.setMana(member.player.maxMana);
      return { ok: true };
    }),
    recoverParty: () => run('recoverParty', [], () => {
      const ids = activeIds(session);
      if (!ids.length) return { ok: false, reason: '当前会话没有角色' };
      const revive = ports.combat?.revive;
      let healed = 0, revived = 0, blocked = 0, blockedReason = '';
      for (const id of ids) {
        const member = memberOf(session, id);
        if (!member) continue;
        if (member.player.health > 0) { member.recover(); healed += 1; continue; }
        if (!revive) { blocked += 1; continue; }
        const result = revive(id);
        if (result.ok) revived += 1; else { blocked += 1; blockedReason ||= result.reason ?? ''; }
      }
      if (!healed && !revived) return { ok: false, reason: blockedReason || '没有可恢复的角色' };
      return { ok: true, ...(blocked ? { reason: `${blocked} 名倒下角色未能复活` } : {}) };
    }),
    setInvincible: (id, enabled) => run('setInvincible', [id, enabled], () => {
      if (!activeMember(session, id)) return { ok: false, reason: `没有上阵角色：${id}` };
      if (!ports.combat) return { ok: false, reason: '当前会话没有战斗场景，无法切换无敌' };
      return ports.combat.setInvincible(id, enabled);
    }),
    setInfiniteMana: (id, enabled) => run('setInfiniteMana', [id, enabled], () => {
      if (!activeMember(session, id)) return { ok: false, reason: `没有上阵角色：${id}` };
      if (!ports.combat) return { ok: false, reason: '当前会话没有战斗场景，无法切换无限蓝' };
      return ports.combat.setInfiniteMana(id, enabled);
    }),
    setOneHitKill: (id, enabled) => run('setOneHitKill', [id, enabled], () => {
      if (!activeMember(session, id)) return { ok: false, reason: `没有上阵角色：${id}` };
      if (!ports.combat) return { ok: false, reason: '当前会话没有战斗场景，无法切换一击必杀' };
      return ports.combat.setOneHitKill(id, enabled);
    }),
    setNoCooldown: (id, enabled) => run('setNoCooldown', [id, enabled], () => {
      if (!activeMember(session, id)) return { ok: false, reason: `没有上阵角色：${id}` };
      session.cooldowns.setFree(id, enabled);
      return { ok: true };
    }),
    setTenSkillPointsPerLevel: enabled => run('setTenSkillPointsPerLevel', [enabled], () => {
      session.setLevelUpSkillPoints(enabled ? GM_LEVEL_UP_SKILL_POINTS : undefined);
      return { ok: true };
    }),
    isTenSkillPointsPerLevel: () => session.levelUpSkillPoints === GM_LEVEL_UP_SKILL_POINTS,
  };
}

function createInventoryGmActions(ctx: GmActionContext): Pick<GmActions, 'items' | 'giveItem' | 'gainMoney' | 'money'> {
  const { session, run } = ctx;
  return {
    items: (filter = 'all') => {
      const definitions = session.bag.catalog.items;
      const counts = session.bag.counts;
      const eligible = Object.entries(definitions).filter(([, definition]) =>
        !definition.pickup && !definition.equipment?.locked && (filter === 'all' || definition.category === filter));
      return organizedDebugInventory(new Map(eligible.map(([id]) => [id, 1] as const)), definitions)
        .map(([id]) => {
          const definition = definitions[id]!;
          return { id, name: definition.name, category: definition.category, icon: definition.icon,
            stackable: definition.stackable, level: definition.level, owned: counts.get(id) ?? 0 };
        });
    },
    giveItem: (item, quantity = 1) => run('giveItem', [item, quantity], () => {
      const definition = session.bag.catalog.items[item];
      if (!definition) return { ok: false, reason: `未找到物品：${item}` };
      if (definition.pickup) return { ok: false, reason: '该物品只能在地面拾取，不能直接发放' };
      if (definition.equipment?.locked) return { ok: false, reason: '剧情专属装备不能放入背包' };
      if (!Number.isSafeInteger(quantity) || quantity <= 0) return { ok: false, reason: '数量必须是正整数' };
      if (quantity > MAX_GM_ITEM_QUANTITY) return { ok: false, reason: '单次最多发放 999 个' };
      session.bag.add(item, quantity);
      session.emit();
      return { ok: true, item, name: definition.name, requested: quantity, total: session.bag.count(item) };
    }),
    gainMoney: amount => run('gainMoney', [amount], () => {
      if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: '金币数量必须是正整数' };
      if (amount > MAX_GM_MONEY_GAIN) return { ok: false, reason: '单次最多增加 100,000,000' };
      session.gainMoney(amount);
      return { ok: true, money: session.money };
    }),
    money: () => session.money,
  };
}

function settleJumpSession(ctx: GmActionContext): void {
  const { ports, session, director } = ctx;
  director?.holdTriggers();
  try {
    session.questBook.clearDebugOverrides();
    session.emit();
    ports.storyJump?.finish();
    ports.storyJump?.checkpoint?.();
    ports.requestAutoSave?.();
  } finally {
    director?.releaseTriggers();
  }
}

async function rollbackStoryJump(
  ctx: GmActionContext, before: GmStoryJumpSnapshot, plan: QuestStartPlan, reason: string,
): Promise<GmResult & { plan?: QuestStartPlan }> {
  if (ctx.isDisposed()) return { ok: false, reason: '会话已经关闭', plan };
  ctx.director?.holdTriggers();
  try {
    ctx.session.questBook.clearDebugOverrides();
    await ctx.ports.storyJump?.restore(before);
  } finally { ctx.ports.storyJump?.finish(); }
  return { ok: false, reason, plan };
}

function hasUnfinishedJumpRun(session: Session, director?: StoryDirector): boolean {
  return director?.runtime.snapshot().runs.some(run => {
    if (run.status !== 'waiting') return run.status === 'running';
    const encounter = run.waiting && session.storyWorld.encounter(run.waiting.encounter);
    return !run.eventId || !encounter || encounter.map === session.storyWorld.currentLocation?.map;
  }) ?? false;
}

async function performStoryJump(
  ctx: GmActionContext, target: string | QuestStartPlan, mode?: QuestStartMode,
): Promise<GmResult & { plan?: QuestStartPlan }> {
  const { ports, session, campaign, director } = ctx;
  const storyJump = ports.storyJump;
  if (!storyJump) return { ok: false, reason: '当前环境没有剧情跳转能力' };
  if (!storyJump.ready()) return { ok: false, reason: '请等待地图加载完成' };
  if (director?.busy) return { ok: false, reason: '剧情正在播放，请先结束当前剧情' };
  let plan: QuestStartPlan;
  try { plan = typeof target === 'string' ? planQuestStart(campaign, session, target, mode) : target; }
  catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
  if (hasUnfinishedJumpRun(session, director)) return { ok: false, reason: '当前有未结束的剧情运行，请先处理', plan };
  if (plan.mode === 'available' && plan.conditionPatch.unsatisfied.length) {
    const fallback = plan.quest.completion === 'talk' ? '从待交付开始' : '从进行中开始';
    return { ok: false, reason: `接取剧情条件无法自动补齐：${plan.conditionPatch.unsatisfied.join('；')}；可改用“${fallback}”`, plan };
  }
  if (!plan.destination) return { ok: false, reason: '找不到所选阶段的地点', plan };
  let before: GmStoryJumpSnapshot;
  try { before = storyJump.capture(); }
  catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error), plan }; }
  const questId = typeof target === 'string' ? target : target.questId;
  const accept = plan.accept;
  try {
    director?.setAutomaticEventFilter(() => false);
    storyJump.begin();
    applyQuestStartPlan(session, plan);
    director?.runtime.restore(session.runtimeState);
    await storyJump.travel(plan.destination);
    if (session.storyWorld.currentLocation?.map !== plan.destination.map) throw new Error('未到达所选阶段的地图');
    const event = accept?.eventId && campaign.events.find(entry => entry.id === accept.eventId);
    if (event && event.condition && !session.evaluateCondition(event.condition)) throw new Error('到达现场后仍未满足接取剧情的条件');
  } catch (error) {
    return await rollbackStoryJump(ctx, before, plan, error instanceof Error ? error.message : String(error));
  } finally {
    director?.setAutomaticEventFilter(undefined);
  }
  if (ctx.isDisposed()) return { ok: false, reason: '会话已经关闭', plan };
  const cyclesBeforeIntake = session.questBook.completedCycles(questId);
  storyJump.releaseTriggers();
  let playError: string | undefined;
  if (accept) {
    try {
      if (!await storyJump.play(accept)) return rollbackStoryJump(ctx, before, plan, '接取剧情未开始');
      await storyJump.settled?.(accept);
      if (accept.eventId && director && director.runtime.eventStatus(accept.eventId) !== 'completed') throw new Error('接取剧情未完成');
    } catch (error) {
      playError = error instanceof Error ? error.message : String(error);
      globalThis.storyDiagnostics?.record('story-jump-play-failed', { quest: questId, message: playError }, false);
    }
  } else storyJump.closeMenu();
  if (ctx.isDisposed()) return { ok: false, reason: '会话已经关闭', plan };
  settleJumpSession(ctx);
  if (playError) return { ok: false, reason: `接取剧情播放失败：${playError}`, plan };
  const status = session.status(questId);
  const reached = accept
    ? status === 'ready' || (status === 'active' && plan.quest.completion !== 'talk') || session.questBook.completedCycles(questId) > cyclesBeforeIntake
    : status === plan.mode;
  if (!reached) return { ok: false, reason: `「${plan.quest.title}」未进入所选阶段`, plan };
  return { ok: true, reason: plan.warnings.join('；') || undefined, plan };
}

function createQuestAndWorldGmActions(ctx: GmActionContext): Pick<
  GmActions,
  'digest' | 'rescue' | 'completeCurrentQuest' | 'questCatalog' | 'previewQuestDebug' | 'startStoryJump'
  | 'setNoclip' | 'isNoclip' | 'setDoubleSpeed' | 'isDoubleSpeed' | 'actions' | 'report'
> {
  const { ports, session, campaign, director, log, record, run, runAsync } = ctx;
  let combatSettlementSerial = 0;
  const questCatalogIndex = buildQuestCatalog(campaign);
  let questCatalogCache: { version: number; value: QuestCatalogGroup[] } | undefined;
  let jumpStarting = false;

  const waitingStoryCombats = (targetId: string) => {
    const { encounters, driven } = waitingStoryCombatState(session);
    if (!encounters.length) return [];
    const target = session.definition(targetId);
    const wrapper = !!target && (target.completion === 'story' || target.goals.length === 0);
    return wrapper || driven.has(targetId) ? encounters : [];
  };

  const settleStoryCombats = (encounters: ReturnType<typeof waitingStoryCombats>) => {
    const storyDirector = director;
    if (!storyDirector) throw new Error('当前环境没有剧情导演，无法结算剧情战斗');
    const enemyIds = new Set(encounters.flatMap(encounter => encounter.spawns.map(spawn => spawn.enemyId)));
    const driven = new Set<string>();
    for (const [id, state] of session.quests) {
      if (state.status !== 'active' && state.status !== 'ready') continue;
      if ((session.definition(id)?.goals ?? []).some(goal => goal.kind === 'defeat' && enemyIds.has(goal.target))) driven.add(id);
    }
    for (const encounter of encounters) {
      for (const spawn of encounter.spawns) {
        session.enemyDefeated({ ...spawn, id: encounterSpawnId(encounter.id, spawn.id), respawn: false });
      }
      void storyDirector.encounterResult(encounter.id, 'won', `gm-complete:${++combatSettlementSerial}:${encounter.id}`)
        .catch(error => console.error('GM 剧情战斗结算失败', error));
    }
    return { driven, count: encounters.length };
  };

  const digest = () => buildStatusDigest({ session, campaign, director, status: ports.status, ui: ports.ui, gmActions: log });
  return {
    digest,
    rescue: () => {
      let result: GmRescueResult;
      try { result = ports.rescue?.() ?? { ok: false, reason: '当前会话不支持脱困' }; }
      catch (error) { result = { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
      record('rescue', [], result);
      return result;
    },
    completeCurrentQuest: (questId?: string) => run('completeCurrentQuest', [questId], () => {
      const waitingCombats = waitingStoryCombatState(session);
      let firstActiveId: string | undefined;
      for (const [id, state] of session.quests) {
        if (state.status === 'active') { firstActiveId = id; break; }
      }
      let targetId = questId ?? session.currentQuest()?.id ?? waitingCombats.driven.values().next().value ?? firstActiveId;
      if (!questId && targetId && waitingCombats.encounters.length) {
        const current = session.definition(targetId);
        const wrapper = !!current && (current.completion === 'story' || current.goals.length === 0);
        if (!wrapper && !waitingCombats.driven.has(targetId)) targetId = waitingCombats.driven.values().next().value ?? targetId;
      }
      if (!targetId) return { ok: false, reason: '当前没有进行中的任务' };
      const quest = session.definition(targetId);
      if (!quest) return { ok: false, reason: `未找到任务定义：${targetId}` };
      const status = session.status(targetId);
      if (status === 'completed') return { ok: false, reason: `任务「${quest.title}」已完成` };
      if (status === 'available') {
        session.applyStoryCommands([{ type: 'quest', command: { type: 'accept', quest: targetId, cycle: session.questBook.state(targetId)?.cycle } }]);
      }
      for (const item of quest.handoverItems ?? []) {
        const held = session.bag.count(item.item);
        if (held < item.quantity) session.bag.add(item.item, item.quantity - held);
      }
      const storyCombats = waitingStoryCombats(targetId);
      if (storyCombats.length && !director) return { ok: false, reason: '当前环境没有剧情导演，无法结算剧情战斗' };
      const settled = storyCombats.length ? settleStoryCombats(storyCombats) : { driven: new Set<string>(), count: 0 };
      let storyReady = false;
      if (!settled.driven.has(targetId)) {
        storyReady = director ? armReadyStoryEvent(session, campaign, director, quest) : false;
        if (!storyReady && settled.count === 0) {
          session.applyStoryCommands([{
            type: 'quest',
            command: { type: 'script-complete', quest: targetId, cycle: session.questBook.state(targetId)?.cycle },
          }]);
        } else if (!storyReady) {
          return { ok: true, reason: `已结算 ${settled.count} 场剧情战斗，任务「${quest.title}」等待剧情完成` };
        }
      }
      return {
        ok: true,
        reason: settled.driven.has(targetId)
          ? `已结算 ${settled.count} 场剧情战斗，任务「${quest.title}」等待剧情完成`
          : storyReady
            ? `任务「${quest.title}」已就绪，后续剧情继续播放${settled.count ? `；已结算 ${settled.count} 场剧情战斗` : ''}`
            : `已完成任务「${quest.title}」${settled.count ? `；已结算 ${settled.count} 场剧情战斗` : ''}`,
      };
    }),
    questCatalog: () => {
      const version = session.questBook.version;
      if (questCatalogCache?.version === version) return questCatalogCache.value;
      const value = projectQuestCatalog(questCatalogIndex, session.quests);
      questCatalogCache = { version, value };
      return value;
    },
    previewQuestDebug: (questId, mode) => run('previewQuestDebug', [questId, mode], (): GmResult & { plan?: QuestStartPlan } => {
      try { return { ok: true, plan: planQuestStart(campaign, session, questId, mode) }; }
      catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
    }),
    startStoryJump: (target, mode) => {
      if (jumpStarting) return Promise.resolve({ ok: false, reason: '正在执行剧情跳转' });
      jumpStarting = true;
      const questId = typeof target === 'string' ? target : target.questId;
      return runAsync('startStoryJump', [questId, mode], () => performStoryJump(ctx, target, mode))
        .finally(() => { jumpStarting = false; });
    },
    setNoclip: enabled => run('setNoclip', [enabled], () => ports.setNoclip ? ports.setNoclip(enabled) : { ok: true }),
    isNoclip: () => ports.isNoclip?.() ?? false,
    setDoubleSpeed: enabled => run('setDoubleSpeed', [enabled], () => ports.setSpeedMultiplier ? ports.setSpeedMultiplier(enabled ? 2 : 1) : { ok: true }),
    isDoubleSpeed: () => (ports.getSpeedMultiplier?.() ?? 1) > 1,
    actions: () => [...log],
    report: () => runAsync('report', [], () => sendStatusReport({ kind: 'gm-state', digest: digest(), send: ports.report })),
  };
}

export function createGmActions(ports: GmPorts): GmActions {
  const { session, director } = ports;
  const log: GmActionLogEntry[] = [];
  let disposed = false;

  const record = (call: string, args: readonly unknown[], result: GmResult): void => {
    log.push({ at: new Date().toISOString(), call, args, ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) });
    if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT);
  };
  const run = <T extends GmResult>(call: string, args: readonly unknown[], work: () => T): T => {
    let result: T;
    try { result = work(); }
    catch (error) { result = { ok: false, reason: error instanceof Error ? error.message : String(error) } as T; }
    record(call, args, result);
    return result;
  };
  const runAsync = async <T extends GmResult>(call: string, args: readonly unknown[], work: () => Promise<T>): Promise<T> => {
    let result: T;
    try { result = await work(); }
    catch (error) { result = { ok: false, reason: error instanceof Error ? error.message : String(error) } as T; }
    record(call, args, result);
    return result;
  };

  const ctx: GmActionContext = {
    ports, session, campaign: ports.campaign, director, log,
    isDisposed: () => disposed, record, run, runAsync,
  };

  return {
    ...createCharacterGmActions(ctx),
    ...createInventoryGmActions(ctx),
    ...createQuestAndWorldGmActions(ctx),
    dispose: () => {
      disposed = true;
      session.questBook.clearDebugOverrides();
      director?.setAutomaticEventFilter(undefined);
      ports.storyJump?.dispose();
      log.length = 0;
    },
  };
}
