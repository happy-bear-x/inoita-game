export const THREAT_CAPACITY = 256;

export const TANK_THREAT_RATE_THRESHOLD = 1500;

export const REMOTE_THREAT_RANGE_UNITS = 6;
const REMOTE_DAMAGE_THREAT_PERCENT = 80;
const NEARBY_DAMAGE_THREAT_PERCENT = 100;
const REMOTE_HEALING_THREAT_WEIGHT = 18;
const NEARBY_HEALING_THREAT_WEIGHT = 25;
const HEALING_THREAT_DIVISOR = 100_000;
const STATE_THREAT_PER_LEVEL = 12;
const STATE_THREAT_DIVISOR = 1_000;
const THREAT_SWITCH_PERCENT = 110;
const TAUNT_RIVAL_CEILING_PERCENT = 80;
const IN_SIGHT_DECAY_KEEP_PERCENT = 88;
const DECAY_FLAT_PENALTY = 10;

const CLASS_BASE_THREAT_RATE: Readonly<Record<string, number>> = {
  'dark-knight': 1600,
  warrior: 1300,
  lancer: 1300,
  priest: 1000,
  assassin: 800,
  ranger: 700,
  warlock: 700,
};
const SHIELD_THREAT_BONUS = 500;
const PLATE_THREAT_BONUS = 200;
const TANK_STANCE_THREAT_BONUS = 400;

export interface MemberThreatProfileInput {
  classId: string;
  offhandShield: boolean;
  armorKind: string;
  hasTankStance: boolean;
}

export function baseMemberThreatGenerationRate(input: MemberThreatProfileInput): number {
  const base = CLASS_BASE_THREAT_RATE[input.classId] ?? 1000;
  return (
    base +
    (input.offhandShield ? SHIELD_THREAT_BONUS : 0) +
    (input.armorKind === 'plate' ? PLATE_THREAT_BONUS : 0) +
    (input.hasTankStance ? TANK_STANCE_THREAT_BONUS : 0)
  );
}

interface ThreatEntry {
  ownerId: string;
  sourceId: string;
  score: number;
  updatedTick: number;
}

export interface ThreatLedgerState { entries: ThreatEntry[]; }

interface ThreatAdditionRules {
  sourceReductionRate?: number;
  allowedSourceId?: string;
}

interface ThreatRate { generationRate?: number; }
interface DamageThreatInput extends ThreatRate { damage: number; rectangleDistanceUnits: number; }
interface HealingThreatInput extends ThreatRate { actualHealing: number; rectangleDistanceUnits: number; }
interface StateThreatInput extends ThreatRate { casterLevel: number; }

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

function integer(value: number, name: string): number {
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX)
    throw new Error(`${name}必须是32位有符号整数`);
  return value;
}

function distance(value: number): number {
  if (integer(value, '矩形距离') < 0) throw new Error('矩形距离必须非负');
  return value;
}

function actorId(value: string): void {
  if (typeof value !== 'string' || !value.length) throw new Error('仇恨角色标识不能为空');
}

function logicTick(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('仇恨更新时间必须是非负安全整数');
}

function generationRate(value = 1000): number { return Math.max(0, integer(value, '仇恨生成倍率')); }
function divide(value: number, divisor: number): number { return Math.trunc(value / divisor) || 0; }

export function reduceThreat(amount: number, reductionRate = 0): number {
  integer(amount, '仇恨增量'); integer(reductionRate, '仇恨减率');
  return reductionRate > 0 ? (amount - divide(Math.imul(amount, reductionRate), 1000)) | 0 : amount;
}

export function calculateDamageThreat(input: DamageThreatInput): number {
  const damage = integer(input.damage, '伤害'), range = distance(input.rectangleDistanceUnits);
  const rate = generationRate(input.generationRate);
  if (damage < 1) return 0;
  const percent = range > REMOTE_THREAT_RANGE_UNITS ? REMOTE_DAMAGE_THREAT_PERCENT : NEARBY_DAMAGE_THREAT_PERCENT;
  const adjusted = divide(Math.imul(damage, percent), 100);
  return divide(Math.imul(adjusted, rate), 1000);
}

