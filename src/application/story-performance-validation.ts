import type { ClipName, DialogueLine, WorldIndex, WorldMap } from '../domain/content.ts';
import type { Campaign } from '../domain/campaign.ts';
import type { AudioCatalog } from './game-audio.ts';
import { MAX_STORY_CALL_DEPTH, storyExitTargets, type StoryNodeRef } from '../domain/story-graph.ts';
import type { PerformanceAction } from '../domain/story-performance.ts';
import { mapPlacementCandidates } from '../domain/map-placement.ts';
import { NavigationWorld, type NavigationActor, type Placement } from '../domain/navigation-world.ts';
import { findUnexpectedMarkup } from '../domain/text-markup.ts';

const MAX_BRANCH_VISITS = 100_000;

interface ScriptValidationMember {
  actor: string;
  x: number;
  y: number;
  visible: boolean;
  unpositioned?: boolean;
  characterId?: string;
  worldEntityId?: string;
  scenery?: boolean;
}

interface ScriptStageState {
  retainPlayerPosition: boolean;
  map: string;
  camera?: { x: number; y: number };
  members: [string, ScriptValidationMember][];
}

interface ScriptValidationContext {
  readonly name: string;
  readonly world: WorldIndex;
  readonly campaign: Campaign;
  readonly maps?: ReadonlyMap<string, WorldMap>;
  readonly audio?: Pick<AudioCatalog, 'music' | 'effects'>;
  mapId: string;
  retainPlayerPosition: boolean;
  readonly cast: Map<string, ScriptValidationMember>;
  cameraFocus?: { x: number; y: number };
  readonly freshAppears: Map<string, { x: number; y: number; camera: { x: number; y: number } }>;
  navigation?: NavigationWorld;
  readonly participants: Map<string, NavigationActor>;
}

function ensureScript(ctx: ScriptValidationContext, condition: unknown, message: string): void {
  if (!condition) throw new Error(`剧情 ${ctx.name}: ${message}`);
}

function validateQuestTextMarkup(quests: Campaign['quests']): void {
  for (const quest of quests) {
    const fields: [string, string | undefined][] = [
      ['标题', quest.title],
      ['说明', quest.description],
      ['进行中文本', quest.progressText],
      ['完成文本', quest.completeText],
      ...quest.goals.map((goal, idx): [string, string | undefined] => [`目标[${idx}]`, goal.label]),
      ...(quest.targetChanges ?? []).flatMap((change, idx): [string, string | undefined][] => [
        [`目标变化[${idx}].changedText`, change.changedText],
        [`目标变化[${idx}].interactText`, change.interactText],
      ]),
    ];
    for (const [label, text] of fields) {
      if (!text) continue;
      const unexpected = findUnexpectedMarkup(text);
      if (unexpected.length) throw new Error(`任务 ${quest.id} ${label}残留未解析控制码 ${unexpected.join('、')}：${text}`);
    }
  }
}

function validateCastPositions(ctx: ScriptValidationContext): void {
  if (!ctx.navigation) return;
  const placements: Placement[] = [...ctx.participants].map(([id, actor]) => ({
    actor,
    position: ctx.cast.get(id)!,
    enabled: ctx.cast.get(id)!.visible && !ctx.cast.get(id)!.scenery,
  }));
  for (const [id, actor] of ctx.participants) {
    const member = ctx.cast.get(id)!;
    if (id === 'player' && ctx.retainPlayerPosition) continue;
    ensureScript(ctx, member.scenery || !member.visible || ctx.navigation.canPlace(actor.shape(), member, actor, placements),
      `人物落位被地形或其他人物阻挡 ${id} (${member.x},${member.y})`);
  }
}

function registerScriptParticipants(ctx: ScriptValidationContext, map: WorldMap): void {
  ctx.navigation = new NavigationWorld(map);
  for (const id of ctx.cast.keys()) {
    const actor: NavigationActor = {
      shape: () => ctx.world.actors[ctx.cast.get(id)!.actor],
      position: () => ctx.cast.get(id)!,
      enabled: () => ctx.cast.get(id)!.visible && !ctx.cast.get(id)!.scenery,
    };
    ctx.participants.set(id, actor);
    ctx.navigation.register(actor);
  }
}

