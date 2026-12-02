import type { EnemyBehavior, EnemyPlayableSkill, EnemyReleaseCondition, ResolvedBasicAttack } from './battle.ts';
import { LOGIC_FRAME_MS } from './battle.ts';
import { ATTACK_DISTANCE_BASE_UNITS, PIXELS_PER_DISTANCE_UNIT, attackDistance, targetDistance } from './basic-attack.ts';
import { CombatController, canTargetCombatant } from './combat.ts';
import { combatStateCapabilities } from './combat-state.ts';
import type { AttackContact, Combatant, CombatPort, CombatSnapshot, Cooldown } from './combat.ts';
import { isPureSummonAction, needsTarget } from './skill-action.ts';
import type { GameRectangle, Point } from './navigation.ts';
import { canTraverse, createPathSearch, PATH_GRID_SIZE, type PathSearch } from './pathfinding.ts';
import { enemyAwarenessRangeUnits } from './enemy-engagement.ts';
import { awarenessRangeQueryRadius, bodyReachFromFoot, type CombatQueryCircle } from './combat-spatial-index.ts';

export interface EnemyPort extends CombatPort {
  followPath(nextWaypoint: () => Point | undefined): void;
  home(): Point;
  focusTarget?(): string | undefined;
  nearbyCandidates?(circles: readonly CombatQueryCircle[]): Combatant[];
  engaged?(targetId: string): void;
  health?(id: string): { current: number; maximum: number } | undefined;
  navigationBounds(): GameRectangle;
  pathBudget?: { take(owner: string, limit: number): number };
  navigationSnapshot?(): { bounds: GameRectangle; canStand(point: Point): boolean; canStandXY?(x: number, y: number): boolean };
  flowField?(targetId: string, target: Combatant): { next(from: Point): Point | undefined } | undefined;
  threat?: {
    select(current: string | undefined): string | undefined;
    notice(source: string): void;
    has(source: string): boolean;
    clear(): void;
    tauntedBy?(): string | undefined;
  };
}
interface EnemySnapshot {
  state: 'idle' | 'wandering' | 'chasing' | 'attacking' | 'returning';
  targetId?: string;
  cooldowns: Readonly<Record<string, Cooldown>>;
}
interface EnemyControllerState {
  state: EnemySnapshot['state'];
  targetId?: string;
  pendingReturn: boolean;
  threatCombatActive?: boolean;
  accumulator: number;
  clock: number;
  nextPathAt: number;
  failedPathUntil?: number;
  path: Point[];
  destination?: Point;
  destinationRange?: number;
  progressPosition?: Point;
  lastProgressAt: number;
  idleElapsed: number;
  wanderDestination?: Point;
  combat?: CombatSnapshot;
  spentOnce?: string[];
}

const REPATH_INTERVAL_MS = 180;
const CHASE_RETARGET_INTERVAL_MS = 300;
const SEARCH_SLICE = 128;
const REACHABILITY_SLICE = 8;
const REACHABLE_CELL_SIZE = 64;
const HOLD_SEARCH_CAP = 1024;
const WANDER_SEARCH_CAP = 512;
const FAILED_PATH_MS = 600;
const ARRIVAL_DISTANCE_PX = .5;
const RELEASE_HEALTH_RATE: Record<EnemyReleaseCondition, number | undefined> =
  { 'hp-below-30': 30, 'hp-below-50': 50, 'hp-below-70': 70, 'hp-below-95': 95, 'always': undefined };
const WANDER_MOVE_PERCENT = 30;
const WANDER_IDLE_TURN_PERCENT = 30;
const WANDER_MOVE_TURN_PERCENT = 50;

export const ENEMY_IDLE_THINK_FRAMES = 5;

export class EnemyController {
  private readonly id: string;
  private readonly behavior: EnemyBehavior;
  private readonly attack: ResolvedBasicAttack | null;
  private readonly port: EnemyPort;
  private readonly combat?: CombatController;
  get combatController(): CombatController | undefined { return this.combat; }
  private readonly skills: readonly EnemyPlayableSkill[];
  private readonly random: () => number;
  private state: EnemySnapshot['state'] = 'idle';
  private targetId?: string;
  private pendingReturn = false;
  private threatCombatActive = false;
  private reportedEngagedId?: string;
  private accumulator = 0;
  private clock = 0;
  /** 上一次决策与这一次之间实际过了多久；慢拍时用于补齐待机计时。 */
  private elapsedMs = LOGIC_FRAME_MS;
  private nextPathAt = 0;
  /** 追赶途中周期复核仇恨的节流截止时间，防止每帧重选导致 A* 抖动，同时避免风筝死锁。 */
  private nextRetargetAt = 0;
  private preselectedTargetId?: string;
  /** 仅在明确判为不可达时写入的退避截止时间；与路径中途重规划节流 `nextPathAt` 分离。 */
  private failedPathUntil = 0;
  private path: Point[] = [];
  private destination?: Point;
  private destinationRange?: number;
  private progressPosition?: Point;
  private lastProgressAt = 0;
  private disposed = false;
  private idleElapsed = 0;
  private wanderDestination?: Point;
  /** 正在跨帧推进的搜索；目标变化或恢复检查点时会丢弃。 */
  private search?: {
    task: PathSearch; target?: Combatant; targetId?: string; destination: Point; range: number; isGoal: (point: Point) => boolean;
    canStand: (point: Point) => boolean; straight?: { fromX: number; fromY: number; toX: number; toY: number; walkable: boolean }
  };
  private heldSearch?: { task: PathSearch; origin: Point; targetId: string; range: number; reached: Map<string, Point[]>; witness?: Point; complete: boolean; retryAt: number };
  /** 直线追击缓存：复用这次规划捕获的占位快照，端点不变就不重复扫线。 */
  private directView?: { canStand: (point: Point) => boolean; fromX: number; fromY: number; toX: number; toY: number; walkable: boolean };
  /** 正在沿共享流场移动；卡住时和路径一样触发重新规划。 */
  private flowActive = false;
  private readonly spentOnce = new Set<string>();
  private get mapWide(): boolean { return this.behavior.engagement === 'map-wide'; }

