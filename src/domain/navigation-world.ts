import {
  canStandInRect,
  canStandOnTerrain,
  segmentBlockedByBox,
  segmentBlockedByTerrain,
  type CollisionMap,
  type GameRectangle,
  type Point,
} from './navigation.ts';
import { canTraverse, createPathSearch, findPath, PATH_GRID_SIZE } from './pathfinding.ts';
import { emitDomainDiagnostic } from './domain-diagnostics.ts';

const TERRAIN_RADIUS = 4;
const COLLISION_EPSILON = 1e-7;
const PLACEMENT_SEARCH_BUDGET = 512;
const OCCUPANCY_CELL_SIZE = 16;
const CONTENT_INDEX_CELL_SIZE = 16;
const OCCUPANCY_CELL_STRIDE = 1 << 20;
const TERRAIN_DIRECTIONS: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
export interface NavigationShape { collision?: GameRectangle }
/** party 同阵营互不阻挡；其余组合保留实体碰撞。 */
export type NavigationFaction = 'party' | 'hostile' | 'neutral';
export interface NavigationActor {
  shape(): NavigationShape;
  position(): Point;
  positionInto?(out: Point): Point;
  enabled(): boolean;
  faction?(): NavigationFaction;
  ghost?(): boolean;
  strictTerrain?(): boolean;
  content?(): boolean;
  blocksLineOfAttack?(): boolean;
}
export interface Placement { actor: NavigationActor; position: Point; enabled?: boolean }

export function blocksActor(first: NavigationActor, second: NavigationActor): boolean {
  return !(first.faction?.() === 'party' && second.faction?.() === 'party');
}

interface NavigationQuerySnapshot {
  readonly bounds: GameRectangle;
  readonly start: Point;
  readonly terrain?: CollisionMap;
  canStand(point: Point): boolean;
  canStandXY?(x: number, y: number): boolean;
}

function terrainFreeAtXY(bounds: GameRectangle, terrain: CollisionMap | undefined, x: number, y: number): boolean {
  const r = TERRAIN_RADIUS;
  if (x - r < bounds.x - COLLISION_EPSILON || y - r < bounds.y - COLLISION_EPSILON ||
    x + r > bounds.x + bounds.width + COLLISION_EPSILON || y + r > bounds.y + bounds.height + COLLISION_EPSILON) return false;
  return !terrain || canStandOnTerrain(terrain, x, y, r);
}
function terrainFreeAt(bounds: GameRectangle, terrain: CollisionMap | undefined, point: Point): boolean {
  return terrainFreeAtXY(bounds, terrain, point.x, point.y);
}

function bodyFreeAt(bounds: GameRectangle, terrain: CollisionMap | undefined, rect: GameRectangle): boolean {
  if (rect.x < bounds.x - COLLISION_EPSILON || rect.y < bounds.y - COLLISION_EPSILON ||
    rect.x + rect.width > bounds.x + bounds.width + COLLISION_EPSILON || rect.y + rect.height > bounds.y + bounds.height + COLLISION_EPSILON) return false;
  return !terrain || canStandInRect(terrain, rect);
}

export function collisionAt(shape: NavigationShape, point: Point): GameRectangle | undefined {
  const box = shape.collision;
  return box && { ...box, x: point.x + box.x, y: point.y + box.y };
}
export function overlaps(a: GameRectangle, b: GameRectangle): boolean {
  return a.x < b.x + b.width - COLLISION_EPSILON && a.x + a.width > b.x + COLLISION_EPSILON &&
    a.y < b.y + b.height - COLLISION_EPSILON && a.y + a.height > b.y + COLLISION_EPSILON;
}
function overlapsAt(shape: GameRectangle, point: Point, other: GameRectangle): boolean {
  const x = point.x + shape.x, y = point.y + shape.y;
  return x < other.x + other.width - COLLISION_EPSILON && x + shape.width > other.x + COLLISION_EPSILON &&
    y < other.y + other.height - COLLISION_EPSILON && y + shape.height > other.y + COLLISION_EPSILON;
}
const actorPositionScratch: Point = { x: 0, y: 0 };
function occupancyCellKey(column: number, row: number): number {
  return column * OCCUPANCY_CELL_STRIDE + row;
}
function addOccupancy(cells: Map<number, GameRectangle[]>, box: GameRectangle): void {
  const left = Math.floor(box.x / OCCUPANCY_CELL_SIZE), right = Math.floor((box.x + box.width) / OCCUPANCY_CELL_SIZE);
  const top = Math.floor(box.y / OCCUPANCY_CELL_SIZE), bottom = Math.floor((box.y + box.height) / OCCUPANCY_CELL_SIZE);
  for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
    const key = occupancyCellKey(column, row), bucket = cells.get(key);
    if (bucket) bucket.push(box); else cells.set(key, [box]);
  }
}
/** 遍历查询包围盒覆盖的所有广相格后用 overlapsAt 精确判交。 */
function blockedInOccupancyXY(cells: Map<number, GameRectangle[]>, collision: GameRectangle, pointX: number, pointY: number): boolean {
  const x = pointX + collision.x, y = pointY + collision.y;
  const left = Math.floor(x / OCCUPANCY_CELL_SIZE), right = Math.floor((x + collision.width) / OCCUPANCY_CELL_SIZE);
  const top = Math.floor(y / OCCUPANCY_CELL_SIZE), bottom = Math.floor((y + collision.height) / OCCUPANCY_CELL_SIZE);
  const origin = { x: pointX, y: pointY };
  for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
    const bucket = cells.get(occupancyCellKey(column, row));
    if (bucket) for (const other of bucket) if (overlapsAt(collision, origin, other)) return true;
  }
  return false;
}
function blockedInOccupancy(cells: Map<number, GameRectangle[]>, collision: GameRectangle, point: Point): boolean {
  return blockedInOccupancyXY(cells, collision, point.x, point.y);
}
export function mirroredCollision(box: GameRectangle | undefined, flip = false): GameRectangle | undefined {
  return box && { ...box, x: flip ? -box.x - box.width : box.x };
}