function validateStageAction(ctx: ScriptValidationContext, action: Extract<PerformanceAction, { type: 'stage' }>): void {
  if (action.audio) {
    ensureScript(ctx, action.audio.music === null || !ctx.audio || ctx.audio.music[action.audio.music], `音乐缺失 ${action.audio.music}`);
    ensureScript(ctx, action.audio.ambience === null || !ctx.audio || ctx.audio.effects[action.audio.ambience], `环境音缺失 ${action.audio.ambience}`);
  }
  if (action.camera) ensureScript(ctx, Number.isFinite(action.camera.x) && Number.isFinite(action.camera.y), '镜头位置无效');
  if (action.curtain) {
    ensureScript(ctx, Number.isFinite(action.curtain.opacity) && action.curtain.opacity >= 0 && action.curtain.opacity <= 1
      && Number.isSafeInteger(action.curtain.color) && action.curtain.color >= 0 && action.curtain.color <= 0xffffff, '幕布状态无效');
  }
  ensureScript(ctx, ctx.world.maps.some(m => m.id === action.map), `地图缺失 ${action.map}`);
  ctx.retainPlayerPosition = action.retainPlayerPosition === true;
  ctx.navigation = undefined;
  ctx.mapId = action.map;
  ctx.cast.clear();
  ctx.participants.clear();
  ctx.cameraFocus = action.camera ? { x: action.camera.x, y: action.camera.y } : { x: action.x, y: action.y };
  ctx.freshAppears.clear();
  ctx.cast.set('player', { actor: ctx.campaign.start.actor, x: action.x, y: action.y, visible: action.playerVisible });
  for (const member of action.cast) {
    ensureScript(ctx, !ctx.cast.has(member.id), `出场标识重复 ${member.id}`);
    ensureScript(ctx, ctx.world.actors[member.actor], `人物资源缺失 ${member.actor}`);
    ctx.cast.set(member.id, member);
  }
  for (const member of ctx.cast.values()) {
    for (const facing of ['north', 'south', 'east', 'west']) {
      ensureScript(ctx, ctx.world.actors[member.actor]?.clips[`idle-${facing}` as ClipName], `待机动画缺失 ${member.actor}/${facing}`);
    }
  }
  if (!ctx.maps) return;
  const map = ctx.maps.get(ctx.mapId);
  ensureScript(ctx, map, `地图未载入 ${ctx.mapId}`);
  ensureScript(ctx, action.x >= 0 && action.x < map!.width && action.y >= 0 && action.y < map!.height,
    `舞台主角坐标越界 (${action.x},${action.y})，地图 ${ctx.mapId} (${map!.width}×${map!.height})`);
  for (const member of action.cast) {
    if (member.unpositioned) continue;
    ensureScript(ctx, member.x >= 0 && member.x < map!.width && member.y >= 0 && member.y < map!.height,
      `舞台演员坐标越界 ${member.id} (${member.x},${member.y})，地图 ${ctx.mapId} (${map!.width}×${map!.height})`);
  }
  const candidates = mapPlacementCandidates(map!, ctx.campaign);
  const bound = new Map<string, string>();
  for (const member of action.cast) {
    if (member.memberId || member.enemyId) continue;
    const matches = member.worldEntityId
      ? candidates.filter(entity => entity.id === member.worldEntityId)
      : member.characterId
        ? candidates.filter(entity => entity.characterId === member.characterId)
        : candidates.filter(entity => entity.actor === member.actor);
    if (matches.length > 1) {
      ensureScript(ctx, false, `人物来源不唯一 ${member.id}（${member.characterId ?? member.actor}）：${matches.slice(0, 6).map(entity => entity.id).join('、')}；请补 worldEntityId`);
    }
    if (matches.length === 1) {
      const owner = bound.get(matches[0].id);
      ensureScript(ctx, !owner, `人物实例重复绑定 ${owner} / ${member.id}（${matches[0].id}）`);
      bound.set(matches[0].id, member.id);
    }
  }
  registerScriptParticipants(ctx, map!);
  validateCastPositions(ctx);
}

