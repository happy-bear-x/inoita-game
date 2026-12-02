import { resolveBasicAttack } from '../domain/basic-attack.ts';
import {
  LOGIC_FRAME_MS,
  enemySkills,
  type BasicAttackBinding,
  type BattleCatalog,
  type EffectPlacement,
  type ResolvedBasicAttack,
  type SkillAction,
} from '../domain/battle.ts';
import { buffEffectNames } from '../domain/buff-effects.ts';
import { DIGIT_FRAME_COUNT, feedbackEffects } from '../domain/combat-feedback.ts';
import { COMBAT_OUTCOME_EFFECTS } from '../domain/combat-outcomes.ts';
import type { ActorDefinition, AnimationClip } from '../domain/content.ts';
import { effectProblems } from '../domain/effect-colors.ts';
import { MAX_ENEMY_LEVEL } from '../domain/enemy-stats.ts';
import type { WardrobeCatalog } from '../domain/wardrobe.ts';
import { FACINGS, HEADINGS, battle } from './battle-schema-validation.ts';
import { requireValue, unique } from './validation-primitives.ts';

function frame(index: number | null, clipValue: AnimationClip, path: string): void {
  if (index !== null) requireValue(index >= 0 && index < clipValue.frames, path, `触发帧越界 ${index}`);
}

function checkSkillDisplay(
  id: string,
  profile: { display?: readonly { template: string }[]; ranks: readonly { details?: readonly unknown[]; displayValues?: readonly number[] }[] },
): void {
  if (profile.display) {
    requireValue(profile.display.length > 0, id, '技能展示模板不能为空');
    for (const row of profile.display) requireValue(row.template.includes('{v}'), id, '技能展示模板缺少 {v}');
    for (const rank of profile.ranks) {
      requireValue(!!rank.displayValues && rank.displayValues.length === profile.display.length, id, '技能展示数值必须覆盖全部模板行');
    }
    return;
  }
  for (const rank of profile.ranks) requireValue(!!rank.details?.length, id, '技能缺少 details 或 display');
}

function checkEffectVariants(result: BattleCatalog, name: string | null, variants: readonly string[]): void {
  if (!name) return;
  for (const item of variants) requireValue(result.attackEffects[name]?.clips[item], `effects.${name}.${item}`, '特效变体缺失');
}

