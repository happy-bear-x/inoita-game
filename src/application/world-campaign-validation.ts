import type { BattleCatalog } from '../domain/battle.ts';
import { BATTLE_BUFF_KEYS } from '../domain/battle-semantics.ts';
import type { Campaign } from '../domain/campaign.ts';
import { PRIMARY_STATS, type CharacterStatsCatalog } from '../domain/character-stats.ts';
import type { CompanionGenerationRules } from '../domain/companion-progression.ts';
import { STORY_POSE_NAMES, type ActorDefinition, type AnimationClip, type DialogueAction, type MapWeatherPlacement, type PlacementAuthority, type WorldIndex, type WorldMap } from '../domain/content.ts';
import { blockedNormalAcquisitionIds, EQUIPMENT_SLOTS, reservedAcquisitionIds, type ItemCatalog } from '../domain/items.ts';
import { PARTY_SKILL_USES, type CompanionCatalog, type CompanionDefinition } from '../domain/party.ts';
import type { QuestFact } from '../domain/quest-book.ts';
import { storyConditionReferences, type StoryCondition } from '../domain/story-condition.ts';
import { STORY_TRIGGER_SOURCES, validateStoryGraph, type StoryCommand, type StoryNode, type StoryNodeRef } from '../domain/story-graph.ts';
import { performanceTargets, type PerformanceAction, type StoryCastMember } from '../domain/story-performance.ts';
import type { StoryEncounter } from '../domain/story-world.ts';
import { WEATHER_KINDS, WEATHER_MAX_COUNT } from '../domain/weather.ts';
import { resolvePlacementAuthority } from './placement-authority.ts';
import {
  actor,
  array,
  boolean,
  box,
  count,
  diceFace,
  effectClip,
  exitFacing,
  facing,
  file,
  integer,
  nonEmptyText,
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
  strings,
  text,
  unique,
  variant,
  type Check,
} from './validation-primitives.ts';

const companion = shape<CompanionDefinition>({
  defaultShield: optional(boolean),
  id: text,
  name: text,
  actor: text,
  classId: text,
  elite: boolean,
  source: optional(oneOf('mercenary', 'story')),
  quality: optional(integer),
  recruitable: optional(boolean),
  fixedSkills: optional(array(text)),
});
const companionGeneration = shape<CompanionGenerationRules>({
  emblems: record(object({ classId: nullable(text), qualityWeights: array(integer), guaranteedRare: boolean })),
  training: record(object({ classId: text, position: integer, maxLevel: count, requiredLevels: array(count) })),
  skillChoices: array(array(integer)),
  skillCountWeights: array(array(array(integer))),
  statDice: record(object({ ordinary: array(object({ sides: count, count: count })), rare: array(object({ sides: count, count: count })) })),
  groupPools: record(array(text)),
});
const companionCatalog = shape<CompanionCatalog>({
  definitions: record(companion),
  growth: record(array(object(Object.fromEntries(PRIMARY_STATS.map(key => [key, integer]))))),
  generation: companionGeneration,
  groupSkills: record(object({
    id: text,
    effect: text,
    name: text,
    description: text,
    icon: text,
    value: integer,
    unit: oneOf('drop-ten-thousandth', 'milliseconds', 'percent', 'flag', 'per-thousand'),
  })),
  autoSkills: record(object({ uses: array(oneOf(...PARTY_SKILL_USES)) })),
});

export function parseCompanions(value: unknown): CompanionCatalog {
  companionCatalog(value, 'companions');
  return value as CompanionCatalog;
}