  constructor(id: string, behavior: EnemyBehavior, basicAttack: ResolvedBasicAttack | null, port: EnemyPort, skills: readonly EnemyPlayableSkill[] = [], random: () => number = Math.random, sharedCombat?: CombatController) {
    this.id = id; this.behavior = behavior; this.attack = basicAttack; this.port = port;
    this.skills = skills; this.random = random;
    const combatPort: EnemyPort = {
      ...port, play: (action, frame, complete) => {
        if (action.skill && skills.some(skill => skill.once && skill.id === action.skill!.id)) this.spentOnce.add(action.skill.id);
        return port.play(action, frame, complete);
      }
    };
    if (basicAttack || skills.length || sharedCombat) this.combat = sharedCombat ?? new CombatController(id, basicAttack, port.threat ? {
      ...combatPort,
      approachTarget: (target, range) => {
        const actor = port.actor(id);
        if (actor && behavior.canMove && behavior.moveSpeedPxPerSecond > 0) {
          if (this.navigate(actor, target.position, target, range)) return true;
          this.pendingReturn = true;
        } else {
          // 不会移动的敌人（固定炮台类 Boss）原地不动，但目标要留着：走不过去不等于丢掉仇恨。
          port.stop();
          return true;
        }
        return false;
      },
      canFinishApproach: targetId => port.threat!.has(targetId) && (port.canFinishApproach?.(targetId) ?? true),
    } : combatPort);
  }
  snapshot(): EnemySnapshot { return { state: this.state, targetId: this.targetId, cooldowns: this.combat?.snapshot().cooldowns ?? {} }; }
  /** 只读行为阶段；不需要冷却快照时用这个。 */
  actionState(): EnemySnapshot['state'] { return this.state; }
  currentTargetId(): string | undefined { return this.targetId; }
  /** 这一逻辑帧是否必须走完整决策；待机和闲逛可以隔几帧再想。 */
  needsFrame(): boolean {
    if (this.disposed) return false;
    return this.mapWide || this.targetId !== undefined || this.threatCombatActive || this.pendingReturn
      || this.state === 'chasing' || this.state === 'attacking' || this.state === 'returning'
      || (this.combat !== undefined && (this.combat.actionState() !== 'idle' || this.combat.selectedTargetId() !== undefined));
  }
  captureState(): EnemyControllerState {
    return structuredClone({
      state: this.state, targetId: this.targetId, pendingReturn: this.pendingReturn, threatCombatActive: this.threatCombatActive,
      accumulator: this.accumulator, clock: this.clock, nextPathAt: this.nextPathAt, failedPathUntil: this.failedPathUntil, path: this.path, destination: this.destination,
      destinationRange: this.destinationRange, progressPosition: this.progressPosition, lastProgressAt: this.lastProgressAt,
      idleElapsed: this.idleElapsed, wanderDestination: this.wanderDestination, combat: this.combat?.snapshot(),
      spentOnce: [...this.spentOnce]
    });
  }
  restoreState(state: EnemyControllerState): void {
    if (this.disposed) throw new Error('无法恢复已销毁的敌人行为');
    const saved = structuredClone(state); this.cancel(); this.search = undefined;
    if (saved.combat) this.combat?.restoreState(saved.combat);
    this.state = saved.state; this.targetId = saved.targetId; this.pendingReturn = saved.pendingReturn;
    this.threatCombatActive = saved.threatCombatActive ?? !!saved.targetId;
    this.accumulator = saved.accumulator; this.clock = saved.clock; this.nextPathAt = this.mapWide && !saved.path.length ? saved.clock : saved.nextPathAt;
    this.nextRetargetAt = saved.clock + CHASE_RETARGET_INTERVAL_MS; this.preselectedTargetId = undefined;
    this.failedPathUntil = this.mapWide && !saved.path.length ? saved.clock : (saved.failedPathUntil ?? 0); this.path = saved.path;
    this.destination = saved.destination; this.destinationRange = saved.destinationRange; this.progressPosition = saved.progressPosition;
    this.lastProgressAt = saved.lastProgressAt; this.idleElapsed = saved.idleElapsed; this.wanderDestination = saved.wanderDestination;
    this.spentOnce.clear(); for (const skillId of saved.spentOnce ?? []) this.spentOnce.add(skillId);
    if (this.path.length) this.port.followPath(this.nextWaypoint);
  }
  update(deltaMs: number): void {
    if (this.disposed || this.port.isPaused?.() || !Number.isFinite(deltaMs) || deltaMs <= 0) return;
    this.accumulator += deltaMs;
    while (this.accumulator >= LOGIC_FRAME_MS) { this.accumulator -= LOGIC_FRAME_MS; this.step(); }
  }
  /** 宿主在同一共有帧依次调用所有角色，再推进共有时间；传入 nowMs 时按真实间隔补齐。 */
  step(nowMs?: number): void {
    if (this.disposed || this.port.isPaused?.()) return;
    if (nowMs === undefined) { this.elapsedMs = LOGIC_FRAME_MS; this.clock += LOGIC_FRAME_MS; }
    else {
      // 刚生成的敌人没有历史时钟，按一帧算，避免第一次慢拍就跳过整个待机周期。
      this.elapsedMs = this.clock === 0 ? LOGIC_FRAME_MS : Math.min(LOGIC_FRAME_MS * ENEMY_IDLE_THINK_FRAMES, Math.max(0, nowMs - this.clock));
      this.clock = nowMs;
    }
    this.tick();
    this.reportEngagement();
  }
  private reportEngagement(): void {
    if (this.targetId === this.reportedEngagedId) return;
    this.reportedEngagedId = this.targetId;
    if (this.targetId) this.port.engaged?.(this.targetId);
  }
  onContact(event: AttackContact): void {
    if (this.port.threat) {
      if (!this.disposed && event.targetId === this.id && this.port.threat.has(event.casterId)) this.onThreatAdded();
      return;
    }
    if (this.disposed || event.targetId !== this.id || this.state === 'returning' || this.pendingReturn || this.behavior.aggression === 'none' || !this.combat) return;
    const actor = this.port.actor(this.id), source = this.port.actor(event.casterId);
    if (!actor || !source || source.id === actor.id || source.team === actor.team || this.targetId || !canTargetCombatant(actor, source)) return;
    this.targetId = source.id; this.state = 'chasing';
  }
  /** 仇恨增加只唤醒下一次行动决策，保留当前动作和路径。 */
  onThreatAdded(): void {
    if (!this.disposed) this.threatCombatActive = true;
  }
  command(skill: EnemyPlayableSkill, targetId: string | undefined, level: number): boolean {
    if (this.disposed || !this.combat || this.state === 'returning' || this.behavior.aggression === 'none') return false;
    const started = this.combat.requestTriggeredAction({ ...skill, level }, targetId, this.behavior.canTurn) === 'started';
    // 命令可以没有目标（召唤物的范围动作在原地施放），这时保留它原来的目标不改成 undefined。
    if (started) { if (targetId) this.targetId = targetId; this.pendingReturn = false; this.state = this.combat.actionState() === 'attacking' ? 'attacking' : 'chasing'; }
    return started;
  }
  targetRemoved(targetId: string, reason: 'hidden' | 'inactive' = 'hidden'): void {
    const current = this.port.threat ? this.combat?.selectedTargetId() : this.targetId;
    this.combat?.targetRemoved(targetId);
    if (current !== targetId) return;
    this.heldSearch = undefined;
    this.preselectedTargetId = undefined;
    if (reason === 'inactive' && !this.mapWide && !this.port.threat?.select(undefined)) {
      this.port.threat?.clear();
      this.threatCombatActive = false;
    }
    this.targetId = undefined; this.pendingReturn = false; this.reportedEngagedId = undefined;
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined;
    this.nextPathAt = 0; this.nextRetargetAt = 0; this.failedPathUntil = 0; this.port.stop();
    this.state = this.combat?.actionState() === 'attacking' ? 'attacking' : 'idle';
  }
  disable(): void {
    this.heldSearch = undefined; this.directView = undefined; this.flowActive = false; this.preselectedTargetId = undefined;
    this.combat?.cancel(true, !this.port.threat);
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined; this.nextRetargetAt = 0; this.failedPathUntil = 0; this.wanderDestination = undefined; this.idleElapsed = 0; this.port.stop();
    if (this.state !== 'returning') this.state = this.targetId ? 'chasing' : 'idle';
  }
  cancel(): void {
    this.heldSearch = undefined; this.directView = undefined; this.flowActive = false; this.preselectedTargetId = undefined;
    this.combat?.cancel(true); this.state = 'idle'; this.targetId = undefined; this.pendingReturn = false; this.threatCombatActive = false;
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined; this.nextRetargetAt = 0; this.failedPathUntil = 0; this.accumulator = 0; this.wanderDestination = undefined; this.idleElapsed = 0; this.port.stop();
  }
  dispose(): void { this.cancel(); this.disposed = true; this.combat?.dispose(); }

