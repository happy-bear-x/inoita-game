import { actorWorldPlacement, type SceneActorState, type SceneSnapshot } from './scene-snapshot.ts';
import type { PerformanceAction, StoryCastMember, StoryStage, StoryStageSnapshot } from './story-performance.ts';
import { faceTarget } from './basic-attack.ts';
import { assertUniqueActorInstances } from './actor-census.ts';

/** 原版用 2048/2048 表示演员还没放进地图；读取时它等价于 `unpositioned`。 */
const UNPOSITIONED_COORDINATE = 2048;

/**
 * 先按实例找人，再按人物/队员/怪物身份查找。外观只能用于没有身份的手写演员。
 *
 * 人物编号不是实例编号：同一张图上可能有多名同编号士兵、几扇同形石门。只有一个候选时
 * 可以直接绑定；多个候选时用舞台声明的落点找最近的一个，距离并列或根本没有落点时
 * 说明内容写得不唯一，必须让内容补 `worldEntityId`，不能静默拿第一个。
 */
export function findSceneActor(scene: SceneSnapshot, member: StoryCastMember): SceneActorState | undefined {
  if (member.worldEntityId) return scene.actors.find(actor => !actor.removed && actorWorldPlacement(actor)?.entityId === member.worldEntityId);
  // 敌人编号是刷新类型，不是唯一实例。未落位且不可见的敌人只是等待脚本
  // 出场的别名占位，不能抢地图上现有的同类刷新（否则会把世界里的怪拉进舞台）。
  if (member.enemyId && member.unpositioned && !member.visible) return undefined;
  let matches = scene.actors.filter(actor => !actor.removed && (member.memberId
    ? actor.ref.source === 'party' && actor.ref.memberId === member.memberId
    : member.characterId ? actor.characterId === member.characterId
      : member.enemyId ? actor.enemyId === member.enemyId : actor.actor === member.actor));
  if (!matches.length && member.memberId && member.characterId)
    matches = scene.actors.filter(actor => !actor.removed && actor.characterId === member.characterId);
  const positioned = matches.filter(actor => !actor.unpositioned);
  const candidates = positioned.length ? positioned : matches;
  if (candidates.length <= 1) return candidates[0];
  const registered = candidates.filter(actor => actor.authority === 'registered');
  if (registered.length === 1) return registered[0];
  const hasDeclarationPosition = !member.unpositioned && Number.isFinite(member.x) && Number.isFinite(member.y)
    && !(member.x === UNPOSITIONED_COORDINATE && member.y === UNPOSITIONED_COORDINATE);
  if (hasDeclarationPosition) {
    const ranked = candidates.map(actor => ({ actor, distance: Math.hypot(actor.x - member.x, actor.y - member.y) }))
      .sort((left, right) => left.distance - right.distance);
    if (ranked[1].distance - ranked[0].distance > 1e-6) return ranked[0].actor;
  }
  if (member.enemyId) return candidates[0];
  if (member.unpositioned && !member.visible && !member.memberId) return undefined;
  const selector = member.characterId ? `characterId=${member.characterId}` : member.memberId ? `memberId=${member.memberId}`
    : `actor=${member.actor}`;
  throw new Error(`剧情演员来源不唯一：${member.id}（${selector}）候选 ${candidates.map(actor => `${actor.id}@${actor.x},${actor.y}`).join('、')}；请补 worldEntityId`);
}

/**
 * 舞台只负责主角和本幕 cast 点名的演员；正式世界里的其它敌人、召唤物和佣兵继续由战斗层绘制。
 * 剧情伙伴同样要由 cast 点名才出现。不删除这些状态，只把快照里的显示关掉——舞台释放后
 * 战斗仍按原状态继续。
 */