function resolveValidatedAttack(
  result: BattleCatalog,
  character: { id: string; actor: ActorDefinition; basicAttack: BasicAttackBinding | null },
  step = 0,
): ResolvedBasicAttack {
  try {
    return resolveBasicAttack(result, character, undefined, step);
  } catch (error) {
    throw new Error(`内容无效 ${character.id}.basicAttack${step ? `.combo[${step - 1}]` : ''}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function checkBattleAttack(
  result: BattleCatalog,
  character: { id: string; actor: ActorDefinition; basicAttack: BasicAttackBinding | null },
  attachedPlacements: EffectPlacement[],
  validateCombo = true,
): ResolvedBasicAttack {
  const base = resolveValidatedAttack(result, character);
  const profileId = character.basicAttack!.profileId;
  for (const step of validateCombo ? [0, ...(base.combo ?? []).map((_, index) => index + 1)] : [0]) {
    const profile = step === 0 ? base : resolveValidatedAttack(result, character, step);
    const path = step === 0 ? `basicAttacks.${profileId}` : `basicAttacks.${profileId}.combo[${step - 1}]`;
    requireValue(profile.swingFrame === null || profile.swingFrame < profile.effectiveCycleFrames, `${path}.swingFrame`, `挥击帧超出有效周期 ${profile.effectiveCycleFrames}`);
    for (const name of profile.swings) checkEffectVariants(result, name, FACINGS);
    for (const name of profile.impacts) checkEffectVariants(result, name, ['default']);
    if (profile.projectile) checkEffectVariants(result, profile.projectile.effect, HEADINGS);
    for (const item of [...profile.targetEffects ?? [], ...profile.dispatch?.casterEffects ?? []]) {
      checkEffectVariants(result, item.effect, ['default']);
      attachedPlacements.push(item.placement);
    }
    if (profile.transition) {
      checkEffectVariants(result, profile.transition.actionEffect, ['default']);
      checkEffectVariants(result, profile.transition.effect, profile.transition.kind === 'trace' && profile.transition.directional !== false ? HEADINGS : ['default']);
    }
  }
  return base;
}

function checkBattleSkill(
  result: BattleCatalog,
  id: string,
  action: SkillAction,
  actorValue: ActorDefinition,
  clips: Record<typeof FACINGS[number], keyof ActorDefinition['clips']>,
  ranks: number,
  attachedPlacements: EffectPlacement[],
): void {
  const unitFrames = action.events.filter(event => event.kind === 'units').map(event => event.frame);
  for (const event of action.events) {
    if (event.kind !== 'units') continue;
    requireValue(event.cues[0]?.targetSelection !== 'reuse-previous', id, '首个单元必须建立目标列表');
    for (const entry of event.cues) if (entry.unitFeedbackPolicy) requireValue(action.transition, id, '失败反馈策略需要过渡到达');
  }
  if (action.combatUnits) {
    for (const event of action.events) if (event.kind === 'units') requireValue(event.cues.length === action.combatUnits.length, id, '结算单元必须与目标项逐一对应');
    for (const unit of action.combatUnits) {
      if ('ranks' in unit) requireValue(unit.ranks.length === ranks, id, '结算数值必须覆盖全部技能等级');
      if (unit.effect === 'summon' && unit.creature) requireValue(result.enemies.some(enemy => enemy.id === unit.creature), id, '召唤对象缺失');
      for (const visual of unit.effect === 'summon' ? unit.appearanceEffects ?? [] : []) checkEffectVariants(result, visual.effect, ['default']);
      if (unit.effect === 'buff') {
        for (const rank of unit.ranks) for (const name of buffEffectNames(rank.effect)) checkEffectVariants(result, name, ['default']);
      }
    }
  }
  requireValue(action.events.some(event => event.kind !== 'capture-targets'), id, '动作至少要有一个执行或表现事件');
  requireValue(action.events.every((event, index) => index === 0 || action.events[index - 1]!.frame <= event.frame), id, '事件必须按帧号升序排列');
  if (action.repeat) {
    requireValue(action.repeat.countByLevel.length === ranks, id, '重播次数必须覆盖全部技能等级');
    requireValue(unitFrames.includes(action.repeat.restartAfterFrame), id, '重播帧必须是动作执行帧');
  }
  if (action.rearTeleport) requireValue(unitFrames.includes(action.rearTeleport.frame), id, '背后瞬移必须与动作执行帧一致');
  for (const dir of FACINGS) {
    const animation = actorValue.clips[clips[dir]];
    requireValue(animation, id, `动画缺失 ${dir}`);
    const frames = action.events.flatMap(event => event.kind === 'spawn' ? [event.frame, event.until - 1] : [event.frame]);
    for (const index of [...frames, action.repeat?.restartAfterFrame ?? null, action.charge?.arrivalFrame ?? null, action.rearTeleport?.frame ?? null, action.afterimages?.frame ?? null]) {
      frame(index, animation, id);
    }
  }
  if (action.charge) requireValue(action.charge.arrivalFrame < Math.max(...unitFrames), id, '突进必须先抵达再命中');
  if (action.afterimages) requireValue(action.afterimages.opacity >= 0 && action.afterimages.opacity <= 1 && action.afterimages.distancesPx.length > 0, id, '残影透明度或数量无效');
  for (const event of action.events) {
    if (event.kind === 'units') {
      for (const item of [...event.cues.flatMap(entry => entry.effects), ...event.dispatch?.casterEffects ?? []]) {
        checkEffectVariants(result, item.effect, item.variant ? [item.variant] : ['default']);
        attachedPlacements.push(item.placement);
      }
    } else if (event.kind === 'swing') {
      for (const item of event.effects) {
        checkEffectVariants(result, item.effect, item.variant ? [item.variant] : FACINGS);
        attachedPlacements.push(item.placement);
      }
    } else if (event.kind === 'spawn') {
      requireValue(event.frame < event.until, id, '逐帧生成事件的结束帧必须晚于开始帧');
      checkEffectVariants(result, event.effect, ['default']);
      attachedPlacements.push(event.placement);
    } else if (event.kind === 'capture-targets') {
      requireValue(event.targetRangePx >= 0, id, '捕获范围必须非负');
    } else if (event.kind === 'captured-effect') {
      checkEffectVariants(result, event.effect, ['default']);
      attachedPlacements.push(event.placement);
    } else if (event.kind === 'summon') {
      for (const item of event.dispatch?.casterEffects ?? []) {
        checkEffectVariants(result, item.effect, item.variant ? [item.variant] : ['default']);
        attachedPlacements.push(item.placement);
      }
      checkEffectVariants(result, event.effect, ['default']);
      requireValue(event.creatures.length > 0 && event.placement.offsetChoices.length > 0, id, '召唤需要生物与落点');
      for (const creature of event.creatures) requireValue(result.enemies.some(enemy => enemy.id === creature.enemyId), id, `召唤对象缺失 ${creature.enemyId}`);
    } else if (event.kind === 'screen') {
      requireValue(event.fillTransparency >= 0 && event.fillTransparency <= 100, id, '全屏填充透明度需要在 0..100');
    } else if (event.kind === 'feedback') {
      requireValue(event.shake || !!event.sound || !!event.vibrationMs, id, '动作反馈需要震屏、振动或音效');
    } else if ('effects' in event) {
      for (const item of event.effects) {
        checkEffectVariants(result, item.effect, item.variant ? [item.variant] : ['default']);
        attachedPlacements.push(item.placement);
      }
    } else {
      checkEffectVariants(result, event.effect.effect, event.effect.variant ? [event.effect.variant] : ['default']);
      attachedPlacements.push(event.effect.placement);
    }
  }
  if (action.transition) {
    for (const visual of action.transition.missEffects ?? []) {
      checkEffectVariants(result, visual.effect, ['default']);
      attachedPlacements.push(visual.placement);
    }
    checkEffectVariants(result, action.transition.actionEffect, ['default']);
    checkEffectVariants(result, action.transition.effect, action.transition.kind === 'trace' && action.transition.directional !== false ? HEADINGS : ['default']);
  }
}

function validateBattleEnemies(result: BattleCatalog, attachedPlacements: EffectPlacement[]): void {
  for (const enemy of result.enemies) {
    requireValue(enemy.behavior.moveSpeedPxPerSecond >= 0, enemy.id, '移动速度不能小于零');
    const skills = enemySkills(enemy);
    if (enemy.behavior.engagement === 'map-wide') requireValue(enemy.behavior.aggression === 'active' && !!(enemy.basicAttack || skills.length), enemy.id, '全图参战需要主动型敌人及可用攻击能力');
    unique((enemy.skills ?? []).map(skill => skill.id), `${enemy.id}.skills`);
    for (const skill of skills) checkBattleSkill(result, `${enemy.id}.${skill.id}`, skill.action, enemy.actor, skill.clips, 1, attachedPlacements);
    if (enemy.commandAction) {
      checkBattleSkill(result, `${enemy.id}.${enemy.commandAction.id}`, enemy.commandAction.action, enemy.actor, enemy.commandAction.clips, 8, attachedPlacements);
      if (enemy.commandAction.companionAction) {
        checkBattleSkill(result, `${enemy.id}.${enemy.commandAction.id}.companion`, enemy.commandAction.companionAction, enemy.actor, enemy.commandAction.clips, 8, attachedPlacements);
      }
    }
    for (const skill of enemy.skills ?? []) if ('unavailableReason' in skill) requireValue(skill.unavailableReason.trim(), enemy.id, '缺失技能需要说明原因');
    if (!enemy.basicAttack && !skills.length) {
      requireValue(enemy.behavior.aggression === 'none', enemy.id, '主动或被动敌人需要普攻或可用技能');
      requireValue(enemy.displayOnlyReason?.trim(), enemy.id, '只有展示用途的敌人需要说明原因');
    } else {
      if (enemy.basicAttack) checkBattleAttack(result, enemy, attachedPlacements, false);
      for (const dir of FACINGS) requireValue(enemy.actor.clips[`idle-${dir}`], enemy.id, `待机动画缺失 ${dir}`);
    }
    if (enemy.behavior.canMove) {
      requireValue(enemy.behavior.moveSpeedPxPerSecond > 0, enemy.id, '可移动敌人需要正的移动速度');
      for (const dir of FACINGS) requireValue(enemy.actor.clips[`walk-${dir}`], enemy.id, `行走动画缺失 ${dir}`);
    }
    if (enemy.behavior.wander) {
      requireValue(enemy.behavior.canMove && enemy.behavior.canTurn && enemy.behavior.aggression !== 'none', enemy.id, '闲逛需要可移动、可转向的战斗角色');
      requireValue(enemy.behavior.wander.idleDurationMs % LOGIC_FRAME_MS === 0, enemy.id, '闲逛待机时间必须为完整逻辑帧');
    }
  }
}

function validateBattleClasses(
  result: BattleCatalog,
  wardrobe: WardrobeCatalog | undefined,
  attachedPlacements: EffectPlacement[],
): void {
  for (const character of result.classes) {
    requireValue(character.actor.headAnchor, character.id, '头顶状态条需要人物头部锚点');
    const profile = checkBattleAttack(result, character, attachedPlacements);
    const profileId = character.basicAttack.profileId;
    requireValue(profile.impacts.length > 0, `basicAttacks.${profileId}.impacts`, '命中特效不能为空');
    for (const id of character.skills) {
      const definition = result.skills[id];
      requireValue(definition && definition.id === id, id, '技能缺失或标识不一致');
      for (const skill of [definition, { ...definition, ...definition.companion }]) {
        requireValue((skill.kind === 'active') === (skill.action !== null), id, '技能类型与动作不匹配');
        requireValue(skill.normalMaxLevel <= skill.ranks.length, id, '技能普通等级上限无效');
        for (const [index, rank] of skill.ranks.entries()) {
          requireValue(rank.level === index + 1, id, '技能等级必须连续');
          if (rank.investedSkillPoints !== undefined) {
            requireValue(rank.investedSkillPoints >= (index ? skill.ranks[index - 1].investedSkillPoints ?? 0 : 0), id, '技能累计投入值必须递增');
          }
          for (const detail of rank.details ?? []) {
            if (detail.effectIndex !== undefined) requireValue(detail.kind === 'effect' && detail.effectIndex < 3, id, '技能效果行标识无效');
            if (detail.valueParts) requireValue(detail.valueParts.map(part => part.text).join('') === detail.value, id, '技能数值片段与显示值不一致');
          }
        }
        for (const unit of skill.passiveUnits ?? []) {
          requireValue(unit.attribute !== 'maxHealth' && unit.attribute !== 'maxMana', id, '被动不能改生命或法力上限：上限只由面板和增益决定');
          if (skill.kind === 'passive') requireValue(unit.ranks.length === skill.ranks.length, id, '被动效果必须覆盖全部技能等级');
        }
        if (skill.reactionsByRank) {
          requireValue(skill.reactionsByRank.length === skill.ranks.length, id, '触发效果必须覆盖全部技能等级');
          for (const reactions of skill.reactionsByRank) {
            for (const reaction of reactions) {
              const effects = reaction.kind === 'soul-sword'
                ? [...reaction.physicalEffects, ...reaction.magicEffects]
                : reaction.kind === 'blood-thirst'
                  ? [reaction.lifeEffect, reaction.manaEffect]
                  : reaction.kind === 'blood-sword' ? ['life-drain'] : 'buff' in reaction ? buffEffectNames(reaction.buff.effect) : [];
              for (const effectName of effects) requireValue(result.attackEffects[effectName], id, `触发特效 ${effectName} 缺失`);
            }
          }
        }
        if (!skill.action) continue;
        checkBattleSkill(result, id, skill.action, character.actor, { north: `skill-${id}-north`, south: `skill-${id}-south`, east: `skill-${id}-east`, west: `skill-${id}-west` }, skill.ranks.length, attachedPlacements);
      }
    }
    if (!wardrobe) continue;
    for (const [stance, changes] of Object.entries(wardrobe.skillStances[character.id] ?? {})) {
      for (const [id, action] of Object.entries(changes.actions)) {
        requireValue(character.skills.includes(id) && result.skills[id].action, 'wardrobe.skillStances', '武器分支引用的主动技能不存在');
        if (!action) continue;
        const actorCopy = { ...character.actor, clips: { ...character.actor.clips } };
        for (const dir of FACINGS) {
          const key = `skill-${id}-${dir}` as const;
          const pose = changes.poses[key];
          requireValue(pose && wardrobe.poses[pose], id, '武器分支缺少技能动画');
          actorCopy.clips[key] = { ...actorCopy.clips[key]!, frames: wardrobe.poses[pose].frames.length };
        }
        checkBattleSkill(result, `${stance}.${id}`, action, actorCopy, { north: `skill-${id}-north`, south: `skill-${id}-south`, east: `skill-${id}-east`, west: `skill-${id}-west` }, result.skills[id].ranks.length, attachedPlacements);
      }
    }
  }
}

export function parseBattle(value: unknown, wardrobe?: WardrobeCatalog): BattleCatalog {
  battle(value, 'battle');
  const result = value as BattleCatalog;
  for (const [id, skill] of Object.entries(result.skills)) {
    checkSkillDisplay(id, skill);
    if (skill.companion) checkSkillDisplay(id + '.companion', skill.companion);
  }
  for (const enemy of result.enemies) requireValue(enemy.level === null || enemy.level <= MAX_ENEMY_LEVEL, `${enemy.id}.level`, `怪物等级上限为 ${MAX_ENEMY_LEVEL}`);
  for (const problem of effectProblems(result.attackEffects)) throw new Error(`内容无效 ${problem}`);
  unique(result.classes.map(c => c.id), 'classes');
  unique(result.enemies.map(e => e.id), 'enemies');
  for (const name of COMBAT_OUTCOME_EFFECTS) checkEffectVariants(result, name, ['default']);
  for (const name of feedbackEffects(result.feedback)) requireValue(result.attackEffects[name], `feedback.${name}`, '反馈素材缺失');
  for (const name of [...result.feedback.normalImpacts, ...result.feedback.criticalBursts, result.feedback.skillImpact, result.feedback.criticalImpact, result.feedback.criticalRing, result.feedback.missEffect]) {
    checkEffectVariants(result, name, ['default']);
  }
  for (const [style, names] of Object.entries(result.feedback.digits)) {
    requireValue(names.length > 0, `feedback.digits.${style}`, '数字动画不能为空');
    for (const name of names) checkEffectVariants(result, name, style === 'miss' ? [String(DIGIT_FRAME_COUNT)] : Array.from({ length: DIGIT_FRAME_COUNT }, (_, i) => String(i)));
  }
  requireValue(result.feedback.normalImpacts.length > 0 && result.feedback.criticalBursts.length > 0 && result.feedback.shakeOffsets.length === 6, 'feedback', '命中特效或六步震屏缺失');
  const attachedPlacements: EffectPlacement[] = [];
  validateBattleEnemies(result, attachedPlacements);
  validateBattleClasses(result, wardrobe, attachedPlacements);
  if (attachedPlacements.includes('attached')) {
    for (const entry of [...result.classes, ...result.enemies]) requireValue(entry.actor.effectAnchor, entry.actor.id, '跟随特效需要人物锚点');
  }
  if (result.classes.some(character => result.basicAttacks[character.basicAttack.profileId]?.impactPlacement === 'attached')) {
    for (const entry of result.enemies) requireValue(entry.actor.effectAnchor, entry.actor.id, '普攻跟随特效需要敌人锚点');
  }
  return result;
}
