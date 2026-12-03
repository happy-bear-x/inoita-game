import type { BattleBuffKey, BattleStatKey, BattleStateKey } from './battle-semantics.ts';
import type { CombatOperation } from './combat-operation.ts';
import type { StateDurationProfile } from './state-application.ts';

export const LEARNED_REACTION_SKILLS = ['bard-of-destruction', 'deep-breath', 'sniping', 'blood-revenge'] as const;
export type LearnedReactionSkillId = typeof LEARNED_REACTION_SKILLS[number];

export const ACCEPTED_LEARNED_BUFF_SKILLS =
  ['bard-of-destruction', 'deep-breath', 'sniping'] as const satisfies readonly LearnedReactionSkillId[];
type AcceptedLearnedBuffSkillId = typeof ACCEPTED_LEARNED_BUFF_SKILLS[number];

export interface BuffReactionBuff {
  key: BattleBuffKey;
  rankPriority: number;
  effect: BattleBuffEffect;
}

export type BuffReaction =
  | { kind: 'physical-avoidance' | 'physical-success-party'; buff: BuffReactionBuff }
  | { kind: 'mana-on-physical-success'; amount: number; effect: string }
  | { kind: 'weapon-block-counter'; buff: BuffReactionBuff }
  | { kind: 'weapon-block-stun'; state: BattleStateKey; durationAttribute: BattleStatKey }
  | { kind: 'physical-success-threat' };

export interface BattleBuffEffect {
  durationMs: number;
  tickMs: number;
  appearanceColors?: { red: number; green: number; blue: number }[];
  simulationFrames?: { lastActiveFrame: number; pulseIntervalFrames?: number; /** 存活检查与计龄之后触发周期效果。 */ pulseAfterAgeIncrement?: boolean };
  applicationEffect?: string;
  onApply?: ({ kind: 'restore-health-from-max-health'; operation: CombatOperation }
    | { kind: 'add-mana'; value: number })[];
  onAccepted?: { kind: 'apply-learned-buff'; skill: AcceptedLearnedBuffSkillId; target: 'source' | 'target' }[];
  loopEffects?: { effect: string; firstFrameAge: number }[];
  reactions?: BuffReaction[];
  maxStacks?: number;
  modifiers: { attribute: BattleStatKey; operation: CombatOperation }[];
  invalidatesAttributes?: BattleStatKey[];
  attributeRamps?: { attribute: BattleStatKey; operation: CombatOperation; intervalFrames: number }[];
  durationRateFromOwner?: { attribute: BattleStatKey; baseFrames: number };
  durationFramesFromOwner?: { attribute: BattleStatKey };
  states: BattleStateKey[];
  stateDurationProfiles?: Partial<Record<BattleStateKey, StateDurationProfile>>;
  periodic: (
    | { kind: 'fixed-damage'; amount: number }
    | { kind: 'magic-curse'; ratePerThousand: number; /** 每脉冲给恢复到的角色播的表现（AddLife 自带的吸血效果）。 */ healEffect?: string }
    | { kind: 'normal-damage'; operation: CombatOperation }
    | { kind: 'attack-damage'; source: 'physical' | 'magic'; operation: CombatOperation }
    | { kind: 'healing'; attribute: BattleStatKey; operation: CombatOperation }
    | { kind: 'attribute-damage'; attribute: BattleStatKey; operation: CombatOperation }
    | { kind: 'visual'; effect: string }
  )[];
}

export interface SkillReactionBuff {
  key: BattleBuffKey;
  rankPriority: number;
  effect: BattleBuffEffect;
}

export type SkillReaction =
  | { kind: 'soul-sword'; chanceThreshold: number; buffFromLearnedSkill: 'dark-strike';
      physicalEffects: string[]; magicEffects: string[] }
  | { kind: 'blood-sword'; lifeDrainPerThousand: number }
  | { kind: 'shield-of-rage'; buff: SkillReactionBuff }
  | { kind: 'flares-of-pain'; chanceThreshold: number; buff: SkillReactionBuff }
  | { kind: 'wrath-of-darkness'; chanceThreshold: number; buff: SkillReactionBuff }
  | { kind: 'dark-sense'; buff: SkillReactionBuff }
  | { kind: 'armor-penetration'; buff: SkillReactionBuff }
  | { kind: 'revenge-incarnate'; buff: SkillReactionBuff }
  | { kind: 'blood-thirst'; lifeEffect: 'life-drain'; manaEffect: 'mana-recovery' }
  | { kind: 'flare'; chanceThreshold: number; offhandChanceThreshold: number; stealthFromLearnedSkill: 'whist'; effect: string; unlearnedStealth: SkillReactionBuff }
  | { kind: 'clever-fellow'; chanceThreshold: number }
  | { kind: 'owner-mana-restore'; amount: number; effect: string }
  | { kind: 'shield-of-trust'; buff: SkillReactionBuff }
  | { kind: 'blood-revenge'; buff: SkillReactionBuff }
  | { kind: 'bard-of-destruction'; buff: SkillReactionBuff }
  | { kind: 'deep-breath'; buff: SkillReactionBuff }
  | { kind: 'sniping'; buff: SkillReactionBuff }
  | { kind: 'ordination-prayer'; chanceThreshold: number; buff: SkillReactionBuff }
  | { kind: 'magic-insight'; buff: SkillReactionBuff }
  | { kind: 'disturbance'; chanceThreshold: number }
  | { kind: 'lightning-of-hell'; chanceThreshold: number }
  | { kind: 'god-of-justice'; chanceThreshold: number };

export type SkillGrowthProfile = 'hero' | 'companion';

export function memberSkillGrowth(memberId: string): SkillGrowthProfile {
  return memberId === 'player' ? 'hero' : 'companion';
}

export interface SkillLoadout {
  levels: Record<string, number>;
}
