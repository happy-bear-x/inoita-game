import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  parseDrops, rollReservedDrops, specialDropEligibility,
  type DropCatalog, type ReservedDropConfig
} from '../src/domain/drops.ts';
import type { CharacterStatsCatalog } from '../src/domain/character-stats.ts';
import type { ItemCatalog } from '../src/domain/items.ts';

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../public/content/${name}.json`, import.meta.url), 'utf8')) as T;
const items = read<ItemCatalog>('items');
const stats = read<CharacterStatsCatalog>('character-stats');
const raw = read<DropCatalog>('drops');
const catalog = parseDrops(raw, items, Object.keys(raw.enemies));

type ReservedSource = 'elite' | 'boss';
const sourceLevels = [...new Set(Object.values(catalog.enemies).map(rule => rule.level))]
  .filter(level => level >= 1)
  .sort((a, b) => a - b);
const sourcesByLevel = new Map<number, Set<ReservedSource>>();
for (const rule of Object.values(catalog.enemies)) {
  if (rule.level < 1) continue;
  const sources = sourcesByLevel.get(rule.level) ?? new Set<ReservedSource>();
  if (rule.threat === 'boss') sources.add('boss');
  else if (rule.threat === 'elite' || rule.paidDropEligible) sources.add('elite');
  sourcesByLevel.set(rule.level, sources);
}

test('every epic item in the normal pool can drop at some source level', () => {
  for (const choice of catalog.equipment.epic) {
    const reachable = sourceLevels.some(level => {
      const cap = Math.min(level, 105);
      return specialDropEligibility(catalog, level, level).epic
        && choice.dropLevel >= Math.max(1, cap - 15) && choice.dropLevel <= cap;
    });
    assert.ok(reachable, `${choice.item}@${choice.dropLevel} 没有任何来源等级能掉落`);
  }
});

test('every reserved epic item can drop from at least one elite or boss source', () => {
  const config = catalog.reservedDrops!;
  const rawEpicIds = new Set(raw.equipment.epic.map(choice => choice.item));
  let checked = 0;
  for (const entry of config.entries) {
    if (!rawEpicIds.has(entry.item)) continue;
    checked += 1;
    const reachable = sourceLevels.some(level => {
      const sources = sourcesByLevel.get(level);
      const source = entry.sources.find(candidate => sources?.has(candidate));
      if (!source) return false;
      const single: ReservedDropConfig = {
        ...config,
        sources: { elite: { chancePer10000: 10000 }, boss: { chancePer10000: 10000 } },
        entries: [entry],
      };
      const result = rollReservedDrops({ ...catalog, reservedDrops: single }, stats, {
        source, heroLevel: level, sourceLevel: level, unlockMisses: 0, random: () => 0,
      });
      return result.rewards.some(reward => reward.kind === 'item' && reward.item === entry.item);
    });
    assert.ok(reachable, `${entry.item} 没有任何精英/Boss 等级能掉落`);
  }
  assert.ok(checked > 0, '保留紫装条目必须被实际检查');
});