function applyActionPosition(ctx: ScriptValidationContext, action: Exclude<PerformanceAction, { type: 'parallel' }>): void {
  if (action.type === 'camera-point') {
    ctx.cameraFocus = { x: action.x, y: action.y };
    ctx.freshAppears.clear();
    return;
  }
  if (action.type === 'world-object') {
    const command = action.command;
    if (command.kind === 'place' && action.target) {
      const target = ctx.cast.get(action.target);
      if (target) {
        ctx.cast.set(action.target, {
          ...target, ...command.entity, worldEntityId: command.entity.id,
          visible: command.entity.visible !== false, unpositioned: false, scenery: true,
        });
      }
    } else {
      for (const [id, target] of ctx.cast) {
        const matches = command.kind === 'remove-character' ? target.characterId === command.characterId
          : 'id' in command && target.worldEntityId === command.id;
        if (matches) {
          ctx.cast.set(id, { ...target, visible: command.kind === 'show' });
          if (command.kind === 'remove-character' && !command.all) break;
        }
      }
    }
    return;
  }
  if (!('target' in action)) return;
  const target = ctx.cast.get(action.target);
  if (!target) return;
  if (action.type === 'camera') {
    if (!target.unpositioned) ctx.cameraFocus = { x: target.x, y: target.y };
    ctx.freshAppears.clear();
    return;
  }
  if (action.type === 'walk' && target.unpositioned) return;
  if (action.type === 'walk' || action.type === 'appear') {
    ctx.cast.set(action.target, {
      ...target, x: action.x, y: action.y,
      visible: action.type === 'appear' || target.visible,
      unpositioned: action.type === 'appear' ? false : target.unpositioned,
    });
  }
  if (action.type === 'appear' && ctx.cameraFocus) {
    ctx.freshAppears.set(action.target, { x: action.x, y: action.y, camera: { ...ctx.cameraFocus } });
  }
  if (action.type === 'walk') {
    ctx.freshAppears.delete(action.target);
    if (action.followCamera) ctx.cameraFocus = { x: action.x, y: action.y };
  }
  if (action.type === 'show') ctx.cast.set(action.target, { ...target, visible: true });
  if (action.type === 'leave') {
    ctx.freshAppears.delete(action.target);
    ctx.cast.set(action.target, { ...target, visible: false });
  }
}

