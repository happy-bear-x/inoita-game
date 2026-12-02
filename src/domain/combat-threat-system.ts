import { ATTACK_DISTANCE_BASE_UNITS, attackDistance } from './basic-attack.ts';
import type { Combatant } from './combatant.ts';
import { combatStateCapabilities } from './combat-state.ts';
import {
  ThreatLedger,
  calculateDamageThreat,
  calculateHealingThreat,
  calculateStateThreat,
  reduceThreat,
} from './combat-threat.ts';
import type { ThreatLedgerState } from './combat-threat.ts';

export type CombatThreatRole = 'player' | 'member' | 'summon' | 'enemy';

const MAX_THREAT_SCORE = 2_147_483_647;
/** 嘲讽将施法者仇恨抬升至同阵营最高竞争者的 120% 再加缓冲。 */
const TAUNT_OVERTAKE_PERCENT = 120;
/** 嘲讽基础缓冲按施法者 2 倍普攻（物+魔）与初始警戒基数取较大值。 */
const TAUNT_NORMAL_DAMAGE_MULTIPLIER = 2;
/** 脆皮主人正被追击时，召唤物登场抬升至主人分数的 115% 再加基础存在值，主动替主人接怪。 */
const SUMMON_PEEL_OWNER_PERCENT = 115;
/** 狮子吼重分配：攻击者保留旧分并加上 3 倍本次伤害，同阵营其他来源的旧分减半。 */
const REDISTRIBUTION_ATTACKER_DAMAGE_WEIGHT = 3;
const REDISTRIBUTION_RIVAL_SCORE_PERCENT = 50;
/** 存在仇恨基数 = 敌人等级 × 4 + 20，再按角色仇恨生成倍率缩放。 */
const PRESENCE_PER_ENEMY_LEVEL = 4;
const PRESENCE_FLAT_BASE = 20;

export interface CombatThreatActor extends Combatant {
  /** 仍处于活动角色阶段，包含同一动作链内等待死亡结算的零HP角色。 */
  active: boolean;
  level: number;
  sightRangeUnits: number;
  /** 当前玩家友方使用独立统计，本账本只记录设为true的角色。 */
  tracksThreat: boolean;
  /** 来源分类；世界适配层负责填充，缺省按玩家权重处理。 */
  role?: CombatThreatRole;
}

export interface CombatThreatPort {
  /** 返回地图中仍存在的角色；倒地角色可保留位置和阵营，但active为false。 */
  actor(id: string): CombatThreatActor | undefined;
  actors(): readonly CombatThreatActor[];
  currentTarget(ownerId: string): string | undefined;
  logicTick(): number;
  generationRate(sourceId: string): number;
  reductionRate(sourceId: string): number;
  normalDamage(sourceId: string): { physical: number; magic: number };
  tauntSource(ownerId: string): string | undefined;
  applyTaunt(sourceId: string, targetId: string): void;
  summonOwner?(summonId: string): string | undefined;
  isTank?(actorId: string): boolean;
  combatStarted?(ownerId: string): void;
}

export type CombatThreatSystemState = ThreatLedgerState;

/** 协调已结算效果与敌方账本；动作选择时机、HP写入、状态节点和时钟由宿主负责。 */
export class CombatThreatSystem {
  private readonly ledger = new ThreatLedger();
  private readonly port: CombatThreatPort;

  constructor(port: CombatThreatPort) { this.port = port; }

  /** 每次正数AddDamage在HP写入后调用，保留过量伤害和真正的伤害来源。 */
  damage(sourceId: string, targetId: string, damage: number): void {
    if (damage < 1) return;
    const source = this.port.actor(sourceId), target = this.port.actor(targetId);
    if (!source || !target || !combatStateCapabilities(target.states ?? []).canReceiveDamage) return;
    this.add(target, source, calculateDamageThreat({
      damage,
      rectangleDistanceUnits: attackDistance(source.position, source.bounds, target.position, target.bounds) - ATTACK_DISTANCE_BASE_UNITS,
      generationRate: this.port.generationRate(sourceId),
    }));
  }