export function hideUnboundStageActors(snapshot: StoryStageSnapshot): StoryStageSnapshot {
  const bound = new Set(snapshot.bindings.map(([, id]) => id));
  for (const actor of snapshot.scene.actors) {
    const memberId = partyMemberId(actor);
    const partyMember = (memberId !== undefined && memberId !== 'player') || actor.id.startsWith('member:');
    const combatant = actor.ref.source === 'combat' || !!actor.enemyId;
    if (!actor.summonedBy && !partyMember && !combatant) continue;
    actor.stageHidden = !!actor.summonedBy || !bound.has(actor.id);
    if (actor.stageHidden) {
      actor.visible = false;
      delete actor.followVisibility;
    }
  }
  return snapshot;
}

/**
 * 演员表说本幕开场不可见、且本幕稍后有出场动作时，先藏掉它在地图上的现成实例。
 *
 * 舞台接管地图时，普通 NPC、道具和机关沿用世界状态；但剧本已经安排中途出场的人
 * 不能提前站在旧位置。这里只改舞台快照的显隐，并用 `stageHidden` 阻止这次临时隐藏
 * 写回正式世界；真正的 `appear`/`show` 会清掉标记并按剧本落位。
 */
export function hidePendingEntrances(snapshot: StoryStageSnapshot, declaration: StoryStage,
  pendingEntrances: readonly string[]): StoryStageSnapshot {
  if (!pendingEntrances.length) return snapshot;
  const pending = new Set(pendingEntrances);
  const declared = new Map(declaration.cast.map(member => [member.id, member]));
  let hidden = false;
  for (const [alias, id] of snapshot.bindings) {
    if (!pending.has(alias)) continue;
    const member = declared.get(alias);
    if (!member || member.visible !== false) continue;
    const actor = snapshot.scene.actors.find(candidate => candidate.id === id);
    if (!actor || !actor.visible || actor.unpositioned || actor.removed) continue;
    actor.visible = false;
    actor.stageHidden = true;
    hidden = true;
  }
  return hidden ? syncStoryScene(snapshot) : snapshot;
}

function newId(scene: SceneSnapshot, alias: string): string {
  const base = `story:${alias}`;
  let id = base, index = 1;
  while (scene.actors.some(actor => actor.id === id)) id = `${base}:${index++}`;
  return id;
}

function partyMemberId(actor: Pick<SceneActorState, 'ref'>): string | undefined {
  return actor.ref.source === 'party' ? actor.ref.memberId : undefined;
}

function actorFrom(member: StoryCastMember, id: string, map: string): SceneActorState {
  const placement = member.worldEntityId ? { map, entityId: member.worldEntityId } : undefined;
  const ref = member.memberId
    ? { source: 'party' as const, memberId: member.memberId }
    : member.worldEntityId
      ? { source: 'world' as const, map, entityId: member.worldEntityId }
      : { source: 'story' as const, runId: 'scene', instanceId: id };
  return {
    id, ref, ...(member.memberId && placement ? { placement } : {}),
    actor: member.actor, characterId: member.characterId, authority: member.authority ?? 'story',
    enemyId: member.enemyId, x: member.x, y: member.y, facing: member.facing,
    visible: member.visible, unpositioned: member.unpositioned
  };
}

function syncPartyFollowers(snapshot: StoryStageSnapshot, player: SceneActorState): void {
  for (const actor of snapshot.scene.actors) {
    if (!actor.followsPlayer || actor.removed || actor.stageHidden) continue;
    if (player.visible) {
      if (actor.followVisibility === undefined) continue;
      actor.visible = actor.followVisibility;
      delete actor.followVisibility;
    } else if (actor.visible) {
      actor.followVisibility = actor.visible;
      actor.visible = false;
    }
  }
}

function controlIndependently(actor: SceneActorState): void {
  const memberId = partyMemberId(actor);
  if (!memberId || memberId === 'player') return;
  actor.followsPlayer = false;
  delete actor.followVisibility;
}