  private canAttackFrom(from: Point, to: Point): boolean {
    return this.port.hasLineOfAttack?.(from, to) ?? true;
  }
  private canAttackTarget(actor: Combatant, target: Combatant): boolean {
    return this.canAttackFrom(actor.position, target.position);
  }
  private inAwareness(actor: Combatant, target: Combatant): boolean {
    if (Math.floor(targetDistance(actor.position, target.position) / PIXELS_PER_DISTANCE_UNIT) > enemyAwarenessRangeUnits(this.behavior, this.mapWide ? this.port.navigationBounds() : undefined)) {
      return false;
    }
    return this.mapWide || this.canAttackTarget(actor, target);
  }
  /**
   * 需要按警戒范围扫描的候选。全图警戒必须保留全量；普通警戒按 8px 量化距离
   * 换算成脚点圆，再交给场景的空间索引预筛。后置的警戒距离和可选中过滤仍在原处执行。
   */
  private awarenessCandidates(actor: Combatant): Combatant[] {
    const nearby = this.port.nearbyCandidates;
    if (this.mapWide || !nearby) return this.port.candidates();
    const rangeUnits = enemyAwarenessRangeUnits(this.behavior, undefined);
    return nearby([{
      x: actor.position.x, y: actor.position.y,
      radius: awarenessRangeQueryRadius(rangeUnits, bodyReachFromFoot(actor.bounds))
    }]);
  }
  /** 全图交战只停止当前追近，保留已有仇恨及寻路重试截止时间。 */
  private awaitTarget(): void {
    this.heldSearch = undefined; this.directView = undefined;
    if (this.combat?.actionState() === 'approaching') this.combat.cancel();
    else this.combat?.clearSelection();
    this.state = 'idle'; this.targetId = undefined; this.pendingReturn = false;
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined; this.wanderDestination = undefined; this.idleElapsed = 0; this.port.stop();
  }
  private returnHome(): void {
    this.heldSearch = undefined; this.directView = undefined;
    if (this.mapWide) { this.awaitTarget(); return; }
    this.port.threat?.clear(); this.threatCombatActive = false;
    this.combat?.cancel(true); this.state = 'returning'; this.targetId = undefined; this.pendingReturn = false;
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined; this.failedPathUntil = 0; this.wanderDestination = undefined; this.idleElapsed = 0; this.port.stop();
  }
  private syncCurrentTarget(actor: Combatant): void {
    const current = this.port.threat ? this.combat!.selectedTargetId() : this.targetId;
    if (current && !this.port.actor(current)) this.targetRemoved(current, 'inactive');
    const previous = current ? this.port.actor(current) : undefined;
    if (previous && !canTargetCombatant(actor, previous)) this.targetRemoved(previous.id);
  }

  private tryRetargetDuringApproach(actor: Combatant): boolean {
    const threat = this.port.threat;
    if (!threat) return false;
    const activeTarget = this.combat!.activeAction()?.targetId ?? this.combat!.selectedTargetId() ?? this.targetId;
    const taunter = threat.tauntedBy?.();
    const taunterActor = taunter !== undefined ? this.port.actor(taunter) : undefined;
    const immediateTaunt =
      taunter !== undefined &&
      taunter !== activeTarget &&
      !!taunterActor &&
      this.port.isAlive?.(taunter) !== false &&
      canTargetCombatant(actor, taunterActor);
    if (!immediateTaunt && this.clock < this.nextRetargetAt) return false;
    this.nextRetargetAt = this.clock + CHASE_RETARGET_INTERVAL_MS;
    this.scanThreatAwareness(actor);
    const preferred = threat.select(activeTarget);
    if (!preferred || preferred === activeTarget) return false;
    this.heldSearch = undefined;
    this.directView = undefined;
    this.flowActive = false;
    this.combat!.cancel();
    this.preselectedTargetId = preferred;
    this.path = [];
    this.destination = undefined;
    this.search = undefined;
    this.progressPosition = undefined;
    this.pendingReturn = false;
    this.nextPathAt = 0;
    this.failedPathUntil = 0;
    return true;
  }