export function validateCompanions(
  catalog: CompanionCatalog,
  world: WorldIndex,
  battle: BattleCatalog,
  stats: CharacterStatsCatalog,
  campaign?: Campaign,
): void {
  for (const [id, definition] of Object.entries(catalog.definitions)) {
    requireValue(id === definition.id, id, '伙伴标识不一致');
    requireValue(world.actors[definition.actor]?.collision, id, '伙伴缺少可移动外观');
    const character = battle.classes.find(entry => entry.id === definition.classId);
    requireValue(character, id, '伙伴职业不存在');
    const actorDef = world.actors[definition.actor];
    for (const clipKey of ['idle', 'walk', 'attack'] as const) {
      for (const dir of ['north', 'south', 'east', 'west'] as const) requireValue(actorDef.clips[`${clipKey}-${dir}`], id, `伙伴动作缺失：${clipKey}-${dir}`);
    }
    for (const skillId of character.skills) {
      if (battle.skills[skillId].action) {
        for (const dir of ['north', 'south', 'east', 'west'] as const) requireValue(actorDef.clips[`skill-${skillId}-${dir}`], id, `伙伴技能动作缺失：${skillId}-${dir}`);
      }
    }
    requireValue(catalog.growth[definition.classId]?.length === stats.maxLevel, id, '伙伴成长等级不完整');
    requireValue(definition.quality === undefined || definition.quality <= 3, id, '佣兵品质无效');
    for (const skillId of definition.fixedSkills ?? []) requireValue(catalog.generation.training[skillId]?.classId === definition.classId, id, '固定技能职业不一致');
  }
  for (const [id, skill] of Object.entries(catalog.generation.training)) {
    requireValue(battle.classes.find(entry => entry.id === skill.classId)?.skills.includes(id), id, '佣兵成长技能不存在');
    requireValue(skill.requiredLevels.length === skill.maxLevel && skill.maxLevel <= battle.skills[id].normalMaxLevel, id, '佣兵技能成长不完整');
    requireValue(skill.requiredLevels.every(level => level >= 1 && level <= stats.maxLevel), id, '伙伴技能成长等级超出角色等级范围');
    requireValue(skill.requiredLevels.every((level, index) => index === 0 || level > skill.requiredLevels[index - 1]), id, '佣兵技能成长等级需要递增');
  }
  const activeSkills = new Set(battle.classes.flatMap(character => character.skills.filter(id => battle.skills[id]?.kind === 'active')));
  for (const id of activeSkills) requireValue(catalog.autoSkills[id], id, '职业主动技能缺少自动战术用途');
  for (const [id, { uses }] of Object.entries(catalog.autoSkills)) {
    requireValue(activeSkills.has(id), id, '自动战术必须引用职业主动技能');
    requireValue(uses.length && new Set(uses).size === uses.length, id, '自动战术用途必须非空且唯一');
    const skill = battle.skills[id];
    for (const action of [skill.action, skill.companion?.action ?? skill.action]) {
      const units = action?.combatUnits ?? [];
      if (uses.includes('heal')) {
        requireValue(
          units.some(unit => unit.effect === 'heal' || (unit.effect === 'buff' && unit.ranks.some(rank => rank.effect.periodic?.some(pulse => pulse.kind === 'healing')))),
          id,
          '治疗用途缺少恢复生命效果',
        );
      }
      if (uses.includes('summon')) requireValue(units.some(unit => unit.effect === 'summon') || action?.events.some(event => event.kind === 'summon'), id, '召唤用途缺少召唤效果');
    }
  }
  for (const [id, emblem] of Object.entries(catalog.generation.emblems)) {
    requireValue(emblem.qualityWeights.length === 4 && emblem.qualityWeights.reduce((sum, value) => sum + value, 0) === 100, id, '徽章品质概率需要合计100');
  }
  for (const [classId, pool] of Object.entries(catalog.generation.groupPools)) {
    requireValue(pool.length === 4 && pool.every(id => catalog.groupSkills[id]), classId, '佣兵团技能池不完整');
    requireValue(catalog.generation.statDice[classId]?.ordinary.length === 5 && catalog.generation.statDice[classId]?.rare.length === 5, classId, '佣兵属性骰子不完整');
  }
  if (campaign) {
    for (const script of Object.values(campaign.scripts)) {
      for (const action of script.nodes.flatMap(node => node.commands)) {
        if (action.type === 'party-join' || action.type === 'party-leave') requireValue(catalog.definitions[action.companion]?.source === 'story', action.companion, '剧情伙伴未定义');
      }
    }
  }
}

export function validateStoryItems(campaign: Campaign, content: ItemCatalog): void {
  const reserved = reservedAcquisitionIds(content);
  const blockedNormal = blockedNormalAcquisitionIds(content);
  for (const quest of campaign.quests) {
    for (const goal of quest.goals) if (goal.kind === 'item' || goal.kind === 'recruit') requireValue(content.items[goal.target], quest.id, '任务目标物品不存在');
    for (const item of [...quest.onAcceptItems ?? [], ...quest.handoverItems ?? []]) requireValue(content.items[item.item], quest.id, '任务收付物品不存在');
    for (const reward of quest.rewards?.items ?? []) {
      const definition = content.items[reward.item];
      requireValue(!!definition, quest.id, `奖励物品不存在 ${reward.item}`);
      requireValue(!blockedNormal.has(reward.item) || definition?.use?.kind === 'recipe', quest.id, `任务奖励不能是不可正常获取的物品 ${reward.item}`);
      for (const classId of reward.classIds ?? []) requireValue(!!content.classSkills[classId], quest.id, `奖励职业不存在 ${classId}`);
    }
  }
  for (const enemy of campaign.enemyPlacements ?? []) {
    requireValue(!!content.items[enemy.rewardItem], enemy.id, '任务敌人的奖励物品不存在');
    requireValue(!blockedNormal.has(enemy.rewardItem), enemy.id, `任务敌人的奖励不能是不可正常获取的物品 ${enemy.rewardItem}`);
  }
  for (const script of Object.values(campaign.scripts)) {
    for (const node of script.nodes) {
      for (const command of node.commands) {
        if (command.type !== 'item-give' && command.type !== 'item-take' && command.type !== 'item-drop' && command.type !== 'equip' && command.type !== 'unequip-destroy') continue;
        requireValue(content.items[command.item], node.id, '剧情命令物品不存在');
        if (command.type === 'equip') {
          const rule = content.items[command.item].equipment;
          requireValue(rule, node.id, '剧情穿戴物品需要是装备');
          requireValue(rule.slot === command.slot || (command.slot === 'off-hand' && rule.dualWield) || (command.slot === 'accessory' && rule.slot === 'ring'), node.id, '剧情装备槽位不匹配');
        }
        if (command.type === 'item-give') {
          requireValue(!reserved.has(command.item), node.id, `剧情不能发放保留道具 ${command.item}`);
          requireValue(!content.items[command.item].equipment?.locked, node.id, `剧情专属装备应直接穿戴 ${command.item}`);
        }
        if (command.type === 'item-drop') requireValue(!blockedNormal.has(command.item), node.id, `剧情不能掉落保留道具或剧情装备 ${command.item}`);
      }
    }
  }
}

