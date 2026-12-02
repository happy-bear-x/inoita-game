import type { AttackContact } from './combat.ts';
import type { PhysicalHit } from './physical-hit.ts';
import type { Point } from './navigation.ts';
import type { BattleStatKey } from './battle-semantics.ts';
import type { CombatConditions } from './combat-conditions.ts';
import type { SkillReactionEvent } from './skill-reactions.ts';
import type { BuffReactionEvent } from './buff-reactions.ts';

/** 血之 thirst 的触发率按千分比记录；低于 200‰（20%）时不参与抽取。 */
const BLOOD_THIRST_MIN_CHANCE_PER_THOUSAND = 200;

export function resolveHolySacrifice(damage: number, kind: 'physical' | 'magic', rate: number,
  protector: () => {
    id: string; fallen: boolean; pendingDefeat: boolean; canLoseHealth: boolean;
    physicalResistance: number; magicResistance?: number
  } | undefined) {
  if (rate <= 0) return;
  const product = damage * rate, transferred = Math.trunc(product / 1000);
  if ((kind === 'physical' && product < 1000) || transferred >= damage) return;
  const guard = protector();
  if (!guard || guard.fallen || guard.pendingDefeat) return;
  const resistance = kind === 'physical' ? guard.physicalResistance : (guard.magicResistance ?? 0);
  return {
    victimDamage: damage - transferred, protectorId: guard.id,
    protectorDamage: guard.canLoseHealth ? Math.max(0, Math.trunc(transferred * (1000 - resistance) / 1000)) : 0
  };
}

export interface HitReactionPort {
  conditions: CombatConditions;
  actorAttribute(id: string, key: BattleStatKey): number;
  react(event: SkillReactionEvent): void;
  reactToBuff(event: BuffReactionEvent): void;
  lightningOfHellReaction(casterId: string, targetId: string): void;
  godOfJusticeReaction(casterId: string, targetId: string): void;
  summonOwnerReactions(event: AttackContact, hit: PhysicalHit, kind: 'physical' | 'magic'): void;
  disturbanceReaction(casterId: string, targetId: string): void;
  partySide(id: string): boolean;
  activePartySlots(): string[];
  partyRevengeReactions(casterId: string, kind: 'physical' | 'magic', outcome: PhysicalHit['kind']): void;
  equipmentRecovery(id: string): { lifeDrainPerThousand: number };
  /** 物理成功链上的重力摆、冰霜、治愈气息；在元素附伤之前，零伤和格挡也触发。 */
  physicalSuccessEquipmentProcs(event: AttackContact, hit: PhysicalHit, random?: () => number): void;
  /** 物理或魔法 MISS 时的瞬间恢复；不抽随机数，魔法盾挡不触发。 */
  instantRecoveryOnMiss(event: AttackContact): void;
  isTwoHanded(id: string): boolean;
  moltenReflection(event: AttackContact, rate: number): void;
  holySacrificeTransfer(event: AttackContact, hit: PhysicalHit, kind: 'physical' | 'magic'): void;
  attackProc(event: AttackContact, hit: PhysicalHit, position?: Point): void;
}

