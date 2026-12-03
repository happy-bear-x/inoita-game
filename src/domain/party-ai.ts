import { withinRectRange } from './rect-distance.ts';
import { PartyFollow } from './party-follow.ts';
import { LOGIC_FRAME_MS } from './battle.ts';
import { PIXELS_PER_DISTANCE_UNIT, attackDistance, targetDistance } from './basic-attack.ts';
import { CombatController, canTargetCombatant, type Combatant } from './combat.ts';
import { combatStateCapabilities } from './combat-state.ts';
import { choosePartyAction } from './party-tactics.ts';
import type { PartyPort } from './party-port.ts';
import { type CompanionStance } from './party-placement.ts';
import { canTraverse, createPathSearch, PATH_GRID_SIZE } from './pathfinding.ts';
import { attackRangeQueryRadius, quantizedDistanceQueryRadius, type CombatQueryCircle } from './combat-spatial-index.ts';
import type { GameRectangle, Point } from './navigation.ts';

export type { PartyPort } from './party-port.ts';
interface PartyControllerState {
  accumulator: number;
  clock: number;
  nextPathAt: number;
  path: Point[];
  destination?: Point;
  destinationTarget?: string;
  destinationRange?: number;
}

const PARTY_REPATH_DISTANCE_PX = PATH_GRID_SIZE * 3;
const PARTY_REPATH_INTERVAL_MS = 180;
const PARTY_SEARCH_SLICE = 48;
const STANDALONE_SEARCH_CAP = 384;
const PARTY_FAILED_PATH_MS = 600;
const PARTY_CHASE_RECOVERY_MS = 1500;
const PARTY_FOLLOW_PROGRESS_PX = 4;
const PARTY_CHASE_LEASH_PX = 200;
const PARTY_TARGET_STICKY_MS = 2000;
const PARTY_CHASE_STUCK_MS = 2000;
const PARTY_ALLY_CLEAR_PX = 12;
const PARTY_FLANK_SIDE_PX = 4;
const PARTY_FLANK_RETRY_MS = 2000;
const PARTY_RANGED_RANGE_UNITS = 6;
const TACTIC_INTERVAL_MS = 2 * LOGIC_FRAME_MS;

function hasFlankLanding(goal: Point, start: Point, bounds: GameRectangle, canStand: (point: Point) => boolean): boolean {
  if (targetDistance(start, goal) <= PATH_GRID_SIZE && canStand(start)) return true;
  const column = Math.floor((goal.x - bounds.x) / PATH_GRID_SIZE);
  const row = Math.floor((goal.y - bounds.y) / PATH_GRID_SIZE);
  for (let y = row - 1; y <= row + 2; y++) {
    for (let x = column - 1; x <= column + 2; x++) {
      const point = { x: bounds.x + x * PATH_GRID_SIZE, y: bounds.y + y * PATH_GRID_SIZE };
      if (targetDistance(point, goal) <= PATH_GRID_SIZE && canStand(point)) return true;
    }
  }
  return false;
}