  /** 仅动作治疗调用；实际HP变化由宿主在SetHealth之后读取，满血的零变化也要传入。 */
  heal(sourceId: string, targetId: string, actualHealing: number): void {
    const source = this.port.actor(sourceId), target = this.port.actor(targetId);
    if (!source || !target) return;
    const generationRate = this.port.generationRate(sourceId);
    for (const owner of this.port.actors()) {
      if (!owner.active || owner.team === target.team || this.port.currentTarget(owner.id) !== targetId) continue;
      this.add(owner, source, calculateHealingThreat({
        actualHealing,
        generationRate,
        rectangleDistanceUnits: attackDistance(source.position, source.bounds, owner.position, owner.bounds) - ATTACK_DISTANCE_BASE_UNITS,
      }));
    }
  }

  /** 调用方已确认直接动作状态成功；Buff附带状态与嘲讽不调用此方法。 */
  state(sourceId: string, targetId: string): void {
    const source = this.port.actor(sourceId), target = this.port.actor(targetId);
    if (!source || !target || source.team === target.team) return;
    this.add(target, source, calculateStateThreat({
      casterLevel: source.level,
      generationRate: this.port.generationRate(sourceId),
    }));
  }

  /** 狮子吼减益的攻击者命中后，按被击者已有账目重新分配同阵营来源的仇恨。 */
  redistributeAfterPhysicalHit(attackerId: string, targetId: string, damage: number): void {
    const attacker = this.port.actor(attackerId), owner = this.port.actor(targetId);
    if (!attacker || !owner) return;
    for (const entry of this.ledger.entries(targetId)) {
      const source = this.port.actor(entry.sourceId);
      if (!source || source.team !== attacker.team) continue;
      const amount = source.id === attackerId
        ? (entry.score + Math.imul(damage, REDISTRIBUTION_ATTACKER_DAMAGE_WEIGHT)) | 0
        : Math.trunc(Math.imul(entry.score, -REDISTRIBUTION_RIVAL_SCORE_PERCENT) / 100);
      this.add(owner, source, amount);
    }
  }

  /**
   * 主动/被动嘲讽：无视旧嘲讽来源门直接接管，将施法者仇恨抬升至同阵营最高竞争者 120% 之上并追加普攻缓冲，
   * 同步压低竞争者至 80%，再尝试施加有来源的 `taunted` 强制锁定状态。
   */
  taunt(sourceId: string, targetId: string): void {
    const source = this.port.actor(sourceId), target = this.port.actor(targetId);
    if (!source || !target || source.id === target.id || !target.tracksThreat) return;
    const normal = this.port.normalDamage(sourceId);
    const rawAttack = Math.max(0, (normal.physical + normal.magic) | 0);
    const baseBonus = Math.max(this.basePresence(target), rawAttack * TAUNT_NORMAL_DAMAGE_MULTIPLIER);
    const rate = Math.max(0, this.port.generationRate(sourceId));
    const scaledBonus = Math.trunc((baseBonus * rate) / 1000);
    const bonus = Math.max(0, reduceThreat(scaledBonus | 0, this.port.reductionRate(sourceId)));

    const existing = this.ledger.score(targetId, sourceId) ?? 0;
    const highestRival = this.ledger.highest(
      targetId,
      id => id !== sourceId && this.port.actor(id)?.team === source.team,
    ) ?? 0;
    const overtakeFloor = Math.trunc((Math.max(0, highestRival) * TAUNT_OVERTAKE_PERCENT) / 100) + bonus;
    const targetScore = Math.min(MAX_THREAT_SCORE, Math.max(Math.max(0, existing) + bonus, overtakeFloor));

    const tick = this.port.logicTick();
    if (!this.has(targetId, sourceId) || existing < targetScore) {
      if (targetScore > 0) this.ledger.raiseTo(targetId, sourceId, targetScore, tick);
      else this.ledger.add(targetId, sourceId, 0, tick);
      this.port.combatStarted?.(targetId);
    }
    this.ledger.clampCompetitors(targetId, sourceId, id => this.port.actor(id)?.team === source.team);
    this.port.applyTaunt(sourceId, targetId);
  }

