import { boundedHealth, type TargetStatus } from './status-hud.ts';
import { calculateEnemy, enemyPartySize, type EnemySnapshot } from './enemy-stats.ts';
import type { PlacedEnemy, EnemyDefinition } from './battle.ts';
import type { Point } from './navigation.ts';

/** 存档里的名册条目：位置是保存瞬间的场上坐标，恢复时成为新的落位点。 */
export interface SavedPlacedEnemy extends Omit<PlacedEnemy, 'spawn'> {
  x: number;
  y: number;
}

export interface EnemyRosterState {
  enemies: SavedPlacedEnemy[];
  sequence: number;
  partySize: number;
}

type CalculatedEnemyStats = ReturnType<typeof calculateEnemy>;

interface EnemyStatsEntry {
  definition: EnemyDefinition;
  level: number | undefined;
  elite: boolean | undefined;
  partySize: number;
  playerLevel: number;
  sceneLevel: number;
  overrideMaxHealth: number | undefined;
  summonedStats: PlacedEnemy['summonedStats'];
  stats: CalculatedEnemyStats;
}

interface EnemyLimitsEntry {
  definition: EnemyDefinition;
  level: number | undefined;
  elite: boolean | undefined;
  partySize: number;
  overrideMaxHealth: number | undefined;
  summonedStats: PlacedEnemy['summonedStats'];
  maxHealth: number;
  maxMana: number;
}

interface EnemySnapshotEntry {
  stats: EnemyStatsEntry;
  health: number;
  mana: number;
  snapshot: Readonly<EnemySnapshot>;
}

