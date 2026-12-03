import type { BattleStateKey } from './battle-semantics.ts';
import { equipmentModifierTotals, type EquipmentModifierSource } from './equipment-modifiers.ts';

export function equipmentStateImmunity(source: EquipmentModifierSource, state: BattleStateKey): number {
  const option = state === 'sleep' ? 'sleepResistance' : state === 'stun' ? 'stunResistance' : undefined;
  return option ? (equipmentModifierTotals(source).get(option) ?? 0) : 0;
}
