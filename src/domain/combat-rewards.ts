import type { EnemyDefinition } from './battle.ts';
import type { CharacterStatsCatalog } from './character-stats.ts';
import { calculateEnemy } from './enemy-stats.ts';
import type { DropCatalog, DropModifiers, DropReward, PityConfig, QuestDropRequirement } from './drops.ts';
import { breakableKindOf, firstBossGuarantee, rollBreakableLoot, rollEnemyLoot, rollQuestDrops, rollReservedDrops, specialDropEligibility } from './drops.ts';
import type { LootPityConfig, PityEligibility } from './loot-pity.ts';

interface CombatRewardPity {
  takeBossFirstDefeat(enemyId: string): boolean;
  equipmentBonus(ownerId: string, config: LootPityConfig): number;
  uniqueBonus(ownerId: string, config: LootPityConfig): number;
  epicBonus(ownerId: string, config: LootPityConfig): number;
  uniqueGuaranteed(ownerId: string, config: LootPityConfig, points?: number): boolean;
  epicGuaranteed(ownerId: string, config: LootPityConfig, points?: number): boolean;
}

interface CombatRewardMember {
  id: string;
  level: number;
}

export interface CombatRewardInput {
  enemy: EnemyDefinition;
  hasSpawn: boolean;
  pressureMode?: boolean;
  oneTime?: boolean;
  enemyLevel: number;
  elite: boolean;
  heroLevel: number;
  map: string;
  x: number;
  y: number;
  lootLevel?: number;
  partySize: number;
  earnsExperience: boolean;
  party: readonly CombatRewardMember[];
  modifiers?: DropModifiers;
  itemChance?: number;
  drops: DropCatalog;
  stats: CharacterStatsCatalog;
  random: () => number;
  questRequirements: readonly (readonly QuestDropRequirement[])[];
  pity: CombatRewardPity;
  reserved: {
    misses: number;
    claimed: ReadonlySet<string>;
    pending: ReadonlySet<string>;
  };
}

interface CombatRewardOwnerGroup {
  ownerId: string;
  slot: number;
  rewards: DropReward[];
}

interface CombatRewardBreakable {
  rewards: DropReward[];
  enemies: string[];
}

interface CombatRewardPityRecord {
  ownerId: string;
  equipment: boolean;
  bestRarity: number;
  eligibility: PityEligibility;
  points: number;
}

export interface CombatRewardSettlement {
  experience: number;
  isBreakable: boolean;
  breakable?: CombatRewardBreakable;
  owners: CombatRewardOwnerGroup[];
  reserved: DropReward[];
  quest: DropReward[];
  pityRecords: CombatRewardPityRecord[];
  reservedUnlockMisses: number;
}

export function settleCombatRewards(input: CombatRewardInput): CombatRewardSettlement {
  const { enemy, drops, stats, random, pity } = input;
  const breakable = breakableKindOf(enemy.id);
  const rule = drops.enemies[enemy.id];
  const settlement: CombatRewardSettlement = {
    experience: breakable || !input.earnsExperience ? 0 : calculateEnemy(enemy, {
      level: input.enemyLevel, elite: input.elite,
      partySize: Math.max(1, input.partySize), playerLevel: input.heroLevel,
    }).experience,
    isBreakable: !!breakable,
    owners: [], reserved: [], quest: [], pityRecords: [],
    reservedUnlockMisses: input.reserved.misses,
  };
  if (!input.hasSpawn && !input.pressureMode) return settlement;

  const lootLevel = input.lootLevel ?? 0;
  if (breakable) {
    const level = lootLevel > 0 ? lootLevel : input.heroLevel;
    const rolled = rollBreakableLoot(drops, stats, breakable, level, input.heroLevel, random, input.modifiers ?? {});
    settlement.breakable = { rewards: rolled.rewards, enemies: rolled.enemies };
  } else if (rule && !rule.noNormalDrops) {
    const chapterLevel = input.enemyLevel;
    const threat = rule.threat === 'boss' ? 'boss' : rule.threat === 'elite' || rule.paidDropEligible ? 'elite' : 'normal';
    const points = threat === 'boss' ? 2 : threat === 'elite' ? 1 : 0;
    const firstBoss = (rule.threat === 'boss' || (threat === 'elite' && input.oneTime)) ? pity.takeBossFirstDefeat(enemy.id) : false;
    const pityConfig: PityConfig | undefined = drops.pity;
    input.party.forEach((member, slot) => {
      const eligibility = specialDropEligibility(drops, input.heroLevel, input.enemyLevel, chapterLevel);
      const guarantee = firstBossGuarantee(pityConfig, firstBoss);
      const equipmentBonus = slot === 0 ? guarantee.equipmentBonus || (pityConfig ? pity.equipmentBonus('player', pityConfig) : 0) : 0;
      const uniqueBonus = slot === 0 && points && eligibility.withinWindow && eligibility.unique && pityConfig ? pity.uniqueBonus('player', pityConfig) : 0;
      const epicBonus = slot === 0 && points && eligibility.withinWindow && eligibility.epic && pityConfig ? pity.epicBonus('player', pityConfig) : 0;
      const uniqueGuarantee = slot === 0 && eligibility.unique && (firstBoss || !!(points && eligibility.withinWindow && pityConfig && pity.uniqueGuaranteed('player', pityConfig, points)));
      const epicGuarantee = slot === 0 && !!(points && eligibility.withinWindow && eligibility.epic && pityConfig && pity.epicGuaranteed('player', pityConfig, points));
      const rolled = rollEnemyLoot(drops, stats, enemy.id, member.level, chapterLevel, random,
        input.modifiers ?? {}, {
        equipmentBonus, uniqueBonus, uniqueGuarantee, epicBonus, epicGuarantee,
        minRarity: threat === 'boss' ? 2 : guarantee.minRarity, itemChance: input.itemChance, sourceLevel: input.enemyLevel, firstDefeat: slot === 0 && firstBoss,
      });
      if (slot > 0) rolled.rewards = rolled.rewards.filter(reward => reward.kind !== 'item' || !reward.roll);
      const equipment = rolled.rewards.filter(reward => reward.kind === 'item' && !!reward.roll);
      const bestRarity = equipment.reduce((best, reward) =>
        Math.max(best, reward.kind === 'item' && reward.roll ? reward.roll.rarity : 0), 0);
      settlement.owners.push({ ownerId: member.id, slot, rewards: rolled.rewards });
      if (slot === 0) settlement.pityRecords.push({
        ownerId: 'player', equipment: equipment.length > 0, bestRarity, eligibility, points,
      });
    });
    const reservedSource = rule.threat === 'boss' ? 'boss'
      : rule.threat === 'elite' || rule.paidDropEligible ? 'elite' : undefined;
    if (reservedSource && drops.reservedDrops) {
      const reserved = rollReservedDrops(drops, stats, {
        source: reservedSource, heroLevel: input.heroLevel, sourceLevel: input.enemyLevel,
        pending: input.reserved.pending, claimed: input.reserved.claimed,
        unlockMisses: input.reserved.misses, random,
      });
      settlement.reserved = reserved.rewards;
      settlement.reservedUnlockMisses = reserved.unlockMisses;
    }
  }
  settlement.quest = rollQuestDrops(drops, enemy.id, input.questRequirements, random);
  return settlement;
}