function visitPerformanceAction(ctx: ScriptValidationContext, action: PerformanceAction, validateEnd = true): void {
  if (action.type === 'parallel') {
    const flatten = (a: PerformanceAction): Exclude<PerformanceAction, { type: 'parallel' }>[] =>
      a.type === 'parallel' ? a.actions.flatMap(flatten) : [a];
    const children = action.actions.flatMap(flatten);
    const before = new Map(ctx.cast);
    const beforeCamera = ctx.cameraFocus ? { ...ctx.cameraFocus } : undefined;
    const beforeFresh = new Map(ctx.freshAppears);
    const resetSubState = () => {
      ctx.cast.clear(); for (const [id, member] of before) ctx.cast.set(id, member);
      ctx.cameraFocus = beforeCamera ? { ...beforeCamera } : undefined;
      ctx.freshAppears.clear(); for (const [id, entry] of beforeFresh) ctx.freshAppears.set(id, entry);
    };
    for (const child of children) { resetSubState(); visitPerformanceAction(ctx, child, false); }
    resetSubState();
    for (const child of children) applyActionPosition(ctx, child);
    validateCastPositions(ctx);
    return;
  }
  if (action.type === 'sound') { ensureScript(ctx, !ctx.audio || ctx.audio.effects[action.sound], `音效缺失 ${action.sound}`); return; }
  if (action.type === 'music') { ensureScript(ctx, action.sound === null || !ctx.audio || ctx.audio.music[action.sound], `音乐缺失 ${action.sound}`); return; }
  if (action.type === 'stage') { validateStageAction(ctx, action); return; }
  if (action.type === 'instant-message') {
    const unexpected = findUnexpectedMarkup(action.text);
    ensureScript(ctx, !unexpected.length, `即时提示残留未解析控制码 ${unexpected.join('、')}：${action.text}`);
    return;
  }
  if (action.type === 'location-effect') { ensureScript(ctx, !!ctx.world.storyEffects?.[action.effect]?.clips.default, `特效缺失 ${action.effect}`); return; }
  if (action.type === 'map-effect') { ensureScript(ctx, typeof action.enabled === 'boolean', '地图效果开关状态无效'); return; }
  if (action.type === 'world-object') {
    if (action.command.kind === 'place') ensureScript(ctx, ctx.world.actors[action.command.entity.actor], `人物资源缺失 ${action.command.entity.actor}`);
    if (action.target) ensureScript(ctx, ctx.cast.has(action.target), `人物未出场 ${action.target}`);
    applyActionPosition(ctx, action);
    return;
  }
  if (action.type === 'camera-point') { applyActionPosition(ctx, action); return; }
  if (!('target' in action)) return;
  const target = ctx.cast.get(action.target);
  ensureScript(ctx, target, `人物未出场 ${action.target}`);
  if (!target) return;
  if (action.type === 'effect') ensureScript(ctx, ctx.world.storyEffects?.[action.effect]?.clips.default, `特效缺失 ${action.effect}`);
  if (action.type === 'walk' || action.type === 'pose') {
    const pose = action.type === 'walk' ? 'walk' : action.pose;
    for (const facing of ['north', 'south', 'east', 'west']) {
      ensureScript(ctx, ctx.world.actors[target.actor].clips[`${pose}-${facing}` as ClipName], `动作缺失 ${target.actor}/${pose}-${facing}`);
    }
  }
  if (action.type === 'appear' && ctx.maps) {
    const map = ctx.maps.get(ctx.mapId)!;
    ensureScript(ctx, action.x >= 0 && action.x < map.width && action.y >= 0 && action.y < map.height,
      `人物出场坐标越界 ${action.target} (${action.x},${action.y})，地图 ${ctx.mapId} (${map.width}×${map.height})`);
  }
  if (action.type === 'walk' && ctx.maps && !target.unpositioned) {
    const path = ctx.navigation!.path(ctx.participants.get(action.target)!, action);
    ensureScript(ctx, path, `道路不可达 ${action.target} (${target.x},${target.y}) → (${action.x},${action.y})`);
    const fresh = ctx.freshAppears.get(action.target);
    if (fresh) {
      const appearDist = Math.abs(fresh.x - fresh.camera.x) + Math.abs(fresh.y - fresh.camera.y);
      const walkDist = Math.abs(action.x - fresh.camera.x) + Math.abs(action.y - fresh.camera.y);
      const span = Math.abs(action.x - fresh.x) + Math.abs(action.y - fresh.y);
      ensureScript(ctx, !(appearDist > 160 && walkDist < appearDist && span >= 160),
        `人物出场位置偏离当前镜头并触发长距离折返走位 ${action.target} (${fresh.x},${fresh.y}) → (${action.x},${action.y})，镜头 (${fresh.camera.x},${fresh.camera.y})`);
    }
  }
  applyActionPosition(ctx, action);
  if (validateEnd) validateCastPositions(ctx);
}

function captureScriptState(ctx: ScriptValidationContext): ScriptStageState {
  return {
    retainPlayerPosition: ctx.retainPlayerPosition,
    map: ctx.mapId,
    ...(ctx.cameraFocus ? { camera: { ...ctx.cameraFocus } } : {}),
    members: [...ctx.cast].map(([id, member]) => [id, { ...member }]),
  };
}

function restoreScriptState(ctx: ScriptValidationContext, state: ScriptStageState): void {
  ctx.retainPlayerPosition = state.retainPlayerPosition;
  ctx.mapId = state.map;
  ctx.cameraFocus = state.camera ? { ...state.camera } : undefined;
  ctx.freshAppears.clear();
  ctx.cast.clear();
  ctx.participants.clear();
  ctx.navigation = undefined;
  for (const [id, member] of state.members) ctx.cast.set(id, { ...member });
  if (ctx.maps && ctx.cast.size) {
    const map = ctx.maps.get(ctx.mapId);
    ensureScript(ctx, map, `地图未载入 ${ctx.mapId}`);
    registerScriptParticipants(ctx, map!);
  }
}

