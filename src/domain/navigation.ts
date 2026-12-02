/** 玩家实体半径，单位为世界像素。 */
const PLAYER_RADIUS = 8;
/** 贴边点只归入一侧格子：算覆盖范围时向内收一个极小值，避免浮点误差多算相邻格。 */
const TILE_EDGE_EPSILON = 1e-7;

export interface Point {
  x: number;
  y: number;
}

export interface GameRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 地图的地形通行网格。`blocked` 在地图生命周期内只读，`NavigationWorld` 构造时冻结它。 */
export interface CollisionMap {
  name: string;
  tileSize: number;
  columns: number;
  rows: number;
  blocked: readonly boolean[];
  /** 水格索引（row * columns + col）；脚点落在水格时移动速度减半。 */
  water?: readonly number[];
}

/** 矩形覆盖到的地形格子是否都存在且可站。 */
export function canStandInRect(map: CollisionMap, rect: GameRectangle): boolean {
  const left = Math.floor((rect.x + TILE_EDGE_EPSILON) / map.tileSize), right = Math.floor((rect.x + rect.width - TILE_EDGE_EPSILON) / map.tileSize);
  const top = Math.floor((rect.y + TILE_EDGE_EPSILON) / map.tileSize), bottom = Math.floor((rect.y + rect.height - TILE_EDGE_EPSILON) / map.tileSize);
  for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) {
    if (col < 0 || row < 0 || col >= map.columns || row >= map.rows || map.blocked[row * map.columns + col]) return false;
  }
  return true;
}

/** 以点为心、半径为边长的方形足底；行走与寻路仍用这个窄范围。 */
export function canStandOnTerrain(map: CollisionMap, x: number, y: number, terrainRadius = 4): boolean {
  return canStandInRect(map, { x: x - terrainRadius, y: y - terrainRadius, width: terrainRadius * 2, height: terrainRadius * 2 });
}

export function within(point: Point, rectangle: GameRectangle): boolean {
  return point.x >= rectangle.x && point.x < rectangle.x + rectangle.width && point.y >= rectangle.y && point.y < rectangle.y + rectangle.height;
}

/**
 * 脚底矩形与矩形相交。原版按角色的碰撞盒判定（findings 49：`0x176bf4` 取 `(x-8, y-8, 16, 16)`），
 * 所以「站在格子旁边、身体探进格子」就算碰到——出口格落在不可站立的边缘时只能这样触发
 * （`session.test.ts` 的「blocked edge exit」用例外），出生防回跳也因此覆盖相邻出口格。
 *
 * 出口与事件地理条件共用它：营门口两者压在同一格上（findings 96），粒度不一致时
 * 贴边走近只有出口成立，演出和它接的任务会被一起跳过。
 */
export function overlapsFootRect(point: Point, rectangle: GameRectangle): boolean {
  return point.x + PLAYER_RADIUS > rectangle.x && point.x - PLAYER_RADIUS < rectangle.x + rectangle.width
    && point.y + PLAYER_RADIUS > rectangle.y && point.y - PLAYER_RADIUS < rectangle.y + rectangle.height;
}

/**
 * 脚点从 `from` 移动到 `to` 的闭线段上，是否存在任意时刻与 `rectangle` 发生脚底接触。
 * 用于区域事件帧间扫掠：高移速、掉帧大步长或单帧强制位移跨过 16px 薄触发条带时仍能命中。
 */
export function segmentOverlapsFootRect(from: Point, to: Point, rectangle: GameRectangle): boolean {
  if (overlapsFootRect(from, rectangle) || overlapsFootRect(to, rectangle)) return true;
  const left = rectangle.x - PLAYER_RADIUS, right = rectangle.x + rectangle.width + PLAYER_RADIUS;
  const top = rectangle.y - PLAYER_RADIUS, bottom = rectangle.y + rectangle.height + PLAYER_RADIUS;
  const dx = to.x - from.x, dy = to.y - from.y;
  let tMin = 0, tMax = 1;
  if (dx === 0) {
    if (from.x <= left || from.x >= right) return false;
  } else {
    const tx1 = (left - from.x) / dx, tx2 = (right - from.x) / dx;
    tMin = Math.max(tMin, Math.min(tx1, tx2));
    tMax = Math.min(tMax, Math.max(tx1, tx2));
  }
  if (dy === 0) {
    if (from.y <= top || from.y >= bottom) return false;
  } else {
    const ty1 = (top - from.y) / dy, ty2 = (bottom - from.y) / dy;
    tMin = Math.max(tMin, Math.min(ty1, ty2));
    tMax = Math.min(tMax, Math.max(ty1, ty2));
  }
  if (tMin >= tMax) return false;
  const mid = (tMin + tMax) * 0.5;
  return overlapsFootRect({ x: from.x + dx * mid, y: from.y + dy * mid }, rectangle);
}

