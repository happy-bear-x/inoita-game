import {
  ACCEPTED_LEARNED_BUFF_SKILLS,
  LOGIC_FRAME_MS,
  LEARNED_REACTION_SKILLS,
  type ActionDispatchDefinition,
  type BasicAttackBinding,
  type BasicAttackComboStep,
  type BasicAttackDefinition,
  type BattleBuffEffect,
  type BattleCatalog,
  type EnemyBehavior,
  type SkillAction,
  type SkillAfterimages,
  type SkillCharge,
  type SkillEffectCue,
  type SkillTransition,
  type SkillVisualEffect,
  type StateDurationProfile,
} from '../domain/battle.ts';
import { BATTLE_BUFF_KEYS, BATTLE_STATE_KEYS, BATTLE_STAT_KEYS } from '../domain/battle-semantics.ts';
import type { BuffReactionBuff } from '../domain/buff-reactions.ts';
import { PRIMARY_STATS } from '../domain/character-stats.ts';
import type { CombatFeedbackDefinition } from '../domain/combat-feedback.ts';
import type { EnemyAttributes } from '../domain/enemy-stats.ts';
import type { StateApplicationRules } from '../domain/state-application.ts';
import {
  actor,
  array,
  boolean,
  count,
  descriptionParts,
  effectClip,
  file,
  integer,
  nonnegative,
  nullable,
  number,
  object,
  oneOf,
  optional,
  positive,
  record,
  requireValue,
  shape,
  signedInteger,
  strings,
  text,
  variant,
  type Check,
} from './validation-primitives.ts';

export const FACINGS = ['south', 'west', 'north', 'east'] as const;
export const HEADINGS = [0, 23, 45, 68, 90, 112, 135, 157, 180, 203, 225, 248, 270, 292, 315, 337].map(angle => `heading-${angle}`);

