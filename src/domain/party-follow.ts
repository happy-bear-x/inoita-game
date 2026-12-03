import type { Facing } from './content.ts';
import type { Point } from './navigation.ts';
import { canTraverse, createPathSearch } from './pathfinding.ts';
import { followOffset, narrowFollowOffset, type CompanionStance } from './party-placement.ts';
import type { Combatant } from './combat.ts';
import type { PartyPort } from './party-port.ts';

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const FOLLOW_FORWARD: Record<Facing, Point> = {
  north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, east: { x: 1, y: 0 }, west: { x: -1, y: 0 },
};
const LEADER_TOWARDS_MAX_GAP_PX = 64;
const LEADER_TOWARDS_MIN_COS = 0.75;
const STALE_SEARCH_GOAL_DRIFT_PX = 48;

/** 跟随状态不存档；跨图、读档和控制者变化后从当前人物位置重建。 */
export class PartyFollow {
  private clock = 0;
  private nextDecision = 0;
  private search?: ReturnType<typeof createPathSearch>;
  private searchSince?: number;
  private path: Point[] = [];
  private routeAroundActors = false;
  private goal?: Point;
  private progress?: Point;
  private stalled = 0;
  private attemptStalled = 0;
  private failures = 0;
  private nextRetry = 0;
  private nextRescue = 0;
  private softSince?: number;
  private hardSince?: number;
  private nearSince?: number;
  private returning = false;
  private settled = false;
  private lastLeader = '';
  private lastLeaderPoint?: Point;
  private stanceFacing: Facing = 'south';
  private leaderTowardsAlly = false;
  readonly diagnostics = { searches: 0, expanded: 0, recoveries: 0, rescues: 0, reason: '' };
  private readonly id: string;
  private readonly port: PartyPort;
  constructor(id: string, port: PartyPort) { this.id = id; this.port = port; }
  get destination(): Point | undefined { return this.goal ? { ...this.goal } : undefined; }
  get leader(): string | undefined { return this.goal ? this.lastLeader : undefined; }
  reset(): void {
    this.path = []; this.search = undefined; this.searchSince = undefined; this.goal = undefined; this.progress = undefined; this.stalled = 0;
    this.routeAroundActors = false;
    this.attemptStalled = 0;
    this.failures = 0; this.returning = false; this.softSince = this.hardSince = this.nearSince = undefined;
    this.nextDecision = 0; this.settled = false; this.lastLeader = ''; this.lastLeaderPoint = undefined; this.stanceFacing = 'south'; this.leaderTowardsAlly = false;
  }
  tick(actor: Combatant, leader: Combatant, delta: number): boolean {
    this.clock += delta;
    const jumped = this.lastLeaderPoint !== undefined && distance(this.lastLeaderPoint, leader.position) > 128;
    if (this.lastLeader !== leader.id || jumped) {
      const relocated = jumped && this.lastLeader === leader.id && distance(actor.position, leader.position) > 320 && this.port.regroup?.() === true;
      if (relocated) {
        this.diagnostics.rescues++; this.diagnostics.reason = 'leader-relocated';
      }
      this.path = []; this.search = undefined; this.searchSince = undefined; this.goal = undefined; this.nextDecision = 0; this.stalled = 0;
      this.routeAroundActors = false;
      this.attemptStalled = 0;
      this.returning = false; this.softSince = this.hardSince = this.nearSince = undefined; this.leaderTowardsAlly = false;
      this.lastLeader = leader.id;
      if (relocated) {
        this.lastLeaderPoint = { ...leader.position };
        this.stanceFacing = this.port.leaderFacing?.() ?? this.stanceFacing;
        this.settled = true;
        return false;
      }
    }
    const previous = this.lastLeaderPoint;
    const currentFacing = this.port.leaderFacing?.() ?? this.stanceFacing;
    const gap = distance(actor.position, leader.position);
    if (previous === undefined) {
      this.stanceFacing = currentFacing;
    } else {
      const dx = leader.position.x - previous.x, dy = leader.position.y - previous.y;
      const stepDist = Math.hypot(dx, dy);
      const moved = stepDist > .5;
      const toAllyX = actor.position.x - leader.position.x, toAllyY = actor.position.y - leader.position.y;
      const forward = FOLLOW_FORWARD[this.stanceFacing];
      const aheadInCurrentFormation = currentFacing === this.stanceFacing && (forward.x * toAllyX + forward.y * toAllyY > 0);
      const towards = moved && gap > .5 && gap <= LEADER_TOWARDS_MAX_GAP_PX && !aheadInCurrentFormation
        && (dx * toAllyX + dy * toAllyY) / (stepDist * gap) >= LEADER_TOWARDS_MIN_COS;
      this.leaderTowardsAlly = towards;
      if (moved && !this.leaderTowardsAlly) this.stanceFacing = currentFacing;
    }
    this.lastLeaderPoint = { ...leader.position };
    this.softSince = gap > 192 ? (this.softSince ?? this.clock) : undefined;
    this.hardSince = gap > 320 ? (this.hardSince ?? this.clock) : undefined;
    if (this.softSince !== undefined && this.clock - this.softSince >= 900 ||
      this.hardSince !== undefined && this.clock - this.hardSince >= 600) this.returning = true;
    this.nearSince = gap <= 112 ? (this.nearSince ?? this.clock) : undefined;
    if (this.nearSince !== undefined && this.clock - this.nearSince >= 600) this.returning = false;
    return this.returning;
  }
  suspend(): void {
    this.progress = undefined;
    this.stalled = 0;
    this.attemptStalled = 0;
    this.searchSince = undefined;
  }
  /** 切入追击、救援、撤步或施法攻击等非跟随动作时清掉过期路线与停滞统计，保留队长距离记忆。 */
  leaveFollow(): void {
    this.path = []; this.search = undefined; this.searchSince = undefined; this.goal = undefined;
    this.progress = undefined; this.stalled = 0; this.attemptStalled = 0; this.failures = 0;
    this.routeAroundActors = false; this.settled = false;
  }
  move(actor: Combatant, leader: Combatant, stance: CompanionStance, delta: number): void {
    if (this.leaderTowardsAlly && !this.returning && !(stance === 'front' && (this.port.leaderFacing?.() ?? this.stanceFacing) === this.stanceFacing)) {
      this.routeAroundActors = false;
      this.attemptStalled = 0;
      this.progress = undefined; this.stalled = 0; this.path = []; this.search = undefined; this.searchSince = undefined; this.goal = undefined; this.port.stop(); return;
    }
    const free = (p: Point) => (this.port.followCanStand ?? this.port.canStand)(p);
    if (!this.progress || distance(actor.position, this.progress) >= 4) {
      this.progress = { ...actor.position };
      this.stalled = 0;
      this.attemptStalled = 0;
      this.failures = 0;
      if (this.search) this.searchSince = this.clock;
    } else if (!this.search) {
      this.stalled += delta;
      this.attemptStalled += delta;
    }
    if (this.attemptStalled >= 1000 && !this.search && this.clock >= this.nextRetry) {
      this.path = [];
      this.routeAroundActors = true;
      this.nextDecision = 0;
      this.nextRetry = this.clock + 120;
      this.attemptStalled = 0;
      this.failures++;
      this.diagnostics.recoveries++;
    }
    if (this.clock >= this.nextDecision) {
      this.nextDecision = this.clock + 120;
      const slot = this.port.followSlot?.() ?? 0;
      const offset = followOffset(this.stanceFacing, stance, slot);
      const preferred = { x: leader.position.x + offset.x, y: leader.position.y + offset.y };
      const preferredOk = free(preferred) && canTraverse(leader.position, preferred, free);
      let goal: Point;
      if (this.returning) goal = leader.position;
      else if (preferredOk) goal = preferred;
      else {
        const narrowOffset = narrowFollowOffset(this.stanceFacing, slot);
        const narrow = { x: leader.position.x + narrowOffset.x, y: leader.position.y + narrowOffset.y };
        goal = free(narrow) && canTraverse(leader.position, narrow, free) ? narrow : leader.position;
      }
      const gap = distance(actor.position, goal), stop = goal === leader.position ? 24 : 12;
      if (gap <= stop || this.settled && gap <= 24) {
        this.routeAroundActors = false;
        this.attemptStalled = 0;
        this.settled = true; this.path = []; this.search = undefined; this.searchSince = undefined; this.progress = undefined; this.stalled = 0; this.port.stop(); return;
      }
      this.settled = false;
      if (this.search && this.goal && distance(this.goal, goal) >= 8) {
        if (canTraverse(actor.position, goal, free)) {
          this.search = undefined; this.searchSince = undefined;
          this.goal = { ...goal }; this.path = [{ ...goal }]; this.routeAroundActors = false;
        } else if (distance(this.goal, goal) >= STALE_SEARCH_GOAL_DRIFT_PX) {
          if (this.searchSince !== undefined) this.stalled += this.clock - this.searchSince;
          this.search = undefined; this.searchSince = undefined;
        }
      }
      if (!this.search && this.clock >= this.nextRetry) {
        const waypoint = this.next();
        const blocked = this.path.length > 0 && waypoint === undefined;
        if (blocked) this.routeAroundActors = true;
        if (!this.path.length || !this.goal || distance(this.goal, goal) >= 8 || blocked) {
          this.goal = { ...goal };
          if (canTraverse(actor.position, goal, free)) {
            this.path = [{ ...goal }];
            this.routeAroundActors = false;
          } else if (this.port.sameTerrainRegion && !this.port.sameTerrainRegion(actor.position, leader.position) && !this.port.sameTerrainRegion(actor.position, goal)) {
            this.failures++;
            if (!this.routeAroundActors) this.path = [];
            this.attemptStalled = 0;
            this.nextRetry = this.clock + 600;
            this.diagnostics.recoveries++;
          } else {
            const snapshot = this.routeAroundActors
              ? this.port.navigationSnapshot?.()
              : (this.port.followNavigationSnapshot ?? this.port.navigationSnapshot)?.();
            const canStand = snapshot?.canStand ?? free;
            this.search = createPathSearch(actor.position, {
              bounds: snapshot?.bounds ?? this.port.navigationBounds(),
              canStand,
              canStandXY: snapshot?.canStandXY,
              isGoal: p => distance(p, goal) <= stop && canStand(p),
              heuristic: p => Math.max(0, distance(p, goal) - stop),
            });
            this.diagnostics.searches++;
          }
        }
      }
    }
    if (this.search) {
      this.searchSince ??= this.clock;
      const allowance = this.port.pathBudget?.take(this.id, 48) ?? 384;
      if (allowance > 0) {
        const result = this.search.step(allowance); this.diagnostics.expanded += result.expanded;
        if (result.status !== 'pending') {
          this.search = undefined;
          const elapsed = this.searchSince === undefined ? 0 : this.clock - this.searchSince;
          this.searchSince = undefined;
          if (result.status === 'found') {
            let joinIndex = -1, bestDist = Infinity;
            for (let i = 0; i < result.path.length; i++) {
              const d = distance(actor.position, result.path[i]!);
              if (d < bestDist && canTraverse(actor.position, result.path[i]!, free)) { bestDist = d; joinIndex = i; }
            }
            if (joinIndex >= 0) this.path = result.path.slice(joinIndex);
            else if (!result.path.length) this.path = [];
            else {
              this.failures++;
              this.stalled += elapsed;
              this.attemptStalled = 0;
              this.nextRetry = this.clock + 120;
              this.diagnostics.recoveries++;
            }
          }
          else {
            this.failures++;
            if (!this.routeAroundActors) this.path = [];
            this.stalled += elapsed;
            this.attemptStalled = 0;
            this.nextRetry = this.clock + 600;
            this.diagnostics.recoveries++;
          }
        }
      }
    }
    if (this.stalled >= 4000 && this.failures >= 2 && this.clock >= this.nextRescue) {
      if (this.port.regroup?.() === true) { this.diagnostics.rescues++; this.diagnostics.reason = 'recovery-failed'; this.reset(); this.nextRescue = this.clock + 5000; return; }
      this.nextRescue = this.clock + 600;
    }
    if (this.next()) {
      const gap = distance(actor.position, leader.position), scale = 1 + Math.min(.25, Math.max(0, (gap - 96) / 256));
      this.port.followPath(this.next, scale);
    } else this.port.stop();
  }
  private readonly next = (): Point | undefined => {
    const actor = this.port.actor(this.id); if (!actor) return;
    while (this.path.length && distance(actor.position, this.path[0]!) < 1) this.path.shift();
    const goal = this.path[0]; if (!goal) return;
    const d = distance(actor.position, goal), fraction = Math.min(1, 16 / d);
    const step = { x: actor.position.x + (goal.x - actor.position.x) * fraction, y: actor.position.y + (goal.y - actor.position.y) * fraction };
    return canTraverse(actor.position, step, p => (this.port.followCanStand ?? this.port.canStand)(p)) ? step : undefined;
  };
}
