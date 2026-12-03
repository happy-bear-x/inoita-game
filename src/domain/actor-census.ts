import { actorRefKey, type ActorRef } from './actor-ref.ts';

export interface CensusActor {
  readonly id: string;
  readonly visible: boolean;
  readonly ref: ActorRef;
  readonly placement?: { readonly map: string; readonly entityId: string };
  readonly removed?: boolean;
  readonly stageHidden?: boolean;
}

/**
 * 舞台上“同一个可见位置”的键。
 *
 * 队伍/演出实例绑定到世界摆放时按世界实体算，这样它和地图上的同名副本
 * 会被判为重复；其余情况按来源身份算。
 */
export function actorInstanceKey(actor: Pick<CensusActor, 'ref' | 'placement'>): string {
  if (actor.ref.source === 'world') return `world:${actor.ref.entityId}`;
  if (actor.placement) return `world:${actor.placement.entityId}`;
  return actorRefKey(actor.ref);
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
