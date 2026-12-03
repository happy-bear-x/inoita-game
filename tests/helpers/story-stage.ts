import type { StoryCastMember, StoryStage, StoryStageSnapshot } from '../../src/domain/story-performance.ts';
import type { SceneActorState } from '../../src/domain/scene-snapshot.ts';

function castActor(member: StoryCastMember, map: string, id: string): SceneActorState {
  const placement = member.memberId && member.worldEntityId ? { map, entityId: member.worldEntityId } : undefined;
  const ref = member.memberId
    ? { source: 'party' as const, memberId: member.memberId }
    : member.worldEntityId
      ? { source: 'world' as const, map, entityId: member.worldEntityId }
      : { source: 'story' as const, runId: 'scene', instanceId: id };
  return {
    id, ref, ...(placement ? { placement } : {}), actor: member.actor, characterId: member.characterId,
    authority: member.authority ?? 'story', enemyId: member.enemyId,
    x: member.x, y: member.y, facing: member.facing, visible: member.visible, unpositioned: member.unpositioned,
  };
}

/** 明确构造测试场景；传入 background 才会成为快照中的背景对象。 */
export function stageSnapshot(stage: StoryStage, background: SceneActorState[] = []): StoryStageSnapshot {
  const actors: SceneActorState[] = [
    { id: 'player', ref: { source: 'party', memberId: 'player' }, actor: 'player', x: stage.x, y: stage.y, facing: stage.facing, visible: stage.playerVisible },
    ...stage.cast.map(member => castActor(member, stage.map, `cast:${member.id}`)),
    ...background,
  ];
  return structuredClone({ ...stage, scene: { map: stage.map, actors },
    bindings: [['player', 'player'], ...stage.cast.map(member => [member.id, `cast:${member.id}`] as [string, string])] });
}