const storyCondition: Check = (v, p) => {
  requireValue(v && typeof v === 'object' && !Array.isArray(v), p, '需要剧情条件');
  const type = (v as { type: string }).type;
  const checks: Record<string, Check> = {
    always: object({ type: oneOf('always'), value: boolean }),
    all: object({ type: oneOf('all'), conditions: array(storyCondition) }),
    any: object({ type: oneOf('any'), conditions: array(storyCondition) }),
    not: object({ type: oneOf('not'), condition: storyCondition }),
    quest: object({ type: oneOf('quest'), quest: text, status: oneOf('locked', 'available', 'active', 'ready', 'completed', 'accepted', 'settled') }),
    event: object({ type: oneOf('event'), event: text, status: oneOf('idle', 'running', 'waiting', 'completed') }),
    choice: object({ type: oneOf('choice'), choice: text, value: text }),
    flag: object({ type: oneOf('flag'), flag: text, value: optional(boolean) }),
    world: object({ type: oneOf('world'), key: text, value: (value, path) => requireValue(typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)), path, '世界条件值无效') }),
  };
  requireValue(checks[type], p, '未定义剧情条件');
  checks[type](v, p);
};
const visibility = { id: text, condition: optional(storyCondition) };
const entity = {
  ...visibility,
  actor: text,
  characterId: optional(text),
  authority: optional(oneOf('registered', 'npc', 'story', 'static')),
  x: number,
  y: number,
  flip: optional(boolean),
  name: optional(text),
  hint: optional(text),
  objective: optional(text),
  collectible: optional(boolean),
  afterInteractScript: optional(text),
  appear: optional(object({ atMost: diceFace })),
  downgrade: optional(object({ atLeast: diceFace, actor: text })),
  spring: optional(boolean),
  lineOfAttackBarrier: optional(boolean),
};
const enemySpawn = { respawn: optional((v, p) => requireValue(v === false, p, '一次性敌人不可刷新')), id: text, enemyId: text, x: number, y: number, breakableEligible: optional(boolean) };
const campaignEnemy = { ...enemySpawn, map: text, activeQuest: text, rewardItem: text, respawn: (value: unknown, path: string) => requireValue(value === false, path, '任务敌人不可刷新') };
const worldSchema = shape<WorldIndex>({
  storyEffects: optional(record(object({ clips: record(effectClip), placement: optional(oneOf('ground', 'above-characters')) }))),
  version: integer,
  maps: array(object({ id: text, name: text, file })),
  actors: record(actor),
  portraits: record(object({ file, width: positive, height: positive })),
  props: array(object({ key: text, file })),
});
const weatherPlacement = shape<MapWeatherPlacement>({ kind: oneOf(...WEATHER_KINDS), x: number, y: number });
const mapSchema = shape<WorldMap>({
  townPose: optional(boolean),
  lootLevel: optional(integer),
  chestLevel: optional(integer),
  chestLevelSource: optional(oneOf('native', 'neighbor', 'floor', 'override')),
  id: text,
  name: text,
  width: positive,
  height: positive,
  tileSize: positive,
  columns: positive,
  rows: positive,
  blocked: array(boolean),
  water: optional(array(integer)),
  ground: file,
  canopy: file,
  features: array(object({ texture: text, x: number, y: number, offsetX: number, offsetY: number, width: positive, flip: boolean, blend: oneOf('normal', 'screen', 'add', 'multiply', 'color-dodge') })),
  weather: optional(array(weatherPlacement)),
  entities: array(object(entity)),
  enemySpawns: optional(array(object(enemySpawn))),
  breakableSpawn: optional(oneOf('bush', 'jar')),
  questItemSpawns: optional(array(object({ id: text, quest: text, item: text, x: number, y: number, respawnFrames: count }))),
  exits: array(object({ ...box, id: optional(text), destination: text, spawn: object({ x: number, y: number }), exitFacing, facing: exitFacing })),
});

