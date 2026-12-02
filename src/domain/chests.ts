import type { CollisionBox, EnemySpawn, EntityPlacement } from './content.ts';
import type { ChestOpenResult } from './drops.ts';

export const CHEST_OPEN_MS = 600;
export const FOOT_BOX_SIZE = 16;
const RECT_DISTANCE_UNIT = 8;
const RECT_DISTANCE_LIMIT = 6;
export const BODY_ADJACENT_GAP = 8;
export const SHOP_COUNTER_GAP = 32;

export interface ChestVisitsState { map?: string; visit: number; opened: string[]; consumed: string[]; enemies: EnemySpawn[] }

export class ChestVisits {
  private map?: string;
  private visit = 0;
  private readonly opened = new Set<string>();
  private readonly consumed = new Set<string>();
  private readonly enemies: EnemySpawn[] = [];
  private revisionValue = 0;
  get revision(): number { return this.revisionValue; }
  captureState(): ChestVisitsState { return structuredClone({ map: this.map, visit: this.visit, opened: [...this.opened], consumed: [...this.consumed], enemies: this.enemies }); }
  restoreState(state: ChestVisitsState): void {
    this.revisionValue++;
    const restored = structuredClone(state); this.map = restored.map; this.visit = restored.visit;
    this.opened.clear(); for (const id of restored.opened) this.opened.add(id);
    this.consumed.clear(); for (const id of restored.consumed) this.consumed.add(id);
    this.enemies.splice(0, this.enemies.length, ...restored.enemies);
  }
  removeSpawn(id: string): boolean {
    const index = this.enemies.findIndex(enemy => enemy.id === id);
    if (index < 0) return false;
    this.enemies.splice(index, 1); this.revisionValue++; return true;
  }
  get mapId(): string | undefined { return this.map; }
  get spawns(): readonly EnemySpawn[] { return this.enemies; }
  enterMap(map: string): void {
    if (map === this.map) return;
    this.revisionValue++;
    this.map = map; this.visit++;
    this.enemies.length = 0;
  }
  private persistentKey(map: string, entity: string): string { return `${map}:${entity}`; }
  isOpened(map: string, entity: string, oneTime = false): boolean {
    return (oneTime ? this.consumed : this.opened).has(this.persistentKey(map, entity));
  }
  spawnEnemy(map: string, key: string, enemyId: string, position: { x: number; y: number }): void {
    this.revisionValue++;
    const id = `spring:${this.visit}:${map}:${key}`;
    this.removeSpawn(id);
    this.enemies.push({ id, enemyId, x: position.x, y: position.y, respawn: false });
  }
  spawnBreakableEnemies(map: string, key: string, enemyIds: readonly string[], position: { x: number; y: number }): string[] {
    if (map !== this.map) return [];
    this.revisionValue++;
    const ids = enemyIds.map((_, index) => `breakable:${this.visit}:${map}:${key}:${index}`);
    const removed: string[] = [];
    for (const id of ids) if (this.removeSpawn(id)) removed.push(id);
    enemyIds.forEach((enemyId, index) => this.enemies.push({
      id: ids[index]!, enemyId, x: position.x, y: position.y, respawn: false
    }));
    return removed;
  }
  open(map: string, entity: string, position: { x: number; y: number }, roll: () => ChestOpenResult, oneTime = false): ChestOpenResult | undefined {
    if (map !== this.map) return;
    const key = this.persistentKey(map, entity);
    const records = oneTime ? this.consumed : this.opened;
    if (records.has(key)) return;
    this.revisionValue++;
    records.add(key);
    try {
      const result = roll();
      result.enemies.forEach((enemyId, index) => this.enemies.push({
        id: `chest:${this.visit}:${map}:${entity}:${index}`, enemyId, x: position.x, y: position.y, respawn: false
      }));
      return result;
    } catch (error) {
      records.delete(key);
      throw error;
    }
  }
}

const PLACEMENT_DICE = 99;

export function rollPlacement(entity: EntityPlacement, random: () => number): EntityPlacement | undefined {
  const dice = () => Math.floor(random() * PLACEMENT_DICE) + 1;
  const { appear, downgrade } = entity;
  if (appear && dice() > appear.atMost) return undefined;
  if (downgrade && dice() < downgrade.atLeast) return { ...entity, actor: downgrade.actor };
  return entity;
}

export const NEAR_OBJECT_DISTANCE = 24;

export function nearInteractable(from: { x: number; y: number }, target: { x: number; y: number }): boolean {
  return Math.abs(from.x - target.x) + Math.abs(from.y - target.y) <= NEAR_OBJECT_DISTANCE;
}

function bodyGap(
  from: { x: number; y: number },
  target: { x: number; y: number },
  collision: CollisionBox,
  flip = false
): number {
  const half = FOOT_BOX_SIZE / 2;
  const left = target.x + (flip ? -collision.x - collision.width : collision.x);
  const top = target.y + collision.y;
  const gapX = Math.max(0, left - (from.x + half), from.x - half - (left + collision.width));
  const gapY = Math.max(0, top - (from.y + half), from.y - half - (top + collision.height));
  return gapX + gapY;
}

export function nearInteractive(
  from: { x: number; y: number },
  target: { x: number; y: number },
  collision?: CollisionBox,
  flip = false,
  bodyReach = BODY_ADJACENT_GAP
): boolean {
  return nearInteractable(from, target)
    || (!!collision && bodyGap(from, target, collision, flip) <= bodyReach);
}

export function canReachChest(from: { x: number; y: number }, chest: { x: number; y: number }): boolean {
  const gapX = Math.max(0, Math.abs(from.x - chest.x) - FOOT_BOX_SIZE);
  const gapY = Math.max(0, Math.abs(from.y - chest.y) - FOOT_BOX_SIZE);
  return (gapX + gapY) / RECT_DISTANCE_UNIT <= RECT_DISTANCE_LIMIT;
}