/** 把别名的读回值和玩家落点同步到完整场景；场景对象本身只存一份。 */
export function syncStoryScene(snapshot: StoryStageSnapshot): StoryStageSnapshot {
  const bindings = new Map(snapshot.bindings);
  const player = snapshot.scene.actors.find(actor => actor.id === bindings.get('player'));
  if (!player) throw new Error('剧情场景缺少主角');
  snapshot.x = player.x; snapshot.y = player.y; snapshot.facing = player.facing; snapshot.playerVisible = player.visible;
  syncPartyFollowers(snapshot, player);
  snapshot.cast = snapshot.cast.map(member => {
    const actor = snapshot.scene.actors.find(actor => actor.id === bindings.get(member.id));
    if (!actor) throw new Error(`剧情演员绑定失效：${member.id}`);
    const boundPartyMember = partyMemberId(actor) === member.memberId;
    return {
      ...member, actor: actor.actor, worldEntityId: actorWorldPlacement(actor)?.entityId,
      characterId: actor.characterId ?? (boundPartyMember ? member.characterId : undefined),
      memberId: partyMemberId(actor), enemyId: actor.enemyId, x: actor.x, y: actor.y, facing: actor.facing,
      visible: actor.visible, unpositioned: actor.unpositioned
    };
  });
  assertUniqueActorInstances(snapshot.scene.actors, '剧情舞台');
  return snapshot;
}

/** 接管整张场景。演员声明只覆盖明确的手写摆位，不会删除未被脚本引用的对象。 */
export function resolveStoryScene(declaration: StoryStage, source: SceneSnapshot): StoryStageSnapshot {
  const scene = structuredClone(source);
  const player = scene.actors.find(actor => actor.id === 'player');
  if (!player) throw new Error('演出接管时缺少主角');
  if (!declaration.retainPlayerPosition) {
    player.x = declaration.x; player.y = declaration.y; player.facing = declaration.facing;
    delete player.storyPoseHold;
    player.clip = `idle-${player.facing}`; player.animationProgress = 0; player.animationPlaying = true;
  }
  player.visible = declaration.playerVisible;
  delete player.alpha;
  const bindings: [string, string][] = [['player', player.id]];
  for (const member of declaration.cast) {
    const referencesWorld = member.binding === 'world' || member.inheritPosition || member.worldEntityId || member.characterId || member.memberId || member.enemyId;
    let actor = referencesWorld ? findSceneActor(scene, member) : undefined;
    if (!actor) {
      actor = actorFrom(member, newId(scene, member.id), scene.map);
      if (member.binding === 'world' || member.inheritPosition) {
        actor.x = UNPOSITIONED_COORDINATE; actor.y = UNPOSITIONED_COORDINATE; actor.visible = false; actor.unpositioned = true;
      }
      scene.actors.push(actor);
    } else if (member.binding !== 'world' && !member.inheritPosition) {
      Object.assign(actor, {
        x: member.x, y: member.y, facing: member.facing, visible: member.visible,
        unpositioned: member.unpositioned, clip: `idle-${member.facing}`, animationProgress: 0, animationPlaying: true
      });
      delete actor.alpha;
      delete actor.storyPoseHold;
    }
    const memberId = partyMemberId(actor);
    if (memberId && memberId !== 'player') {
      controlIndependently(actor);
      actor.visible = member.visible;
      delete actor.alpha;
    }
    const owner = bindings.find(([, id]) => id === actor.id);
    if (owner) throw new Error(`剧情演员重复绑定：${member.id} 与 ${owner[0]} 指向 ${actor.id}`);
    bindings.push([member.id, actor.id]);
  }
  const boundIds = new Set(bindings.map(([, id]) => id));
  for (const member of declaration.cast) {
    const boundId = bindings.find(([alias]) => alias === member.id)?.[1];
    const actor = boundId ? scene.actors.find(candidate => candidate.id === boundId) : undefined;
    const registered = !!actor && actor.authority === 'registered';
    const memberId = actor ? partyMemberId(actor) : undefined;
    if (!actor || (!registered && (memberId === undefined || memberId === 'player'))) continue;
    for (const other of scene.actors) {
      if (other === actor || boundIds.has(other.id) || !actorWorldPlacement(other) || other.removed) continue;
      const sameCharacter = member.characterId ? other.characterId === member.characterId : other.actor === member.actor;
      if (!sameCharacter) continue;
      other.visible = false;
      other.stageHidden = true;
    }
  }
  if (declaration.resetActors) {
    const player = scene.actors.find(actor => actor.id === 'player');
    if (player) delete player.townPose;
  }
  const { mapFromWorld: _dynamic, resetActors: _reset, ...stage } = declaration;
  return syncStoryScene({ ...stage, map: scene.map, scene, bindings });
}