  private handleThreatPreDecision(actor: Combatant, previousAction: ReturnType<CombatController['actionState']>): boolean {
    if (!this.port.threat) return false;
    const action = this.combat!.actionState();
    if (action === 'attacking') {
      this.targetId = this.combat!.selectedTargetId() ?? this.targetId;
      this.state = 'attacking';
      return true;
    }
    if (action === 'approaching') {
      if (this.tryRetargetDuringApproach(actor)) return false;
      this.targetId = this.combat!.selectedTargetId() ?? this.targetId;
      this.state = 'chasing';
      return true;
    }
    if (previousAction === 'approaching') {
      if (this.pendingReturn) this.returnHome();
      else { this.targetId = undefined; this.state = 'idle'; }
      return true;
    }
    if (this.threatCombatActive) {
      this.pendingReturn = false;
      if (this.state === 'returning') {
        this.state = 'idle'; this.path = []; this.destination = undefined; this.search = undefined;
        this.nextPathAt = 0; this.failedPathUntil = 0; this.port.stop();
      }
    }
    return false;
  }

  private tickReturning(actor: Combatant): void {
    const home = this.port.home();
    if (!this.behavior.canMove || Math.hypot(actor.position.x - home.x, actor.position.y - home.y) <= ARRIVAL_DISTANCE_PX) {
      this.state = 'idle'; this.path = []; this.destination = undefined; this.search = undefined;
      this.directView = undefined; this.flowActive = false; this.progressPosition = undefined;
      this.nextPathAt = 0; this.failedPathUntil = 0; this.idleElapsed = 0; this.port.stop();
      return;
    }
    this.navigate(actor, home, undefined, 0);
  }

  private scanThreatAwareness(actor: Combatant): void {
    const threat = this.port.threat;
    if (!threat) return;
    // 每个决策点扫描候选：接战后召唤物中途登场，也能在下一次决策点抢到仇恨。
    // `has` 保证同一来源只 notice 一次；被动敌人只在已经打到人时扫描，不主动开战。
    if (this.behavior.aggression !== 'active' && !(this.threatCombatActive && this.combat!.selectedTargetId() !== undefined)) {
      return;
    }
    for (const candidate of this.awarenessCandidates(actor)) {
      if (candidate.id === this.id || candidate.team === actor.team) continue;
      // 已经记过仇恨的来源直接跳过；这一步放最前面，避免每帧重复算距离和隐身。
      if (threat.has(candidate.id)) continue;
      if (this.mapWide && this.port.isAlive?.(candidate.id) === false) continue;
      if (!this.inAwareness(actor, candidate) || !canTargetCombatant(actor, candidate)) continue;
      threat.notice(candidate.id);
    }
  }

  private selectNextTarget(actor: Combatant): boolean {
    if (this.port.threat) {
      if (this.preselectedTargetId !== undefined) {
        this.targetId = this.preselectedTargetId;
        this.preselectedTargetId = undefined;
      } else {
        this.scanThreatAwareness(actor);
        this.targetId = this.port.threat.select(this.combat!.selectedTargetId());
      }
      if (this.targetId) { this.threatCombatActive = true; return false; }
      if (this.threatCombatActive) { this.returnHome(); return true; }
      return false;
    }
    if (!this.targetId && this.port.focusTarget) {
      const focused = this.port.actor(this.port.focusTarget() ?? '');
      if (focused && focused.team !== actor.team && this.inAwareness(actor, focused) && canTargetCombatant(actor, focused)) {
        this.targetId = focused.id;
      }
    }
    if (!this.targetId && this.behavior.aggression === 'active') {
      this.targetId = this.awarenessCandidates(actor)
        .filter(target => target.id !== this.id && target.team !== actor.team && this.inAwareness(actor, target) && canTargetCombatant(actor, target))
        .sort((a, b) => targetDistance(actor.position, a.position) - targetDistance(actor.position, b.position) || a.id.localeCompare(b.id))[0]?.id;
    }
    return false;
  }

  private isPureSummonSkill(skill?: EnemyPlayableSkill): boolean {
    return !!skill && isPureSummonAction(skill.action);
  }

  private immobileFallbackTarget(actor: Combatant, primary: Combatant, maxRange: number): Combatant | undefined {
    const canMove = this.behavior.canMove && this.behavior.moveSpeedPxPerSecond > 0 && combatStateCapabilities(actor.states ?? []).canMove;
    if (canMove) return undefined;
    // 硬嘲讽期间保持嘲讽目标；够不着就原地等待，不能借「转打次威胁」绕过嘲讽。
    // 嘲讽者倒地或潜行后仇恨门控已释放，允许正常转火。
    const taunter = this.port.threat?.tauntedBy?.();
    const taunterActor = taunter !== undefined ? this.port.actor(taunter) : undefined;
    if (taunter !== undefined && taunterActor && this.port.isAlive?.(taunter) !== false && canTargetCombatant(actor, taunterActor)) return undefined;
    if (attackDistance(actor.position, actor.bounds, primary.position, primary.bounds) <= maxRange && this.canAttackTarget(actor, primary)) {
      return undefined;
    }
    let best: Combatant | undefined, bestDist = Infinity;
    for (const candidate of this.port.candidates()) {
      if (candidate.id === primary.id || candidate.team === actor.team || !canTargetCombatant(actor, candidate)) continue;
      if (this.port.isAlive?.(candidate.id) === false) continue;
      const engaged = this.port.threat ? this.port.threat.has(candidate.id) : this.inAwareness(actor, candidate);
      if (!engaged) continue;
      const dist = attackDistance(actor.position, actor.bounds, candidate.position, candidate.bounds);
      if (dist > maxRange || !this.canAttackTarget(actor, candidate)) continue;
      const px = targetDistance(actor.position, candidate.position);
      if (px < bestDist || (px === bestDist && (!best || candidate.id.localeCompare(best.id) < 0))) {
        best = candidate; bestDist = px;
      }
    }
    return best;
  }