function tileBlocked(map: CollisionMap, col: number, row: number): boolean {
  return col < 0 || row < 0 || col >= map.columns || row >= map.rows || map.blocked[row * map.columns + col] === true;
}

/**
 * 线段 `(fromX, fromY) -> (toX, toY)` 是否穿过矩形 `[boxX, boxX + boxW] × [boxY, boxY + boxH]` 内部。
 * 贴外沿平行掠过、或从外边界向外远离时不视为阻挡。
 */
export function segmentBlockedByBox(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): boolean {
  if (boxW <= 0 || boxH <= 0) return false;
  const right = boxX + boxW, bottom = boxY + boxH;
  const dx = toX - fromX, dy = toY - fromY;
  if (Math.abs(dx) <= TILE_EDGE_EPSILON && Math.abs(dy) <= TILE_EDGE_EPSILON) {
    return fromX > boxX + TILE_EDGE_EPSILON && fromX < right - TILE_EDGE_EPSILON
      && fromY > boxY + TILE_EDGE_EPSILON && fromY < bottom - TILE_EDGE_EPSILON;
  }
  let tMin = 0, tMax = 1;
  if (Math.abs(dx) <= TILE_EDGE_EPSILON) {
    if (fromX <= boxX + TILE_EDGE_EPSILON || fromX >= right - TILE_EDGE_EPSILON) return false;
  } else {
    const tx1 = (boxX - fromX) / dx, tx2 = (right - fromX) / dx;
    tMin = Math.max(tMin, Math.min(tx1, tx2));
    tMax = Math.min(tMax, Math.max(tx1, tx2));
    if (tMax - tMin <= TILE_EDGE_EPSILON) return false;
  }
  if (Math.abs(dy) <= TILE_EDGE_EPSILON) {
    if (fromY <= boxY + TILE_EDGE_EPSILON || fromY >= bottom - TILE_EDGE_EPSILON) return false;
  } else {
    const ty1 = (boxY - fromY) / dy, ty2 = (bottom - fromY) / dy;
    tMin = Math.max(tMin, Math.min(ty1, ty2));
    tMax = Math.min(tMax, Math.max(ty1, ty2));
  }
  return tMax - tMin > TILE_EDGE_EPSILON;
}

const LINE_OF_ATTACK_BARRIER_ID =
  /(?:^|-)(?:door|gate|gateway|fence|barricade|barrier|boulder\d*|spider-web|prison|treasure-box|treasure-chest|old-box|bookshelf|bloody-den|grave|spiritual-tree|wrecked-guardian|story-flame|story-pit)(?:-|$)/i;

/** 静态世界实体是否充当攻击视线屏障（门、栅栏、路障、巨石、宝箱等）；人物 NPC、泉水、火堆与地面开关不挡攻击。 */
export function actorBlocksLineOfAttack(actor: {
  id: string;
  chest?: string;
  service?: string;
  portrait?: string | null;
  collision?: GameRectangle;
}): boolean {
  if (!actor.collision || actor.portrait || actor.service || actor.id.startsWith('enemy-')) return false;
  return !!actor.chest || LINE_OF_ATTACK_BARRIER_ID.test(actor.id) || actor.id.startsWith('box-');
}

function pointTouchesOpenTile(map: CollisionMap, originX: number, originY: number, point: Point): boolean {
  const relX = (point.x - originX) / map.tileSize, relY = (point.y - originY) / map.tileSize;
  const nearCol = Math.round(relX), nearRow = Math.round(relY);
  const c0 = Math.abs(relX - nearCol) <= TILE_EDGE_EPSILON ? nearCol - 1 : Math.floor(relX);
  const c1 = Math.abs(relX - nearCol) <= TILE_EDGE_EPSILON ? nearCol : Math.floor(relX);
  const r0 = Math.abs(relY - nearRow) <= TILE_EDGE_EPSILON ? nearRow - 1 : Math.floor(relY);
  const r1 = Math.abs(relY - nearRow) <= TILE_EDGE_EPSILON ? nearRow : Math.floor(relY);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (c >= 0 && c < map.columns && r >= 0 && r < map.rows && !tileBlocked(map, c, r)) return true;
    }
  }
  return false;
}

