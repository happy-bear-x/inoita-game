import type { DropReward } from './drops.ts';

const MAX_GROUND_DROPS_PER_MAP = 64;
const GROUND_PICKUP_RADIUS_PX = 12;

export interface GroundDrop {
  id: string;
  map: string;
  x: number;
  y: number;
  reward: DropReward;
  flight?: { x: number; y: number; direction: number; remainingMs: number; durationMs: number };
}

export interface GroundLootState { nextId: number; drops: GroundDrop[] }

export class GroundLootStore {
  private readonly isQuestDrop: (drop: GroundDrop) => boolean;
  constructor(isQuestDrop: (drop: GroundDrop) => boolean = () => false) { this.isQuestDrop = isQuestDrop; }
  private nextId = 0;
  private readonly drops = new Map<string, GroundDrop>();
  private readonly byMap = new Map<string, Set<string>>();
  private readonly flyingByMap = new Map<string, Set<GroundDrop>>();
  private pickupCheck?: { map: string; x: number; y: number; revision: number; availability: number | string };
  revision = 0;
  captureState(): GroundLootState { return structuredClone({ nextId: this.nextId, drops: [...this.drops.values()] }); }

  checkpointMap(map: string): () => void {
    const nextId = this.nextId, drops = this.forMap(map);
    return () => {
      for (const drop of this.onMap(map)) this.discard(drop);
      for (const drop of drops) { this.drops.set(drop.id, drop); this.track(drop); }
      this.nextId = nextId; this.pickupCheck = undefined; this.revision++;
    };
  }
  restoreState(state: GroundLootState): void {
    const restored = structuredClone(state); this.nextId = restored.nextId; this.drops.clear(); this.byMap.clear(); this.flyingByMap.clear(); this.pickupCheck = undefined;
    for (const drop of restored.drops) { this.drops.set(drop.id, drop); this.track(drop); }
    this.revision++;
  }
  add(map: string, x: number, y: number, rewards: readonly DropReward[]): GroundDrop[] {
    const added = rewards.map(reward => {
      const drop: GroundDrop = { id: `ground-${++this.nextId}`, map, x, y, reward: structuredClone(reward) };
      this.drops.set(drop.id, drop); this.track(drop);
      return structuredClone(drop);
    });
    this.prune(map);
    if (added.length) this.revision++;
    return added;
  }
  private prune(map: string): void {
    const ids = this.byMap.get(map);
    if (!ids || ids.size <= MAX_GROUND_DROPS_PER_MAP) return;
    const ordinary: GroundDrop[] = [];
    for (const id of ids) {
      const drop = this.drops.get(id)!;
      if (!this.isQuestDrop(drop)) ordinary.push(drop);
    }
    const excess = ordinary.length - MAX_GROUND_DROPS_PER_MAP;
    for (let i = 0; i < excess; i++)this.discard(ordinary[i]!);
  }
  private track(drop: GroundDrop): void {
    let ids = this.byMap.get(drop.map);
    if (!ids) { ids = new Set(); this.byMap.set(drop.map, ids); }
    ids.add(drop.id);
    if (drop.flight) this.trackFlight(drop);
  }
  private trackFlight(drop: GroundDrop): void {
    let flying = this.flyingByMap.get(drop.map);
    if (!flying) this.flyingByMap.set(drop.map, flying = new Set());
    flying.add(drop);
  }
  private untrackFlight(drop: GroundDrop): void {
    const flying = this.flyingByMap.get(drop.map);
    flying?.delete(drop); if (!flying?.size) this.flyingByMap.delete(drop.map);
  }
  private untrack(drop: GroundDrop): void {
    this.untrackFlight(drop);
    const ids = this.byMap.get(drop.map); if (!ids) return;
    ids.delete(drop.id); if (!ids.size) this.byMap.delete(drop.map);
  }
  private discard(drop: GroundDrop): void { this.drops.delete(drop.id); this.untrack(drop); }
  private onMap(map: string): GroundDrop[] {
    const ids = this.byMap.get(map); if (!ids) return [];
    const result: GroundDrop[] = [];
    for (const id of ids) { const drop = this.drops.get(id); if (drop) result.push(drop); }
    return result;
  }
  addFlying(map: string, origin: { x: number; y: number }, landing: { x: number; y: number; direction: number }, item: string, durationMs: number): void {
    const [drop] = this.add(map, landing.x, landing.y, [{ kind: 'item', item, quantity: 1 }]);
    const flying = this.drops.get(drop.id)!;
    flying.flight = { ...origin, direction: landing.direction, remainingMs: durationMs, durationMs };
    this.trackFlight(flying);
  }
  advance(map: string, deltaMs: number): void {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return;
    const flying = this.flyingByMap.get(map); if (!flying) return;
    for (const drop of flying) if (drop.flight) {
      drop.flight.remainingMs -= deltaMs;
      if (drop.flight.remainingMs <= 0) { delete drop.flight; this.untrackFlight(drop); this.revision++; }
    }
  }
  forMap(map: string): GroundDrop[] { return this.onMap(map).map(drop => structuredClone(drop)); }
  dropsOnMap(map: string): readonly GroundDrop[] { return this.onMap(map); }
  clearOtherMaps(currentMap: string, retain = this.isQuestDrop): number {
    let removed = 0;
    for (const [map, ids] of this.byMap) {
      if (map === currentMap) continue;
      for (const id of [...ids]) {
        const drop = this.drops.get(id);
        if (!drop || retain(drop)) continue;
        this.discard(drop); removed++;
      }
    }
    if (removed) this.revision++;
    return removed;
  }
  pendingItemCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const drop of this.drops.values()) {
      if (drop.reward.kind !== 'item') continue;
      counts.set(drop.reward.item, (counts.get(drop.reward.item) ?? 0) + drop.reward.quantity);
    }
    return counts;
  }
  collectNearby(map: string, x: number, y: number, collect: (reward: DropReward) => unknown, availabilityRevision?: number | string): GroundDrop[] {
    const previous = this.pickupCheck;
    if (availabilityRevision !== undefined && previous?.map === map && previous.x === x && previous.y === y &&
      previous.revision === this.revision && previous.availability === availabilityRevision) return [];
    const checkedRevision = this.revision;
    const nearby: GroundDrop[] = [];
    for (const id of this.byMap.get(map) ?? []) {
      const drop = this.drops.get(id)!;
      if (!drop.flight && Math.abs(drop.x - x) <= GROUND_PICKUP_RADIUS_PX && Math.abs(drop.y - y) <= GROUND_PICKUP_RADIUS_PX) nearby.push(drop);
    }
    const taken: GroundDrop[] = [];
    for (const drop of nearby) {
      if (collect(structuredClone(drop.reward)) === false) continue;
      this.discard(drop); taken.push(structuredClone(drop));
    }
    if (taken.length) this.revision++;
    this.pickupCheck = availabilityRevision === undefined || this.revision !== checkedRevision + (taken.length ? 1 : 0)
      ? undefined : { map, x, y, revision: this.revision, availability: availabilityRevision };
    return taken;
  }
  collectAll(map: string, collect: (reward: DropReward) => unknown): GroundDrop[] {
    const taken: GroundDrop[] = [];
    for (const drop of this.onMap(map)) {
      if (collect(structuredClone(drop.reward)) === false) continue;
      this.discard(drop); taken.push(structuredClone(drop));
    }
    if (taken.length) this.revision++;
    return taken;
  }
}

/**
 * 地面掉落缓存挂载所需的会话边界；由 canonical `Session` 实例通过结构兼容满足。
 * 注意：`groundLootFor` 以传入对象引用作为 `WeakMap` 键，调用方必须始终传入同一个
 * `Session` 本体，切勿传入临时适配器或包装对象。
 */
export interface GroundLootSessionHost {
  readonly bag: { readonly catalog: { readonly items: Readonly<Record<string, { readonly category?: string }>> } };
}

const stores = new WeakMap<GroundLootSessionHost, GroundLootStore>();
export function groundLootFor(session: GroundLootSessionHost): GroundLootStore {
  let store = stores.get(session);
  if (!store) {
    store = new GroundLootStore(drop => drop.reward.kind === 'item' && session.bag.catalog.items[drop.reward.item]?.category === 'quest');
    stores.set(session, store);
  }
  return store;
}