  private tryCastReadySkill(
    actor: Combatant,
    target: Combatant,
    ready: readonly EnemyPlayableSkill[],
    distance: number,
    rangeBonus: number,
  ): boolean {
    const available = this.port.threat
      ? ready
      : ready.filter(skill => !needsTarget(skill.action) || (distance <= skill.action.approachDistanceUnits + rangeBonus && (this.isPureSummonSkill(skill) || this.canAttackTarget(actor, target))));
    if (!available.length) return false;
    // 多项可放时取最后一项命中绑定的技能。
    const skill = available[available.length - 1]!;
    const skillRange = skill.action.approachDistanceUnits + rangeBonus;
    const effectiveTarget = needsTarget(skill.action) ? (this.immobileFallbackTarget(actor, target, skillRange) ?? target) : target;
    if (needsTarget(skill.action) && this.holdImmobileAction(actor, effectiveTarget, skillRange, skill)) {
      return true;
    }
    this.path = []; this.destination = undefined; this.search = undefined;
    if (this.port.threat && !this.mapWide) { this.nextPathAt = 0; this.failedPathUntil = 0; }
    const result = this.combat!.request({ ...skill, level: skill.level, manaCost: skill.manaCost }, effectiveTarget.id, this.behavior.canTurn);
    if (this.port.threat && (result !== 'started' || this.combat!.actionState() === 'idle')) {
      this.returnHome();
      return true;
    }
    this.state = this.combat!.actionState() === 'attacking' ? 'attacking' : 'chasing';
    if (this.state === 'chasing') this.nextRetargetAt = this.clock + CHASE_RETARGET_INTERVAL_MS;
    return true;
  }

  private tryBasicAttack(
    actor: Combatant,
    target: Combatant,
    capabilities: ReturnType<typeof combatStateCapabilities>,
    distance: number,
    rangeBonus: number,
  ): boolean {
    if (!this.attack) return false;
    const attackRange = this.attack.approachDistanceUnits + rangeBonus;
    const effectiveTarget = this.immobileFallbackTarget(actor, target, attackRange) ?? target;
    const effectiveDistance = effectiveTarget === target ? distance : attackDistance(actor.position, actor.bounds, effectiveTarget.position, effectiveTarget.bounds);
    const inAttackPosition = effectiveDistance <= attackRange && this.canAttackTarget(actor, effectiveTarget);
    if (!this.port.threat && !inAttackPosition) return false;
    if (this.holdImmobileAction(actor, effectiveTarget, attackRange)) return true;
    if (this.combat!.isBasicLocked()) {
      if (!inAttackPosition && !capabilities.canAutoApproach) {
        if (this.port.threat) this.returnHome();
        else this.port.stop();
        return true;
      }
      if (this.combat!.selectedTargetId() !== effectiveTarget.id) this.combat!.setReactionTarget(effectiveTarget.id);
      if (inAttackPosition) {
        this.path = []; this.destination = undefined; this.search = undefined;
        this.directView = undefined; this.flowActive = false; this.progressPosition = undefined;
        this.state = 'idle'; this.port.stop();
        return true;
      }
      this.state = 'chasing';
      if (this.behavior.canMove && this.behavior.moveSpeedPxPerSecond > 0) {
        if (!this.navigate(actor, effectiveTarget.position, effectiveTarget, attackRange) && this.port.threat) this.returnHome();
      } else this.port.stop();
      return true;
    }
    this.path = []; this.destination = undefined; this.search = undefined;
    if (this.port.threat && !this.mapWide) { this.nextPathAt = 0; this.failedPathUntil = 0; }
    const result = this.combat!.requestTarget(effectiveTarget.id, this.behavior.canTurn);
    if (this.port.threat && (result !== 'started' || this.combat!.actionState() === 'idle')) {
      this.returnHome();
      return true;
    }
    this.state = this.combat!.actionState() === 'attacking' ? 'attacking' : 'chasing';
    if (this.state === 'chasing') this.nextRetargetAt = this.clock + CHASE_RETARGET_INTERVAL_MS;
    return true;
  }

  private tick(): void {
    const actor = this.port.actor(this.id);
    if (!actor || !this.combat || this.behavior.aggression === 'none') { this.port.stop(); return; }
    this.syncCurrentTarget(actor);
    const previousAction = this.combat.actionState();
    this.combat.update();
    const capabilities = combatStateCapabilities(actor.states ?? []);
    if (!capabilities.canAct) { this.disable(); return; }
    if (this.handleThreatPreDecision(actor, previousAction)) return;
    if (this.state === 'returning') { this.tickReturning(actor); return; }
    if (this.selectNextTarget(actor)) return;

    const target = this.targetId ? this.port.actor(this.targetId) : undefined;
    if (target && this.wanderDestination) {
      this.wanderDestination = undefined; this.path = []; this.destination = undefined;
      this.search = undefined; this.nextPathAt = 0; this.failedPathUntil = 0; this.port.stop();
    }
    const lost = this.targetId !== undefined && (!target || target.team === actor.team || (!this.port.threat && !this.inAwareness(actor, target)));
    if (this.combat.actionState() === 'approaching') { this.state = 'chasing'; return; }
    if (this.combat.actionState() === 'attacking') {
      this.state = 'attacking';
      if (lost) this.pendingReturn = true;
      return;
    }
    if (lost || this.pendingReturn) { this.returnHome(); return; }
    if (!target) {
      if (this.mapWide) { this.awaitTarget(); return; }
      this.wander(actor);
      return;
    }
    this.idleElapsed = 0;
    const distance = attackDistance(actor.position, actor.bounds, target.position, target.bounds);
    const rangeBonus = this.port.rangeBonusUnits?.(this.id) ?? 0;
    const ready = this.skills.filter(skill =>
      this.combat!.skillReady(skill.id) && this.combat!.canSelectSkill(skill) && this.releaseAllowed(skill)
      && (!needsTarget(skill.action) || skill.action.approachDistanceUnits + rangeBonus >= ATTACK_DISTANCE_BASE_UNITS));
    if (this.tryCastReadySkill(actor, target, ready, distance, rangeBonus)) return;
    if (this.tryBasicAttack(actor, target, capabilities, distance, rangeBonus)) return;

    this.state = 'chasing';
    const ranges = [
      ...(this.attack ? [this.attack.approachDistanceUnits + rangeBonus] : []),
      ...ready.map(skill => skill.action.approachDistanceUnits + rangeBonus),
    ];
    if (this.behavior.canMove && this.behavior.moveSpeedPxPerSecond > 0 && ranges.length) {
      this.navigate(actor, target.position, target, Math.max(...ranges));
    } else this.port.stop();
  }
  private releaseAllowed(skill: EnemyPlayableSkill): boolean {
    if (skill.once && this.spentOnce.has(skill.id)) return false;
    const rate = RELEASE_HEALTH_RATE[skill.releaseCondition ?? 'always'];
    if (rate === undefined) return true;
    const health = this.port.health?.(this.id);
    if (!health || health.maximum <= 0) return false;
    return health.current > 0 && health.current * 100 <= health.maximum * rate;
  }

