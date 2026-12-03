export const RARITY_UNIQUE = 3;
export const RARITY_EPIC = 4;

interface PityCounters {
  equipmentMisses: number;
  uniqueMisses: number;
  epicMisses: number;
}

export interface LootPityState {
  version: 2;
  members: [string, PityCounters][];
  chests: [string, PityCounters][];
  bossDefeats: string[];
}

/** 掉率/保底加值的单位都是 1/10000；stepPermille 这个名字是历史遗留。 */
interface PityRate {
  stepPermille: number;
  capPermille: number;
}

export interface LootPityConfig {
  equipment: PityRate;
  unique: PityRate & { guaranteeAfter: number };
  epic: PityRate & { guaranteeAfter: number };
  levelWindow: number;
}

export interface PityEligibility {
  withinWindow: boolean;
  unique: boolean;
  epic: boolean;
}

const EMPTY = (): PityCounters => ({ equipmentMisses: 0, uniqueMisses: 0, epicMisses: 0 });
const clone = (value: PityCounters): PityCounters => ({ ...value });

export class LootPity {
  private readonly members = new Map<string, PityCounters>();
  private readonly chests = new Map<string, PityCounters>();
  private readonly bossDefeats = new Set<string>();

  counters(ownerId: string): PityCounters {
    let value = this.members.get(ownerId);
    if (!value) {
      value = EMPTY();
      this.members.set(ownerId, value);
    }
    return value;
  }

  chestCounters(key: string): PityCounters {
    let value = this.chests.get(key);
    if (!value) {
      value = EMPTY();
      this.chests.set(key, value);
    }
    return value;
  }

  equipmentBonus(ownerId: string, config: LootPityConfig): number {
    return Math.min(this.counters(ownerId).equipmentMisses * config.equipment.stepPermille, config.equipment.capPermille);
  }

  uniqueBonus(ownerId: string, config: LootPityConfig): number {
    return Math.min(this.counters(ownerId).uniqueMisses * config.unique.stepPermille, config.unique.capPermille);
  }

  epicBonus(ownerId: string, config: LootPityConfig): number {
    return Math.min(this.counters(ownerId).epicMisses * config.epic.stepPermille, config.epic.capPermille);
  }

  uniqueGuaranteed(ownerId: string, config: LootPityConfig, points = 1): boolean {
    return this.counters(ownerId).uniqueMisses + points >= config.unique.guaranteeAfter;
  }

  epicGuaranteed(ownerId: string, config: LootPityConfig, points = 1): boolean {
    return this.counters(ownerId).epicMisses + points >= config.epic.guaranteeAfter;
  }

  chestEquipmentBonus(key: string, config: LootPityConfig): number {
    return Math.min(this.chestCounters(key).equipmentMisses * config.equipment.stepPermille, config.equipment.capPermille);
  }

  recordEnemy(ownerId: string, result: { equipment: boolean; bestRarity?: number }, eligibility: PityEligibility, points = 1): void {
    if (!eligibility.withinWindow) return;
    const counters = this.counters(ownerId);
    if (result.equipment) counters.equipmentMisses = 0;
    else counters.equipmentMisses += 1;
    if ((result.bestRarity ?? 0) >= RARITY_UNIQUE) counters.uniqueMisses = 0;
    else if (eligibility.unique) counters.uniqueMisses += points;
    if ((result.bestRarity ?? 0) >= RARITY_EPIC) counters.epicMisses = 0;
    else if (eligibility.epic) counters.epicMisses += points;
  }

  recordChest(key: string, result: { equipment: boolean }): void {
    const counters = this.chestCounters(key);
    counters.equipmentMisses = result.equipment ? 0 : counters.equipmentMisses + 1;
  }

  takeBossFirstDefeat(enemyId: string): boolean {
    if (this.bossDefeats.has(enemyId)) return false;
    this.bossDefeats.add(enemyId);
    return true;
  }

  bossDefeated(enemyId: string): boolean {
    return this.bossDefeats.has(enemyId);
  }

  removeMember(ownerId: string): void {
    this.members.delete(ownerId);
  }

  captureState(): LootPityState {
    return {
      version: 2,
      members: [...this.members].map(([id, value]) => [id, clone(value)]),
      chests: [...this.chests].map(([id, value]) => [id, clone(value)]),
      bossDefeats: [...this.bossDefeats].sort(),
    };
  }

  restoreState(state: LootPityState): void {
    if (state?.version !== 2 || !Array.isArray(state.members) || !Array.isArray(state.chests)
      || !Array.isArray(state.bossDefeats)) throw new Error('掉落保底状态无效');
    const valid = (counter: PityCounters) => counter && Number.isSafeInteger(counter.equipmentMisses)
      && counter.equipmentMisses >= 0 && Number.isSafeInteger(counter.uniqueMisses) && counter.uniqueMisses >= 0
      && Number.isSafeInteger(counter.epicMisses) && counter.epicMisses >= 0;
    if (!state.members.every(([, counter]) => valid(counter)) || !state.chests.every(([, counter]) => valid(counter)))
      throw new Error('掉落保底计数无效');
    this.members.clear();
    this.chests.clear();
    this.bossDefeats.clear();
    for (const [id, value] of state.members) this.members.set(id, clone(value));
    for (const [id, value] of state.chests) this.chests.set(id, clone(value));
    for (const id of state.bossDefeats) this.bossDefeats.add(id);
  }
}
