import type { PrimaryAttributes } from './item-stats.ts';
import type { EnemyAttributes } from './enemy-stats.ts';
import type { StateApplicationRules, StateDurationProfile } from './state-application.ts';
import type { ActorDefinition, ClipName, EffectClip, Facing } from './content.ts';
import type { BattleBuffKey, BattleStateKey, BattleStatKey } from './battle-semantics.ts';
import type { CombatOperation } from './combat-operation.ts';
import type { DescriptionTextPart } from './description-text.ts';
import {
  ACCEPTED_LEARNED_BUFF_SKILLS,
  LEARNED_REACTION_SKILLS,
  memberSkillGrowth,
  type BattleBuffEffect,
  type LearnedReactionSkillId,
  type SkillGrowthProfile,
  type SkillLoadout,
  type SkillReaction,
} from './battle-buff-types.ts';
import type { CombatFeedbackDefinition, HitEffectStyle } from './combat-feedback.ts';
import type { Point } from './navigation.ts';

export { ACCEPTED_LEARNED_BUFF_SKILLS, LEARNED_REACTION_SKILLS, memberSkillGrowth };
export type {
  BattleBuffEffect,
  CombatOperation,
  LearnedReactionSkillId,
  SkillGrowthProfile,
  SkillLoadout,
  StateDurationProfile,
};

export type AreaShape =
  | { kind: 'line'; lengthPx: number; halfWidthPx: number; backSlackPx?: number }
  | { kind: 'sector'; radiusPx: number; angleDeg: number; backSlackPx?: number }
  | { kind: 'front-circle'; forwardOffsetPx: number; radiusPx: number }
  | { kind: 'cross'; lengthPx: number; verticalLengthPx?: number; halfWidthPx: number };

export interface BasicAttackTargeting {
  target: 'area';
  targetRangePx: number;
  targetRangeMetric?: 'octagonal-grid';
  areaShape?: AreaShape;
  maxTargets?: number;
}

export interface BasicAttackDefinition {
  damage: NumericCombatUnit & { effect: 'physical' | 'magic' };
  dispatch?: ActionDispatchDefinition;
  hitEffectStyle?: HitEffectStyle;
  manaGemDrop?: 'skill' | 'weapon';
  timing?: 'fixed-animation';
  targeting?: BasicAttackTargeting;
  frameDurationMs: number;
  cycleFrames: number;
  approachDistanceUnits: number;
  searchRadiusPx: number;
  strikeFrame: number;
  strikes?: { frame: number; hand: 'main-hand' | 'offhand' }[];
  swingFrame: number | null;
  swingOrder?: 'after-strike';
  projectilePlacement?: 'world' | 'above-characters';
  swingPlacement?: 'world' | 'above-characters';
  impactPlacement?: 'world' | 'attached';
  swings: string[];
  impacts: string[];
  targetEffects?: SkillVisualEffect[];
  transition?: SkillTransition;
  projectile: { effect: string; stepDistancePx: number; stepDurationMs: number; offsetX: number; offsetY: number } | null;
  combo?: BasicAttackComboStep[];
}
export interface BasicAttackComboStep extends Partial<Omit<BasicAttackDefinition, 'damage' | 'combo'>> {
  clips: Record<Facing, ClipName>;
}
export interface BasicAttackBinding {
  profileId: string;
  clips: Record<Facing, ClipName>;
}
export interface ResolvedBasicAttack extends BasicAttackDefinition {
  readonly profileId: string;
  readonly step: number;
  readonly stepCount: number;
  readonly effectiveCycleFrames: number;
  readonly clips: Record<Facing, ClipName>;
  readonly sequence: Record<Facing, number[]>;
}

export interface BasicAttackWait { kind: 'animation-unavailable'; durationFrames: number }
export type BasicAttackSelection = ResolvedBasicAttack | BasicAttackWait;
export interface AttackEffectDefinition {
  clips: Record<string, EffectClip>;
  attachmentPoint?: 'feet' | 'effect-anchor';
  attachedLifetime?: 'action' | 'character';
}

