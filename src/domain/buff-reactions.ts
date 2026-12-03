import type { BuffReaction, BuffReactionBuff } from './battle-buff-types.ts';
import type { BattleStatKey, BattleStateKey } from './battle-semantics.ts';
import { ACTIVE_PARTY_SLOT_COUNT } from './party-slots.ts';

export type { BuffReaction, BuffReactionBuff } from './battle-buff-types.ts';

interface BuffReactionContact {
  ownerId: string;
  damageKind: 'physical' | 'magic';
  outcome: 'miss' | 'hit' | 'critical' | 'weapon-block' | 'shield-block';
}
export type BuffReactionEvent = BuffReactionContact & (
  | { kind: 'physical-avoidance' }
  | { kind: 'physical-success' }
  | { kind: 'weapon-block-counter'; opponentId: string }
  | { kind: 'weapon-block-stun'; opponentId: string }
  | { kind: 'physical-success-party'; partyIds: readonly string[] }
  | { kind: 'physical-success-threat'; opponentId: string; hitDamage: number }
);

interface ApplyBuffCommand {
  kind: 'apply-buff';
  sourceId: string;
  targetId: string;
  buff: BuffReactionBuff;
}
type BuffReactionCommand = ApplyBuffCommand
  | { kind: 'restore-mana'; targetId: string; amount: number }
  | { kind: 'play-effect'; targetId: string; effect: string }
  | { kind: 'redistribute-threat'; sourceId: string; targetId: string; damage: number }
  | { kind: 'apply-state'; attributeOwner: string; targetId: string; state: BattleStateKey; durationAttribute: BattleStatKey };

export function resolveBuffReactions(reactions: readonly BuffReaction[], event: Exclude<BuffReactionEvent, { kind: 'physical-success-threat' } | { kind: 'physical-success' } | { kind: 'weapon-block-stun' }>): ApplyBuffCommand[];
export function resolveBuffReactions(reactions: readonly BuffReaction[], event: BuffReactionEvent): BuffReactionCommand[];
export function resolveBuffReactions(reactions: readonly BuffReaction[], event: BuffReactionEvent): BuffReactionCommand[] {
  if (event.damageKind !== 'physical') return [];
  if (event.kind === 'weapon-block-stun') {
    if (event.outcome !== 'weapon-block') return [];
    return reactions.flatMap(reaction => reaction.kind === 'weapon-block-stun'
      ? [{
        kind: 'apply-state' as const, attributeOwner: event.ownerId, targetId: event.opponentId,
        state: reaction.state, durationAttribute: reaction.durationAttribute
      }] : []);
  }
  if (event.kind === 'weapon-block-counter') {
    if (event.outcome !== 'weapon-block') return [];
    return reactions.flatMap(reaction => reaction.kind === 'weapon-block-counter'
      ? [{ kind: 'apply-buff' as const, sourceId: event.ownerId, targetId: event.opponentId, buff: reaction.buff }] : []);
  }
  if (event.kind === 'physical-success') {
    if (event.outcome === 'miss') return [];
    const commands: BuffReactionCommand[] = [];
    for (const reaction of reactions) {
      if (reaction.kind !== 'mana-on-physical-success') continue;
      commands.push({ kind: 'restore-mana', targetId: event.ownerId, amount: reaction.amount },
        { kind: 'play-effect', targetId: event.ownerId, effect: reaction.effect });
    }
    return commands;
  }
  if (event.kind === 'physical-success-threat') return event.outcome === 'miss' ? [] :
    reactions.filter(reaction => reaction.kind === event.kind).map(() => ({
      kind: 'redistribute-threat',
      sourceId: event.ownerId, targetId: event.opponentId, damage: event.hitDamage
    }));
  const targets = event.kind === 'physical-avoidance'
    ? ['miss', 'weapon-block', 'shield-block'].includes(event.outcome) ? [event.ownerId] : []
    : event.outcome !== 'miss' ? event.partyIds.slice(0, ACTIVE_PARTY_SLOT_COUNT) : [];
  return reactions.flatMap(reaction =>
    reaction.kind === event.kind && 'buff' in reaction ? targets.map(targetId => ({
      kind: 'apply-buff' as const, sourceId: event.ownerId,
      targetId, buff: reaction.buff
    })) : []);
}
