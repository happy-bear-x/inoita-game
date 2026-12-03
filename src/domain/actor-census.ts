export interface CensusActor {
  readonly id: string;
  readonly visible: boolean;
  readonly worldEntityId?: string;
  readonly memberId?: string;
  readonly enemyKey?: string;
  readonly removed?: boolean;
  readonly stageHidden?: boolean;
}

export function actorInstanceKey(actor: Pick<CensusActor, 'id' | 'worldEntityId' | 'memberId' | 'enemyKey'>): string {
  if (actor.worldEntityId) return `world:${actor.worldEntityId}`;
  if (actor.memberId) return `member:${actor.memberId}`;
  if (actor.enemyKey) return `enemy:${actor.enemyKey}`;
  return `story:${actor.id}`;
}

export function duplicateVisibleActors<T extends CensusActor = CensusActor>(actors: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const actor of actors) {
    if (!actor.visible || actor.removed || actor.stageHidden) continue;
    const key = actorInstanceKey(actor);
    const same = groups.get(key);
    if (same) same.push(actor);
    else groups.set(key, [actor]);
  }
  for (const [key, same] of groups) if (same.length < 2) groups.delete(key);
  return groups;
}

export function assertUniqueActorInstances(actors: readonly CensusActor[], context: string): void {
  const duplicates = duplicateVisibleActors(actors);
  if (!duplicates.size) return;
  const detail = [...duplicates].map(([key, same]) => `${key} → ${same.map(actor => actor.id).join(', ')}`).join('；');
  throw new Error(`${context}演员实例重复：${detail}`);
}