export class EnemyRoster {
  enemies: PlacedEnemy[] = [];
  private readonly byKey = new Map<string, PlacedEnemy>();
  private readonly zeroHealth = new Set<string>();
  private readonly statsCache = new Map<string, EnemyStatsEntry>();
  private readonly limitsCache = new Map<string, EnemyLimitsEntry>();
  private readonly snapshotCache = new Map<string, EnemySnapshotEntry>();
  private enemySeq = 0;
  private currentPartySize = 1;
  private enemyListeners = new Set<() => void>();
  get partySize(): number { return this.currentPartySize; }
  /** 捕获名册；位置解析器返回实时坐标，缺省时用落位点。 */
  captureState(positionOf: (key: string) => Point | undefined = () => undefined): EnemyRosterState {
    return {
      enemies: this.enemies.map(enemy => {
        const { spawn, ...rest } = structuredClone(enemy);
        const position = positionOf(enemy.key) ?? spawn;
        return { ...rest, x: position.x, y: position.y };
      }),
      sequence: this.enemySeq,
      partySize: this.currentPartySize,
    };
  }
  restoreState(state: EnemyRosterState): void {
    this.enemies = structuredClone(state.enemies).map(({ x, y, ...rest }) => ({ ...rest, spawn: { x, y } }));
    this.enemySeq = state.sequence; this.currentPartySize = state.partySize;
    this.rebuildIndex(); this.clearCaches();
    this.zeroHealth.clear();
    for (const enemy of this.enemies) if (enemy.health === 0) this.zeroHealth.add(enemy.key);
    this.notifyEnemies();
  }
  subscribeEnemies(listener: () => void): () => void { this.enemyListeners.add(listener); return () => { this.enemyListeners.delete(listener); }; }
  private notifyEnemies(): void { for (const listener of this.enemyListeners) listener(); }
  private rebuildIndex(): void {
    this.byKey.clear();
    for (const enemy of this.enemies) this.byKey.set(enemy.key, enemy);
  }
  private forgetCaches(key: string): void {
    this.statsCache.delete(key); this.limitsCache.delete(key); this.snapshotCache.delete(key);
  }
  private clearCaches(): void {
    this.statsCache.clear(); this.limitsCache.clear(); this.snapshotCache.clear();
  }
  private trackZeroHealth(key: string, health: number | undefined): void {
    if (health === 0) this.zeroHealth.add(key); else this.zeroHealth.delete(key);
  }
  enemy(key: string): PlacedEnemy | undefined { return this.byKey.get(key); }
  placeEnemy(enemyId: string, x: number, y: number): PlacedEnemy {
    const placed: PlacedEnemy = { key: `enemy-${++this.enemySeq}`, enemyId, spawn: { x, y } };
    this.forgetCaches(placed.key);
    this.enemies.push(placed); this.byKey.set(placed.key, placed); this.notifyEnemies(); return placed;
  }
  restoreEnemy(placed: PlacedEnemy): void {
    if (this.byKey.has(placed.key)) return;
    const stored = { ...placed };
    this.forgetCaches(stored.key);
    this.enemies.push(stored); this.byKey.set(stored.key, stored);
    this.trackZeroHealth(stored.key, stored.health);
    this.notifyEnemies();
  }
  removeEnemy(key: string): void {
    this.zeroHealth.delete(key);
    if (!this.byKey.has(key)) return;
    this.byKey.delete(key); this.forgetCaches(key);
    this.enemies = this.enemies.filter(enemy => enemy.key !== key); this.notifyEnemies();
  }
  private stableStats(key: string, definition: EnemyDefinition, placed: PlacedEnemy, playerLevel: number, sceneLevel: number): EnemyStatsEntry {
    const cached = this.statsCache.get(key);
    if (cached && cached.definition === definition && cached.level === placed.level && cached.elite === placed.elite &&
      cached.partySize === this.partySize && cached.playerLevel === playerLevel && cached.sceneLevel === sceneLevel &&
      cached.overrideMaxHealth === placed.overrideMaxHealth && cached.summonedStats === placed.summonedStats) return cached;
    const calculated = calculateEnemy(definition, { level: placed.level, elite: placed.elite, partySize: this.partySize, playerLevel, sceneLevel });
    const withSummon = placed.summonedStats ? { ...calculated, ...placed.summonedStats } : calculated;
    const stats = placed.overrideMaxHealth !== undefined
      ? Object.freeze({ ...withSummon, maxHealth: placed.overrideMaxHealth })
      : (placed.summonedStats ? Object.freeze(withSummon) : calculated);
    const entry: EnemyStatsEntry = {
      definition, level: placed.level, elite: placed.elite, partySize: this.partySize,
      playerLevel, sceneLevel, overrideMaxHealth: placed.overrideMaxHealth, summonedStats: placed.summonedStats, stats
    };
    this.statsCache.set(key, entry); return entry;
  }
  private healthLimits(key: string, definition: EnemyDefinition, placed: PlacedEnemy): EnemyLimitsEntry {
    const cached = this.limitsCache.get(key);
    if (cached && cached.definition === definition && cached.level === placed.level && cached.elite === placed.elite &&
      cached.partySize === this.partySize && cached.overrideMaxHealth === placed.overrideMaxHealth &&
      cached.summonedStats === placed.summonedStats) return cached;
    const calculated = calculateEnemy(definition, { level: placed.level, elite: placed.elite, partySize: this.partySize });
    const entry: EnemyLimitsEntry = {
      definition, level: placed.level, elite: placed.elite, partySize: this.partySize,
      overrideMaxHealth: placed.overrideMaxHealth, summonedStats: placed.summonedStats,
      maxHealth: placed.overrideMaxHealth ?? placed.summonedStats?.maxHealth ?? calculated.maxHealth, maxMana: calculated.maxMana
    };
    this.limitsCache.set(key, entry); return entry;
  }
  enemySnapshot(key: string, definition: EnemyDefinition, playerLevel = 1, sceneLevel = 1): Readonly<EnemySnapshot> | undefined {
    const placed = this.byKey.get(key);
    if (!placed || placed.enemyId !== definition.id) return;
    const stable = this.stableStats(key, definition, placed, playerLevel, sceneLevel);
    const health = boundedHealth(placed.health ?? stable.stats.maxHealth, stable.stats.maxHealth);
    const mana = boundedHealth(placed.mana ?? stable.stats.maxMana, stable.stats.maxMana);
    const cached = this.snapshotCache.get(key);
    if (cached?.stats === stable && cached.health === health && cached.mana === mana) return cached.snapshot;
    const snapshot = Object.freeze({ ...stable.stats, id: key, name: definition.name, health, mana });
    this.snapshotCache.set(key, { stats: stable, health, mana, snapshot }); return snapshot;
  }
  enemyStatus(key: string, definition: EnemyDefinition, sceneLevel = 1): TargetStatus | undefined {
    const snapshot = this.enemySnapshot(key, definition, 1, sceneLevel);
    if (!snapshot) return;
    const { id, name, level, sceneLevel: usesSceneLevel, health, maxHealth } = snapshot;
    return { id, name, level, sceneLevel: usesSceneLevel, health, maxHealth, specialRank: definition.specialRank ?? 0 };
  }
  hasZeroHealth(key: string): boolean {
    return this.zeroHealth.has(key);
  }
  setEnemyHealth(key: string, value: number, definition: EnemyDefinition): void {
    const placed = this.byKey.get(key);
    if (!placed || placed.enemyId !== definition.id) return;
    const limits = this.healthLimits(key, definition, placed);
    const health = boundedHealth(value, limits.maxHealth);
    if (health === boundedHealth(placed.health ?? limits.maxHealth, limits.maxHealth)) { this.trackZeroHealth(key, health); return; }
    placed.health = health; this.trackZeroHealth(key, health); this.notifyEnemies();
  }
  setEnemyMaxHealthOverride(key: string, maxHealth: number | undefined, definition: EnemyDefinition): void {
    const placed = this.byKey.get(key);
    if (!placed || placed.enemyId !== definition.id) return;
    placed.overrideMaxHealth = maxHealth === undefined ? undefined : Math.max(1, Math.trunc(maxHealth));
    this.forgetCaches(key);
    if (!this.zeroHealth.has(key)) {
      const limits = this.healthLimits(key, definition, placed);
      placed.health = limits.maxHealth;
      this.trackZeroHealth(key, placed.health);
    }
    this.notifyEnemies();
  }
  setEnemyMana(key: string, value: number, definition: EnemyDefinition): void {
    const placed = this.byKey.get(key);
    if (!placed || placed.enemyId !== definition.id) return;
    const limits = this.healthLimits(key, definition, placed);
    const mana = boundedHealth(value, limits.maxMana);
    if (mana === boundedHealth(placed.mana ?? limits.maxMana, limits.maxMana)) return;
    placed.mana = mana; this.notifyEnemies();
  }
  setPartySize(size: number, definitions: readonly EnemyDefinition[]): void {
    enemyPartySize(size); if (size === this.partySize) return;
    const changes = this.enemies.map(placed => {
      const definition = definitions.find(enemy => enemy.id === placed.enemyId);
      if (!definition) throw new Error(`怪物内容缺失：${placed.enemyId}`);
      const before = this.enemySnapshot(placed.key, definition)!;
      const after = calculateEnemy(definition, { level: placed.level, elite: placed.elite, partySize: size });
      const maxHealth = placed.overrideMaxHealth ?? placed.summonedStats?.maxHealth ?? after.maxHealth;
      const minimumHealth = before.health > 0 ? 1 : 0;
      return {
        placed, health: placed.health === undefined ? undefined :
          Math.max(minimumHealth, Math.trunc(before.health * maxHealth / before.maxHealth))
      };
    });
    this.currentPartySize = size; this.clearCaches();
    for (const { placed, health } of changes) { placed.health = health; this.trackZeroHealth(placed.key, health); }
    this.notifyEnemies();
  }
}
