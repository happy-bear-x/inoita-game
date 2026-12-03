import {nativeChanceRoll} from './action-state.ts';
import {attackSplashTargets} from './attack-splash.ts';
import type {Combatant} from './combat.ts';
import {calculateEffectiveDefense} from './physical-hit.ts';
import type {Point} from './navigation.ts';

export const MOLTEN_SPLASH_RANGE_UNITS = 4;
const REFLECTION_HALF_DIVISOR = 2;

type MoltenDefenseSource=
  | {kind:'character';defense:number;defenseRate:number}
  | {kind:'monster';physicalAttack:number};

export function moltenReflectionDamage(source:MoltenDefenseSource,ratePerThousand:number):number {
  const basis=source.kind==='monster'?Math.max(0,source.physicalAttack):calculateEffectiveDefense(source.defense,source.defenseRate);
  return Math.trunc(basis*Math.max(0,ratePerThousand)/1000);
}

export function rollMoltenSplash(reflection:number,chanceThreshold:number,random:()=>number=Math.random):number|undefined {
  return nativeChanceRoll(random())<chanceThreshold?Math.trunc(reflection/REFLECTION_HALF_DIVISOR):undefined;
}

export function moltenSplashTargets(
  source:Combatant,
  center:Point,
  candidates:readonly Combatant[],
  attackerId:string,
  hasLineOfAttack?:(from:Point,to:Point)=>boolean,
):Combatant[] {
  return attackSplashTargets(source,center,candidates,MOLTEN_SPLASH_RANGE_UNITS,hasLineOfAttack).filter(target=>target.id!==attackerId);
}
