import type { ActorDefinition, ClipName, Facing } from './content.ts';
import type { EquipmentSlot, ItemCatalog } from './items.ts';
import type { BasicAttackDefinition, ResolvedBasicAttack, SkillAction } from './battle.ts';
import { resolveBasicAttack } from './basic-attack.ts';
import type { Bag } from './bag.ts';
import { skillClips } from './skill-action.ts';

export interface CostumePiece {
  texture: string; x: number; y: number; width: number; height: number; anchorX: number; anchorY: number;
}
export interface CostumePart {
  part: string; piece: number; x: number; y: number; scaleX: number; scaleY: number; angle: number; alpha: number;
}
export interface CostumePose { mirrorX: boolean; frameRate: number; frames: CostumePart[][] }
export interface WardrobeCatalog {
  defaultShield?: boolean;
  companions?: Record<string, { variants: Record<string, string>; fixedParts: string[] }>;
  attacks: Record<string, BasicAttackDefinition>;
  frenzyWaitFrames?: Record<string, number>;
  frenzyAttacks?: Record<string, BasicAttackDefinition & { clips: Record<Facing, ClipName> }>;
  dualWieldAttacks?: Record<string, BasicAttackDefinition & { clips: Record<Facing, ClipName> }>;
  skills: Record<string, Partial<Record<ClipName, string>>>;
  skillStances: Record<string, Record<string, { poses: Partial<Record<ClipName, string>>; actions: Record<string, SkillAction | null> }>>;
  textures: { key: string; file: string }[];
  sprites: Record<string, CostumePiece>;
  variants: Record<string, (string | null)[]>;
  defaults: Record<string, string>;
  equipment: Record<string, { main: Record<string, string>; offHand: Record<string, string> }>;
  poses: Record<string, CostumePose>;
  stances: Record<string, Partial<Record<ClipName, string>>>;
  /** 与武器架势无关的共用姿态（如战斗阵亡 die）；按需读取，不自动混入默认战斗外观合成列表。 */
  sharedPoses?: Partial<Record<ClipName, string>>;
  /** 原版人形纸娃娃共用的剧情演出姿态（如 look-around、cry、give、pick-up 等）；舞台按需合成，不混入日常战斗默认列表。 */
  storyPoses?: Partial<Record<ClipName, string>>;
}
export function sharedWardrobePoses(catalog: WardrobeCatalog): Partial<Record<ClipName, string>> {
  return catalog.sharedPoses ? { ...catalog.sharedPoses } : {};
}
export function storyWardrobePoses(catalog: WardrobeCatalog): Partial<Record<ClipName, string>> {
  return catalog.storyPoses ? { ...catalog.storyPoses } : {};
}
export function wardrobePoseRelativeFile(id: string): string {
  return `wardrobe/poses/${encodeURIComponent(id)}.json`;
}
export function wardrobePoseFile(id: string): string {
  return `content/${wardrobePoseRelativeFile(id)}`;
}
/** 只认真实副手物品的盾牌类别；`defaultShield` 表示这名角色的原始外观本身带盾。 */
export function hasOffhandShield(items: ItemCatalog, equipment: Partial<Record<EquipmentSlot, string>>, defaultShield = false): boolean {
  const offhand = equipment['off-hand'];
  return offhand !== undefined ? items.items[offhand]?.kind === 'shield' : defaultShield;
}
/** 可换装角色在城镇使用的四向站立和行走动作；配备自定义城镇背负姿态（如长枪）的武器优先取其专属姿态。 */
export function townMovementPoses(catalog: WardrobeCatalog, mainWeaponKind = 'unarmed'): Partial<Record<ClipName, string>> {
  const poses: Partial<Record<ClipName, string>> = {};
  const weaponStance = mainWeaponKind !== 'unarmed' ? catalog.stances[`${mainWeaponKind}:empty`] : undefined;
  for (const movement of ['idle', 'walk'] as const) for (const facing of ['south', 'west', 'north', 'east'] as const) {
    const name = `${movement}-${facing}` as const;
    const customTown = weaponStance?.[`town-${name}` as ClipName];
    const id = customTown ?? catalog.stances['unarmed:empty']?.[name];
    if (!id) throw new Error(`城镇动作缺失：${name}`);
    poses[name] = id;
  }
  return poses;
}
/** 枚举所有城镇模式可能引用的姿态 ID（含默认徒手与武器的专属背负姿态），供预载缓存使用。 */
export function allTownMovementPoseIds(catalog: WardrobeCatalog): string[] {
  const ids = new Set<string>(Object.values(townMovementPoses(catalog)).filter((id): id is string => !!id));
  for (const stance of Object.values(catalog.stances)) {
    for (const [clip, poseId] of Object.entries(stance)) {
      if (poseId && (clip.startsWith('town-idle-') || clip.startsWith('town-walk-'))) ids.add(poseId);
    }
  }
  return [...ids];
}
export function costumeRecipe(
  catalog: WardrobeCatalog,
  items: ItemCatalog,
  equipment: Partial<Record<EquipmentSlot, string>>,
  classId?: string,
  appearanceId?: string,
  learnedSkills?: ReadonlySet<string>,
  townPose = false,
  storyClips?: Iterable<ClipName>,
) {
  const companion = appearanceId ? catalog.companions?.[appearanceId] : undefined;
  const variants = { ...catalog.defaults, ...companion?.variants };
  for (const [slot, id] of Object.entries(equipment)) {
    const appearance = catalog.equipment[id!];
    if (!appearance) throw new Error(`装备外观缺失：${id}`);
    const rule = items.items[id!].equipment!;
    for (const [part, variant] of Object.entries(slot === 'off-hand' && rule.dualWield ? appearance.offHand : appearance.main))
      if (!companion?.fixedParts.includes(part)) variants[part] = variant;
  }
  const main = equipment['main-hand'] ? items.items[equipment['main-hand']].kind : 'unarmed';
  const off = equipment['off-hand'] ? items.items[equipment['off-hand']].kind : 'empty';
  const rawWeaponPoses = catalog.stances[`${main}:${off}`];
  const weaponPoses = rawWeaponPoses
    ? Object.fromEntries(Object.entries(rawWeaponPoses).filter(([name]) => !name.startsWith('town-idle-') && !name.startsWith('town-walk-'))) as Partial<Record<ClipName, string>>
    : undefined;
  const townPoses = townPose ? townMovementPoses(catalog, main) : {};
  const poses = weaponPoses ? { ...weaponPoses, ...townPoses } : undefined;
  if (!poses) throw new Error('这组武器缺少人物动作');
  const requestedStoryPoses: Partial<Record<ClipName, string>> = {};
  if (storyClips) {
    for (const clip of storyClips) {
      const poseId = catalog.storyPoses?.[clip];
      if (!poseId) throw new Error(`剧情人物动作缺失：${clip}`);
      requestedStoryPoses[clip] = poseId;
    }
  }
  const skills = classId ? catalog.skillStances[classId]?.[`${main}:${off}`] : undefined;
  // 只合成已学技能的姿态；未学技能不参与外观，学会后再补。姿态动作全部保留，
  // 因为 attack-2/3、frenzy 等名字不一定和 actor 的 clip 列表一一对应。
  const learnedPoses = learnedSkills ? new Set<string>([...learnedSkills].flatMap(id => Object.values(skillClips(id)))) : undefined;
  const keepPose = (name: string) => !learnedPoses || !name.startsWith('skill-') || learnedPoses.has(name);
  const classPoses = classId ? catalog.skills[classId] : undefined;
  const filteredClassPoses = classPoses && learnedPoses
    ? Object.fromEntries(Object.entries(classPoses).filter(([name]) => keepPose(name))) as Partial<Record<ClipName, string>>
    : classPoses;
  const filteredStancePoses = skills && learnedPoses
    ? Object.fromEntries(Object.entries(skills.poses).filter(([name]) => keepPose(name))) as Partial<Record<ClipName, string>>
    : skills?.poses;
  return {
    variants,
    poses: classId
      ? { ...poses, ...filteredClassPoses, ...filteredStancePoses, ...requestedStoryPoses }
      : { ...poses, ...requestedStoryPoses },
    actions: skills?.actions ?? {}, attack: catalog.attacks[`${main}:${off}`], dualWieldAttack: catalog.dualWieldAttacks?.[`${main}:${off}`], frenzyAttack: catalog.frenzyAttacks?.[`${main}:${off}`], frenzyWaitFrames: catalog.frenzyWaitFrames?.[`${main}:${off}`]
  };
}

/** 按成员身上当前装备装配普攻；装备通过背包读取，不依赖场景层。 */
export function equipmentAttackFor(
  wardrobe: WardrobeCatalog,
  items: ItemCatalog,
  bag: Pick<Bag, 'equipmentItems' | 'equipmentFor'>,
  actor: ActorDefinition,
  memberId = 'player',
  step = 0,
): ResolvedBasicAttack {
  const { attack } = costumeRecipe(wardrobe, items, bag.equipmentItems(bag.equipmentFor(memberId)));
  return resolveBasicAttack(
    { basicAttacks: { equipped: attack } },
    {
      actor,
      basicAttack: {
        profileId: 'equipped',
        clips: { north: 'attack-north' as const, south: 'attack-south' as const, east: 'attack-east' as const, west: 'attack-west' as const } satisfies Record<Facing, string>,
      },
    },
    undefined,
    step,
  );
}