export function calculateHealingThreat(input: HealingThreatInput): number {
  const healing = integer(input.actualHealing, '实际治疗量'), range = distance(input.rectangleDistanceUnits);
  const weight = range > REMOTE_THREAT_RANGE_UNITS ? REMOTE_HEALING_THREAT_WEIGHT : NEARBY_HEALING_THREAT_WEIGHT;
  return divide(Math.imul(Math.imul(healing, weight), generationRate(input.generationRate)), HEALING_THREAT_DIVISOR);
}

export function calculateStateThreat(input: StateThreatInput): number {
  const level = integer(input.casterLevel, '施法者等级');
  if (level < 0) throw new Error('施法者等级必须非负');
  return divide(Math.imul(Math.imul(level, STATE_THREAT_PER_LEVEL), generationRate(input.generationRate)), STATE_THREAT_DIVISOR);
}

export class ThreatLedger {
  private records: ThreatEntry[] = [];
  private readonly index = new Map<string, Map<string, ThreatEntry>>();

  add(ownerId: string, sourceId: string, amount: number, tick: number, rules: ThreatAdditionRules = {}): boolean {
    actorId(ownerId); actorId(sourceId); integer(amount, '仇恨增量'); logicTick(tick);
    if (rules.allowedSourceId !== undefined && rules.allowedSourceId !== sourceId) return false;
    const increment = reduceThreat(amount, rules.sourceReductionRate);
    const entry = this.ensureEntry(ownerId, sourceId, tick);
    entry.score = (entry.score + increment) | 0;
    entry.updatedTick = tick;
    return true;
  }

  highest(ownerId: string, isEligible: (sourceId: string) => boolean): number | undefined {
    let maximum: number | undefined;
    const owner = this.index.get(ownerId);
    if (owner) for (const entry of owner.values())
      if (isEligible(entry.sourceId) && (maximum === undefined || entry.score > maximum)) maximum = entry.score;
    return maximum;
  }

  raiseTo(ownerId: string, sourceId: string, floor: number, tick: number): boolean {
    actorId(ownerId); actorId(sourceId); integer(floor, '仇恨下限'); logicTick(tick);
    if (floor < 0) throw new Error('仇恨下限必须非负');
    let entry = this.index.get(ownerId)?.get(sourceId);
    if (entry && entry.score >= floor) return false;
    if (!entry) entry = this.ensureEntry(ownerId, sourceId, tick);
    entry.score = floor; entry.updatedTick = tick;
    return true;
  }

  score(ownerId: string, sourceId: string): number | undefined {
    return this.index.get(ownerId)?.get(sourceId)?.score;
  }

  entries(ownerId?: string): Readonly<ThreatEntry>[] {
    const source = ownerId === undefined ? this.records : [...(this.index.get(ownerId)?.values() ?? [])];
    return source.map(entry => ({ ...entry }));
  }

  get hasEntries(): boolean { return this.records.length > 0; }
  clearOwner(ownerId: string): void { this.removeWhere(entry => entry.ownerId === ownerId); }
  removeActor(id: string): void { this.removeWhere(entry => entry.ownerId === id || entry.sourceId === id); }
  clear(): void { this.records = []; this.index.clear(); }

  decay(isBeyondSight: (ownerId: string, sourceId: string) => boolean): void {
    for (let index = 0; index < this.records.length;) {
      const entry = this.records[index]!;
      if (isBeyondSight(entry.ownerId, entry.sourceId)) {
        entry.score = (entry.score >> 1) - DECAY_FLAT_PENALTY;
      } else if (entry.score > 1) {
        entry.score = Math.max(1, divide(Math.imul(entry.score, IN_SIGHT_DECAY_KEEP_PERCENT), 100));
      }
      if (entry.score < 1) this.removeAt(index);
      else index++;
    }
  }