const line = { speaker: text, text, actor: nullable(text), portrait: optional(nullable(text)), presentation: optional(oneOf('screen')) };
const dialogue = shape<DialogueAction>({ ...line, type: oneOf('dialogue') });
const choice: Check = (v, p) => {
  object({ type: oneOf('choice'), prompt: text, description: optional(text), options: array(object({ label: text, value: text, lines: optional(array(object(line))) })) })(v, p);
  requireValue((v as { options: unknown[] }).options.length, p, '选项不能为空');
};
const member = shape<StoryCastMember>({
  id: text,
  actor: text,
  characterId: optional(text),
  authority: optional(oneOf('registered', 'npc', 'story', 'static')),
  enemyId: optional(text),
  memberId: optional(text),
  binding: optional(oneOf('world')),
  worldEntityId: optional(text),
  inheritPosition: optional(boolean),
  unpositioned: optional(boolean),
  x: number,
  y: number,
  facing,
  visible: boolean,
});
const destination = object({ map: text, x: number, y: number, facing });
const questFact = shape<QuestFact>({ kind: oneOf('talk', 'interact', 'defeat', 'recruit'), target: text, characterId: optional(text), quantity: optional(count), occurrence: object({ source: text, sequence: count }) });
const questCommand: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要任务命令');
  const type = (v as { type: string }).type;
  if (type === 'refresh') object({ type: oneOf('refresh') })(v, p);
  else if (type === 'fact') object({ type: oneOf('fact'), fact: questFact })(v, p);
  else if (type === 'reset-side-quests') object({ type: oneOf('reset-side-quests') })(v, p);
  else object({ type: oneOf('accept', 'complete', 'script-ready', 'script-complete', 'reset'), quest: text, cycle: optional(integer), ...(type === 'accept' ? { source: optional(oneOf('interaction', 'script')) } : {}) })(v, p);
};
const encounter = shape<StoryEncounter>({ id: text, definitionId: optional(text), map: text, mapFromStage: optional(boolean), status: oneOf('prepared', 'active', 'won', 'lost'), spawns: array(object({ id: text, enemyId: text, x: number, y: number })) });
const worldCommand: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要世界命令');
  const kind = (v as { kind: string }).kind;
  const checks: Record<string, Check> = {
    place: object({ kind: oneOf('place'), scope: optional(oneOf('visit')), mapFromStage: optional(boolean), entity: object({ id: text, map: text, actor: text, characterId: optional(text), authority: optional(oneOf('registered', 'npc', 'story', 'static')), x: number, y: number, facing: optional(facing), flip: optional(boolean), visible: optional(boolean), removed: optional(boolean), hint: optional(text) }) }),
    show: object({ kind: oneOf('show'), id: text }),
    hide: object({ kind: oneOf('hide'), id: text }),
    remove: object({ kind: oneOf('remove'), id: text }),
    'remove-character': object({ kind: oneOf('remove-character'), characterId: text, map: text, mapFromStage: optional(boolean), all: boolean }),
    'actor-visibility': object({ kind: oneOf('actor-visibility'), map: text, actor: text, characterId: optional(text), visible: boolean }),
    'enemy-availability': object({ kind: oneOf('enemy-availability'), map: text, enemyId: text, available: boolean }),
    exit: object({ kind: oneOf('exit'), id: text, enabled: boolean }),
    flag: object({ kind: oneOf('flag'), id: text, value: boolean }),
    choice: object({ kind: oneOf('choice'), id: text, value: text }),
    'remove-enemy': object({ kind: oneOf('remove-enemy'), enemyId: text, map: optional(text), all: boolean }),
    'enemy-location': object({ kind: oneOf('enemy-location'), enemyId: text, location: nullable(object({ map: text, x: number, y: number })), scope: optional(oneOf('visit')), respawn: optional((value, path) => requireValue(value === false, path, '剧情敌人不可刷新')), mapFromStage: optional(boolean) }),
    'actor-appearance': object({ kind: oneOf('actor-appearance'), actor: text, appearance: text }),
    'party-buff': object({ kind: oneOf('party-buff'), buff: oneOf(...BATTLE_BUFF_KEYS), strength: integer }),
    travel: object({ kind: oneOf('travel'), destination }),
    encounter: object({ kind: oneOf('encounter'), encounter }),
    'encounter-result': object({ kind: oneOf('encounter-result'), id: text, result: oneOf('won', 'lost') }),
  };
  requireValue(checks[kind], p, '未定义世界命令');
  checks[kind](v, p);
};
const performanceChecks: Record<string, Check> = {
  'instant-message': object({ type: oneOf('instant-message'), text }),
  stage: object({
    type: oneOf('stage'),
    mapFromWorld: optional(boolean),
    resetActors: optional(boolean),
    map: text,
    x: number,
    y: number,
    facing,
    playerVisible: boolean,
    retainPlayerPosition: optional(boolean),
    cast: array(member),
    camera: optional(object({ x: number, y: number })),
    curtain: optional(object({ opacity: (v, p) => { nonnegative(v, p); requireValue((v as number) <= 1, p, '透明度不得大于一'); }, color: integer })),
    audio: optional(object({ music: nullable(text), ambience: nullable(text) })),
  }),
  appear: object({ type: oneOf('appear'), target: text, x: number, y: number, facing, mode: optional(oneOf('reuse', 'create')), worldEntityId: optional(text) }),
  'world-object': object({ type: oneOf('world-object'), target: optional(text), mode: optional(oneOf('reuse', 'create')), command: (v, p) => { worldCommand(v, p); requireValue(['place', 'show', 'hide', 'remove', 'remove-character'].includes((v as { kind: string }).kind), p, '需要场景物件命令'); } }),
  show: object({ type: oneOf('show'), target: text }),
  leave: object({ type: oneOf('leave'), target: text }),
  walk: object({ type: oneOf('walk'), target: text, x: number, y: number, speedPxPerSecond: positive, followCamera: optional(boolean), ensure: optional(boolean) }),
  face: object({ type: oneOf('face'), target: text, facing, ensure: optional(boolean) }),
  pose: object({ type: oneOf('pose'), target: text, pose: oneOf('idle', 'attack', ...STORY_POSE_NAMES), durationMs: nonnegative, hold: optional(boolean) }),
  effect: object({ type: oneOf('effect'), target: text, effect: text }),
  'location-effect': object({ type: oneOf('location-effect'), effect: text, x: number, y: number }),
  'map-effect': object({ type: oneOf('map-effect'), enabled: boolean }),
  sound: object({ type: oneOf('sound'), sound: text }),
  music: object({ type: oneOf('music'), sound: nullable(text) }),
  'refresh-appearance': object({ type: oneOf('refresh-appearance') }),
  'town-pose': object({ type: oneOf('town-pose'), enabled: boolean }),
  'stop-audio': object({ type: oneOf('stop-audio') }),
  camera: object({ type: oneOf('camera'), target: text, motion: oneOf('cut', 'pan') }),
  'camera-point': object({ type: oneOf('camera-point'), x: number, y: number, motion: oneOf('cut', 'pan') }),
  fade: object({ type: oneOf('fade'), opacity: (v, p) => { nonnegative(v, p); requireValue((v as number) <= 1, p, '透明度不得大于一'); }, color: integer, durationMs: nonnegative }),
  wait: object({ type: oneOf('wait'), durationMs: nonnegative }),
  parallel: (v, p) => {
    object({ type: oneOf('parallel'), actions: array((child, path) => { performance(child, path); requireValue((child as PerformanceAction).type !== 'stage', path, '切图必须串行'); }) })(v, p);
    const targets = performanceTargets(v as PerformanceAction);
    requireValue(targets.length === new Set(targets).size, p, '并行动作重复控制同一个人物或镜头');
  },
};
const performance: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要演出动作');
  const check = performanceChecks[(v as { type: string }).type];
  requireValue(check, p, '未定义演出动作');
  check(v, p);
};
const partyAction = object({ type: oneOf('party-join', 'party-leave'), companion: text });
const action: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要剧情动作');
  const kind = (v as { type: string }).type;
  (kind === 'dialogue' ? dialogue : kind === 'choice' ? choice : kind === 'party-join' || kind === 'party-leave' ? partyAction : performance)(v, p);
};
const storyCommand: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要游戏命令');
  const type = (v as { type: string }).type;
  const checks: Record<string, Check> = {
    talk: object({ type: oneOf('talk'), target: text }),
    interaction: object({ type: oneOf('interaction'), target: text, instance: text }),
    quest: object({ type: oneOf('quest'), command: questCommand }),
    'item-give': object({ type: oneOf('item-give'), item: text, quantity: count }),
    'item-take': object({ type: oneOf('item-take'), item: text, quantity: count, allowPartial: optional(boolean) }),
    'item-drop': object({ type: oneOf('item-drop'), item: text, quantity: count, map: optional(text), x: number, y: number }),
    'money-give': object({ type: oneOf('money-give'), amount: count }),
    'money-take': object({ type: oneOf('money-take'), amount: count, allowPartial: optional(boolean) }),
    flag: object({ type: oneOf('flag'), flag: text, value: optional(boolean) }),
    choice: object({ type: oneOf('choice'), choice: text, value: text }),
    'party-join': partyAction,
    'party-leave': partyAction,
    health: object({ type: oneOf('health'), member: text, value: (value, path) => { if (value !== 'full') integer(value, path); } }),
    mana: object({ type: oneOf('mana'), member: text, value: (value, path) => { if (value !== 'full') integer(value, path); } }),
    'party-control': object({ type: oneOf('party-control'), member: text }),
    equip: object({ type: oneOf('equip'), member: text, item: text, slot: oneOf(...EQUIPMENT_SLOTS), create: optional(boolean), ifPresent: optional(boolean) }),
    'unequip-destroy': object({ type: oneOf('unequip-destroy'), member: text, item: text, ifPresent: optional(boolean) }),
    world: object({ type: oneOf('world'), command: worldCommand }),
    travel: object({ type: oneOf('travel'), destination }),
    encounter: object({ type: oneOf('encounter'), encounter }),
  };
  requireValue(checks[type], p, '未定义游戏命令');
  checks[type](v, p);
};
const nodeRef = shape<StoryNodeRef>({ script: text, node: text });
const nodeExit: Check = (v, p) => {
  requireValue(v && typeof v === 'object', p, '需要节点出口');
  const type = (v as { type: string }).type;
  const checks: Record<string, Check> = {
    next: object({ type: oneOf('next'), target: nodeRef }),
    branch: object({ type: oneOf('branch'), condition: storyCondition, then: nodeRef, otherwise: nodeRef }),
    call: object({ type: oneOf('call'), target: nodeRef, then: nodeRef }),
    choice: object({ type: oneOf('choice'), choice: text, cases: record(nodeRef), otherwise: optional(nodeRef) }),
    waitEncounter: object({ type: oneOf('waitEncounter'), encounter, outcomes: record(nodeRef) }),
    defer: object({ type: oneOf('defer') }),
    end: object({ type: oneOf('end') }),
  };
  requireValue(checks[type], p, '未定义节点出口');
  checks[type](v, p);
};
const presentation: Check = (v, p) => {
  if ((v as { type?: string })?.type === 'quest-popup') object({ type: oneOf('quest-popup'), kind: oneOf('start', 'complete'), quest: text })(v, p);
  else {
    action(v, p);
    requireValue(!['party-join', 'party-leave'].includes((v as { type: string }).type), p, '队伍变化通过游戏命令提交');
  }
};
const storySpot = object({ map: text, x: number, y: number, source: text });
const storyPlace = variant('type', {
  fixed: object({ type: oneOf('fixed'), map: text, x: number, y: number, source: text }),
  alternatives: object({ type: oneOf('alternatives'), spots: array(storySpot) }),
  current: object({ type: oneOf('current') }),
  unavailable: object({ type: oneOf('unavailable'), reason: text }),
});
const campaignSchema = shape<Campaign>({
  version: (v, p) => requireValue(v === 2, p, '剧情内容需要版本 2'),
  contentVersion: count,
  start: object({ map: text, x: number, y: number, actor: text, facing, script: text }),
  scripts: record(object({ entry: text, nodes: array(object({ id: text, presentation: array(presentation), commands: array(storyCommand), stage: optional(performanceChecks.stage), exit: nodeExit })) })),
  questGroups: array(object({ id: text, title: text, kind: oneOf('main', 'side'), questIds: strings })),
  quests: array(object({
    id: text,
    title: text,
    description: text,
    giver: optional(text),
    giverCharacterId: optional(text),
    delivery: optional(text),
    deliveryCharacterId: optional(text),
    places: optional(object({ available: optional(storyPlace), active: optional(storyPlace), ready: optional(storyPlace) })),
    guidance: object({ available: text, active: text, counterLabel: optional(text) }),
    targetChanges: optional(array(object({ goal: text, enemyId: text, actor: text, removeAfterInteraction: boolean, changedText: text, interactText: text }))),
    descriptionTargets: optional(array(object({ target: text, characterId: optional(text), label: optional(text) }))),
    goals: array(object({ id: text, kind: oneOf('talk', 'item', 'interact', 'defeat', 'recruit'), target: text, characterId: optional(text), quantity: count, label: optional(text) })),
    availableWhen: optional(storyCondition),
    completion: oneOf('talk', 'all', 'story', 'internal'),
    journal: optional(boolean),
    repeat: optional(boolean),
    onAcceptItems: optional(array(object({ item: text, quantity: count }))),
    handoverItems: optional(array(object({ item: text, quantity: count, removal: optional(oneOf('quantity', 'all-matching')) }))),
    itemCompletion: optional(oneOf('all', 'equipped-item-shortcut')),
    acceptance: optional(oneOf('automatic', 'optional')),
    interactionEvent: optional(nonEmptyText),
    rewards: optional(object({ experience: integer, money: integer, items: array(object({ item: text, quantity: count, classIds: optional(strings) })) })),
    offerScript: optional(nullable(text)),
    completeScript: optional(nullable(text)),
    progressText: text,
    completeText: text,
  })),
  placements: array(object({ ...entity, condition: storyCondition, map: text, facing: optional(facing) })),
  mapEntryPlacements: optional(array(object({ ...entity, condition: storyCondition, map: text, facing: optional(facing) }))),
  enemyPlacements: optional(array(object(campaignEnemy))),
  events: array(object({
    id: text,
    source: oneOf(...STORY_TRIGGER_SOURCES),
    script: text,
    key: optional(text),
    entity: optional(text),
    map: optional(text),
    place: optional(storyPlace),
    near: optional(text),
    nearCharacterId: optional(text),
    region: optional(object(box)),
    condition: optional(storyCondition),
    priority: optional(integer),
    repeat: optional(boolean),
  })),
  exitRules: optional(array(object({ id: text, map: text, condition: storyCondition }))),
});