function validateNodePresentation(ctx: ScriptValidationContext, node: Campaign['scripts'][string]['nodes'][number]): void {
  if (node.stage) visitPerformanceAction(ctx, node.stage);
  const validateMarkup = (label: string, text: string | undefined): void => {
    if (!text) return;
    const unexpected = findUnexpectedMarkup(text);
    ensureScript(ctx, !unexpected.length, `${label}残留未解析控制码 ${unexpected.join('、')}：${text}`);
  };
  const validateLine = (line: DialogueLine): void => {
    ensureScript(ctx, !line.actor || ctx.world.actors[line.actor], `对白人物缺失 ${line.actor}`);
    ensureScript(ctx, !line.portrait || ctx.world.portraits[line.portrait], `对白立绘缺失 ${line.portrait}`);
    validateMarkup('对白', line.text);
  };
  for (const action of node.presentation) {
    if (action.type === 'dialogue') { ctx.freshAppears.clear(); validateLine(action); }
    else if (action.type === 'choice') {
      ctx.freshAppears.clear();
      validateMarkup('选项提示', action.prompt);
      validateMarkup('选项说明', action.description);
      for (const option of action.options) validateMarkup('选项标签', option.label);
      action.options.flatMap(option => option.lines ?? []).forEach(validateLine);
    } else if (action.type === 'quest-popup') {
      ctx.freshAppears.clear();
      const quest = ctx.campaign.quests.find(q => q.id === action.quest);
      ensureScript(ctx, quest?.journal !== false, `日志外任务不应有任务面板 ${action.quest}`);
    } else visitPerformanceAction(ctx, action);
  }
}

function validateScriptPerformance(
  name: string, world: WorldIndex, campaign: Campaign,
  maps?: ReadonlyMap<string, WorldMap>, audio?: Pick<AudioCatalog, 'music' | 'effects'>,
): void {
  const ctx: ScriptValidationContext = {
    name, world, campaign, maps, audio, mapId: campaign.start.map, retainPlayerPosition: false,
    cast: new Map(), freshAppears: new Map(), participants: new Map(),
  };
  const pending: { reference: StoryNodeRef; state: ScriptStageState; stack: StoryNodeRef[] }[] = [
    { reference: { script: name, node: campaign.scripts[name].entry }, state: captureScriptState(ctx), stack: [] },
  ];
  const seen = new Set<string>();
  let visits = 0;
  while (pending.length) {
    const { reference, state, stack } = pending.pop()!;
    const identity = JSON.stringify([reference.script, reference.node, stack, state]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    restoreScriptState(ctx, state);
    ensureScript(ctx, ++visits <= MAX_BRANCH_VISITS, '演出分支校验超过节点限制');
    const node = campaign.scripts[reference.script]?.nodes.find(entry => entry.id === reference.node);
    ensureScript(ctx, node, `剧情节点缺失 ${reference.script}/${reference.node}`);
    if (!node) continue;
    validateNodePresentation(ctx, node);
    const after = captureScriptState(ctx);
    if (node.exit.type === 'call') {
      ensureScript(ctx, stack.length < MAX_STORY_CALL_DEPTH, '剧情调用层级超过限制');
      pending.push({ reference: node.exit.target, state: after, stack: [...stack, node.exit.then] });
    } else if (node.exit.type === 'end' && stack.length) {
      pending.push({ reference: stack.at(-1)!, state: after, stack: stack.slice(0, -1) });
    } else {
      for (const target of storyExitTargets(node.exit)) pending.push({ reference: target, state: after, stack });
    }
  }
}

/** 核对剧本引用与静态走位合法性；传入 report 时收集全部剧本错误后继续。 */
export function validateStoryPerformance(
  world: WorldIndex, campaign: Campaign,
  maps?: ReadonlyMap<string, WorldMap>, audio?: Pick<AudioCatalog, 'music' | 'effects'>,
  report?: (error: Error) => void,
): void {
  for (const event of campaign.events) {
    if (event.map && !world.maps.some(map => map.id === event.map)) throw new Error(`剧情事件地图缺失 ${event.map}`);
  }
  validateQuestTextMarkup(campaign.quests);
  for (const name of Object.keys(campaign.scripts)) {
    try {
      validateScriptPerformance(name, world, campaign, maps, audio);
    } catch (error) {
      if (!report) throw error;
      report(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
