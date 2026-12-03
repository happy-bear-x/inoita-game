import type { BattleStateKey } from './battle-semantics.ts';

interface CombatStateCapabilities {
  canMove: boolean;
  canAct: boolean;
  canTarget: boolean;
  canReceiveDamage: boolean;
  canAutoApproach: boolean;
  canUseRecoveryItems: boolean;
  canUseSkillShortcuts: boolean;
}

export function combatStateCapabilities(states: Iterable<BattleStateKey>, hostile = true): CombatStateCapabilities {
  const active = new Set(states);
  const canAct = !active.has('sleep') && !active.has('stun');
  const canMove = canAct && !active.has('immobilized');
  return {
    canAct, canMove, canTarget: !hostile || !active.has('stealthed'),
    canReceiveDamage: !active.has('damage-immune'), canAutoApproach: canMove && !active.has('ambush'),
    canUseRecoveryItems: !active.has('potion-sickness'), canUseSkillShortcuts: !active.has('shortcut-sealed')
  };
}