  private holdImmobileAction(actor: Combatant, target: Combatant, range: number, skill?: EnemyPlayableSkill): boolean {
    const canHitHere = attackDistance(actor.position, actor.bounds, target.position, target.bounds) <= range
      && (this.isPureSummonSkill(skill) || this.canAttackTarget(actor, target));
    if (!this.port.threat || canHitHere || actor.states?.includes('ambush')) { this.heldSearch = undefined; return false; }
    if (this.behavior.canMove && this.behavior.moveSpeedPxPerSecond > 0 && combatStateCapabilities(actor.states ?? []).canMove) { this.heldSearch = undefined; return false; }
    const manaCost = skill ? (this.port.manaCost?.(skill) ?? skill.manaCost) : undefined;
    if (manaCost && this.port.canSpendMana?.(manaCost) === false) return false;
    this.path = []; this.destination = undefined; this.search = undefined; if (!this.mapWide) { this.nextPathAt = 0; this.failedPathUntil = 0; }
    // 技能搜索未完成时保留目标，下一逻辑帧继续；普攻不需要这次搜索。
    const reachable = skill ? this.reachableNow(actor, target.position, target, range) : true;
    this.path = []; this.destination = undefined; this.search = undefined; this.progressPosition = undefined; this.port.stop();
    // 技能动作需要走到位才算数：够不着就作废并回家。
    // 普通攻击够不着时仍留着目标（原地不动的 Boss 不该因为这一刻打不到就丢掉仇恨），
    // 目标消失后再重新选；真的再也够不着，会由反应与仇恨衰减把它带走。
    if (skill && reachable === false) this.returnHome();
    else { this.state = 'idle'; this.combat?.setReactionTarget(target.id); }
    return true;
  }
  private trimReachedPath(actor: Combatant, target?: Combatant, range?: number): void {
    while (this.path.length) {
      const waypoint = this.path[0], distance = Math.hypot(actor.position.x - waypoint.x, actor.position.y - waypoint.y);
      if (distance > ARRIVAL_DISTANCE_PX) break;
      // 最终路径点若处于攻击距离的 8px 截断边界上（例如 15.6 / 15.9995 -> 16），必须踏到该点才算到达。
      const keepFinal = this.path.length === 1 && target !== undefined && range !== undefined
        && (attackDistance(actor.position, actor.bounds, target.position, target.bounds) > range || !this.canAttackTarget(actor, target))
        && attackDistance(waypoint, actor.bounds, target.position, target.bounds) <= range
        && this.canAttackFrom(waypoint, target.position);
      if (keepFinal) break;
      this.path.shift();
    }
  }
  private navigate(actor: Combatant, destination: Point, target: Combatant | undefined, range = 0, follow = true): boolean {
    const capabilities = combatStateCapabilities(actor.states ?? []);
    if (follow && (!capabilities.canMove || (target && !capabilities.canAutoApproach))) { this.port.stop(); return false; }
    this.trimReachedPath(actor, target, range);
    if (!this.progressPosition || Math.hypot(actor.position.x - this.progressPosition.x, actor.position.y - this.progressPosition.y) >= ARRIVAL_DISTANCE_PX) {
      this.progressPosition = { ...actor.position }; this.lastProgressAt = this.clock;
    }
    const stalled = (this.path.length > 0 || this.directView !== undefined || this.flowActive) && this.clock - this.lastProgressAt >= REPATH_INTERVAL_MS;
    const moved = !this.destination || targetDistance(this.destination, destination) >= PATH_GRID_SIZE || range !== this.destinationRange;
    const blocked = this.path.length > 0 && !canTraverse(actor.position, this.path[0], point => this.port.canStand(point));
    // 目标换了（或从追击切回回家）就丢弃旧搜索，避免把上一条路线接回来。
    if (this.search && this.search.targetId !== target?.id) this.search = undefined;
    // 直线能走到目标时不必再算 A*：移动交给物理层，卡住或目标绕到墙后再走搜索。
    if (!target) this.flowActive = false;
    if (this.directView && !this.search) {
      if (!stalled && this.directWalkable(actor, this.directGoal(actor, destination, target), this.directView.canStand, destination)) {
        this.path = []; this.flowActive = false; this.port.moveToward(destination); return true;
      }
      this.directView = undefined;
    }
    // 同目标多单位共享流场；建场期间继续走下面的 A*，建好后直接读场里的方向。
    if (follow && target && !this.search && !this.path.length && !stalled) {
      const route = this.port.flowField?.(target.id, target);
      const next = route?.next(actor.position);
      if (next) {
        this.flowActive = true; this.destination = { ...destination }; this.destinationRange = range;
        this.port.moveToward(next); return true;
      }
      this.flowActive = false;
    }
    if (this.search) {
      this.advanceSearch(actor);
      this.trimReachedPath(actor, target, range);
    }
    if (!this.search) {
      const needEmptySearch = !this.path.length && this.clock >= this.failedPathUntil;
      const needMidPathSearch = this.path.length > 0 && this.clock >= this.nextPathAt && (moved || blocked || stalled);
      if (needEmptySearch || needMidPathSearch) {
        this.beginSearch(actor, destination, target, range, stalled);
        if (this.directView) { this.port.moveToward(destination); return true; }
        this.trimReachedPath(actor, target, range);
      }
    }
    // 搜索还没出结果、手上也没有旧路线时：直线走得通就先朝目标走，被墙挡住才原地等，
    // 免得大块头 Boss 贴着墙磨、或者和迟到的路径打架。
    if (follow && this.search && !this.path.length) {
      if (this.straightWalkable(actor.position, destination) && this.canAttackFrom(actor.position, destination)) this.port.moveToward(destination);
      else this.port.stop();
      return true;
    }
    if (!follow) return this.path.length > 0;
    if (this.nextWaypoint()) { this.port.followPath(this.nextWaypoint); return true; }
    this.port.stop(); return this.path.length > 0;
  }
  /** undefined 表示预算用完但尚未判定，不能按无路可走处理。 */
  private reachableNow(actor: Combatant, destination: Point, target: Combatant, range: number): boolean | undefined {
    let search = this.heldSearch;
    if (!search || search.targetId !== target.id || search.range !== range ||
      search.origin.x !== actor.position.x || search.origin.y !== actor.position.y ||
      (search.retryAt > 0 && this.clock >= search.retryAt)) {
      const fixedDestination = { ...destination }, fixedTarget = { ...target, position: fixedDestination };
      const query = this.searchQuery(actor, fixedDestination, fixedTarget, range), reached = new Map<string, Point[]>();
      // 搜索只记录连通区域，目标移动不改变查询，也不丢弃尚未探索的前沿。
      const task = createPathSearch(actor.position, {
        ...query, isGoal: point => {
          if (query.canStand(point)) {
            const key = `${Math.floor(point.x / REACHABLE_CELL_SIZE)},${Math.floor(point.y / REACHABLE_CELL_SIZE)}`;
            const cell = reached.get(key); if (cell) cell.push(point); else reached.set(key, [point]);
          }
          return false;
        }
      });
      search = this.heldSearch = { task, reached, origin: { ...actor.position }, targetId: target.id, range, complete: false, retryAt: 0 };
    }
    if (this.heldReachablePosition(search, actor, target, range)) {
      if (!search.retryAt) search.retryAt = this.clock + REPATH_INTERVAL_MS;
      return true;
    }
    search.retryAt = 0;
    if (search.complete) return false;
    let remaining = SEARCH_SLICE;
    while (remaining > 0) {
      const requested = Math.min(REACHABILITY_SLICE, remaining);
      const granted = this.port.pathBudget?.take(this.id, requested) ?? requested;
      if (granted <= 0) return undefined;
      remaining -= granted;
      const result = search.task.step(granted);
      search.complete = result.status !== 'pending';
      if (this.heldReachablePosition(search, actor, target, range)) {
        search.retryAt = this.clock + REPATH_INTERVAL_MS; return true;
      }
      if (search.complete) return false;
      if (granted < requested) return undefined;
    }
    return undefined;
  }
  private heldReachablePosition(search: NonNullable<EnemyController['heldSearch']>, actor: Combatant, target: Combatant, range: number): Point | undefined {
    if (search.witness && attackDistance(search.witness, actor.bounds, target.position, target.bounds) <= range && this.canAttackFrom(search.witness, target.position)) return search.witness;
    search.witness = undefined;
    // 攻击距离先截断坐标，再以 8 像素量化；额外 1 像素覆盖坐标截断误差。
    const padding = Math.max(0, Math.floor(range) - 1) * PIXELS_PER_DISTANCE_UNIT + 1;
    const left = Math.floor((target.position.x + target.bounds.x - actor.bounds.x - actor.bounds.width - padding) / REACHABLE_CELL_SIZE);
    const right = Math.floor((target.position.x + target.bounds.x + target.bounds.width - actor.bounds.x + padding) / REACHABLE_CELL_SIZE);
    const top = Math.floor((target.position.y + target.bounds.y - actor.bounds.y - actor.bounds.height - padding) / REACHABLE_CELL_SIZE);
    const bottom = Math.floor((target.position.y + target.bounds.y + target.bounds.height - actor.bounds.y + padding) / REACHABLE_CELL_SIZE);
    for (let x = left; x <= right; x++)for (let y = top; y <= bottom; y++) {
      const cell = search.reached.get(`${x},${y}`); if (!cell) continue;
      for (const point of cell) if (attackDistance(point, actor.bounds, target.position, target.bounds) <= range && this.canAttackFrom(point, target.position)) { search.witness = point; return point; }
    }
    return undefined;
  }
  /** 脚底直线能否走过去：路径还没算完时用它判断能不能先朝目标迈一步。 */
  private straightWalkable(from: Point, to: Point): boolean {
    const search = this.search; if (!search) return false;
    const cached = search.straight;
    if (cached && cached.fromX === from.x && cached.fromY === from.y && cached.toX === to.x && cached.toY === to.y) return cached.walkable;
    const result = { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, walkable: true };
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.ceil(length / PATH_GRID_SIZE));
    for (let index = 1; index <= steps; index++) {
      const ratio = index / steps;
      if (!search.canStand({ x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio })) {
        result.walkable = false; break;
      }
    }
    search.straight = result; return result.walkable;
  }
  private searchQuery(actor: Combatant, destination: Point, target: Combatant | undefined, range: number) {
    const snapshot = this.port.navigationSnapshot?.();
    const canStand = snapshot ? (point: Point) => snapshot.canStand(point) : (point: Point) => this.port.canStand(point);
    const isGoal = target
      ? (point: Point) => canStand(point) && attackDistance(point, actor.bounds, target.position, target.bounds) <= range && this.canAttackFrom(point, target.position)
      : (point: Point) => Math.hypot(point.x - destination.x, point.y - destination.y) <= Math.max(PATH_GRID_SIZE, range) && canStand(point);
    // 松的距离下界覆盖双方实体范围和量化余量，保证 A* 不高估剩余路程。
    const radius = target ? Math.hypot(actor.bounds.width + target.bounds.width, actor.bounds.height + target.bounds.height) + range * PIXELS_PER_DISTANCE_UNIT : PATH_GRID_SIZE;
    return {
      bounds: snapshot?.bounds ?? this.port.navigationBounds(), canStand,
      canStandXY: snapshot?.canStandXY ? (x: number, y: number) => snapshot.canStandXY!(x, y) : undefined, isGoal,
      heuristic: (point: Point) => Math.max(0, Math.hypot(point.x - destination.x, point.y - destination.y) - radius)
    };
  }
  private beginSearch(actor: Combatant, destination: Point, target: Combatant | undefined, range: number, stalled: boolean): void {
    this.flowActive = false;
    this.nextPathAt = this.clock + REPATH_INTERVAL_MS; this.destination = { ...destination }; this.destinationRange = range;
    if (stalled) this.lastProgressAt = this.clock;
    const query = this.searchQuery(actor, destination, target, range);
    // 直线可走时不创建搜索任务，下次端点变化再用同一份快照复核。
    if (!stalled && this.directWalkable(actor, this.directGoal(actor, destination, target), query.canStand, destination)) {
      this.search = undefined; this.path = []; this.nextPathAt = this.clock; this.failedPathUntil = 0; this.port.moveToward(destination); return;
    }
    this.directView = undefined;
    this.search = { task: createPathSearch(actor.position, query), target, targetId: target?.id, destination: { ...destination }, range, isGoal: query.isGoal, canStand: query.canStand };
    this.advanceSearch(actor);
  }
  private directWalkable(actor: Combatant, destination: Point, canStand: (point: Point) => boolean, lineEnd = destination): boolean {
    if (!this.canAttackFrom(actor.position, lineEnd)) return false;
    const cached = this.directView;
    if (cached && cached.canStand === canStand && cached.fromX === actor.position.x && cached.fromY === actor.position.y && cached.toX === destination.x && cached.toY === destination.y) return cached.walkable;
    const walkable = canTraverse(actor.position, destination, canStand);
    this.directView = { canStand, fromX: actor.position.x, fromY: actor.position.y, toX: destination.x, toY: destination.y, walkable };
    return walkable;
  }
  /** 直线检查停在目标身体前，避免把目标自己的占位当成墙。 */
  private directGoal(actor: Combatant, destination: Point, target?: Combatant): Point {
    if (!target) return destination;
    const dx = destination.x - actor.position.x, dy = destination.y - actor.position.y, length = Math.hypot(dx, dy);
    const stop = Math.max(8, Math.hypot(target.bounds.width, target.bounds.height) / 2 + 8);
    const remaining = length - stop;
    return remaining <= 0 ? { ...actor.position } : { x: actor.position.x + dx / length * remaining, y: actor.position.y + dy / length * remaining };
  }
  private advanceSearch(actor: Combatant): void {
    const search = this.search; if (!search) return;
    // 手上没有旧路线时多给一次预算，让第一次搜索尽量在一帧内出结果，免得原地干等；
    // 实际能拿多少仍由每帧共享预算封顶，不会让单个敌人独占。
    const requested = this.path.length ? SEARCH_SLICE : HOLD_SEARCH_CAP;
    const granted = this.port.pathBudget?.take(this.id, requested) ?? requested;
    if (granted <= 0) return;
    const result = search.task.step(granted);
    if (result.status === 'pending') return;
    this.search = undefined;
    // 追着活人却暂时走不过去（被墙挡住）时按重寻路间隔再试；没目标时用更长的退避，省得白算。
    if (result.status === 'unreachable') {
      this.path = [];
      this.failedPathUntil = this.clock + (this.targetId ? REPATH_INTERVAL_MS : FAILED_PATH_MS);
      this.nextPathAt = this.failedPathUntil;
      return;
    }
    this.failedPathUntil = 0;
    // 从离当前位置最近的点接着走，别掉头走回起点。
    let start = 0, nearest = Infinity;
    for (let index = 0; index < result.path.length; index++) {
      const point = result.path[index], distance = Math.hypot(point.x - actor.position.x, point.y - actor.position.y);
      if (distance >= nearest) break;
      start = index; nearest = distance;
    }
    this.path = result.path.slice(start);
    if (!search.target && !search.range && (this.path.length || search.isGoal(actor.position))) this.path.push({ ...search.destination });
  }
  private readonly nextWaypoint = (): Point | undefined => {
    const actor = this.port.actor(this.id); if (!actor || this.disposed) return;
    const capabilities = combatStateCapabilities(actor.states ?? []);
    const approachTargetId = this.combat?.activeAction()?.targetId ?? this.targetId;
    if (!capabilities.canMove || (approachTargetId && !capabilities.canAutoApproach)) return;
    const target = approachTargetId ? this.port.actor(approachTargetId) : undefined;
    if (target && !canTargetCombatant(actor, target)) return;
    this.trimReachedPath(actor, target, this.destinationRange);
    const next = this.path[0];
    return next && canTraverse(actor.position, next, point => this.port.canStand(point)) ? next : undefined;
  };
  private wander(actor: Combatant): void {
    const config = this.behavior.wander;
    if (!config || !this.behavior.canMove || !this.behavior.canTurn || this.behavior.moveSpeedPxPerSecond <= 0 || !combatStateCapabilities(actor.states ?? []).canMove) { this.state = 'idle'; this.port.stop(); return; }
    if (this.wanderDestination) {
      if (!this.progressPosition || Math.hypot(actor.position.x - this.progressPosition.x, actor.position.y - this.progressPosition.y) >= ARRIVAL_DISTANCE_PX) {
        this.progressPosition = { ...actor.position }; this.lastProgressAt = this.clock;
      }
      if (this.nextWaypoint() && this.clock - this.lastProgressAt < REPATH_INTERVAL_MS) { this.port.followPath(this.nextWaypoint); return; }
      this.wanderDestination = undefined; this.path = []; this.state = 'idle'; this.idleElapsed = 0; this.port.stop(); return;
    }
    this.state = 'idle'; this.port.stop(); this.idleElapsed += this.elapsedMs;
    if (this.idleElapsed < config.idleDurationMs) return;
    this.idleElapsed = 0;
    const move = Math.floor(this.random() * 100), turn = Math.floor(this.random() * 100);
    const directions = ['south', 'west', 'north', 'east'] as const;
    let facing = this.port.facing();
    if (turn < (move < WANDER_MOVE_PERCENT ? WANDER_MOVE_TURN_PERCENT : WANDER_IDLE_TURN_PERCENT)) {
      facing = directions[(directions.indexOf(facing) + 1) % directions.length]; this.port.face?.(facing);
    }
    if (move >= WANDER_MOVE_PERCENT) return;
    // 闲逛步数取两次 1 至 4 抽样的平均值，向下取整。
    const distance = Math.floor((1 + Math.floor(this.random() * 4) + 1 + Math.floor(this.random() * 4)) / 2) * PATH_GRID_SIZE;
    const destination = { x: Math.trunc(actor.position.x), y: Math.trunc(actor.position.y) };
    if (facing === 'west' || facing === 'east') destination.x += (facing === 'west' ? -1 : 1) * distance;
    else destination.y += (facing === 'north' ? -1 : 1) * distance;
    const canStand = (point: Point) => this.port.canStand(point);
    if (!canStand(destination)) return;
    const granted = this.port.pathBudget?.take(this.id, WANDER_SEARCH_CAP) ?? WANDER_SEARCH_CAP;
    if (granted <= 0) return;
    const result = createPathSearch(actor.position, {
      bounds: this.port.navigationBounds(), canStand,
      isGoal: point => Math.hypot(point.x - destination.x, point.y - destination.y) <= PATH_GRID_SIZE && canTraverse(point, destination, canStand),
      heuristic: point => Math.max(0, Math.hypot(point.x - destination.x, point.y - destination.y) - PATH_GRID_SIZE)
    }).step(granted);
    if (result.status !== 'found') return;
    const path = result.path;
    if (!path.length || Math.hypot(path.at(-1)!.x - destination.x, path.at(-1)!.y - destination.y) > ARRIVAL_DISTANCE_PX) path.push(destination);
    this.path = path; this.destination = undefined; this.wanderDestination = destination; this.state = 'wandering';
    this.progressPosition = { ...actor.position }; this.lastProgressAt = this.clock;
    this.port.followPath(this.nextWaypoint);
  }
}
