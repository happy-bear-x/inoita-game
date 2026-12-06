import type { TravelDestination } from './content.ts';
import type { StoryCommand } from './story-graph.ts';
import type { StoryNodeCommit } from './story-runtime.ts';
import type { StoryWorldState, StoryEntityState } from './story-world.ts';
import { actorWorldPlacement } from './scene-snapshot.ts';

export interface StoryCommitOptions {
  /** 演出接管正式世界时的真实主角坐标；优先于可能滞后的 `world.currentLocation`。 */
  baselineLocation?: TravelDestination;
  /** 当前队伍操控者 ID；常规舞台演出交还控制权时按原版切回主角。 */
  controlledMemberId?: string;
  /** 主角当前生命与上限；主角倒地但佣兵触发剧情时按原版 10% 生命值复苏后再切回操控。 */
  heroHealth?: { health: number; maxHealth: number };
}

/** 正常演出和预演共用角色落位、转场及事件完成的提交规则。 */
export function storyCommitCommands(commit: StoryNodeCommit, world: StoryWorldState, changes: readonly StoryEntityState[],
  hasPartyMember: (memberId: string) => boolean = () => true, options?: StoryCommitOptions): StoryCommand[] {
  let commands = [...commit.commands];
  const run = commit.checkpoint.runs.find(candidate => candidate.id === commit.runId);
  const explicitTravel = commands.some(command => command.type === 'travel' || command.type === 'world' && command.command.kind === 'travel');
  const stage = commit.stage ?? run?.stage;
  commands = commands.flatMap((command, index): StoryCommand[] => {
    if (command.type !== 'world' || command.command.kind !== 'place' || !stage) return [command];
    const place = command.command;
    const map = place.entity.map;
    if (map !== stage.map) return [command];
    const actor = stage.scene.actors.find(actor => actorWorldPlacement(actor)?.entityId === place.entity.id);
    const dirty = changes.some(entity => entity.id === place.entity.id && entity.map === map);
    const laterPlacement = commands.slice(index + 1).some(candidate => candidate.type === 'world' && candidate.command.kind === 'place'
      && candidate.command.entity.id === place.entity.id && candidate.command.entity.map === map);
    const projected: StoryCommand = dirty && actor && !actor.unpositioned && !actor.removed && !laterPlacement
      ? { ...command, command: { ...place, entity: { ...place.entity, x: actor.x, y: actor.y, facing: actor.facing, visible: actor.visible } } } : command;
    if (!actor?.id.startsWith('entity:')) return [projected];
    const previousId = actor.id.slice('entity:'.length);
    if (previousId === place.entity.id) return [projected];
    const existing = world.entity(previousId);
    if (existing?.map && existing.map !== map) return [projected];
    return [{ type: 'world', command: { kind: 'remove', id: previousId } }, projected];
  });
  for (const member of stage?.cast ?? []) {
    if (!member.memberId || !member.characterId) continue;
    let inParty = hasPartyMember(member.memberId);
    for (const command of commit.commands) {
      if ((command.type === 'party-join' || command.type === 'party-leave') && `story-${command.companion}` === member.memberId)
        inParty = command.type === 'party-join';
    }
    if (!inParty) continue;
    commands.push({ type: 'world', command: { kind: 'remove-character', characterId: member.characterId, map: stage!.map, all: true } });
  }
  const bindings: StoryCommand[] = [];
  for (const entity of changes) {
    if (!entity.map || !entity.actor || entity.x === undefined || entity.y === undefined) throw new Error('绑定剧情角色缺少地图与位置');
    const existing = world.entity(entity.id);
    if (existing?.removed) continue;
    if (existing?.map && existing.map !== entity.map) continue;
    const persistent = existing?.map && existing.actor && existing.mapVisit === undefined;
    bindings.push({
      type: 'world', command: {
        kind: 'place', ...(!persistent ? { scope: 'visit' as const } : {}), entity: {
          ...entity,
          authority: entity.authority, map: entity.map, actor: entity.actor, x: entity.x, y: entity.y
        }
      }
    });
  }
  commands.unshift(...bindings);
  // 保留主角位的演出只借用舞台画面，不把正式世界的主角传送到演出地图。
  const startsAtPlayerPosition = stage?.retainPlayerPosition === true;
  const performed = commit.stage;
  const referenceLocation = options?.baselineLocation ?? world.currentLocation;
  const moved = !!performed && (!referenceLocation || performed.map !== referenceLocation.map ||
    performed.x !== referenceLocation.x || performed.y !== referenceLocation.y ||
    performed.facing !== referenceLocation.facing);
  const handingBack = run?.status === 'completed' || run?.status === 'waiting';
  const sameMapAsWorld = !referenceLocation || !stage || stage.map === referenceLocation.map;
  if (handingBack && stage && !explicitTravel && moved && (!startsAtPlayerPosition || sameMapAsWorld))
    commands.push({ type: 'travel', destination: { map: stage.map, x: stage.x, y: stage.y, facing: stage.facing } });
  // 原版 `EVTSYSTEM_SetState` 在常规剧情演出中将受控人归还主角（主角倒地时先以 10% 生命复苏）。
  if (handingBack && stage && options?.controlledMemberId && options.controlledMemberId !== 'player'
    && !commands.some(command => command.type === 'party-control')) {
    commands.push({ type: 'party-control', member: 'player' });
  }
  const controlToHeroIndex = commands.findIndex(command => command.type === 'party-control' && command.member === 'player');
  const controlToOther = commands.some(command => command.type === 'party-control' && command.member !== 'player');
  const shouldReviveFallenHero =
    !!options?.heroHealth &&
    options.heroHealth.health <= 0 &&
    !commands.some(command => command.type === 'health' && command.member === 'player') &&
    (controlToHeroIndex >= 0 || (handingBack && !!stage && !controlToOther));
  if (shouldReviveFallenHero && options?.heroHealth) {
    const revive: StoryCommand = {
      type: 'health',
      member: 'player',
      value: Math.max(1, Math.floor(options.heroHealth.maxHealth * 0.1)),
    };
    if (controlToHeroIndex >= 0) commands.splice(controlToHeroIndex, 0, revive);
    else commands.push(revive);
  }
  if (commit.eventId && run?.status === 'completed') commands.push({ type: 'flag', flag: commit.eventId });
  return commands;
}