  /**
   * 敌人发现一个来源时记录存在仇恨（按来源仇恨倍率缩放，前排坦克天然高于后排脆皮）；同一来源只加一次。
   * 召唤物不再无条件 120% 抢走主坦目标，仅当敌人当前正追击非坦克主人时抬升至 115%+ 替主人接怪。
   */
  notice(ownerId: string, sourceId: string): void {
    const owner = this.port.actor(ownerId), source = this.port.actor(sourceId);
    if (!owner || !source || !owner.tracksThreat) return;
    if (this.has(ownerId, sourceId)) return;
    const role = source.role ?? (source.team === 'hostile' ? 'enemy' : 'player');
    const presence = this.presence(owner, source, role);
    this.add(owner, source, presence);
    if (role === 'summon' && this.has(ownerId, sourceId)) {
      const ownerActorId = this.port.summonOwner?.(sourceId);
      if (ownerActorId && this.port.currentTarget(ownerId) === ownerActorId && !this.port.isTank?.(ownerActorId)) {
        const masterScore = Math.max(0, this.ledger.score(ownerId, ownerActorId) ?? 0);
        const peelScore = Math.min(
          MAX_THREAT_SCORE,
          Math.max(presence, Math.ceil((masterScore * SUMMON_PEEL_OWNER_PERCENT) / 100) + presence),
        );
        this.ledger.raiseTo(ownerId, sourceId, peelScore, this.port.logicTick());
      }
    }
  }

  /** 选敌决策：若处于有效嘲讽状态且嘲讽者合法可选，直接强制锁定嘲讽者；否则按 110% 规则选最高仇恨。 */
  select(ownerId: string, currentSourceId: string | undefined): string | undefined {
    const owner = this.port.actor(ownerId);
    if (!owner) return undefined;
    if (!owner.tracksThreat) return currentSourceId;
    const taunter = this.activeTauntSource(owner);
    if (taunter !== undefined) return taunter;
    return this.ledger.select(ownerId, currentSourceId, id => this.eligible(owner, id));
  }

  private activeTauntSource(owner: CombatThreatActor): string | undefined {
    const taunter = this.port.tauntSource(owner.id);
    return taunter !== undefined && this.eligible(owner, taunter) ? taunter : undefined;
  }

  private basePresence(owner: CombatThreatActor): number {
    return Math.max(1, (owner.level * PRESENCE_PER_ENEMY_LEVEL + PRESENCE_FLAT_BASE) | 0);
  }

  private presence(owner: CombatThreatActor, source: CombatThreatActor, role: CombatThreatRole): number {
    const base = this.basePresence(owner);
    if (role === 'summon' || role === 'enemy') return base;
    const rate = Math.max(0, this.port.generationRate(source.id));
    return Math.max(1, Math.trunc((base * rate) / 1000));
  }

  private eligible(owner: CombatThreatActor, sourceId: string): boolean {
    const source = this.port.actor(sourceId);
    return !!source?.active && source.team !== owner.team && combatStateCapabilities(source.states ?? []).canTarget;
  }

  get active(): boolean { return this.ledger.hasEntries; }
  has(ownerId: string, sourceId: string): boolean { return this.ledger.score(ownerId, sourceId) !== undefined; }
  clearOwner(ownerId: string): void { this.ledger.clearOwner(ownerId); }
  removeActor(actorId: string): void { this.ledger.removeActor(actorId); }
  clear(): void { this.ledger.clear(); }

  /** 由共用资源脉冲在恢复之后调用：当前目标与视距内单位温和折旧，视距外非当前目标加速衰减。 */
  decay(): void {
    this.ledger.decay((ownerId, sourceId) => {
      if (this.port.currentTarget(ownerId) === sourceId) return false;
      const owner = this.port.actor(ownerId), source = this.port.actor(sourceId);
      return !!owner && !!source && attackDistance(owner.position, owner.bounds, source.position, source.bounds) > owner.sightRangeUnits;
    });
  }

  captureState(): CombatThreatSystemState { return this.ledger.captureState(); }
  restoreState(state: CombatThreatSystemState): void { this.ledger.restoreState(state); }

  private add(owner: CombatThreatActor, source: CombatThreatActor, amount: number): void {
    if (!owner.tracksThreat) return;
    const allowedSourceId = this.activeTauntSource(owner);
    if (allowedSourceId !== undefined && allowedSourceId !== source.id) return;
    const sourceReductionRate = this.port.reductionRate(source.id);
    if (this.ledger.add(owner.id, source.id, amount, this.port.logicTick(), {
      allowedSourceId,
      sourceReductionRate,
    })) this.port.combatStarted?.(owner.id);
  }
}
