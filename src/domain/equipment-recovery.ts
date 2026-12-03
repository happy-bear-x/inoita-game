import {equipmentModifierTotals,type EquipmentModifierSource} from './equipment-modifiers.ts';

export function equipmentRecoveryModifiers(source:EquipmentModifierSource) {
  const totals=equipmentModifierTotals(source),get=(stat:string)=>totals.get(stat)??0;
  return {lifeDrainPerThousand:Math.max(0,get('lifeSteal')),manaRecoveryPerPulse:get('manaRegen'),
    manaCostReductionRate:Math.max(0,get('spellExpert'))};
}