/** Party intent is independent of monster awareness and wandering. */
export class PartyController {
  private readonly id: string;
  private readonly port: PartyPort;
  readonly combatController: CombatController;
  private nextTacticsAt = 0;
  private tacticsTarget?: string;
  private criticalAlly = false;
  private nextCriticalScanAt = 0;
  private accumulator = 0;
  private clock = 0;
  private nextPathAt = 0;
  private path: Point[] = [];
  private search?: ReturnType<typeof createPathSearch>;
  private flanking = false;
  private flankFailedUntil = 0;
  private chaseProgress?: { targetId: string; position: Point; since: number };
  private chaseRecoveryUntil = 0;
  private targetId?: string;
  private targetSince = 0;
  private destination?: Point;
  private destinationTarget?: string;
  private destinationRange?: number;
  private partyIdsCache?: { source: readonly Combatant[]; team: string; value: ReadonlySet<string> };
  private disposed = false;
  readonly follower: PartyFollow;
  constructor(id: string, port: PartyPort, combat: CombatController) {
    this.id = id; this.port = port; this.combatController = combat; this.follower = new PartyFollow(id, port);
  }
  /** 只读动作阶段；不需要冷却快照时用这个。 */
  actionState() { return this.combatController.actionState(); }
  selectedTargetId() { return this.combatController.selectedTargetId(); }
  captureState(): PartyControllerState {
    return {
      accumulator: this.accumulator, clock: this.clock, nextPathAt: this.nextPathAt,
      path: this.path.map(point => ({ ...point })), destination: this.destination ? { ...this.destination } : this.follower.destination,
      destinationTarget: this.destinationTarget ?? this.follower.leader, destinationRange: this.destinationRange
    };
  }
  restoreState(state: PartyControllerState): void {
    this.accumulator = state.accumulator; this.clock = state.clock; this.nextPathAt = state.nextPathAt;
    this.path = state.path.map(point => ({ ...point })); this.destination = state.destination ? { ...state.destination } : undefined;
    this.destinationTarget = state.destinationTarget; this.destinationRange = state.destinationRange;
    // 搜索持有的是旧场地的闭包，读档后必须重新开始。
    this.search = undefined; this.follower.reset();
    this.chaseProgress = undefined; this.chaseRecoveryUntil = 0; this.targetId = undefined; this.targetSince = 0;
    this.flankFailedUntil = 0; this.resetTactics();
  }
  targetRemoved(targetId: string): void {
    this.combatController.targetRemoved(targetId);
    if (this.targetId === targetId) { this.targetId = undefined; this.chaseProgress = undefined; }
    if (this.destinationTarget !== targetId) return;
    this.clearRoute();
  }
  private resetTactics(): void {
    this.nextTacticsAt = 0; this.tacticsTarget = undefined; this.criticalAlly = false; this.nextCriticalScanAt = 0;
    this.nextRetreatAt = 0; this.retreatTarget = undefined; this.failedRescue = undefined;
  }
  cancel(): void {
    this.resetTactics(); this.follower.reset(); this.combatController.cancel(true); this.clearRoute(); this.targetId = undefined; this.chaseProgress = undefined;
    this.chaseRecoveryUntil = 0; this.flankFailedUntil = 0; this.accumulator = 0;
  }
  /** 玩家接管操控权时清掉 AI 残留的跟随与移动路线，不打断正在播放的攻击或施法动画。 */
  handoffToPlayer(): void {
    this.resetTactics(); this.follower.reset(); this.clearRoute(false); this.targetId = undefined; this.chaseProgress = undefined;
    this.chaseRecoveryUntil = 0; this.flankFailedUntil = 0; this.accumulator = 0;
  }
  disable(): void { this.cancel(); }
  reset(): void { this.cancel(); this.combatController.reset(); }
  dispose(): void { this.cancel(); this.disposed = true; this.combatController.dispose(); }
  update(deltaMs: number): void {
    if (this.disposed || !Number.isFinite(deltaMs) || deltaMs <= 0) return;
    this.accumulator += deltaMs;
    while (this.accumulator >= LOGIC_FRAME_MS) { this.accumulator -= LOGIC_FRAME_MS; this.step(); }
  }
  /** 宿主按共有逻辑帧派发，寻路时间每次只推进一步。 */
  step(): void {
    if (this.disposed) return;
    this.clock += LOGIC_FRAME_MS; this.tick();
  }
  private tick(): void {
    let actor = this.port.actor(this.id);
    if (!actor) { this.port.stop(); return; }
    const leader = this.port.leader();
    const returning = leader ? this.follower.tick(actor, leader, LOGIC_FRAME_MS) : false;
    actor = this.port.actor(this.id);
    if (!actor) { this.port.stop(); return; }
    const critical = this.port.hasCriticalAlly?.() ?? false;
    const becameCritical = critical && !this.criticalAlly;
    this.criticalAlly = critical;
    if (becameCritical) this.nextCriticalScanAt = 0;
    const capabilities = combatStateCapabilities(actor.states ?? []);
    if (returning && capabilities.canMove && this.combatController.actionState() === 'approaching') this.combatController.cancel(true);
    this.combatController.update();
    if (!capabilities.canAct) {
      this.clearRoute(); this.follower.suspend(); return;
    }
    const actionState = this.combatController.actionState();
    if (actionState === 'approaching') {
      this.follower.leaveFollow();
      this.trackChaseProgress(actor, this.combatController.selectedTargetId() ?? 'approach');
      return;
    }
    if (actionState !== 'idle') { this.follower.leaveFollow(); return; }
    if (returning) {
      if (capabilities.canMove) { this.targetId = undefined; this.clearRoute(); this.follow(actor); return; }
      this.follower.leaveFollow(); this.clearRoute();
    }
    const target = this.selectTarget(actor);
    if (this.port.inCombat()) {
      const rescuing = this.destinationTarget && this.port.actor(this.destinationTarget)?.team === actor.team;
      if (this.clock >= this.nextTacticsAt || target?.id !== this.tacticsTarget || rescuing || becameCritical) {
        this.nextTacticsAt = this.clock + TACTIC_INTERVAL_MS;
        this.tacticsTarget = target?.id;
        const action = choosePartyAction(actor, target, this.port, this.combatController);
        if (action && 'rescue' in action && this.approachForRescue(actor, action.rescue, action.range)) { this.follower.leaveFollow(); return; }
        if (action && 'skill' in action) {
          if (!action.urgent && this.retreatFromThreat(actor, target)) { this.follower.leaveFollow(); return; }
          if (this.combatController.request(action.skill, action.targetId) === 'started') {
            this.follower.leaveFollow(); this.clearRoute(false); this.nextTacticsAt = 0; return;
          }
        }
      } else if (target && attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= this.port.attackRange() && this.canAttackTarget(actor, target)) {
        return;
      }
      if (this.retreatFromThreat(actor, target)) { this.follower.leaveFollow(); return; }
    }
    if (target) {
      this.follower.leaveFollow();
      if (!capabilities.canMove) {
        if (attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= this.port.attackRange() && this.canAttackTarget(actor, target)) {
          this.chaseProgress = undefined; this.clearRoute();
          this.combatController.requestTarget(target.id);
        } else this.port.stop();
        return;
      }
      this.chase(actor, target); return;
    }
    this.chaseProgress = undefined;
    this.follow(actor);
  }
  private selectTarget(actor: Combatant): Combatant | undefined {
    const leader = this.port.leader();
    const immobile = !combatStateCapabilities(actor.states ?? []).canMove;
    const primary = this.selectPrimaryTarget(actor, leader);
    if (!immobile) return primary;
    if (primary && this.canHitWhileImmobile(actor, primary)) return primary;
    const fallback = this.immobileThreatFallback(actor, leader);
    return fallback ? this.rememberTarget(fallback) : primary;
  }
  private selectPrimaryTarget(actor: Combatant, leader: Combatant | undefined): Combatant | undefined {
    const focused = this.focusedTarget(actor, leader);
    if (focused) return focused;
    if (this.clock < this.chaseRecoveryUntil) { this.targetId = undefined; return undefined; }
    const current = this.targetId ? this.port.actor(this.targetId) : undefined;
    const retained = current && this.validTarget(actor, current) && this.withinLeash(actor, current, leader) ? current : undefined;
    if (this.criticalAlly) {
      if (this.clock < this.nextCriticalScanAt) {
        if (!retained) this.targetId = undefined;
        return retained;
      }
      this.nextCriticalScanAt = this.clock + TACTIC_INTERVAL_MS;
    } else if (retained && this.clock - this.targetSince < PARTY_TARGET_STICKY_MS) return retained;
    const threat = this.nearestThreatTarget(actor, leader);
    if (threat) return this.rememberTarget(threat);
    if (this.criticalAlly && retained) return retained;
    this.targetId = undefined; return undefined;
  }
  private maxOffenseRange(): number {
    const bonus = this.port.rangeBonusUnits?.(this.id) ?? 0;
    let maxRange = this.port.attackRange();
    for (const skill of this.port.skills()) {
      if (skill.frequency === 0 || !this.combatController.skillReady(skill.id) || !this.combatController.canSelectSkill(skill)) continue;
      if (this.port.canSpendMana?.(skill.manaCost ?? 0) === false) continue;
      if (this.port.skillUses(skill.id).includes('damage')) maxRange = Math.max(maxRange, skill.action.approachDistanceUnits + bonus);
    }
    return maxRange;
  }
  private canHitWhileImmobile(actor: Combatant, target: Combatant): boolean {
    return attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= this.maxOffenseRange()
      && this.canAttackTarget(actor, target);
  }
  private immobileThreatFallback(actor: Combatant, leader: Combatant | undefined): Combatant | undefined {
    const candidates = this.port.candidates(), partyIds = this.partyIds(candidates, actor.team);
    let best: Combatant | undefined, bestDist = Infinity;
    for (const candidate of this.threatCandidates(actor, leader, candidates)) {
      if (candidate.team === actor.team || !canTargetCombatant(actor, candidate) || !this.canHitWhileImmobile(actor, candidate)) continue;
      const victim = this.port.targetOf?.(candidate.id);
      const engaged = (!!victim && partyIds.has(victim)) || candidate.id === this.port.focusTarget() || candidate.id === this.port.partyTarget?.();
      if (!engaged) continue;
      const dist = targetDistance(actor.position, candidate.position);
      if (dist < bestDist) { best = candidate; bestDist = dist; }
    }
    return best;
  }
  private canAttackFrom(from: Point, to: Point): boolean {
    return this.port.hasLineOfAttack?.(from, to) ?? true;
  }
  private canAttackTarget(actor: Combatant, target: Combatant): boolean {
    return this.canAttackFrom(actor.position, target.position);
  }
  private canEngageFocused(actor: Combatant, leader: Combatant | undefined, target: Combatant): boolean {
    if (this.canAttackTarget(actor, target) || (leader && this.canAttackTarget(leader, target))) return true;
    const victim = this.port.targetOf?.(target.id);
    const victimActor = victim ? this.port.actor(victim) : undefined;
    return !!victimActor && victimActor.team === actor.team;
  }
  private focusedTarget(actor: Combatant, leader: Combatant | undefined): Combatant | undefined {
    for (const id of [this.port.focusTarget(), this.port.partyTarget?.()]) {
      const target = id ? this.port.actor(id) : undefined;
      if (target && this.validTarget(actor, target) && this.withinLeash(actor, target, leader) && this.canEngageFocused(actor, leader, target)) {
        return this.rememberTarget(target);
      }
    }
    return undefined;
  }
  private validTarget(actor: Combatant, target: Combatant): boolean {
    return target.team !== actor.team && canTargetCombatant(actor, target);
  }
  private withinLeash(actor: Combatant, target: Combatant, leader: Combatant | undefined): boolean {
    if (!leader) return true;
    if (attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= this.port.attackRange() && this.canAttackTarget(actor, target)) return true;
    return targetDistance(target.position, leader.position) <= PARTY_CHASE_LEASH_PX;
  }
  private threatCandidates(actor: Combatant, leader: Combatant | undefined, full: readonly Combatant[]): readonly Combatant[] {
    const nearby = this.port.nearbyCandidates;
    if (!leader || !nearby) return full;
    const circles: CombatQueryCircle[] = [
      { x: actor.position.x, y: actor.position.y, radius: attackRangeQueryRadius(this.port.attackRange(), actor.bounds) },
      { x: leader.position.x, y: leader.position.y, radius: quantizedDistanceQueryRadius(PARTY_CHASE_LEASH_PX) },
    ];
    return nearby(circles);
  }
  private rememberTarget(target: Combatant): Combatant {
    if (this.targetId !== target.id) { this.targetId = target.id; this.chaseProgress = undefined; }
    this.targetSince = this.clock; return target;
  }
  private nearestThreatTarget(actor: Combatant, leader: Combatant | undefined): Combatant | undefined {
    const targetOf = this.port.targetOf;
    if (!targetOf) return undefined;
    const candidates = this.port.candidates(), partyIds = this.partyIds(candidates, actor.team);
    let best: Combatant | undefined, bestDistance = Infinity, protecting = false;
    for (const candidate of this.threatCandidates(actor, leader, candidates)) {
      if (candidate.team === actor.team || !canTargetCombatant(actor, candidate)) continue;
      const targetId = targetOf(candidate.id);
      if (!targetId || !partyIds.has(targetId)) continue;
      if (!this.withinLeash(actor, candidate, leader)) continue;
      const distance = targetDistance(actor.position, candidate.position);
      const victim = this.port.vitals(targetId);
      const urgent = !!victim && victim.health > 0 && victim.health <= victim.maxHealth * 0.35;
      if ((urgent && !protecting) || (urgent === protecting && distance < bestDistance)) {
        best = candidate; bestDistance = distance; protecting = urgent;
      }
    }
    return best;
  }
  private partyIds(candidates: readonly Combatant[], team: string): ReadonlySet<string> {
    const cached = this.partyIdsCache;
    if (cached?.source === candidates && cached.team === team) return cached.value;
    const value = new Set<string>();
    for (const candidate of candidates) if (candidate.team === team) value.add(candidate.id);
    this.partyIdsCache = { source: candidates, team, value };
    return value;
  }