function sameFacingArt(east: AnimationClip, west: AnimationClip): boolean {
  return east.frameWidth === west.frameWidth && east.frameHeight === west.frameHeight
    && east.frames === west.frames && east.frameRate === west.frameRate
    && east.originX === west.originX && east.originY === west.originY && east.mirrorX === west.mirrorX
    && east.layers.length === west.layers.length
    && east.layers.every((layer, index) => layer.key === west.layers[index]!.key
      && layer.file === west.layers[index]!.file && layer.blend === west.layers[index]!.blend);
}

function usesSharedFacingArt(actor: ActorDefinition): boolean {
  let found = false;
  for (const base of ['idle', 'walk'] as const) {
    const east = actor.clips[`${base}-east`], west = actor.clips[`${base}-west`];
    if (!east && !west) continue;
    if (!east || !west || !sameFacingArt(east, west)) return false;
    found = true;
  }
  return found;
}

export function parseWorld(value: unknown): WorldIndex {
  worldSchema(value, 'world');
  const result = value as WorldIndex;
  unique(result.maps.map(m => m.id), 'world.maps');
  for (const actor of Object.values(result.actors)) {
    requireValue(!!actor.sharedFacingArt === usesSharedFacingArt(actor),
      `world.actors.${actor.id}`, 'sharedFacingArt 与东西向动作素材不一致');
  }
  return result;
}