type SkillTargetMode = 'current' | 'self' | 'area' | 'target-area' | 'ally-heal' | 'ally' | 'party' | 'party-ally' | 'enemy' | 'none';
export type EffectPlacement = 'attached' | 'ground' | 'above-characters';
export type AttackPlacement = EffectPlacement | 'world';
export interface SkillVisualEffect {
  effect: string;
  recipient: 'caster' | 'target';
  placement: EffectPlacement;
  variant?: 'default' | Facing;
}
export interface SkillEffectCue {
  target: SkillTargetMode;
  targetRangePx: number;
  targetSelection?: 'search' | 'reuse-previous';
  unitFeedbackPolicy?: 'always';
  sound?: string;
  targetRangeMetric?: 'octagonal-grid';
  areaShape?: AreaShape;
  maxTargets?: number;
  effects: SkillVisualEffect[];
}
export interface ActionDispatchDefinition {
  breaksStealth: boolean;
  casterEffects?: SkillVisualEffect[];
  shake?: boolean;
  vibrationMs?: number;
  sound?: string;
}
export interface SkillFeedbackEvent {
  kind: 'feedback';
  frame: number;
  shake?: boolean;
  vibrationMs?: number;
  sound?: string;
}
export type SkillEvent =
  | SkillFeedbackEvent
  | { kind: 'capture-targets'; frame: number; target: SkillTargetMode; targetRangePx: number; limit: number }
  | { kind: 'captured-effect'; frame: number; effect: string; placement: EffectPlacement }
  | { kind: 'summon'; frame: number; creatures: { enemyId: string }[]; placement: SummonPlacement; effect: string; dispatch?: ActionDispatchDefinition }
  | { kind: 'cast'; frame: number; effect: SkillVisualEffect }
  | { kind: 'units'; frame: number; cues: SkillEffectCue[]; dispatch?: ActionDispatchDefinition }
  | { kind: 'caster'; frame: number; effects: SkillVisualEffect[] }
  | { kind: 'swing'; frame: number; effects: SkillVisualEffect[] }
  | { kind: 'impact'; frame: number; target: SkillTargetMode; effect: SkillVisualEffect }
  | { kind: 'spawn'; frame: number; until: number; effect: string; placement: EffectPlacement; marginPx: number }
  | { kind: 'screen'; frame: number; fillTransparency: number };
export interface SkillTransition {
  directional?: boolean;
  missEffects?: SkillVisualEffect[];
  casterStrikes?: { effect: string; offsets: { x: number; y: number }[] };
  anchor?: 'target' | 'caster';
  kind: 'stationary' | 'trace' | 'position';
  effect: string | null;
  actionEffect: string | null;
  switchFrame: number;
  stepDistancePx: number;
  offsetX: number;
  offsetY: number;
}

export interface SummonPlacement {
  searchGapPx: number;
  searchExtentPx: number;
  offsetChoices: { x: number; y: number }[];
  jitterPx: number;
}

export interface SkillCharge {
  arrivalFrame: number;
  closeDistanceUnits: number;
  lungeDistancePx: number;
  stoppingDistanceUnits: number;
  gridSizePx: number;
}

export interface SkillAfterimages {
  frame: number;
  opacity: number;
  distancesPx: number[];
}

export interface SummonOwnerDerivation {
  attack: { attribute: 'physicalAttack' | 'magicAttack'; perLevel: number; flat: number };
  health: { perLevel: number; flat: number };
  physicalResistanceBonus: number;
  magicResistance: number;
}

