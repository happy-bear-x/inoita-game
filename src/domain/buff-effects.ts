import type { BattleBuffEffect } from './battle-buff-types.ts';

export function buffEffectNames(effect:BattleBuffEffect):string[] {
  return [
    ...(effect.loopEffects??[]).map(loop=>loop.effect),
    ...effect.applicationEffect?[effect.applicationEffect]:[],
    ...effect.periodic.flatMap(tick=>tick.kind==='visual'?[tick.effect]:
      tick.kind==='magic-curse'&&tick.healEffect?[tick.healEffect]:[]),
    ...(effect.reactions??[]).flatMap(reaction=>'buff' in reaction?buffEffectNames(reaction.buff.effect):[]),
  ];
}