export function parseMap(value: unknown): WorldMap {
  mapSchema(value, 'map');
  const result = value as WorldMap;
  if (result.lootLevel !== undefined) requireValue(result.lootLevel >= 0 && result.lootLevel <= 255, 'map.lootLevel', '掉落等级需要在 0–255 之间');
  if (result.chestLevel !== undefined) requireValue(result.chestLevel >= 1 && result.chestLevel <= 255, 'map.chestLevel', '宝箱等级需要在 1–255 之间');
  unique(result.entities.map(item => item.id), `map.${result.id}.entities`);
  requireValue(result.blocked.length === result.columns * result.rows, 'map.blocked', '格数不匹配');
  if (result.water !== undefined) {
    const cells = result.columns * result.rows;
    requireValue(result.water.every((cell, index) => cell >= 0 && cell < cells && (index === 0 || cell > result.water![index - 1]!)), 'map.water', '水格索引需要严格递增且不超出地图');
  }
  requireValue(result.width === result.columns * result.tileSize && result.height === result.rows * result.tileSize, 'map', '尺寸不匹配');
  unique((result.enemySpawns ?? []).map(spawn => spawn.id), `map.${result.id}.enemySpawns`);
  for (const spawn of result.enemySpawns ?? []) requireValue(spawn.x >= 0 && spawn.x < result.width && spawn.y >= 0 && spawn.y < result.height, spawn.id, '敌人站位超出地图');
  unique((result.questItemSpawns ?? []).map(spawn => spawn.id), `map.${result.id}.questItemSpawns`);
  for (const spawn of result.questItemSpawns ?? []) requireValue(spawn.x >= 0 && spawn.x < result.width && spawn.y >= 0 && spawn.y < result.height, spawn.id, '任务物品生成点超出地图');
  if (result.weather !== undefined) {
    requireValue(result.weather.length > 0, `map.${result.id}.weather`, '无天气效果的地图应省略 weather 字段');
    requireValue(result.weather.length <= WEATHER_MAX_COUNT, `map.${result.id}.weather`, `地图天气摆放不得超过 ${WEATHER_MAX_COUNT} 处`);
    for (let index = 0; index < result.weather.length; index++) {
      const item = result.weather[index]!;
      requireValue(item.x >= 0 && item.x < result.width && item.y >= 0 && item.y < result.height, `map.${result.id}.weather[${index}]`, '天气摆放坐标超出地图');
    }
  }
  return result;
}