const target = oneOf('self', 'current', 'area', 'target-area', 'ally', 'ally-heal', 'party', 'party-ally', 'enemy', 'none');
const transition = shape<SkillTransition>({
  directional: optional(boolean),
  missEffects: optional(array(object({ effect: text, recipient: oneOf('caster', 'target'), placement: oneOf('attached', 'ground', 'above-characters') }))),
  casterStrikes: optional(object({ effect: text, offsets: array(object({ x: signedInteger, y: signedInteger })) })),
  anchor: optional(oneOf('target', 'caster')),
  kind: oneOf('stationary', 'trace', 'position'),
  effect: nullable(text),
  actionEffect: nullable(text),
  switchFrame: integer,
  stepDistancePx: number,
  offsetX: number,
  offsetY: number,
});
const visualEffect = shape<SkillVisualEffect>({
  effect: text,
  recipient: oneOf('caster', 'target'),
  placement: oneOf('attached', 'ground', 'above-characters'),
  variant: optional(oneOf('default', 'north', 'south', 'east', 'west')),
});
const actionDispatch = shape<ActionDispatchDefinition>({
  breaksStealth: boolean,
  casterEffects: optional(array(object({
    effect: text,
    recipient: oneOf('caster'),
    placement: oneOf('attached', 'ground', 'above-characters'),
    variant: optional(oneOf('default', 'north', 'south', 'east', 'west')),
  }))),
  shake: optional(boolean),
  vibrationMs: optional(count),
  sound: optional(text),
});
const charge = shape<SkillCharge>({
  arrivalFrame: integer,
  closeDistanceUnits: positive,
  lungeDistancePx: positive,
  stoppingDistanceUnits: positive,
  gridSizePx: positive,
});
const afterimages = shape<SkillAfterimages>({ frame: integer, opacity: number, distancesPx: array(positive) });
const angleDegrees: Check = (v, p) => {
  positive(v, p);
  requireValue((v as number) <= 360, p, '张角不能超过 360 度');
};
const areaShape = variant('kind', {
  line: object({ kind: oneOf('line'), lengthPx: positive, halfWidthPx: positive, backSlackPx: optional(nonnegative) }),
  sector: object({ kind: oneOf('sector'), radiusPx: positive, angleDeg: angleDegrees, backSlackPx: optional(nonnegative) }),
  'front-circle': object({ kind: oneOf('front-circle'), forwardOffsetPx: nonnegative, radiusPx: positive }),
  cross: object({ kind: oneOf('cross'), lengthPx: positive, verticalLengthPx: optional(positive), halfWidthPx: positive }),
});
const basicTargeting = object({
  target: oneOf('area'),
  targetRangePx: positive,
  targetRangeMetric: optional(oneOf('octagonal-grid')),
  areaShape: optional(areaShape),
  maxTargets: optional(count),
});
const cue = shape<SkillEffectCue>({
  target,
  targetRangePx: number,
  targetSelection: optional(oneOf('search', 'reuse-previous')),
  unitFeedbackPolicy: optional(oneOf('always')),
  sound: optional(text),
  targetRangeMetric: optional(oneOf('octagonal-grid')),
  areaShape: optional(areaShape),
  maxTargets: optional(count),
  effects: array(visualEffect),
});
const skillEvent = (v: unknown, p: string) => {
  requireValue(v && typeof v === 'object', p, '需要技能事件');
  const event = v as { kind?: string };
  const fields: Record<string, Check> = {
    feedback: object({ kind: oneOf('feedback'), frame: integer, shake: optional(boolean), vibrationMs: optional(count), sound: optional(text) }),
    cast: object({ kind: oneOf('cast'), frame: integer, effect: visualEffect }),
    units: object({ kind: oneOf('units'), frame: integer, cues: array(cue), dispatch: optional(actionDispatch) }),
    caster: object({ kind: oneOf('caster'), frame: integer, effects: array(visualEffect) }),
    swing: object({ kind: oneOf('swing'), frame: integer, effects: array(visualEffect) }),
    impact: object({ kind: oneOf('impact'), frame: integer, target, effect: visualEffect }),
    spawn: object({ kind: oneOf('spawn'), frame: integer, until: integer, effect: text, placement: oneOf('attached', 'ground', 'above-characters'), marginPx: integer }),
    'capture-targets': object({ kind: oneOf('capture-targets'), frame: integer, target, targetRangePx: number, limit: count }),
    'captured-effect': object({ kind: oneOf('captured-effect'), frame: integer, effect: text, placement: oneOf('ground', 'above-characters') }),
    summon: object({
      kind: oneOf('summon'),
      frame: integer,
      dispatch: optional(actionDispatch),
      creatures: array(object({ enemyId: text })),
      effect: text,
      placement: object({ searchGapPx: positive, searchExtentPx: positive, offsetChoices: array(object({ x: number, y: number })), jitterPx: integer }),
    }),
    screen: object({ kind: oneOf('screen'), frame: integer, fillTransparency: integer }),
  };
  const check = fields[event.kind ?? ''];
  requireValue(check, p, `未知技能事件类型 ${event.kind}`);
  check(v, p);
};
const combatOperation = variant('kind', {
  keep: object({ kind: oneOf('keep') }),
  ...Object.fromEntries(['set', 'add', 'subtract'].map(kind => [kind, object({ kind: oneOf(kind), amount: signedInteger })])),
  multiply: object({ kind: oneOf('multiply'), factor: signedInteger }),
  divide: object({ kind: oneOf('divide'), divisor: signedInteger }),
  ...Object.fromEntries(['multiply-thousandth', 'increase-thousandth', 'decrease-thousandth'].map(kind =>
    [kind, object({ kind: oneOf(kind), ratePerThousand: signedInteger })])),
});
const buffPeriodic = variant('kind', {
  'fixed-damage': object({ kind: oneOf('fixed-damage'), amount: signedInteger }),
  'magic-curse': object({ kind: oneOf('magic-curse'), ratePerThousand: signedInteger, healEffect: optional(text) }),
  'normal-damage': object({ kind: oneOf('normal-damage'), operation: combatOperation }),
  'attack-damage': object({ kind: oneOf('attack-damage'), source: oneOf('physical', 'magic'), operation: combatOperation }),
  healing: object({ kind: oneOf('healing'), attribute: oneOf(...BATTLE_STAT_KEYS), operation: combatOperation }),
  'attribute-damage': object({ kind: oneOf('attribute-damage'), attribute: oneOf(...BATTLE_STAT_KEYS), operation: combatOperation }),
  visual: object({ kind: oneOf('visual'), effect: text }),
});
const stateFrameDuration = object({ lastActiveFrame: integer });
const stateDurationProfile = shape<StateDurationProfile>({
  normal: stateFrameDuration,
  targetShortened: optional(stateFrameDuration),
  buffShortened: optional(stateFrameDuration),
  buffAndTargetShortened: optional(stateFrameDuration),
});
const stateDurationScale: Check = (v, p) => requireValue(v === 1 || v === 0.5, p, '需要完整或减半的状态持续期');
const stateRules = shape<StateApplicationRules>({
  immuneToAllStates: optional(boolean),
  immuneStates: optional(array(oneOf(...BATTLE_STATE_KEYS))),
  durationScale: optional(stateDurationScale),
  buffDurationScaleByState: optional(object(Object.fromEntries(BATTLE_STATE_KEYS.map(state => [state, optional(stateDurationScale)])))),
  frameDurationScale: optional(stateDurationScale),
});
const buffEffectFields = shape<BattleBuffEffect>({
  durationMs: integer,
  tickMs: integer,
  maxStacks: optional(count),
  applicationEffect: optional(text),
  invalidatesAttributes: optional(array(oneOf(...BATTLE_STAT_KEYS))),
  onApply: optional(array(variant('kind', {
    'restore-health-from-max-health': object({ kind: oneOf('restore-health-from-max-health'), operation: combatOperation }),
    'add-mana': object({ kind: oneOf('add-mana'), value: integer }),
  }))),
  onAccepted: optional(array(object({
    kind: oneOf('apply-learned-buff'),
    skill: oneOf(...ACCEPTED_LEARNED_BUFF_SKILLS),
    target: oneOf('source', 'target'),
  }))),
  loopEffects: optional(array(object({ effect: text, firstFrameAge: integer }))),
  stateDurationProfiles: optional(object(Object.fromEntries(BATTLE_STATE_KEYS.map(state => [state, optional(stateDurationProfile)])))),
  reactions: optional(array((v, p) => buffReaction(v, p))),
  simulationFrames: optional(object({ lastActiveFrame: integer, pulseIntervalFrames: optional(count), pulseAfterAgeIncrement: optional(boolean) })),
  appearanceColors: optional(array(object({ red: integer, green: integer, blue: integer }))),
  attributeRamps: optional(array(object({ attribute: oneOf(...BATTLE_STAT_KEYS), operation: combatOperation, intervalFrames: count }))),
  durationRateFromOwner: optional(object({ attribute: oneOf(...BATTLE_STAT_KEYS), baseFrames: integer })),
  durationFramesFromOwner: optional(object({ attribute: oneOf(...BATTLE_STAT_KEYS) })),
  modifiers: array(object({ attribute: oneOf(...BATTLE_STAT_KEYS), operation: combatOperation })),
  states: array(oneOf(...BATTLE_STATE_KEYS)),
  periodic: array(buffPeriodic),
});
const buffEffect: Check = (v, p) => {
  buffEffectFields(v, p);
  const effect = v as {
    durationMs: number;
    tickMs: number;
    periodic: unknown[];
    states: string[];
    attributeRamps?: unknown[];
    durationRateFromOwner?: unknown;
    stateDurationProfiles?: Record<string, unknown>;
    simulationFrames?: { lastActiveFrame: number; pulseIntervalFrames?: number; pulseAfterAgeIncrement?: boolean };
  };
  if (effect.attributeRamps?.length) requireValue(effect.simulationFrames, `${p}.simulationFrames`, '逐段属性斜坡需要母Buff帧计时');
  if (effect.durationRateFromOwner) requireValue(effect.simulationFrames, `${p}.simulationFrames`, '按主人比例放大的寿命需要母Buff帧计时');
  if (effect.stateDurationProfiles) {
    requireValue(effect.simulationFrames, `${p}.simulationFrames`, '独立状态帧龄需要母Buff帧计时');
    for (const state of effect.states) requireValue(effect.stateDurationProfiles[state], `${p}.stateDurationProfiles.${state}`, '需要声明状态的寿命方案');
    for (const state of Object.keys(effect.stateDurationProfiles)) requireValue(effect.states.includes(state), `${p}.stateDurationProfiles.${state}`, '寿命方案需要对应声明状态');
  }
  const frames = effect.simulationFrames;
  if (!frames) return;
  requireValue(effect.durationMs === (frames.lastActiveFrame + 1) * LOGIC_FRAME_MS, `${p}.durationMs`, '需要首个逻辑处理到到期之间的时长');
  requireValue(effect.tickMs === (frames.pulseIntervalFrames ?? 0) * LOGIC_FRAME_MS, `${p}.tickMs`, '需要与逻辑脉冲间隔一致');
  if (frames.pulseAfterAgeIncrement) requireValue(frames.pulseIntervalFrames !== undefined, `${p}.simulationFrames.pulseAfterAgeIncrement`, '计龄后脉冲需要逻辑脉冲间隔');
  requireValue(!effect.periodic.length || frames.pulseIntervalFrames !== undefined, `${p}.simulationFrames.pulseIntervalFrames`, '周期效果需要逻辑脉冲间隔');
};
const combatUnit = variant('effect', {
  ...Object.fromEntries(['physical', 'magic', 'heal', 'drain'].map(effect => [effect, object({
    effect: oneOf(effect),
    source: oneOf('physicalAttack', 'magicAttack', 'maxHealth', 'bestNormalDamage', 'none'),
    attributeWeights: object(Object.fromEntries(PRIMARY_STATS.map(stat => [stat, signedInteger]))),
    ranks: array(object({ fixedAddition: signedInteger, operation: combatOperation })),
    ownerValues: optional(boolean),
  })])),
  'self-damage': object({
    effect: oneOf('self-damage'),
    source: oneOf('physicalAttack', 'magicAttack', 'maxHealth', 'bestNormalDamage', 'none'),
    attributeWeights: object(Object.fromEntries(PRIMARY_STATS.map(stat => [stat, signedInteger]))),
    ranks: array(object({ fixedAddition: signedInteger, operation: combatOperation })),
    alsoAppliesLearnedBuff: optional(oneOf(...LEARNED_REACTION_SKILLS)),
  }),
  state: object({
    effect: oneOf('state'),
    state: oneOf(...BATTLE_STATE_KEYS),
    ranks: array(object({ chanceThreshold: integer, durationMs: integer, stateDurationProfile: optional(stateDurationProfile) })),
  }),
  buff: object({
    effect: oneOf('buff'),
    buff: oneOf(...BATTLE_BUFF_KEYS),
    ranks: array(object({ strength: signedInteger, chanceThreshold: integer, effect: buffEffect })),
  }),
  summon: object({
    effect: oneOf('summon'),
    creature: text,
    ranks: array(object({
      durationMs: count,
      simulationFrames: optional(object({ lastActiveFrame: integer })),
      attackRatePerThousand: optional(integer),
      healthRatePerThousand: optional(integer),
      tauntChanceThreshold: optional(integer),
    })),
    lifetimeFromOwner: optional(object({ attribute: oneOf(...BATTLE_STAT_KEYS), perPoint: integer, base: integer })),
    ownerDerived: optional(object({
      attack: object({ attribute: oneOf('physicalAttack', 'magicAttack'), perLevel: integer, flat: integer }),
      health: object({ perLevel: integer, flat: integer }),
      physicalResistanceBonus: integer,
      magicResistance: integer,
    })),
    appearanceEffects: optional(array(visualEffect)),
  }),
  'set-attribute': object({ effect: oneOf('set-attribute'), attribute: oneOf(...BATTLE_STAT_KEYS), ranks: array(combatOperation) }),
  'clear-attribute': object({ effect: oneOf('clear-attribute'), attribute: oneOf(...BATTLE_STAT_KEYS) }),
  ...Object.fromEntries(['action', 'taunt', 'visual'].map(effect => [effect, object({ effect: oneOf(effect) })])),
});
export const skillAction = shape<SkillAction>({
  requiredOffhand: optional(oneOf('shield')),
  requiresActiveSummon: optional(boolean),
  hitEffectStyle: optional(oneOf('weapon', 'skill')),
  manaGemDrop: optional(oneOf('skill', 'weapon')),
  combatUnits: optional(array(combatUnit)),
  usesSkillDamageBuff: optional(boolean),
  repeat: optional(object({
    restartAfterFrame: count,
    countByLevel: array(count),
    requiresLivingTarget: optional(boolean),
    endsWithoutTarget: optional(boolean),
    facesTargetOnRelease: optional(boolean),
  })),
  charge: optional(charge),
  rearTeleport: optional(object({ frame: count })),
  afterimages: optional(afterimages),
  requiresTarget: optional(boolean),
  minHealthRatePerThousand: optional(count),
  events: array(skillEvent),
  cooldownFrames: integer,
  approachDistanceUnits: number,
  searchRadiusPx: positive,
  transition: nullable(transition),
  effectNames: optional(strings),
  soundNames: optional(strings),
  summonNames: optional(strings),
  eventFrames: optional(record(array(integer))),
});
const passiveUnit = object({
  attribute: oneOf(...BATTLE_STAT_KEYS),
  condition: oneOf('always', 'weapon-two-handed', 'weapon-short-or-long-sword', 'weapon-mace', 'weapon-spear', 'stealthed'),
  ranks: array(combatOperation),
});
const reactionBuff = shape<BuffReactionBuff>({ key: oneOf(...BATTLE_BUFF_KEYS), rankPriority: count, effect: buffEffect });
const buffReaction = variant('kind', {
  ...Object.fromEntries(['physical-avoidance', 'physical-success-party'].map(kind => [kind, object({ kind: oneOf(kind), buff: reactionBuff })])),
  'mana-on-physical-success': object({ kind: oneOf('mana-on-physical-success'), amount: positive, effect: oneOf('mana-recovery') }),
  'weapon-block-counter': object({ kind: oneOf('weapon-block-counter'), buff: reactionBuff }),
  'weapon-block-stun': object({ kind: oneOf('weapon-block-stun'), state: oneOf(...BATTLE_STATE_KEYS), durationAttribute: oneOf(...BATTLE_STAT_KEYS) }),
  'physical-success-threat': object({ kind: oneOf('physical-success-threat') }),
});
const skillReaction = variant('kind', {
  flare: object({
    kind: oneOf('flare'),
    chanceThreshold: integer,
    offhandChanceThreshold: integer,
    stealthFromLearnedSkill: oneOf('whist'),
    effect: oneOf('smoke-puff'),
    unlearnedStealth: object({ key: oneOf('whist'), rankPriority: integer, effect: buffEffect }),
  }),
  'soul-sword': object({
    kind: oneOf('soul-sword'),
    chanceThreshold: integer,
    buffFromLearnedSkill: oneOf('dark-strike'),
    physicalEffects: strings,
    magicEffects: strings,
  }),
  'blood-sword': object({ kind: oneOf('blood-sword'), lifeDrainPerThousand: integer }),
  'blood-thirst': object({ kind: oneOf('blood-thirst'), lifeEffect: oneOf('life-drain'), manaEffect: oneOf('mana-recovery') }),
  'shield-of-rage': object({ kind: oneOf('shield-of-rage'), buff: reactionBuff }),
  'shield-of-trust': object({ kind: oneOf('shield-of-trust'), buff: object({ key: oneOf('shield-of-trust'), rankPriority: count, effect: buffEffect }) }),
  'blood-revenge': object({ kind: oneOf('blood-revenge'), buff: object({ key: oneOf('blood-revenge'), rankPriority: count, effect: buffEffect }) }),
  'bard-of-destruction': object({ kind: oneOf('bard-of-destruction'), buff: object({ key: oneOf('bard-of-destruction'), rankPriority: count, effect: buffEffect }) }),
  'deep-breath': object({ kind: oneOf('deep-breath'), buff: object({ key: oneOf('deep-breath'), rankPriority: count, effect: buffEffect }) }),
  sniping: object({ kind: oneOf('sniping'), buff: object({ key: oneOf('sniping'), rankPriority: count, effect: buffEffect }) }),
  'ordination-prayer': object({ kind: oneOf('ordination-prayer'), chanceThreshold: integer, buff: object({ key: oneOf('ordination-prayer'), rankPriority: count, effect: buffEffect }) }),
  'magic-insight': object({ kind: oneOf('magic-insight'), buff: object({ key: oneOf('magic-insight'), rankPriority: count, effect: buffEffect }) }),
  disturbance: object({ kind: oneOf('disturbance'), chanceThreshold: integer }),
  'lightning-of-hell': object({ kind: oneOf('lightning-of-hell'), chanceThreshold: integer }),
  'god-of-justice': object({ kind: oneOf('god-of-justice'), chanceThreshold: integer }),
  'clever-fellow': object({ kind: oneOf('clever-fellow'), chanceThreshold: integer }),
  'owner-mana-restore': object({ kind: oneOf('owner-mana-restore'), amount: integer, effect: oneOf('mana-recovery') }),
  'dark-sense': object({ kind: oneOf('dark-sense'), buff: object({ key: oneOf('dark-sense'), rankPriority: count, effect: buffEffect }) }),
  'armor-penetration': object({ kind: oneOf('armor-penetration'), buff: object({ key: oneOf('armor-break'), rankPriority: count, effect: buffEffect }) }),
  'revenge-incarnate': object({ kind: oneOf('revenge-incarnate'), buff: object({ key: oneOf('revenge-incarnate'), rankPriority: count, effect: buffEffect }) }),
  ...Object.fromEntries(['flares-of-pain', 'wrath-of-darkness'].map(kind =>
    [kind, object({ kind: oneOf(kind), chanceThreshold: integer, buff: reactionBuff })])),
});
const basicAttackDamage: Check = (value, path) => {
  combatUnit(value, path);
  const unit = value as { effect: string; ranks: unknown[] };
  requireValue(unit.effect === 'physical' || unit.effect === 'magic', path + '.effect', '普攻需要物理或魔法伤害');
  requireValue(unit.ranks.length === 1, path + '.ranks', '普攻需要一份等级公式');
};
const basicAttackComboStep = shape<BasicAttackComboStep>({
  clips: object({ north: text, south: text, east: text, west: text }),
  dispatch: optional(actionDispatch),
  hitEffectStyle: optional(oneOf('weapon', 'skill')),
  manaGemDrop: optional(oneOf('skill', 'weapon')),
  timing: optional(oneOf('fixed-animation')),
  targeting: optional(basicTargeting),
  frameDurationMs: optional(positive),
  cycleFrames: optional(count),
  approachDistanceUnits: optional(number),
  searchRadiusPx: optional(positive),
  strikeFrame: optional(integer),
  strikes: optional(array(object({ frame: integer, hand: oneOf('main-hand', 'offhand') }))),
  swingFrame: optional(nullable(integer)),
  swingOrder: optional(oneOf('after-strike')),
  projectilePlacement: optional(oneOf('world', 'above-characters')),
  swingPlacement: optional(oneOf('world', 'above-characters')),
  impactPlacement: optional(oneOf('world', 'attached')),
  swings: optional(strings),
  impacts: optional(strings),
  targetEffects: optional(array(visualEffect)),
  transition: optional(transition),
  projectile: optional(nullable(object({ effect: text, stepDistancePx: positive, stepDurationMs: positive, offsetX: number, offsetY: number }))),
});
const basicAttackFields = shape<BasicAttackDefinition>({
  damage: basicAttackDamage,
  dispatch: optional(actionDispatch),
  hitEffectStyle: optional(oneOf('weapon', 'skill')),
  manaGemDrop: optional(oneOf('skill', 'weapon')),
  timing: optional(oneOf('fixed-animation')),
  targeting: optional(basicTargeting),
  frameDurationMs: positive,
  cycleFrames: count,
  approachDistanceUnits: number,
  searchRadiusPx: positive,
  strikeFrame: integer,
  strikes: optional(array(object({ frame: integer, hand: oneOf('main-hand', 'offhand') }))),
  swingFrame: nullable(integer),
  swingOrder: optional(oneOf('after-strike')),
  projectilePlacement: optional(oneOf('world', 'above-characters')),
  swingPlacement: optional(oneOf('world', 'above-characters')),
  impactPlacement: optional(oneOf('world', 'attached')),
  swings: strings,
  impacts: strings,
  targetEffects: optional(array(visualEffect)),
  transition: optional(transition),
  projectile: nullable(object({ effect: text, stepDistancePx: positive, stepDurationMs: positive, offsetX: number, offsetY: number })),
  combo: optional(array(basicAttackComboStep)),
});
export const basicAttack: Check = (value, path) => {
  basicAttackFields(value, path);
  const attack = value as BattleCatalog['basicAttacks'][string];
  if (attack.timing === 'fixed-animation') {
    requireValue(attack.strikeFrame < attack.cycleFrames, `${path}.strikeFrame`, '固定动画需要包含出手帧');
    requireValue(attack.swingFrame === null || attack.swingFrame < attack.cycleFrames, `${path}.swingFrame`, '固定动画需要包含挥击帧');
  }
  if (attack.targeting) requireValue(!attack.strikes && !attack.projectile && !attack.transition, `${path}.targeting`, '范围普攻需要一次直接出手');
  if (attack.combo) {
    requireValue(attack.combo.length > 0 && attack.combo.length <= 2, `${path}.combo`, '普攻最多三段');
    for (const [index, step] of attack.combo.entries()) {
      const stepPath = `${path}.combo[${index}]`;
      const cycle = step.cycleFrames ?? attack.cycleFrames;
      const strike = step.strikeFrame ?? attack.strikeFrame;
      const effective = Math.max(cycle, strike + 1);
      const swing = step.swingFrame === undefined ? attack.swingFrame : step.swingFrame;
      requireValue(swing === null || swing < effective, `${stepPath}.swingFrame`, '挥击帧超出有效周期');
      if ((step.timing ?? attack.timing) === 'fixed-animation') {
        requireValue(strike < cycle, `${stepPath}.strikeFrame`, '固定动画需要包含出手帧');
        requireValue(swing === null || swing < cycle, `${stepPath}.swingFrame`, '固定动画需要包含挥击帧');
      }
    }
  }
};
export const boundBasicAttack: Check = (value, path) => {
  const { clips, ...attack } = value as Record<string, unknown>;
  basicAttack(attack, path);
  object({ north: text, south: text, east: text, west: text })(clips, `${path}.clips`);
};
const binding = shape<BasicAttackBinding>({ profileId: text, clips: object({ north: text, south: text, east: text, west: text }) });
const enemyReleaseCondition = oneOf('hp-below-30', 'hp-below-70', 'hp-below-50', 'hp-below-95', 'always');
const enemySkill: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要怪物技能');
  ('unavailableReason' in v
    ? object({ id: text, name: text, unavailableReason: text })
    : object({
        id: text,
        name: text,
        previewNote: optional(text),
        releaseCondition: optional(enemyReleaseCondition),
        once: optional(boolean),
        action: skillAction,
        companionAction: optional(skillAction),
        clips: object({ north: text, south: text, east: text, west: text }),
      }))(v, p);
};
const behavior = shape<EnemyBehavior>({
  aggression: oneOf('active', 'passive', 'none'),
  engagement: optional(oneOf('map-wide')),
  awarenessRangeUnits: integer,
  moveSpeedPxPerSecond: number,
  canMove: boolean,
  canTurn: boolean,
  wander: optional(object({ idleDurationMs: positive })),
});
const enemyAttributes = shape<EnemyAttributes>({
  maxMana: integer,
  physicalAttack: integer,
  magicAttack: integer,
  defense: integer,
  defenseRate: integer,
  physicalResistanceBonus: integer,
  magicResistance: integer,
  hitBonus: integer,
  evasionBonus: integer,
  criticalRate: integer,
  criticalResistance: integer,
  criticalDamageResistance: integer,
  criticalDamage: integer,
  weaponBlock: integer,
  shieldBlock: integer,
});
const feedback = shape<CombatFeedbackDefinition>({
  digits: object({ enemy: strings, enemyCritical: strings, party: strings, partyCritical: strings, miss: strings }),
  normalImpacts: strings,
  skillImpact: text,
  criticalImpact: text,
  criticalRing: text,
  criticalBursts: strings,
  missEffect: text,
  shakeOffsets: array(object({ x: number, y: number })),
});
const skillDetail = object({
  label: text,
  value: text,
  kind: optional(oneOf('mana', 'cooldown', 'effect')),
  effectIndex: optional(integer),
  valueSpacing: optional(boolean),
  zeroValue: optional(text),
  valueParts: optional(descriptionParts),
});
const skillDisplayRow = object({
  label: text,
  kind: optional(oneOf('mana', 'cooldown', 'effect')),
  effectIndex: optional(integer),
  valueSpacing: optional(boolean),
  template: text,
  decimals: integer,
  highlight: boolean,
  zeroText: text,
});
const skillRank = object({
  level: positive,
  manaCost: integer,
  pointCost: positive,
  investedSkillPoints: optional(integer),
  details: optional(array(skillDetail)),
  displayValues: optional(array(number)),
});
const skillGrowthFields = {
  requiredInvestedSkillPoints: optional(integer),
  ranks: array(skillRank),
  display: optional(array(skillDisplayRow)),
  action: nullable(skillAction),
  followUpAction: optional(skillAction),
  passiveUnits: optional(array(passiveUnit)),
  reactionsByRank: optional(array(array(skillReaction))),
};
export const battle = shape<BattleCatalog>({
  statusAttackBuffs: optional(object(Object.fromEntries(BATTLE_BUFF_KEYS.map(key => [key, optional(buffEffect)])))),
  feedback,
  classes: array(object({
    id: text,
    name: text,
    description: text,
    preview: file,
    actor,
    attributes: array(object({ name: text, value: number })),
    skills: strings,
    basicAttack: binding,
  })),
  basicAttacks: record(basicAttack),
  skills: record(object({
    id: text,
    name: text,
    kind: oneOf('active', 'passive'),
    icon: file,
    description: text,
    descriptionParts: optional(descriptionParts),
    normalMaxLevel: positive,
    ...skillGrowthFields,
    companion: object(skillGrowthFields),
  })),
  enemies: array(object({
    stateRules: optional(stateRules),
    acceptsBuffs: optional(boolean),
    waterImmune: optional(boolean),
    skills: optional(array(enemySkill)),
    commandAction: optional(enemySkill),
    id: text,
    name: text,
    specialRank: optional((v, p) => {
      integer(v, p);
      requireValue((v as number) <= 3, p, '特殊怪分类必须在 0-3');
    }),
    level: nullable(count),
    maxHealth: count,
    attributes: enemyAttributes,
    variant: text,
    actor,
    behavior,
    basicAttack: nullable(binding),
    displayOnlyReason: optional(text),
    defeatPresentation: optional(oneOf('vanish')),
  })),
  attackEffects: record(object({
    clips: record(effectClip),
    attachmentPoint: optional(oneOf('feet', 'effect-anchor')),
    attachedLifetime: optional(oneOf('action', 'character')),
  })),
});
