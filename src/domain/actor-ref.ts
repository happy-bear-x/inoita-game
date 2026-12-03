export type ActorRef =
  | { source: 'world'; map: string; entityId: string }
  | { source: 'party'; memberId: string }
  | { source: 'combat'; map: string; encounterId?: string; enemyKey: string }
  | { source: 'story'; runId: string; instanceId: string };

/** 跨快照比较演员实例时使用的唯一键。 */
export function actorRefKey(ref: ActorRef): string {
  switch (ref.source) {
    case 'world': return `world|${ref.map}|${ref.entityId}`;
    case 'party': return `party|${ref.memberId}`;
    case 'combat': return `combat|${ref.map}|${ref.encounterId ?? ''}|${ref.enemyKey}`;
    case 'story': return `story|${ref.runId}|${ref.instanceId}`;
  }
}