function validateCampaignReferences(result: Campaign, questIds: Set<string>, eventIds: Set<string>): void {
  const choices = new Set<string>();
  const flags = new Set(eventIds);
  const conditions: { owner: string; value: StoryCondition | undefined }[] = [];
  const commands: StoryCommand[] = [];
  for (const [name, script] of Object.entries(result.scripts)) {
    for (const node of script.nodes) {
      commands.push(...node.commands);
      if (node.exit.type === 'choice') choices.add(node.exit.choice);
      if (node.exit.type === 'branch') conditions.push({ owner: name + '/' + node.id, value: node.exit.condition });
      for (const nodeAction of node.presentation) if (nodeAction.type === 'quest-popup') requireValue(questIds.has(nodeAction.quest), name, '提示任务不存在');
    }
  }
  for (const command of commands) {
    if (command.type === 'flag') flags.add(command.flag);
    if (command.type === 'choice') choices.add(command.choice);
    if (command.type === 'world' && command.command.kind === 'flag') flags.add(command.command.id);
    if (command.type === 'world' && command.command.kind === 'choice') choices.add(command.command.id);
    if (command.type === 'quest' && 'quest' in command.command) requireValue(questIds.has(command.command.quest), 'story.command', '命令任务不存在');
  }
  for (const quest of result.quests) {
    conditions.push({ owner: quest.id, value: quest.availableWhen });
    for (const id of [quest.offerScript, quest.completeScript]) if (id) requireValue(result.scripts[id], quest.id, `剧情缺失 ${id}`);
    const gates = result.events.filter(event =>
      event.source === 'near' && event.repeat
      && (quest.deliveryCharacterId && event.nearCharacterId ? quest.deliveryCharacterId === event.nearCharacterId : (quest.delivery ?? quest.giver) === event.near)
      && storyConditionReferences(event.condition).quests.has(quest.id),
    );
    if (quest.completion === 'talk' && gates.length) requireValue(quest.interactionEvent, quest.id, '剧情交互入口需要声明事件');
    if (quest.interactionEvent) {
      requireValue(gates.some(event => event.id === quest.interactionEvent), quest.id, '剧情交互事件缺失或目标不匹配');
      requireValue(!quest.completeScript, quest.id, '剧情交互事件与交付脚本只能指定一个');
    }
  }
  for (const event of result.events) {
    conditions.push({ owner: event.id, value: event.condition });
    requireValue(event.source !== 'region' || (event.region && event.map), event.id, '区域事件缺少地图和矩形');
    if (event.entity) requireValue(result.placements.some(placement => placement.id === event.entity), event.id, '事件交互对象不存在');
  }
  for (const placement of [...result.placements, ...result.mapEntryPlacements ?? []]) {
    conditions.push({ owner: placement.id, value: placement.condition });
    if (placement.afterInteractScript) requireValue(result.scripts[placement.afterInteractScript], placement.id, '交互剧情缺失');
  }
  for (const exit of result.exitRules ?? []) conditions.push({ owner: exit.id, value: exit.condition });
  for (const { owner, value } of conditions) {
    const refs = storyConditionReferences(value);
    for (const id of refs.quests) requireValue(questIds.has(id), owner, `条件任务不存在 ${id}`);
    for (const id of refs.events) requireValue(eventIds.has(id), owner, `条件事件不存在 ${id}`);
    for (const id of refs.choices) requireValue(choices.has(id), owner, `条件选择不存在 ${id}`);
    for (const id of refs.flags) requireValue(flags.has(id), owner, `条件标记没有来源 ${id}`);
    for (const key of refs.world) requireValue(['map', 'near-actor', 'near-entity', 'interaction'].includes(key) || (key.startsWith('region:') && eventIds.has(key.slice('region:'.length))), owner, `世界条件没有来源 ${key}`);
  }
}

