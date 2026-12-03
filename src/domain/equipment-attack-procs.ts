import {equipmentModifierTotals,type EquipmentModifierSource} from './equipment-modifiers.ts';

export function equipmentAttackProcs(source:EquipmentModifierSource) {
  const totals=equipmentModifierTotals(source),get=(stat:string)=>totals.get(stat)??0;
  return {fireSplashChance:get('fire'),windStrikeChance:get('wind'),frostStrikeChance:get('freeze'),
    divineStrikeChance:get('divine'),darknessStrikeChance:get('darkness'),poisonStrikeChance:get('poison')};
}