export type NumericCombatUnit = {
  effect: 'physical' | 'magic' | 'heal' | 'drain' | 'self-damage';
  source: 'physicalAttack' | 'magicAttack' | 'maxHealth' | 'bestNormalDamage' | 'none';
  attributeWeights: PrimaryAttributes;
  ranks: { fixedAddition: number; operation: CombatOperation }[];
  ownerValues?: boolean;
  alsoAppliesLearnedBuff?: LearnedReactionSkillId;
};
export type CombatUnit =
  | NumericCombatUnit
  | { effect: 'state'; state: BattleStateKey; ranks: { chanceThreshold: number; durationMs: number; stateDurationProfile?: StateDurationProfile }[] }
  | { effect: 'buff'; buff: BattleBuffKey; ranks: { strength: number; chanceThreshold: number; effect: BattleBuffEffect }[] }
  | {
    effect: 'summon'; creature: string;
    ranks: {
      durationMs: number; simulationFrames?: { lastActiveFrame: number }; attackRatePerThousand?: number;
      healthRatePerThousand?: number; tauntChanceThreshold?: number
    }[];
    ownerDerived?: SummonOwnerDerivation;
    lifetimeFromOwner?: { attribute: BattleStatKey; perPoint: number; base: number };
    appearanceEffects?: SkillVisualEffect[]
  }
  | { effect: 'set-attribute'; attribute: BattleStatKey; ranks: CombatOperation[] }
  | { effect: 'clear-attribute'; attribute: BattleStatKey }
  | { effect: 'action' | 'taunt' | 'visual' };

export interface SkillAction {
  requiredOffhand?: 'shield';
  hitEffectStyle?: HitEffectStyle;
  manaGemDrop?: 'skill' | 'weapon';
  combatUnits?: CombatUnit[];
  usesSkillDamageBuff?: boolean;
  repeat?: {
    restartAfterFrame: number; countByLevel: number[]; requiresLivingTarget?: boolean;
    endsWithoutTarget?: boolean; facesTargetOnRelease?: boolean
  };
  charge?: SkillCharge;
  requiresActiveSummon?: boolean;
  rearTeleport?: { frame: number };
  afterimages?: SkillAfterimages;
  requiresTarget?: boolean;
  minHealthRatePerThousand?: number;
  events: SkillEvent[];
  cooldownFrames: number;
  approachDistanceUnits: number;
  searchRadiusPx: number;
  transition: SkillTransition | null;
  effectNames?: string[];
  soundNames?: string[];
  summonNames?: string[];
  eventFrames?: Record<string, number[]>;
}

export interface SkillDetail {
  label: string;
  value: string;
  kind?: 'mana' | 'cooldown' | 'effect';
  effectIndex?: number;
  valueSpacing?: boolean;
  zeroValue?: string;
  valueParts?: DescriptionTextPart[];
}

export interface SkillDisplayRow {
  label: string;
  kind?: 'mana' | 'cooldown' | 'effect';
  effectIndex?: number;
  valueSpacing?: boolean;
  template: string;
  decimals: number;
  highlight: boolean;
  zeroText: string;
}

export interface SkillRank {
  level: number;
  manaCost: number;
  pointCost: number;
  investedSkillPoints?: number;
  details?: SkillDetail[];
  displayValues?: number[];
}

interface SkillGrowthDefinition {
  requiredInvestedSkillPoints?: number;
  ranks: SkillRank[];
  display?: SkillDisplayRow[];
  action: SkillAction | null;
  followUpAction?: SkillAction;
  reactionsByRank?: SkillReaction[][];
  passiveUnits?: {
    attribute: BattleStatKey;
    condition: 'always' | 'weapon-two-handed' | 'weapon-short-or-long-sword' | 'weapon-mace' | 'weapon-spear' | 'stealthed'; ranks: CombatOperation[]
  }[];
}

export interface SkillDefinition extends SkillGrowthDefinition {
  id: string;
  name: string;
  kind: 'active' | 'passive';
  icon: string;
  description: string;
  descriptionParts?: DescriptionTextPart[];
  normalMaxLevel: number;
  companion?: SkillGrowthDefinition;
}