function validateQuestDependencies(result: Campaign, questIds: Set<string>): void {
  const mandatory = (condition: StoryCondition | undefined): Set<string> => {
    if (!condition) return new Set();
    if (condition.type === 'quest' && ['accepted', 'active', 'ready', 'completed', 'settled'].includes(condition.status)) return new Set([condition.quest]);
    if (condition.type === 'all') return new Set(condition.conditions.flatMap(value => [...mandatory(value)]));
    if (condition.type === 'any') {
      const values = condition.conditions.map(mandatory);
      return new Set([...(values[0] ?? [])].filter(id => values.every(value => value.has(id))));
    }
    return new Set();
  };
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    requireValue(!visiting.has(id), id, '任务前置条件形成无入口循环');
    visiting.add(id);
    const definition = result.quests.find(quest => quest.id === id)!;
    if (definition.completion !== 'internal') for (const dependency of mandatory(definition.availableWhen)) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of questIds) visit(id);
}

type PresentationAction = StoryNode['presentation'][number];

function normalizePlacementAuthority(
  entity: { id: string; authority?: PlacementAuthority },
  known: Map<string, PlacementAuthority>,
): void {
  const authority = entity.authority ?? resolvePlacementAuthority(entity);
  entity.authority = authority;
  known.set(entity.id, authority);
}

function collectPlaceAuthorities(
  actions: readonly PresentationAction[],
  known: Map<string, PlacementAuthority>,
): void {
  for (const action of actions) {
    if (action.type === 'world-object') {
      if (action.command.kind === 'place') normalizePlacementAuthority(action.command.entity, known);
    } else if (action.type === 'parallel') {
      collectPlaceAuthorities(action.actions, known);
    }
  }
}

function normalizeCastAuthority(member: StoryCastMember, known: Map<string, PlacementAuthority>): void {
  if (member.worldEntityId === undefined) return;
  member.authority ??= known.get(member.worldEntityId) ?? resolvePlacementAuthority({ id: member.worldEntityId });
}

function collectCastAuthorities(
  actions: readonly PresentationAction[],
  known: Map<string, PlacementAuthority>,
): void {
  for (const action of actions) {
    if (action.type === 'stage') {
      for (const member of action.cast) normalizeCastAuthority(member, known);
    } else if (action.type === 'parallel') {
      collectCastAuthorities(action.actions, known);
    }
  }
}

export function parseCampaign(value: unknown): Campaign {
  campaignSchema(value, 'campaign');
  const result = structuredClone(value) as Campaign;
  validateStoryGraph(result);
  unique(result.quests.map(q => q.id), 'quests');
  unique(result.questGroups.map(group => group.id), 'campaign.questGroups');
  const groupedQuests = result.questGroups.flatMap(group => group.questIds);
  unique(groupedQuests, 'campaign.questGroups.questIds');
  for (const group of result.questGroups) {
    requireValue(group.questIds.length > 0, group.id, '任务组需要至少一个任务');
    for (const id of group.questIds) requireValue(result.quests.some(quest => quest.id === id), group.id, `任务不存在 ${id}`);
  }
  for (const quest of result.quests) {
    requireValue(quest.id && (quest.journal !== false && quest.completion !== 'internal' ? groupedQuests.includes(quest.id) : true), quest.id, '任务缺少标识或所属分组');
    unique(quest.goals.map(goal => goal.id), quest.id + '.goals');
    if (quest.completion === 'all') requireValue(quest.goals.length, quest.id, '任务需要完成目标');
    for (const goal of quest.goals) requireValue(goal.id && goal.target, quest.id, '任务目标标识为空');
    if (quest.itemCompletion === 'equipped-item-shortcut') requireValue(quest.goals.length && quest.goals.every(goal => goal.kind === 'item'), quest.id, '穿戴例外只用于有序物品目标');
  }
  unique([...result.placements, ...result.mapEntryPlacements ?? []].map(item => item.id), 'campaign.placements');
  unique((result.enemyPlacements ?? []).map(enemy => enemy.id), 'campaign.enemyPlacements');
  unique((result.exitRules ?? []).map(exit => exit.id), 'campaign.exitRules');
  const questIds = new Set(result.quests.map(q => q.id));
  const eventIds = new Set(result.events.map(event => event.id));
  validateCampaignReferences(result, questIds, eventIds);
  validateQuestDependencies(result, questIds);
  for (const enemy of result.enemyPlacements ?? []) requireValue(questIds.has(enemy.activeQuest), enemy.id, '任务敌人引用了不存在的任务');
  const authorities = new Map<string, PlacementAuthority>();
  for (const item of [...result.placements, ...result.mapEntryPlacements ?? []]) normalizePlacementAuthority(item, authorities);
  const nodes = Object.values(result.scripts).flatMap(script => script.nodes);
  for (const node of nodes) {
    for (const command of node.commands) {
      if (command.type === 'world' && command.command.kind === 'place') normalizePlacementAuthority(command.command.entity, authorities);
    }
    collectPlaceAuthorities(node.presentation, authorities);
  }
  for (const node of nodes) {
    collectCastAuthorities(node.presentation, authorities);
    for (const member of node.stage?.cast ?? []) normalizeCastAuthority(member, authorities);
  }
  return result;
}