function seamCellBlocked(
  map: CollisionMap,
  col: number,
  row: number,
  seamCol: number | undefined,
  seamRow: number | undefined,
): boolean {
  if (seamCol !== undefined) {
    return !((seamCol > 0 && !tileBlocked(map, seamCol - 1, row)) || (seamCol < map.columns && !tileBlocked(map, seamCol, row)));
  }
  if (seamRow !== undefined) {
    return !((seamRow > 0 && !tileBlocked(map, col, seamRow - 1)) || (seamRow < map.rows && !tileBlocked(map, col, seamRow)));
  }
  return tileBlocked(map, col, row);
}

/**
 * 地面脚点线段 `from -> to` 是否被 `CollisionMap` 越界、阻挡格或对角线阶梯崖壁夹角（`# .` / `. #`）截断。
 * 采用精确 2D 网格步进遍历，零临时对象分配且四向边界对称。
 */
export function segmentBlockedByTerrain(
  map: CollisionMap,
  originX: number,
  originY: number,
  from: Point,
  to: Point,
): boolean {
  const tileSize = map.tileSize, cols = map.columns, rows = map.rows;
  const maxX = originX + cols * tileSize, maxY = originY + rows * tileSize;
  if (
    from.x < originX - TILE_EDGE_EPSILON || from.x > maxX + TILE_EDGE_EPSILON ||
    from.y < originY - TILE_EDGE_EPSILON || from.y > maxY + TILE_EDGE_EPSILON ||
    to.x < originX - TILE_EDGE_EPSILON || to.x > maxX + TILE_EDGE_EPSILON ||
    to.y < originY - TILE_EDGE_EPSILON || to.y > maxY + TILE_EDGE_EPSILON
  ) {
    return true;
  }
  const rawDx = to.x - from.x, rawDy = to.y - from.y;
  if (Math.abs(rawDx) <= TILE_EDGE_EPSILON && Math.abs(rawDy) <= TILE_EDGE_EPSILON) {
    return !pointTouchesOpenTile(map, originX, originY, from);
  }
  const relFromX = (from.x - originX) / tileSize, relFromY = (from.y - originY) / tileSize;
  const relToX = (to.x - originX) / tileSize, relToY = (to.y - originY) / tileSize;
  const roundCol = Math.round(relFromX), roundRow = Math.round(relFromY);
  // 贴缝只适用于整条线都落在同一条格边上；起点与终点若被亚阈值抖动分到缝两侧，
  // 实际已经切入其中一格的内部，必须按普通格步进检查，不能当成平行贴墙放行。
  const sameColumnBand = Math.floor(relFromX) === Math.floor(relToX);
  const sameRowBand = Math.floor(relFromY) === Math.floor(relToY);
  const seamCol = sameColumnBand && Math.abs(rawDx) <= TILE_EDGE_EPSILON && Math.abs(relFromX - roundCol) <= TILE_EDGE_EPSILON ? roundCol : undefined;
  const seamRow = sameRowBand && Math.abs(rawDy) <= TILE_EDGE_EPSILON && Math.abs(relFromY - roundRow) <= TILE_EDGE_EPSILON ? roundRow : undefined;
  const shrink = 1e-6;
  const x0 = Math.min(maxX - TILE_EDGE_EPSILON, Math.max(originX + TILE_EDGE_EPSILON, from.x + rawDx * shrink));
  const y0 = Math.min(maxY - TILE_EDGE_EPSILON, Math.max(originY + TILE_EDGE_EPSILON, from.y + rawDy * shrink));
  const x1 = Math.min(maxX - TILE_EDGE_EPSILON, Math.max(originX + TILE_EDGE_EPSILON, from.x + rawDx * (1 - shrink)));
  const y1 = Math.min(maxY - TILE_EDGE_EPSILON, Math.max(originY + TILE_EDGE_EPSILON, from.y + rawDy * (1 - shrink)));
  let col = Math.floor((x0 - originX) / tileSize), row = Math.floor((y0 - originY) / tileSize);
  const endCol = Math.floor((x1 - originX) / tileSize), endRow = Math.floor((y1 - originY) / tileSize);
  if (seamCellBlocked(map, col, row, seamCol, seamRow) || seamCellBlocked(map, endCol, endRow, seamCol, seamRow)) return true;
  if (col === endCol && row === endRow) return false;
  const dx = x1 - x0, dy = y1 - y0;
  const stepX = endCol > col ? 1 : endCol < col ? -1 : 0;
  const stepY = endRow > row ? 1 : endRow < row ? -1 : 0;
  const tDeltaX = stepX !== 0 ? tileSize / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = stepY !== 0 ? tileSize / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const nextX = originX + (stepX > 0 ? col + 1 : col) * tileSize;
  const nextY = originY + (stepY > 0 ? row + 1 : row) * tileSize;
  let tMaxX = stepX !== 0 ? (nextX - x0) / dx : Number.POSITIVE_INFINITY;
  let tMaxY = stepY !== 0 ? (nextY - y0) / dy : Number.POSITIVE_INFINITY;
  const maxSteps = Math.abs(endCol - col) + Math.abs(endRow - row) + 2;
  for (let steps = 0; steps < maxSteps && (col !== endCol || row !== endRow); steps++) {
    if (Math.abs(tMaxX - tMaxY) <= 1e-9) {
      if (tileBlocked(map, col + stepX, row) && tileBlocked(map, col, row + stepY)) return true;
      if (tMaxX > 1 + 1e-9) break;
      col += stepX;
      row += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
      if (seamCellBlocked(map, col, row, seamCol, seamRow)) return true;
    } else if (tMaxX < tMaxY) {
      if (tMaxX > 1 + 1e-9) break;
      col += stepX;
      tMaxX += tDeltaX;
      if (seamCellBlocked(map, col, row, seamCol, seamRow)) return true;
    } else {
      if (tMaxY > 1 + 1e-9) break;
      row += stepY;
      tMaxY += tDeltaY;
      if (seamCellBlocked(map, col, row, seamCol, seamRow)) return true;
    }
  }
  return false;
}