/** 通行查询读当前占位；同一次批量落位先检查整组结果，再由调用方提交。 */
export class NavigationWorld {
  readonly bounds: GameRectangle;
  readonly name: string;
  private readonly terrain?: CollisionMap;
  private readonly water?: Uint8Array;
  private readonly actors = new Set<NavigationActor>();
  private readonly contentActors = new Set<NavigationActor>();
  /** 内容机关按 16px 格子索引：格子键 → 碰撞盒压在这格上的机关，供附近查询收集候选。 */
  private readonly contentCells = new Map<number, NavigationActor[]>();
  /** 每个机关当前登记的格子键；刷新时先撤掉旧格，位置变化不会留下重复或过期登记。 */
  private readonly contentActorCells = new Map<NavigationActor, number[]>();
  /** 候选去重标记：每轮查询取一个新号，同一机关跨多格只判一次；嵌套查询各自取号，不会串用。 */
  private contentQueryStamp = 0;
  private readonly contentQueryStamps = new WeakMap<NavigationActor, number>();
  private terrainComponents?: { cols: number; rows: number; labels: Int32Array };
  constructor(terrain: CollisionMap | { name: string; bounds: GameRectangle }) {
    this.name = terrain.name;
    this.terrain = 'tileSize' in terrain ? terrain : undefined;
    // 地形在整张地图的生命周期内不变；冻结后寻路快照可以直接共享，不必每次搜索复制。
    if (this.terrain) Object.freeze(this.terrain.blocked);
    this.bounds = 'bounds' in terrain ? { ...terrain.bounds } : { x: 0, y: 0, width: terrain.columns * terrain.tileSize, height: terrain.rows * terrain.tileSize };
    if (this.terrain?.water?.length) {
      // 内容用索引列表存水格，查询时只读这张同尺寸的位图。
      this.water = new Uint8Array(this.terrain.columns * this.terrain.rows);
      for (const cell of this.terrain.water) this.water[cell] = 1;
    }
  }
  register(actor: NavigationActor): () => void {
    this.actors.add(actor); this.refreshActor(actor);
    return () => { this.actors.delete(actor); this.refreshActor(actor); };
  }
  /**
   * 注册用途、位置或碰撞盒变化时更新机关名单和空间索引；显隐、ghost 和阵营仍在查询时实时读取。
   * 重复调用是幂等的：先按上次登记的格子键撤掉旧位置，再按当前包围盒重新登记。
   */
  refreshActor(actor: NavigationActor): void {
    const content = this.actors.has(actor) && actor.content?.() === true;
    if (content) this.contentActors.add(actor);
    else this.contentActors.delete(actor);
    this.indexContentActor(actor, content);
  }
  private indexContentActor(actor: NavigationActor, content: boolean): void {
    const previous = this.contentActorCells.get(actor);
    if (previous) {
      for (const key of previous) {
        const bucket = this.contentCells.get(key);
        if (!bucket) continue;
        const index = bucket.indexOf(actor);
        if (index >= 0) bucket.splice(index, 1);
        if (!bucket.length) this.contentCells.delete(key);
      }
      this.contentActorCells.delete(actor);
    }
    if (!content) return;
    // 没有碰撞盒的机关本来就不会挡住角色，不必登记。停用的机关仍登记：启用状态在查询时过滤，
    // `setEnabled` 只改显隐和物理体，不会经过这里。
    const box = actor.shape().collision;
    if (!box) return;
    const point = actor.position();
    const left = Math.floor((point.x + box.x) / CONTENT_INDEX_CELL_SIZE);
    const right = Math.floor((point.x + box.x + box.width) / CONTENT_INDEX_CELL_SIZE);
    const top = Math.floor((point.y + box.y) / CONTENT_INDEX_CELL_SIZE);
    const bottom = Math.floor((point.y + box.y + box.height) / CONTENT_INDEX_CELL_SIZE);
    const keys: number[] = [];
    for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) {
      const key = occupancyCellKey(column, row), bucket = this.contentCells.get(key);
      if (bucket) bucket.push(actor); else this.contentCells.set(key, [actor]);
      keys.push(key);
    }
    this.contentActorCells.set(actor, keys);
  }
  prepareTerrainRouting(): void { this.terrainComponents ??= this.buildTerrainComponents(); }
  terrainFree(point: Point): boolean {
    return terrainFreeAt(this.bounds, this.terrain, point);
  }
  isWater(point: Point): boolean {
    const map = this.terrain;
    if (!map || !this.water) return false;
    const column = Math.floor((point.x - this.bounds.x) / map.tileSize);
    const row = Math.floor((point.y - this.bounds.y) / map.tileSize);
    if (column < 0 || row < 0 || column >= map.columns || row >= map.rows) return false;
    return this.water[row * map.columns + column] === 1;
  }
  captureStandability(actor: NavigationActor, contentOnly = false): NavigationQuerySnapshot {
    const bounds = Object.freeze({ ...this.bounds }), start = Object.freeze({ ...actor.position() });
    const source = actor.shape().collision, collision = source ? { ...source } : undefined;
    const terrain = this.terrain;
    const occupied = new Map<number, GameRectangle[]>();
    if (collision && !actor.ghost?.()) for (const other of contentOnly ? this.contentActors : this.actors) {
      if (other === actor || !other.enabled() || other.ghost?.() || !blocksActor(actor, other) || contentOnly && !other.content?.()) continue;
      const box = collisionAt(other.shape(), other.position());
      if (box) addOccupancy(occupied, box);
    }
    const terrainFree = (point: Point) => terrainFreeAt(bounds, terrain, point);
    const canStandXY = (x: number, y: number) => terrainFreeAtXY(bounds, terrain, x, y)
      && (!collision || !blockedInOccupancyXY(occupied, collision, x, y));
    return {
      bounds, start, terrain, canStandXY, canStand(point) {
        return contentOnly ? canStandXY(point.x, point.y) : terrainFree(point) && (!collision || !blockedInOccupancy(occupied, collision, point));
      }
    };
  }
  canPlace(shape: NavigationShape, point: Point, ignore?: NavigationActor, placements: readonly Placement[] = []): boolean {
    const box = collisionAt(shape, point);
    if (!box) return true;
    return this.terrainFree(point) && !this.blockedByActors(box, ignore, placements);
  }
  /** 召唤落点用整盒地形校验（不同于行走/摆放的窄足底口径），防止召唤物嵌墙。 */
  canPlaceBody(shape: NavigationShape, point: Point, ignore?: NavigationActor, placements: readonly Placement[] = []): boolean {
    const box = collisionAt(shape, point);
    if (!box) return true;
    return bodyFreeAt(this.bounds, this.terrain, box) && !this.blockedByActors(box, ignore, placements);
  }
  bodyTerrainFree(shape: NavigationShape, point: Point): boolean {
    const box = collisionAt(shape, point);
    return !box || bodyFreeAt(this.bounds, this.terrain, box);
  }
  private blockedByActors(box: GameRectangle, ignore?: NavigationActor, placements: readonly Placement[] = []): boolean {
    const replacements = placements.length ? new Map(placements.map(p => [p.actor, p])) : undefined;
    if (ignore?.ghost?.()) return false;
    for (const actor of this.actors) {
      if (actor === ignore) continue;
      if (actor.ghost?.()) continue;
      if (ignore && !blocksActor(ignore, actor)) continue;
      const replacement = replacements?.get(actor);
      if (!(replacement?.enabled ?? actor.enabled())) continue;
      const other = actor.shape().collision;
      if (!other) continue;
      const position = replacement?.position
        ?? (actor.positionInto ? actor.positionInto(actorPositionScratch) : actor.position());
      if (overlapsAt(other, position, box)) return true;
    }
    return false;
  }
  /** 移动与寻路可站判定：所有角色均受地形约束；仅无实体碰撞盒者可在 canPlace 中贴墙站立。 */
  canStand(actor: NavigationActor, point: Point): boolean {
    if (!this.terrainFree(point)) return false;
    const box = collisionAt(actor.shape(), point);
    return !box || !this.blockedByActors(box, actor);
  }
  /** 卡住自愈只避让静态内容机关，避免每帧把队伍成员挤走。 */
  blockedByContent(shape: NavigationShape, point: Point, ignore?: NavigationActor): boolean {
    const box = collisionAt(shape, point);
    if (!box) return false;
    // 查询盒覆盖的每一格都要检查，大机关可能从相邻格伸进来；同一机关跨多格时用查询号去重。
    // 查询号是本次调用的局部值，嵌套查询会取到新号，不会把外层的候选误当成已检查。
    const stamp = ++this.contentQueryStamp;
    let hit = false;
    const left = Math.floor(box.x / CONTENT_INDEX_CELL_SIZE);
    const right = Math.floor((box.x + box.width) / CONTENT_INDEX_CELL_SIZE);
    const top = Math.floor(box.y / CONTENT_INDEX_CELL_SIZE);
    const bottom = Math.floor((box.y + box.height) / CONTENT_INDEX_CELL_SIZE);
    for (let row = top; row <= bottom && !hit; row++) for (let column = left; column <= right && !hit; column++) {
      const bucket = this.contentCells.get(occupancyCellKey(column, row));
      if (!bucket) continue;
      for (const actor of bucket) {
        if (this.contentQueryStamps.get(actor) === stamp) continue;
        this.contentQueryStamps.set(actor, stamp);
        if (actor === ignore || !actor.content?.() || !actor.enabled()) continue;
        if (ignore?.ghost?.() || actor.ghost?.()) continue;
        if (ignore && !blocksActor(ignore, actor)) continue;
        const other = actor.shape().collision;
        if (other && overlapsAt(other, actor.position(), box)) { hit = true; break; }
      }
    }
    return hit;
  }
  /**
   * 攻击视线/弹道是否畅通：要求地面脚点连线既不越界、不穿过阻挡地形（含对角阶梯崖壁夹角），
   * 也不穿过启用态的静态地图机关（门、路障、栅栏、巨石、宝箱等；敌我战斗角色与可破坏物不挡线）。
   */
  hasLineOfAttack(from: Point, to: Point): boolean {
    const b = this.bounds;
    if (
      from.x < b.x - COLLISION_EPSILON || from.x > b.x + b.width + COLLISION_EPSILON ||
      from.y < b.y - COLLISION_EPSILON || from.y > b.y + b.height + COLLISION_EPSILON ||
      to.x < b.x - COLLISION_EPSILON || to.x > b.x + b.width + COLLISION_EPSILON ||
      to.y < b.y - COLLISION_EPSILON || to.y > b.y + b.height + COLLISION_EPSILON
    ) {
      return false;
    }
    if (this.terrain && segmentBlockedByTerrain(this.terrain, b.x, b.y, from, to)) return false;
    if (!this.contentCells.size) return true;
    const stamp = ++this.contentQueryStamp;
    const left = Math.floor(Math.min(from.x, to.x) / CONTENT_INDEX_CELL_SIZE);
    const right = Math.floor(Math.max(from.x, to.x) / CONTENT_INDEX_CELL_SIZE);
    const top = Math.floor(Math.min(from.y, to.y) / CONTENT_INDEX_CELL_SIZE);
    const bottom = Math.floor(Math.max(from.y, to.y) / CONTENT_INDEX_CELL_SIZE);
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const bucket = this.contentCells.get(occupancyCellKey(column, row));
        if (!bucket) continue;
        for (const actor of bucket) {
          if (this.contentQueryStamps.get(actor) === stamp) continue;
          this.contentQueryStamps.set(actor, stamp);
          if (!actor.content?.() || !actor.enabled() || actor.ghost?.()) continue;
          const faction = actor.faction?.();
          if (faction === 'party' || faction === 'hostile') continue;
          if (actor.blocksLineOfAttack && !actor.blocksLineOfAttack()) continue;
          const box = actor.shape().collision;
          if (!box) continue;
          const pos = actor.positionInto ? actor.positionInto(actorPositionScratch) : actor.position();
          if (segmentBlockedByBox(from.x, from.y, to.x, to.y, pos.x + box.x, pos.y + box.y, box.width, box.height)) {
            return false;
          }
        }
      }
    }
    return true;
  }
  /**
   * 整组落位是否都站得住，**包括没动的那些**。判定「一次挪动之后这一组是否成立」用它。
   * 与 `canSettleAll` 的区别就在这里：地图自带实体保持原位时允许贴墙或与相邻实体重叠，
   * 那种位置过不了这一关——想校验「重放地图数据是否成立」要用 `canSettleAll`。
   */
  canPlaceAll(placements: readonly Placement[]): boolean {
    return placements.every(p => !(p.enabled ?? p.actor.enabled()) || this.canPlace(p.actor.shape(), p.position, p.actor, placements));
  }
  /**
   * 只校验位置真正变了的落位。地图自带实体（火把、泉水、宝箱、按阶段显隐的人物）保持原位时，
   * 位置来自地图数据本身，本来就允许贴在墙上、摆在阻挡格或与相邻实体重叠；重放它们不该失败。
   * 队伍单位（`strictTerrain`）例外：位置没变或当前隐藏也要求整盒落点成立，堵住
   * 「隐藏时写入非法坐标，再显示出来就永久卡墙」的路径。
   */
  canSettleAll(placements: readonly Placement[]): boolean {
    return placements.every(p => {
      const strict = p.actor.strictTerrain?.() === true;
      if (!(p.enabled ?? p.actor.enabled()) && !strict) return true;
      const current = p.actor.position();
      if (!strict && current.x === p.position.x && current.y === p.position.y) return true;
      if (strict) return this.canPlaceBody(p.actor.shape(), p.position, p.actor, placements) && this.terrainFree(p.position);
      return this.canPlace(p.actor.shape(), p.position, p.actor, placements);
    });
  }
  /**
   * 权威落位：`placements` 的位置必须成立，被它们压住的角色就近让开。
   * 剧情把人物登记到正式地图时用这个——那里位置来自内容，玩家的走动或转场落点不该把它
   * 顶掉，也不该让整组落位失败。不在 `placements` 里的现有角色一律让位；目标角色本身
   * 只有在列进 `displaceable`（主角这类权威性低于剧情角色的）时才让位。
   */
  evictionsFor(placements: readonly Placement[], displaceable: ReadonlySet<NavigationActor> = new Set()): { actor: NavigationActor; position: Point; enabled: boolean }[] {
    const settled = new Map<NavigationActor, { position: Point; enabled: boolean }>(
      placements.map(p => [p.actor, { position: p.position, enabled: p.enabled ?? p.actor.enabled() }]));
    const evicted: { actor: NavigationActor; position: Point; enabled: boolean }[] = [];
    for (const actor of this.actors) {
      if (!actor.enabled()) continue;
      const target = settled.get(actor);
      if (target && !displaceable.has(actor)) continue;
      const point = target?.position ?? actor.position();
      const others = [...settled].filter(([other]) => other !== actor).map(([other, value]) => ({ actor: other, position: value.position, enabled: value.enabled }));
      const strict = actor.strictTerrain?.() === true;
      if (strict
        ? this.terrainFree(point) && this.canPlaceBody(actor.shape(), point, actor, others)
        : this.canPlace(actor.shape(), point, actor, others)) continue;
      // 队伍单位要让位的点也必须过整盒 + 脚点两关，否则 placeAll 收尾仍会判它非法。
      const position = strict
        ? this.nearestSettledBody(actor.shape(), point, actor, others) ?? point
        : this.nearest(actor.shape(), point, actor, others);
      evicted.push({ actor, position, enabled: true }); settled.set(actor, { position, enabled: true });
    }
    return evicted;
  }
  /** 就近找一个能落脚的点。落位允许没有实体范围的角色贴在墙上，落脚不行，所以这里额外要求地形可站。 */
  nearest(shape: NavigationShape, point: Point, ignore?: NavigationActor, placements: readonly Placement[] = [],
    extra?: (point: Point) => boolean): Point {
    const best = this.scanNearest(p => this.terrainFree(p) && this.canPlace(shape, p, ignore, placements)
      && (!extra || extra(p)), point);
    if (!best) throw new Error(`地图没有可通行区域：${this.name}`);
    return best;
  }
  /** 演出开始走位前选定终点，正常播放和跳过都使用它。 */
  storyWalkDestination(shape: NavigationShape, from: Point, target: Point, dynamicMap: boolean): Point | undefined {
    // 舞台演员之间可以穿行，脚下仍须有路。直路直接通过，绕路复用本图的地形连通区域。
    const free = (point: Point) => this.terrainFree(point);
    const fromIsFree = free(from);
    if (fromIsFree && free(target) && (canTraverse(from, target, free) || this.terrainRoute(from, target))) return target;
    if (!dynamicMap) return undefined;
    const canLand = (point: Point) => free(point) && this.bodyTerrainFree(shape, point);
    if (fromIsFree) {
      const reachable = this.scanNearest(point => canLand(point) && this.sameTerrainRegion(from, point), target);
      return reachable ?? (canLand(from) ? from : undefined);
    }
    // 沿用当前地图时连出场坐标也可能在墙里，此时从目标附近恢复到能放下角色的位置。
    return this.scanNearest(canLand, target);
  }

  /**
   * 正常播放从画面上的实际坐标开始走位；跳过时没有画面，用这里把逻辑坐标还原成
   * 正常落位会站上的位置。修正口径与 `placeAll` 对非 strict 角色的就近落位一致，
   * 避免同一个起点因为「在墙里」与「已被修正」走进两套不同的兜底约束。
   */
  storyWalkOrigin(shape: NavigationShape, from: Point): Point {
    // 与 placeAll 的非 strict 落位同口径：地形可站但压住其他单位时也要就近修正。
    if (this.canPlace(shape, from)) return from;
    const landing = this.scanNearest(point => this.canPlace(shape, point), from);
    return landing ?? from;
  }
  /** 整盒版就近落点：整个碰撞盒站得住，且不与现有实体重叠；地图上没有这样的位置时返回 undefined。 */
  nearestBody(shape: NavigationShape, point: Point, ignore?: NavigationActor, placements: readonly Placement[] = [],
    extra?: (point: Point) => boolean): Point | undefined {
    if (!shape.collision) return undefined;
    return this.scanNearest(p => this.canPlaceBody(shape, p, ignore, placements) && (!extra || extra(p)), point);
  }
  /**
   * 队伍单位落位用的就近点：整盒可站之外还要求脚点地形可站。
   *
   * `canSettleAll` 对 `strictTerrain` 角色同时检查 `canPlaceBody` 与 `terrainFree(脚点)`；
   * 只用 `nearestBody` 选点会在矩形边界附近选出「整盒通过、脚点仍压阻挡格」的位置，
   * 前面的修正看着成功，最后整组校验却失败。这里把两个条件合成同一个候选谓词。
   */
  nearestSettledBody(shape: NavigationShape, point: Point, ignore?: NavigationActor, placements: readonly Placement[] = [],
    extra?: (point: Point) => boolean): Point | undefined {
    if (!shape.collision) return undefined;
    return this.scanNearest(p => this.terrainFree(p) && this.canPlaceBody(shape, p, ignore, placements)
      && (!extra || extra(p)), point);
  }
  /**
   * 召唤落点：`preferred` 整盒可站、且能从 `origin` 沿地形走到时原样返回；否则用
   * Dijkstra 找按可走路径长度最近的整盒可站点；地图上没有这样的位置时返回 undefined。
   *
   * 连通性只按地形判定，和移动的窄足底口径一致；不把当前人物占位当成永久隔断。
   * 落点本身仍走 `canPlaceBody`，出生瞬间不能把身体压进墙里或叠在别人身上。
   */
  nearestReachableBody(shape: NavigationShape, origin: Point, preferred?: Point,
    ignore?: NavigationActor, placements: readonly Placement[] = [], extra?: (point: Point) => boolean,
    canStep?: (point: Point) => boolean): Point | undefined {
    if (!shape.collision) return undefined;
    const free = canStep
      ? (point: Point) => this.terrainFree(point) && canStep(point)
      : (point: Point) => this.terrainFree(point);
    if (preferred && this.canPlaceBody(shape, preferred, ignore, placements) && (!extra || extra(preferred))) {
      const reachable = canStep
        ? free(origin) && free(preferred) && (canTraverse(origin, preferred, free) || findPath(origin, {
          bounds: this.bounds,
          canStand: free,
          canStandXY: (x, y) => free({ x, y }),
          isGoal: point => Math.hypot(point.x - preferred.x, point.y - preferred.y) <= PATH_GRID_SIZE && canTraverse(point, preferred, free),
          heuristic: point => Math.max(0, Math.hypot(point.x - preferred.x, point.y - preferred.y) - PATH_GRID_SIZE),
        }, PLACEMENT_SEARCH_BUDGET) !== null)
        : this.terrainRoute(origin, preferred);
      if (reachable) return { ...preferred };
    }
    if (canStep && !free(origin)) return undefined;
    let landing: Point | undefined;
    const search = createPathSearch(origin, {
      bounds: this.bounds,
      canStand: free,
      canStandXY: (x, y) => free({ x, y }),
      isGoal: point => {
        if (!this.canPlaceBody(shape, point, ignore, placements)) return false;
        if (extra && !extra(point)) return false;
        landing = { ...point };
        return true;
      },
      heuristic: () => 0,
    });
    const result = search.step(PLACEMENT_SEARCH_BUDGET);
    // 预算耗尽和真的不可达要分开：前者可能只是落点很远，记录一次再交给调用方回退；
    // 后者说明整张可达区域没有能放下整个身体的位置。
    if (result.status === 'pending') {
      emitDomainDiagnostic('placement-search-budget', {
        map: this.name, origin, shape: shape.collision ?? null, budget: PLACEMENT_SEARCH_BUDGET
      });
      return undefined;
    }
    return result.status === 'found' && landing ? landing : undefined;
  }
  /** 足底版可达就近点：整张可达区域连整盒空间都没有（或形状无碰撞盒）时，按 `canStep` 搜索最近可站脚点。 */
  nearestReachableFoot(shape: NavigationShape, origin: Point, ignore?: NavigationActor,
    placements: readonly Placement[] = [], canStep?: (point: Point) => boolean): Point | undefined {
    const free = canStep
      ? (point: Point) => this.terrainFree(point) && canStep(point)
      : (point: Point) => this.terrainFree(point);
    if (!free(origin)) return undefined;
    if (this.canPlace(shape, origin, ignore, placements)) return { ...origin };
    let landing: Point | undefined;
    const search = createPathSearch(origin, {
      bounds: this.bounds,
      canStand: free,
      canStandXY: (x, y) => free({ x, y }),
      isGoal: point => {
        if (!this.canPlace(shape, point, ignore, placements)) return false;
        landing = { ...point };
        return true;
      },
      heuristic: () => 0,
    });
    const result = search.step(PLACEMENT_SEARCH_BUDGET);
    return result.status === 'found' && landing ? landing : undefined;
  }
  /**
   * 地形连通性：与移动使用的窄足底口径一致。
   *
   * 之前每次都从起点做一次 A*；大地图上最坏 30–50 ms，召唤/落点/队伍归位会丢帧。
   * 地形在一张图内不变，所以按 8 px 网格预计算连通块，查询只比较连通块编号。
   * 位于网格点之外的点先用 canTraverse 接到相邻网格点，和寻路器的起点/终点规则一致。
   */
  private terrainRoute(from: Point, to: Point): boolean {
    const free = (point: Point) => this.terrainFree(point);
    if (!free(from) || !free(to)) return false;
    const fromLabels = this.terrainLabelsAt(from), toLabels = this.terrainLabelsAt(to);
    if (fromLabels.length && toLabels.length) {
      const reachable = new Set(fromLabels);
      return toLabels.some(label => reachable.has(label));
    }
    // 极边缘或没有相邻网格点时才退回精确搜索；正常落点不会走到这里，仍加同一预算兜底。
    return findPath(from, {
      bounds: this.bounds,
      canStand: free,
      canStandXY: (x, y) => free({ x, y }),
      isGoal: point => Math.hypot(point.x - to.x, point.y - to.y) <= PATH_GRID_SIZE && canTraverse(point, to, free),
      heuristic: point => Math.max(0, Math.hypot(point.x - to.x, point.y - to.y) - PATH_GRID_SIZE),
    }, PLACEMENT_SEARCH_BUDGET) !== null;
  }
  /** 两个点是否处于同一块可站立地形区域；查询预计算的连通块，常数时间。 */
  sameTerrainRegion(from: Point, to: Point): boolean {
    const fromLabels = this.terrainLabelsAt(from), toLabels = this.terrainLabelsAt(to);
    return fromLabels.some(label => toLabels.includes(label));
  }
  /**
   * 强制位移落点的可走性复核：只把地形和不会移动的内容实体当障碍，忽略会移动的角色。
   * 预算耗尽按不可达处理，调用方继续找下一个落点或走方向兜底。
   */
  reachableForPlacement(shape: NavigationShape, from: Point, to: Point): boolean {
    const free = (point: Point) => this.terrainFree(point) && !this.blockedByContent(shape, point);
    if (!free(from) || !free(to)) return false;
    return findPath(from, {
      bounds: this.bounds,
      canStand: free,
      canStandXY: (x, y) => free({ x, y }),
      isGoal: point => Math.hypot(point.x - to.x, point.y - to.y) <= PATH_GRID_SIZE && canTraverse(point, to, free),
      heuristic: point => Math.max(0, Math.hypot(point.x - to.x, point.y - to.y) - PATH_GRID_SIZE),
    }, PLACEMENT_SEARCH_BUDGET) !== null;
  }
  /** 惰性建立 8 px 地形连通块；建表成本只发生在第一次落点/召唤查询。 */
  private terrainLabelsAt(point: Point): number[] {
    const components = this.terrainComponents ??= this.buildTerrainComponents();
    const step = PATH_GRID_SIZE, epsilon = 1e-6;
    const gx = (point.x - this.bounds.x) / step, gy = (point.y - this.bounds.y) / step;
    const labels: number[] = [];
    const add = (column: number, row: number): void => {
      if (column < 0 || row < 0 || column >= components.cols || row >= components.rows) return;
      const label = components.labels[row * components.cols + column];
      if (label < 0) return;
      const grid = { x: this.bounds.x + column * step, y: this.bounds.y + row * step };
      if (!this.terrainFree(grid) || !canTraverse(point, grid, p => this.terrainFree(p))) return;
      if (!labels.includes(label)) labels.push(label);
    };
    if (Math.abs(gx - Math.round(gx)) < epsilon && Math.abs(gy - Math.round(gy)) < epsilon) {
      add(Math.round(gx), Math.round(gy));
    } else {
      const columns = [...new Set([Math.floor(gx), Math.ceil(gx)])];
      const rows = [...new Set([Math.floor(gy), Math.ceil(gy)])];
      for (const column of columns) for (const row of rows) add(column, row);
    }
    return labels;
  }
  private buildTerrainComponents(): { cols: number; rows: number; labels: Int32Array } {
    const step = PATH_GRID_SIZE;
    const cols = Math.floor(this.bounds.width / step) + 1;
    const rows = Math.floor(this.bounds.height / step) + 1;
    const labels = new Int32Array(cols * rows).fill(-1);
    const free = new Uint8Array(cols * rows);
    for (let row = 0; row < rows; row++) for (let column = 0; column < cols; column++) {
      free[row * cols + column] = this.terrainFree({ x: this.bounds.x + column * step, y: this.bounds.y + row * step }) ? 1 : 0;
    }
    const queue: number[] = [];
    let label = 0;
    for (let start = 0; start < free.length; start++) {
      if (labels[start] !== -1 || !free[start]) continue;
      labels[start] = label;
      queue.length = 0; queue.push(start);
      for (let head = 0; head < queue.length; head++) {
        const current = queue[head], column = current % cols, row = (current - column) / cols;
        for (const [dx, dy] of TERRAIN_DIRECTIONS) {
          const nextColumn = column + dx, nextRow = row + dy;
          if (nextColumn < 0 || nextRow < 0 || nextColumn >= cols || nextRow >= rows) continue;
          const next = nextRow * cols + nextColumn;
          if (labels[next] !== -1 || !free[next]) continue;
          // 斜向只允许在两个正交邻居都可走时通过，和 canTraverse 的角规则一致。
          if (dx && dy && (!free[row * cols + nextColumn] || !free[nextRow * cols + column])) continue;
          labels[next] = label; queue.push(next);
        }
      }
      label++;
    }
    const components = { cols, rows, labels };
    this.terrainComponents = components;
    return components;
  }
  private scanNearest(standable: (point: Point) => boolean, point: Point): Point | undefined {
    if (standable(point)) return { ...point };
    let best: Point | undefined, distance = Infinity;
    const b = this.bounds;
    // 半格步长：位移技能按 8px 栅格选点，只扫 16px 瓦片中心会漏掉一半合法落点。
    const step = Math.max(4, Math.floor((this.terrain?.tileSize ?? PATH_GRID_SIZE) / 2));
    for (let y = b.y + step / 2; y < b.y + b.height; y += step) for (let x = b.x + step / 2; x < b.x + b.width; x += step) {
      const d = (x - point.x) ** 2 + (y - point.y) ** 2;
      if (d < distance && standable({ x, y })) { best = { x, y }; distance = d; }
    }
    return best;
  }
  path(actor: NavigationActor, destination: Point): Point[] | null {
    if (!this.canStand(actor, destination)) return null;
    const free = (p: Point) => this.canStand(actor, p);
    const path = findPath(actor.position(), {
      bounds: this.bounds, canStand: free, canStandXY: (x, y) => free({ x, y }),
      isGoal: p => Math.hypot(p.x - destination.x, p.y - destination.y) <= PATH_GRID_SIZE && canTraverse(p, destination, free),
      heuristic: p => Math.max(0, Math.hypot(p.x - destination.x, p.y - destination.y) - PATH_GRID_SIZE)
    });
    if (path && (!path.length || Math.hypot(path.at(-1)!.x - destination.x, path.at(-1)!.y - destination.y) > .01)) path.push({ ...destination });
    return path;
  }
  /** 限制地形位移，人物碰撞仍由物理引擎分离。小步查询防止跨过薄墙。 */
  constrainTerrain(from: Point, dx: number, dy: number): Point {
    return this.constrain(from, dx, dy, p => this.terrainFree(p), 3);
  }
  /** 速度足以跨过人物时，先查询整段占位，避免离散碰撞漏掉薄实体。 */
  constrainMotion(actor: NavigationActor, from: Point, dx: number, dy: number): Point {
    const box = actor.shape().collision;
    return this.constrain(from, dx, dy, p => this.canStand(actor, p), box ? Math.min(3, box.width, box.height) : 3);
  }
  private constrain(from: Point, dx: number, dy: number, free: (point: Point) => boolean, step: number): Point {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / step));
    let x = from.x, y = from.y;
    for (let i = 0; i < steps; i++) {
      if (free({ x: x + dx / steps, y })) x += dx / steps;
      if (free({ x, y: y + dy / steps })) y += dy / steps;
    }
    return { x, y };
  }
}