export function boundSceneActor(snapshot: StoryStageSnapshot, target: string): SceneActorState | undefined {
  const id = snapshot.bindings.find(([alias]) => alias === target)?.[1];
  return snapshot.scene.actors.find(actor => actor.id === id);
}

function bind(snapshot: StoryStageSnapshot, alias: string, actor: SceneActorState): void {
  snapshot.bindings = snapshot.bindings.filter(([name]) => name !== alias);
  const owner = snapshot.bindings.find(([, id]) => id === actor.id);
  if (owner) throw new Error(`剧情演员重复绑定：${alias} 与 ${owner[0]} 指向 ${actor.id}`);
  snapshot.bindings.push([alias, actor.id]);
}

/** 把演员绑定到一个世界摆放：world 身份改 ref，其他身份只记写回目标。 */
function setWorldPlacement(actor: SceneActorState, map: string, entityId: string, authority?: SceneActorState['authority']): void {
  if (actor.ref.source === 'world') {
    if (actor.ref.map !== map || actor.ref.entityId !== entityId) actor.ref = { source: 'world', map, entityId };
    delete actor.placement;
  } else {
    actor.placement = { map, entityId };
  }
  if (authority !== undefined) actor.authority = authority;
  else actor.authority ??= 'story';
}

/** 普通播放与跳过共用动作结束状态；时间、动画和寻路由 Phaser 表现层负责。 */
export function applyStorySceneAction(previous: StoryStageSnapshot, action: PerformanceAction): StoryStageSnapshot {
  if (action.type === 'stage') throw new Error('切换舞台需要先准备目标地图');
  const state = structuredClone(previous);
  if (action.type === 'parallel') {
    return action.actions.reduce<StoryStageSnapshot>((snapshot, child) => applyStorySceneAction(snapshot, child), state);
  }
  if (action.type === 'town-pose') {
    const player = state.scene.actors.find(actor => actor.id === 'player');
    if (player) { player.townPose = action.enabled; delete player.appearance; }
    return syncStoryScene(state);
  }
  if (action.type === 'world-object') {
    const command = action.command;
    if (command.kind === 'place') {
      const entity = command.entity;
      const map = command.mapFromStage ? state.map : entity.map;
      if (map !== state.map) return state;
      const member = action.target ? state.cast.find(member => member.id === action.target) : undefined;
      let actor = state.scene.actors.find(actor => actorWorldPlacement(actor)?.entityId === entity.id)
        ?? (action.mode !== 'create' && member ? findSceneActor(state.scene, member) : undefined);
      if (!actor) {
        actor = {
          id: `entity:${entity.id}`, ref: { source: 'world', map, entityId: entity.id }, authority: entity.authority ?? 'story',
          actor: entity.actor!, characterId: entity.characterId, x: entity.x!, y: entity.y!, facing: entity.facing ?? 'south', visible: true
        };
        if (state.scene.actors.some(other => other.id === actor!.id)) actor.id = newId(state.scene, entity.id);
        state.scene.actors.push(actor);
      }
      setWorldPlacement(actor, map, entity.id, entity.authority);
      const appearanceChanged = actor.actor !== entity.actor;
      Object.assign(actor, {
        actor: entity.actor!, authority: entity.authority ?? actor.authority,
        characterId: entity.characterId, x: entity.x!, y: entity.y!,
        facing: entity.facing ?? actor.facing, flip: entity.flip ?? actor.flip,
        visible: entity.visible !== false, unpositioned: false, removed: false
      });
      delete actor.alpha;
      delete actor.storyPoseHold; actor.clip = `idle-${actor.facing}`; actor.animationProgress = 0; actor.animationPlaying = true;
      if (appearanceChanged) delete actor.appearance;
      controlIndependently(actor);
      if (action.target) bind(state, action.target, actor);
    } else if (command.kind === 'remove-character') {
      if ((command.mapFromStage ? state.map : command.map) !== state.map) return state;
      const matches = state.scene.actors.filter(actor => actor.characterId === command.characterId && !actor.unpositioned && !actor.removed);
      for (const actor of command.all ? matches : matches.slice(0, 1)) {
        controlIndependently(actor); actor.visible = false; actor.removed = true;
      }
    } else {
      for (const actor of state.scene.actors) if (actorWorldPlacement(actor)?.entityId === command.id) {
        controlIndependently(actor);
        actor.visible = command.kind === 'show'; actor.removed = command.kind === 'remove';
        if (command.kind === 'show') delete actor.alpha;
      }
    }
    return syncStoryScene(state);
  }
  if (!('target' in action)) return state;
  let actor = boundSceneActor(state, action.target);
  if (!actor) throw new Error(`剧情没有声明对象：${action.target}`);
  if (action.type === 'appear') {
    if (action.mode === 'create' && action.target !== 'player') {
      const member = state.cast.find(member => member.id === action.target)!;
      actor = action.worldEntityId ? state.scene.actors.find(actor => actorWorldPlacement(actor)?.entityId === action.worldEntityId) : undefined;
      if (!actor) {
        actor = actorFrom(member, newId(state.scene, action.target), state.map);
        actor.ref = { source: 'story', runId: 'scene', instanceId: actor.id };
        delete actor.placement;
        state.scene.actors.push(actor);
      }
      bind(state, action.target, actor);
    }
    if (action.worldEntityId) setWorldPlacement(actor, state.map, action.worldEntityId);
    Object.assign(actor, { x: action.x, y: action.y, facing: action.facing, visible: true, unpositioned: false, removed: false });
    delete actor.alpha;
    delete actor.storyPoseHold; actor.clip = `idle-${actor.facing}`; actor.animationProgress = 0; actor.animationPlaying = true;
    controlIndependently(actor);
    delete actor.stageHidden;
  } else if (action.type === 'leave') {
    controlIndependently(actor);
    actor.visible = false;
  } else if (action.type === 'show') {
    if (!actor.unpositioned && !actor.removed) {
      controlIndependently(actor); actor.visible = true;
      delete actor.alpha;
      delete actor.stageHidden;
    }
  }
  else if (action.type === 'face' && !actor.removed) {
    actor.facing = action.facing;
    if (actor.storyPoseHold !== undefined && actor.clip) actor.clip = actor.clip.replace(/-(north|south|east|west)$/, `-${actor.facing}`) as typeof actor.clip;
    else { actor.clip = `idle-${actor.facing}`; actor.animationProgress = 0; actor.animationPlaying = true; }
  }
  else if (action.type === 'pose' && !actor.unpositioned && !actor.removed) {
    actor.storyPoseHold = action.hold && action.pose !== 'idle' ? true : undefined;
    actor.clip = `${action.hold ? action.pose : 'idle'}-${actor.facing}`;
    actor.animationProgress = action.hold ? 1 : 0;
    actor.animationPlaying = !action.hold;
  }
  else if (action.type === 'walk' && !actor.unpositioned && !actor.removed) {
    if (actor.x !== action.x || actor.y !== action.y) actor.facing = faceTarget(actor, action);
    actor.x = action.x; actor.y = action.y;
    delete actor.storyPoseHold; actor.clip = `idle-${actor.facing}`; actor.animationProgress = 0; actor.animationPlaying = true;
  }
  return syncStoryScene(state);
}