/**
 * 进图后要先走过这段距离，出口才会触发。
 * 落点常常贴着回程出口，走一步就会弹回上一张图；改成累计实际走过的距离后，
 * 在走满之前任何出口都不触发，走满之后才按脚底接触判定。
 */
const EXIT_REARM_DISTANCE = 80;

export class ExitTrigger<T extends GameRectangle = GameRectangle> {
  private readonly exits: T[];
  /** 到达缓冲区模式：进图后累计走过的距离。 */
  private readonly guarded: boolean;
  /** 兼容模式（无头剧情走位）沿用旧的“整组出口一起武装”状态。 */
  private armed: boolean;
  private walked = 0;
  private last: Point;
  constructor(exits: T[], spawn: Point, arrivalGuard = true) {
    this.exits = exits;
    this.guarded = arrivalGuard;
    this.last = { x: spawn.x, y: spawn.y };
    this.armed = !arrivalGuard && !exits.some(exit => overlapsFootRect(spawn, exit));
  }
  /** 切换操控角色等非行走坐标交接时只对齐参考起点，不重置已走距离、也不把角色间距误计入行走距离。 */
  syncPosition(position: Point): void {
    this.last = { x: position.x, y: position.y };
  }
  update(position: Point, moving: boolean, available: (exit:T)=>boolean = ()=>true): T | null {
    if (!this.guarded) {
      const exit = this.exits.find(exit => available(exit)&&overlapsFootRect(position, exit));
      if (!exit) { this.armed = true; return null; }
      if (!this.armed || !moving) return null;
      this.armed = false; return exit;
    }
    this.walked += Math.hypot(position.x - this.last.x, position.y - this.last.y);
    this.last = { x: position.x, y: position.y };
    if (this.walked < EXIT_REARM_DISTANCE) return null;
    const exit = this.exits.find(exit => available(exit) && overlapsFootRect(position, exit));
    if (!exit || !moving) return null;
    // 触发后重新计数，避免在同一位置连续触发。
    this.walked = 0; return exit;
  }
}