export function skillForGrowth(skill: SkillDefinition, growth: SkillGrowthProfile): SkillDefinition {
  if (growth === 'hero') return skill;
  if (!skill.companion) throw new Error(`技能缺少伙伴成长配置：${skill.id}`);
  return { ...skill, followUpAction: undefined, passiveUnits: undefined, reactionsByRank: undefined, ...skill.companion };
}

export function skillForMember(catalog: BattleCatalog, memberId: string, skillId: string): SkillDefinition | undefined {
  const skill = catalog.skills[skillId];
  return skill ? skillForGrowth(skill, memberSkillGrowth(memberId)) : undefined;
}
export function skillManaCost(skill: SkillDefinition | undefined, level: number | undefined): number | undefined {
  return level === undefined ? undefined : skill?.ranks.find(rank => rank.level === level)?.manaCost;
}
export interface BattleClass {
  id: string;
  name: string;
  description: string;
  preview: string;
  actor: ActorDefinition;
  attributes: { name: string; value: number }[];
  skills: string[];
  basicAttack: BasicAttackBinding;
}
export interface BattleCatalog {
  statusAttackBuffs?: Partial<Record<BattleBuffKey, BattleBuffEffect>>;
  feedback: CombatFeedbackDefinition;
  classes: BattleClass[];
  skills: Record<string, SkillDefinition>;
  basicAttacks: Record<string, BasicAttackDefinition>;
  enemies: EnemyDefinition[];
  attackEffects: Record<string, AttackEffectDefinition>;
}
export interface EnemyBehavior {
  aggression: 'active' | 'passive' | 'none';
  engagement?: 'map-wide';
  awarenessRangeUnits: number;
  moveSpeedPxPerSecond: number;
  canMove: boolean;
  canTurn: boolean;
  wander?: { idleDurationMs: number };
}
export interface EnemyDefinition {
  stateRules?: StateApplicationRules;
  acceptsBuffs?: boolean;
  waterImmune?: boolean;
  defeatPresentation?: 'vanish';
  level: number | null;
  maxHealth: number;
  attributes: EnemyAttributes;
  skills?: EnemySkill[];
  commandAction?: EnemyPlayableSkill;
  behavior: EnemyBehavior;
  basicAttack: BasicAttackBinding | null;
  displayOnlyReason?: string;
  id: string;
  name: string;
  specialRank?: 0 | 1 | 2 | 3;
  variant: string;
  actor: ActorDefinition;
}
type EnemySkill = EnemyPlayableSkill | { id: string; name: string; unavailableReason: string };
export type EnemyReleaseCondition = 'hp-below-30' | 'hp-below-70' | 'hp-below-50' | 'hp-below-95' | 'always';

export interface EnemyPlayableSkill {
  previewNote?: string;
  level?: number; manaCost?: number; frequency?: number;
  releaseCondition?: EnemyReleaseCondition;
  once?: boolean;
  id: string;
  name: string;
  action: SkillAction;
  companionAction?: SkillAction;
  clips: Record<Facing, ClipName>;
}
export function enemySkills(enemy: Pick<EnemyDefinition, 'skills'>): EnemyPlayableSkill[] {
  return (enemy.skills ?? []).filter((skill): skill is EnemyPlayableSkill => 'action' in skill);
}
export const LOGIC_FRAME_MS = 60;

export interface PlacedEnemy {
  key: string; enemyId: string;
  /** 本次实例的落位点：创建或恢复时决定，AI 移动不会回写。 */
  spawn: Point;
  health?: number; mana?: number; level?: number; elite?: boolean;
  overrideMaxHealth?: number;
  summonedBy?: string;
  summonedStats?: { maxHealth: number; physicalAttack?: number; magicAttack?: number; physicalResistanceBonus: number; magicResistance: number };
  summonTauntChance?: number;
  summonedBySkill?: string
}
