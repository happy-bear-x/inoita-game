import type { PrimaryAttributes } from './character-stats.ts';

export interface DamageAttributes {
  physicalAttack: number;
  magicAttack: number;
  physicalDamageRate: number;
  magicDamageRate: number;
  stealthDamageRate: number;
}

export function physicalNormalDamage(attributes: DamageAttributes): number {
  return Math.trunc(attributes.physicalAttack * (1000 + attributes.physicalDamageRate + attributes.stealthDamageRate) / 1000);
}

export function magicNormalDamage(attributes: DamageAttributes): number {
  return Math.trunc(attributes.magicAttack * (1000 + attributes.magicDamageRate) / 1000);
}

export function normalDamageForClass(attributes: DamageAttributes, classId: string | null): number {
  return classId === 'warlock' || classId === 'priest' ? magicNormalDamage(attributes) : physicalNormalDamage(attributes);
}

export function bestNormalDamage(attributes: DamageAttributes): number {
  const physical = physicalNormalDamage(attributes);
  const magical = magicNormalDamage(attributes);
  return Math.max(physical, magical);
}

export interface CombatActorAttributes extends DamageAttributes {
  maxHealth: number;
  primaryAttributes: PrimaryAttributes;
}

export interface ActionDamageSource {
  physicalAttack: number;
  magicAttack: number;
  maxHealth: number;
  bestNormalDamage: number;
  primaryAttributes: PrimaryAttributes;
}

export function actionDamageSource(actor: CombatActorAttributes): ActionDamageSource {
  return {
    physicalAttack: actor.physicalAttack,
    magicAttack: actor.magicAttack,
    maxHealth: actor.maxHealth,
    bestNormalDamage: bestNormalDamage(actor),
    primaryAttributes: { ...actor.primaryAttributes },
  };
}
