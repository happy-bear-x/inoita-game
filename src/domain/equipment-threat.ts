import {equipmentModifierTotals,type EquipmentModifierSource} from './equipment-modifiers.ts';

export function equipmentThreatReduction(source:EquipmentModifierSource):number {
  return equipmentModifierTotals(source).get('aggroReduction')??0;
}