/** 按固定顺序执行受击反应链；死亡检查留给外层命中事务统一提交。 */
export function resolveHitReactionPipeline(event: AttackContact, hit: PhysicalHit, damageKind: 'physical' | 'magic', actionId: string,
  port: HitReactionPort, targetPosition?: Point): void {

  port.reactToBuff({ kind: 'physical-avoidance', ownerId: event.targetId, damageKind, outcome: hit.kind });
  if (damageKind === 'physical' && (hit.kind === 'miss' || hit.kind === 'weapon-block')) {
    const fortitudeChance = port.actorAttribute(event.targetId, 'defenseCooldownResetChance');
    if (fortitudeChance > 0) port.react({
      kind: 'physical-defense-instinct', ownerId: event.targetId, opponentId: event.casterId,
      damageKind, outcome: hit.kind, chanceThreshold: fortitudeChance
    });
  }
  if (hit.kind === 'miss') {
    port.instantRecoveryOnMiss(event);
    return;
  }
  if (damageKind === 'magic' && hit.kind === 'shield-block') return;
  if (damageKind === 'magic' && hit.kind === 'critical') port.lightningOfHellReaction(event.casterId, event.targetId);
  if (hit.kind === 'critical' && (actionId === 'divine-strike' || actionId === 'hammer-of-wrath'))
    port.godOfJusticeReaction(event.casterId, event.targetId);
  port.summonOwnerReactions(event, hit, damageKind);
  port.disturbanceReaction(event.casterId, event.targetId);
  if (port.partySide(event.targetId)) port.partyRevengeReactions(event.casterId, damageKind, hit.kind);
  if (damageKind === 'physical' && hit.kind === 'weapon-block') {
    // 先判定眩晕，再处理反制减益。
    port.reactToBuff({ kind: 'weapon-block-stun', ownerId: event.targetId, opponentId: event.casterId, damageKind, outcome: hit.kind });
    port.reactToBuff({ kind: 'weapon-block-counter', ownerId: event.targetId, opponentId: event.casterId, damageKind, outcome: hit.kind });
  }
  if (damageKind === 'physical' && (hit.kind === 'weapon-block' || hit.kind === 'shield-block'))
    port.react({ kind: 'physical-block', ownerId: event.targetId });
  if (actionId !== 'basic-attack')
    port.react({ kind: 'skill-attack-success', ownerId: event.casterId, opponentId: event.targetId, damageKind, outcome: hit.kind });
  // 剑之灵魂/吸血之剑恢复先于残影骰子结算。
  port.react({
    kind: 'attack-success', ownerId: event.casterId, opponentId: event.targetId, damageKind,
    outcome: hit.kind, hitDamage: hit.damage, otherLifeDrainPerThousand: port.equipmentRecovery(event.casterId).lifeDrainPerThousand
  });
  if (damageKind === 'physical')
    port.physicalSuccessEquipmentProcs(event, hit);
  if (damageKind === 'physical')
    port.react({ kind: 'physical-flare', ownerId: event.casterId, opponentId: event.targetId, damageKind, outcome: hit.kind, hand: event.hand });
  if (damageKind === 'physical') {
    const armorBreakChance = port.actorAttribute(event.casterId, 'armorBreakChance');
    if (armorBreakChance > 0) port.react({
      kind: 'physical-attack-effects', ownerId: event.casterId, opponentId: event.targetId, damageKind,
      outcome: hit.kind, armorBreakChance
    });
    const bloodThirstChance = port.actorAttribute(event.casterId, 'bloodThirstChance');
    if (bloodThirstChance >= BLOOD_THIRST_MIN_CHANCE_PER_THOUSAND) port.react({
      kind: 'blood-thirst', ownerId: event.casterId, opponentId: event.targetId, damageKind,
      outcome: hit.kind, hitDamage: hit.damage, chanceThreshold: bloodThirstChance
    });
    if (port.conditions.activeBuffReactions(event.casterId).some(reaction => reaction.kind === 'physical-success-party'))
      port.reactToBuff({
        kind: 'physical-success-party', ownerId: event.casterId, damageKind, outcome: hit.kind,
        partyIds: port.activePartySlots()
      });
    const revengeChance = port.actorAttribute(event.targetId, 'revengeChance');
    if (revengeChance > 0) port.react({
      kind: 'physical-revenge', ownerId: event.targetId, opponentId: event.casterId,
      damageKind, outcome: hit.kind, chanceThreshold: revengeChance
    });
    const cooldownResetChance = port.actorAttribute(event.casterId, 'cooldownResetChance');
    if (cooldownResetChance > 0) {
      const mainHandTwoHanded = port.isTwoHanded(event.casterId);
      port.react({
        kind: 'physical-instinct', ownerId: event.casterId, opponentId: event.targetId,
        damageKind, outcome: hit.kind, chanceThreshold: cooldownResetChance, mainHandTwoHanded
      });
    }
    const reflectionRate = port.actorAttribute(event.targetId, 'moltenReflectionPerThousand');
    if (reflectionRate > 0) port.moltenReflection(event, reflectionRate);
    port.reactToBuff({
      kind: 'physical-success-threat', ownerId: event.casterId, opponentId: event.targetId,
      damageKind, outcome: hit.kind, hitDamage: hit.damage
    });
  }
  port.react({
    kind: 'attack-effects', ownerId: event.casterId, opponentId: event.targetId, damageKind,
    outcome: hit.kind, actionId, hasMoltenArmor: port.actorAttribute(event.casterId, 'moltenReflectionPerThousand') > 0
  });
  port.holySacrificeTransfer(event, hit, damageKind);
  if (damageKind === 'physical') port.react({ kind: 'physical-hit-received', ownerId: event.targetId });
  port.reactToBuff({ kind: 'physical-success', ownerId: event.casterId, damageKind, outcome: hit.kind });
  if (hit.damage > 0) port.conditions.removeState(event.targetId, 'sleep');
  port.attackProc(event, hit, targetPosition);

}
