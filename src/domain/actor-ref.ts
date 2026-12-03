import type { SceneActorState } from './scene-snapshot.ts';

export type ActorRef =
  | { source: 'world'; map: string; entityId: string }
  | { source: 'party'; memberId: string }
  | { source: 'combat'; map: string; encounterId?: string; enemyKey: string }
  | { source: 'story'; runId: string; instanceId: string };

interface ActorRefContext {
  map: string;
  runId?: string;
  encounterId?: string;
}

export function actorRefKey(ref: ActorRef): string {
  switch (ref.source) {
    case 'world': return `world|${ref.map}|${ref.entityId}`;
    case 'party': return `party|${ref.memberId}`;
    case 'combat': return `combat|${ref.map}|${ref.encounterId ?? ''}|${ref.enemyKey}`;
    case 'story': return `story|${ref.runId}|${ref.instanceId}`;
  }
}

/** 旧 SceneActorState 的兼容适配器；新的计划/提交层只持有 ActorRef。 */
export function actorRefFromState(actor: SceneActorState, context: ActorRefContext): ActorRef {
  if (actor.memberId) return { source: 'party', memberId: actor.memberId };
  if (actor.enemyKey) return { source: 'combat', map: context.map, encounterId: context.encounterId, enemyKey: actor.enemyKey };
  if (actor.worldEntityId) return { source: 'world', map: context.map, entityId: actor.worldEntityId };
  return { source: 'story', runId: context.runId ?? 'scene', instanceId: actor.id };
}