  private failedRescue?: { ally: string; until: number };
  private retreatTarget?: string;
  private flankAnchor?: Point;
  private nextRetreatAt = 0;
  private approachForRescue(actor: Combatant, ally: Combatant, range: number): boolean {
    const leader = this.port.leader();
    if (!combatStateCapabilities(actor.states ?? []).canMove || withinRectRange(actor, ally, range)
      || (leader && targetDistance(ally.position, leader.position) > PARTY_CHASE_LEASH_PX)
      || (this.failedRescue?.ally === ally.id && this.clock < this.failedRescue.until)) return false;
    this.followToTarget(actor, ally, range);
    return this.failedRescue?.ally !== ally.id || this.clock >= this.failedRescue.until;
  }
  private retreatFromThreat(actor: Combatant, target: Combatant | undefined): boolean {
    const range = this.port.attackRange();
    const capabilities = combatStateCapabilities(actor.states ?? []);
    if (!target || range <= PARTY_RANGED_RANGE_UNITS || !capabilities.canMove || !capabilities.canAutoApproach) return false;
    if (this.retreatTarget) {
      const next = this.nextWaypoint();
      if (this.retreatTarget === target.id && next && attackDistance(next, actor.bounds, target.position, target.bounds) <= range && this.canAttackFrom(next, target.position)) {
        this.port.followPath(this.nextWaypoint); return true;
      }
      this.clearRoute();
      return false;
    }
    if (this.clock < this.nextRetreatAt) return false;
    const candidates = this.port.nearbyCandidates?.([{ ...actor.position, radius: attackRangeQueryRadius(4, actor.bounds) }]) ?? this.port.candidates();
    const threats = candidates.filter(enemy => enemy.team !== actor.team && this.port.targetOf?.(enemy.id) === actor.id
      && canTargetCombatant(actor, enemy) && attackDistance(actor.position, actor.bounds, enemy.position, enemy.bounds) <= 4);
    if (!threats.length) return false;
    this.nextRetreatAt = this.clock + PARTY_FAILED_PATH_MS;
    const leader = this.port.leader();
    let goal: Point | undefined, best = Infinity;
    for (const distance of [24, 40, 48]) {
      for (let direction = 0; direction < 8; direction++) {
        const angle = direction * Math.PI / 4;
        const dx = Math.round(distance * Math.cos(angle)), dy = Math.round(distance * Math.sin(angle));
        const point = { x: actor.position.x + dx, y: actor.position.y + dy };
        if (attackDistance(point, actor.bounds, target.position, target.bounds) > range || !this.canAttackFrom(point, target.position)) continue;
        if (threats.some(enemy => attackDistance(point, actor.bounds, enemy.position, enemy.bounds) <= 4
          || dx * (actor.position.x - enemy.position.x) + dy * (actor.position.y - enemy.position.y) < 0)) continue;
        const leaderDistance = leader ? targetDistance(point, leader.position) : 0;
        if (leaderDistance > PARTY_CHASE_LEASH_PX) continue;
        const score = leaderDistance + distance / 4;
        if (score >= best || !canTraverse(actor.position, point, p => this.port.canStand(p))) continue;
        best = score; goal = point;
      }
    }
    if (!goal) return false;
    this.clearRoute();
    this.path = [goal]; this.destination = goal; this.destinationTarget = target.id; this.retreatTarget = target.id;
    this.port.followPath(this.nextWaypoint); return true;
  }
  private chase(actor: Combatant, target: Combatant): void {
    const range = this.port.attackRange();
    if (attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= range && this.canAttackTarget(actor, target) && !this.needsFlank(actor, target)) {
      this.chaseProgress = undefined; this.clearRoute();
      this.combatController.requestTarget(target.id); return;
    }
    const leader = this.port.leader();
    if (!this.withinLeash(actor, target, leader)) {
      this.targetId = undefined; this.clearRoute(); this.follow(actor); return;
    }
    if (this.trackChaseProgress(actor, target.id)) return;
    this.followToTarget(actor, target, range);
  }
  private needsFlank(actor: Combatant, target: Combatant): boolean {
    if (this.clock < this.flankFailedUntil) return false;
    const leaderId = this.port.leader()?.id;
    const crowded = this.port.candidates().some(other => other.id !== actor.id && other.id !== leaderId
      && other.team === actor.team && targetDistance(other.position, actor.position) < PARTY_ALLY_CLEAR_PX);
    if (!crowded) return false;
    const anchor = this.combatAnchor(actor, target);
    return !!anchor && !this.onAssignedSide(actor, target, anchor);
  }
  private combatAnchor(actor: Combatant, target: Combatant): { point: Point; side: 1 | -1; normal: Point } | undefined {
    const slot = this.port.followSlot?.();
    if (slot === undefined) return undefined;
    const origin = this.port.leader() ?? actor;
    let dx = target.position.x - origin.position.x, dy = target.position.y - origin.position.y;
    if (Math.hypot(dx, dy) < 8) {
      dx = target.position.x - actor.position.x; dy = target.position.y - actor.position.y;
    }
    const length = Math.hypot(dx, dy);
    if (length < .5) return undefined;
    const normal = { x: -dy / length, y: dx / length };
    const side: 1 | -1 = slot === 1 ? 1 : -1;
    const range = this.port.attackRange();
    const pointAt = (radius: number) => ({
      x: target.position.x + normal.x * radius * side,
      y: target.position.y + normal.y * radius * side
    });
    let radius = Math.max(24, range * PIXELS_PER_DISTANCE_UNIT + 8);
    while (radius > 16 && (attackDistance(pointAt(radius), actor.bounds, target.position, target.bounds) > range || !this.canAttackFrom(pointAt(radius), target.position))) radius -= 4;
    if (attackDistance(pointAt(radius), actor.bounds, target.position, target.bounds) > range || !this.canAttackFrom(pointAt(radius), target.position)) return undefined;
    return { side, normal, point: pointAt(radius) };
  }
  private onAssignedSide(actor: Combatant, target: Combatant,
    anchor: { side: 1 | -1; normal: Point }): boolean {
    const dx = actor.position.x - target.position.x, dy = actor.position.y - target.position.y;
    return (dx * anchor.normal.x + dy * anchor.normal.y) * anchor.side > PARTY_FLANK_SIDE_PX;
  }
  private trackChaseProgress(actor: Combatant, targetId: string): boolean {
    if (!this.port.regroup || this.clock < this.chaseRecoveryUntil) return false;
    if (this.search) return false;
    const previous = this.chaseProgress;
    if (!previous || previous.targetId !== targetId) {
      this.chaseProgress = { targetId, position: { ...actor.position }, since: this.clock };
      return false;
    }
    if (Math.hypot(actor.position.x - previous.position.x, actor.position.y - previous.position.y) >= PARTY_FOLLOW_PROGRESS_PX) {
      previous.position = { ...actor.position }; previous.since = this.clock; return false;
    }
    if (this.clock - previous.since < PARTY_CHASE_STUCK_MS) return false;
    this.chaseProgress = undefined; this.targetId = undefined; this.clearRoute();
    this.combatController.cancel(true); this.port.stop();
    this.chaseRecoveryUntil = this.clock + PARTY_CHASE_RECOVERY_MS;
    return true;
  }
  private follow(actor: Combatant): void {
    const leader = this.port.leader();
    if (!leader || leader.id === actor.id) { this.clearRoute(); return; }
    if (!combatStateCapabilities(actor.states ?? []).canMove) { this.follower.suspend(); this.port.stop(); return; }
    if (this.destinationTarget) this.clearRoute(false);
    this.follower.move(actor, leader, this.stance(), LOGIC_FRAME_MS);
  }
  private hasHealingSkill(): boolean {
    return this.port.skills().some(skill => skill.frequency !== 0 && this.port.skillUses(skill.id).includes('heal'));
  }
  private stance(): CompanionStance {
    if (this.hasHealingSkill()) return 'support';
    return this.port.attackRange() > PARTY_RANGED_RANGE_UNITS ? 'back' : 'front';
  }
  private followToTarget(actor: Combatant, target: Combatant, range: number): void {
    if (this.destinationTarget !== target.id || this.destinationRange !== range) {
      this.clearRoute(); this.destinationTarget = target.id; this.destinationRange = range;
    }
    this.followDestination(actor, target.position, range, target);
  }
  private followDestination(actor: Combatant, destination: Point, range: number, target?: Combatant): void {
    if (this.search) this.advanceSearch(actor);
    else if (this.clock >= this.nextPathAt && (!this.destination
      || targetDistance(this.destination, destination) >= PARTY_REPATH_DISTANCE_PX
      || !this.path.length || !this.nextWaypoint())) {
      if (!this.directPursuit(actor, destination, target)) {
        const granted = this.port.pathBudget?.take(this.id, PARTY_SEARCH_SLICE) ?? STANDALONE_SEARCH_CAP;
        if (granted > 0) this.beginSearch(actor, destination, range, granted, target);
        else this.nextPathAt = this.clock + LOGIC_FRAME_MS;
      }
    }
    const next = this.nextWaypoint();
    if (next) this.port.followPath(this.nextWaypoint); else this.port.stop();
  }
  private directPursuit(actor: Combatant, destination: Point, target?: Combatant): boolean {
    if (target && target.team !== actor.team && this.combatAnchor(actor, target)) return false;
    if (target && target.team !== actor.team && !this.canAttackFrom(actor.position, destination)) return false;
    const goal = this.directGoal(actor, destination, target);
    if (!canTraverse(actor.position, goal, point => this.port.canStand(point))) return false;
    this.path = [{ ...goal }]; this.destination = { ...destination }; this.flanking = false;
    this.nextPathAt = this.clock + PARTY_REPATH_INTERVAL_MS;
    return true;
  }
  private directGoal(actor: Combatant, destination: Point, target?: Combatant): Point {
    if (!target) return destination;
    const dx = destination.x - actor.position.x, dy = destination.y - actor.position.y, length = Math.hypot(dx, dy);
    if (target.team === actor.team && this.destinationRange !== undefined) {
      const steps = Math.max(1, Math.ceil(length / 4));
      for (let i = 1; i <= steps; i++) {
        const point = { x: actor.position.x + dx * i / steps, y: actor.position.y + dy * i / steps };
        if (withinRectRange({ position: point, bounds: actor.bounds }, target, this.destinationRange)) return point;
      }
    }
    const stop = Math.max(8, Math.hypot(target.bounds.width, target.bounds.height) / 2 + 8);
    const remaining = length - stop;
    return remaining <= 0 ? { ...actor.position } : { x: actor.position.x + dx / length * remaining, y: actor.position.y + dy / length * remaining };
  }
  private beginSearch(actor: Combatant, destination: Point, range: number, granted: number,
    target?: Combatant, flank = true): void {
    this.nextPathAt = this.clock + PARTY_REPATH_INTERVAL_MS; this.destination = { ...destination };
    const snapshot = this.port.navigationSnapshot?.();
    const canStand = snapshot ? (point: Point) => snapshot.canStand(point) : (point: Point) => this.port.canStand(point);
    const bounds = snapshot?.bounds ?? this.port.navigationBounds();
    let anchor = target && target.team !== actor.team && flank && this.clock >= this.flankFailedUntil ? this.combatAnchor(actor, target) : undefined;
    if (anchor && !hasFlankLanding(anchor.point, actor.position, bounds, canStand)) {
      this.flankFailedUntil = this.clock + PARTY_FLANK_RETRY_MS;
      anchor = undefined;
    }
    this.flanking = !!anchor;
    this.flankAnchor = anchor ? { ...anchor.point } : undefined;
    const goal = anchor?.point ?? destination;
    const inRange = target && !anchor;
    const radius = inRange ? Math.hypot(actor.bounds.width + target.bounds.width, actor.bounds.height + target.bounds.height) + range * PIXELS_PER_DISTANCE_UNIT
      : PATH_GRID_SIZE;
    this.search = createPathSearch(actor.position, {
      bounds, canStand, canStandXY: snapshot?.canStandXY,
      isGoal: point => (inRange ? (target.team === actor.team ? withinRectRange({ position: point, bounds: actor.bounds }, target, range)
        : attackDistance(point, actor.bounds, target.position, target.bounds) <= range && this.canAttackFrom(point, target.position))
        : targetDistance(point, goal) <= PATH_GRID_SIZE && (!anchor || canTraverse(point, anchor.point, canStand))) && canStand(point),
      heuristic: point => Math.max(0, targetDistance(point, goal) - radius)
    });
    this.stepSearch(actor, granted);
  }
  private advanceSearch(actor: Combatant): void {
    const granted = this.port.pathBudget?.take(this.id, PARTY_SEARCH_SLICE) ?? STANDALONE_SEARCH_CAP;
    if (granted > 0) this.stepSearch(actor, granted);
  }
  private stepSearch(actor: Combatant, granted: number): void {
    const search = this.search; if (!search) return;
    const result = search.step(granted);
    if (result.status === 'pending') return;
    this.search = undefined;
    if (result.status === 'unreachable') {
      this.path = [];
      const target = this.destinationTarget ? this.port.actor(this.destinationTarget) : undefined;
      const destination = this.destination, range = this.destinationRange;
      if (target?.team === actor.team) this.failedRescue = { ally: target.id, until: this.clock + PARTY_FAILED_PATH_MS };
      if (this.flanking && target && destination && range !== undefined) {
        this.flanking = false;
        this.flankAnchor = undefined;
        this.flankFailedUntil = this.clock + PARTY_FLANK_RETRY_MS;
        this.beginSearch(actor, destination, range, 0, target, false);
        return;
      }
      this.flanking = false;
      this.flankAnchor = undefined;
      this.nextPathAt = this.clock + PARTY_FAILED_PATH_MS; return;
    }
    const planned = this.flankAnchor ? [...result.path, { ...this.flankAnchor }] : result.path;
    let start = 0, nearest = Infinity;
    for (let index = 0; index < planned.length; index++) {
      const point = planned[index]!, distance = Math.hypot(point.x - actor.position.x, point.y - actor.position.y);
      if (distance >= nearest) break;
      start = index; nearest = distance;
    }
    this.path = planned.slice(start);
  }
  private goalReachedAt(actor: Combatant, target: Combatant, range: number): boolean {
    if (target.team === actor.team) return withinRectRange(actor, target, range);
    return attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= range && this.canAttackTarget(actor, target);
  }
  private readonly nextWaypoint = (): Point | undefined => {
    const actor = this.port.actor(this.id); if (!actor || this.disposed) return;
    const target = this.destinationTarget ? this.port.actor(this.destinationTarget) : undefined;
    const capabilities = combatStateCapabilities(actor.states ?? []);
    if (!capabilities.canMove || (target && actor.team !== target.team && (!capabilities.canAutoApproach || !canTargetCombatant(actor, target)))) return;
    while (this.path.length) {
      const point = this.path[0]!;
      const dist = Math.hypot(actor.position.x - point.x, actor.position.y - point.y);
      if (dist > .5) break;
      if (this.path.length === 1 && dist > 1e-3 && target && this.destinationRange !== undefined && !this.goalReachedAt(actor, target, this.destinationRange)) break;
      const following = this.path[1];
      if (following && !canTraverse(actor.position, following, p => this.port.canStand(p))) break;
      this.path.shift();
    }
    const next = this.path[0]; return next && canTraverse(actor.position, next, point => this.port.canStand(point)) ? next : undefined;
  };
  private clearRoute(stop = true): void {
    this.retreatTarget = undefined; this.flankAnchor = undefined;
    this.path = []; this.search = undefined; this.flanking = false; this.destination = undefined;
    this.destinationTarget = undefined; this.destinationRange = undefined; this.nextPathAt = 0;
    if (stop) this.port.stop();
  }
}