  select(ownerId: string, currentSourceId: string | undefined, isEligible: (sourceId: string) => boolean): string | undefined {
    let maximum: ThreatEntry | undefined;
    const owner = this.index.get(ownerId);
    if (owner) for (const entry of owner.values()) {
      if (!isEligible(entry.sourceId)) continue;
      if (!maximum || entry.score > maximum.score) maximum = entry;
    }
    if (!maximum) return currentSourceId;
    const current = currentSourceId === undefined ? undefined : this.score(ownerId, currentSourceId);
    if (current !== undefined && maximum.score < divide(Math.imul(current, THREAT_SWITCH_PERCENT), 100)) return currentSourceId;
    return maximum.sourceId;
  }

  clampCompetitors(ownerId: string, casterId: string, isSameCasterFaction: (sourceId: string) => boolean): boolean {
    const casterScore = this.score(ownerId, casterId);
    if (casterScore === undefined) return false;
    const ceiling = divide(Math.imul(casterScore, TAUNT_RIVAL_CEILING_PERCENT), 100);
    const owner = this.index.get(ownerId);
    if (owner) for (const entry of owner.values())
      if (entry.sourceId !== casterId && entry.score > ceiling && isSameCasterFaction(entry.sourceId))
        entry.score = ceiling;
    return true;
  }

  captureState(): ThreatLedgerState { return { entries: this.records.map(entry => ({ ...entry })) }; }

  restoreState(state: ThreatLedgerState): void {
    if (!Array.isArray(state.entries) || state.entries.length > THREAT_CAPACITY) throw new Error('仇恨快照超过全局容量');
    const restored: ThreatEntry[] = [];
    for (const entry of state.entries) {
      actorId(entry.ownerId); actorId(entry.sourceId); integer(entry.score, '仇恨分数'); logicTick(entry.updatedTick);
      if (restored.some(previous => previous.ownerId === entry.ownerId && previous.sourceId === entry.sourceId))
        throw new Error('仇恨快照包含重复来源');
      restored.push({ ownerId: entry.ownerId, sourceId: entry.sourceId, score: entry.score, updatedTick: entry.updatedTick });
    }
    this.records = restored; this.index.clear();
    for (const entry of restored) {
      let owner = this.index.get(entry.ownerId);
      if (!owner) { owner = new Map(); this.index.set(entry.ownerId, owner); }
      owner.set(entry.sourceId, entry);
    }
  }

  private ensureEntry(ownerId: string, sourceId: string, tick: number): ThreatEntry {
    let owner = this.index.get(ownerId);
    const existing = owner?.get(sourceId);
    if (existing) return existing;
    if (this.records.length === THREAT_CAPACITY) {
      let oldest = 0;
      for (let index = 1; index < this.records.length; index++)
        if (this.records[index].updatedTick < this.records[oldest].updatedTick) oldest = index;
      this.removeAt(oldest);
      owner = this.index.get(ownerId);
    }
    const entry = { ownerId, sourceId, score: 0, updatedTick: tick };
    this.records.push(entry);
    if (!owner) { owner = new Map(); this.index.set(ownerId, owner); }
    owner.set(sourceId, entry);
    return entry;
  }

  private removeWhere(predicate: (entry: ThreatEntry) => boolean): void {
    for (let index = 0; index < this.records.length;)
      if (predicate(this.records[index])) this.removeAt(index); else index++;
  }

  private removeAt(index: number): void {
    const removed = this.records[index]!;
    const owner = this.index.get(removed.ownerId);
    owner?.delete(removed.sourceId);
    if (owner && owner.size === 0) this.index.delete(removed.ownerId);
    const last = this.records.pop()!;
    if (index < this.records.length) this.records[index] = last;
  }
}
