import type { ChoiceAction, DialogueAction, Facing, PlacementAuthority, StoryPose, TravelDestination } from './content.ts';
import type { StoryEntityState, StoryWorldCommand } from './story-world.ts';
import { actorWorldPlacement, validateSceneSnapshot, type SceneSnapshot } from './scene-snapshot.ts';

export interface StoryCurtain { opacity: number; color: number }

export interface StoryCastMember {
  id: string;
  actor: string;
  worldEntityId?: string;
  /** 引用世界实体时的摆放归属；由内容编译期写入，运行时只读。 */
  authority?: PlacementAuthority;
  characterId?: string;
  enemyId?: string;
  memberId?: string;
  /** 原版对象引用；声明登记脚本别名。本幕稍后有 appear/show 时以声明的开场显隐为准，否则沿用场景实例。 */
  binding?: 'world';
  inheritPosition?: boolean;
  /** 尚未获得场内位置；保留离场坐标，走位不能凭空把它带入场内。 */
  unpositioned?: boolean;
  x: number;
  y: number;
  facing: Facing;
  /** 本幕开场的可见性。本幕稍后有出场动作时，地图上已有的绑定实例也以它为准。 */
  visible: boolean;
}

export interface StoryStage extends TravelDestination {
  type: 'stage';
  /** 未声明切图时沿用触发现场；map 仅供内容预览和资源检查。 */
  mapFromWorld?: boolean;
  /** 原版切图重新加载本图角色，继承来源改用到达地图的世界投影。 */
  resetActors?: boolean;
  playerVisible: boolean;
  retainPlayerPosition?: boolean;
  cast: StoryCastMember[];
  /** 检查点镜头中心，单位为地图像素。 */
  camera?: { x: number; y: number };
  curtain?: StoryCurtain;
  audio?: { music: string | null; ambience: string | null };
  /** 舞台地图褪色色调是否开启。 */
  mapEffect?: boolean;
}

/** 已解析的完整场景；声明中的演员名单不是场景快照。 */
export interface StoryStageSnapshot extends StoryStage {
  scene: SceneSnapshot;
  /** 同一演出已准备的其他地图，恢复时复用其随机物件与实际位置。 */
  scenes?: SceneSnapshot[];
  bindings: [string, string][];
}

type StoryObjectCommand = Extract<StoryWorldCommand, { kind: 'place' | 'remove-character' | 'remove' | 'show' | 'hide' }>;

export type PerformanceAction =
  | StoryStage
  | { type: 'appear'; target: string; x: number; y: number; facing: Facing; mode?: 'reuse' | 'create'; worldEntityId?:string }
  | { type: 'world-object'; command: StoryObjectCommand; target?: string; mode?: 'reuse' | 'create' }
  /** 原地显形：不改变位置，只让已经站在台上但不可见的角色出现。 */
  | { type: 'show'; target: string }
  | { type: 'leave'; target: string }
  | { type: 'walk'; target: string; x: number; y: number; speedPxPerSecond: number; followCamera?: boolean; ensure?: boolean }
  | { type: 'face'; target: string; facing: Facing; ensure?: boolean }
  /** `hold` 表示动作播完停在末帧不回待机；原版按 `ACTDATABASE +4` 决定（见 findings 183）。 */
  | { type: 'pose'; target: string; pose: 'idle' | 'attack' | StoryPose; durationMs: number; hold?: boolean }
  | { type: 'effect'; target: string; effect: string }
  | { type: 'sound'; sound: string }
  | { type: 'instant-message'; text: string }
  | { type: 'refresh-appearance' }
  | { type: 'town-pose'; enabled: boolean }
  | { type: 'stop-audio' }
  | { type: 'music'; sound: string | null }
  | { type: 'camera'; target: string; motion: 'cut' | 'pan' }
  | { type: 'camera-point'; x: number; y: number; motion: 'cut' | 'pan' }
  | { type: 'fade'; opacity: number; color: number; durationMs: number }
  /** 地点特效：在地图像素坐标放一次效果，不绑定演员（原版命令 `0x4b`）。 */
  | { type: 'location-effect'; effect: string; x: number; y: number }
  /** 地图效果开关：开关世界层的褪色色调（原版命令 `0x32`／`0x33`）。 */
  | { type: 'map-effect'; enabled: boolean }
  | { type: 'wait'; durationMs: number }
  | { type: 'parallel'; actions: PerformanceAction[] };

/** 剧情脚本由一个接一个的动作组成。 */
export type ScriptAction = DialogueAction | ChoiceAction | PerformanceAction
  | { type: 'party-join'; companion: string } | { type: 'party-leave'; companion: string };

/** 跳过仅结束表现等待；取消终止整段播放。 */
export interface PerformancePlayback {
  signal: AbortSignal;
  skipSignal: AbortSignal;
}

export interface StoryPresentationPort {
  /** `deferFirstStage`：首幕舞台动作由随后的 `execute` 画出，避免同一张舞台图建两次。
   *  `skipSignal` 在准备画面期间中止时结束该次等待；已中止时只解析逻辑舞台，不创建或重绘画面。 */
  begin(signal?: AbortSignal, stage?: StoryStage | StoryStageSnapshot, initialCurtain?: StoryCurtain, deferFirstStage?: boolean, skipSignal?: AbortSignal): void | Promise<void>;
  /** 跳过期间选择或任务弹窗要出现在正确画面上时，按当前逻辑快照补画一次。 */
  flushStage?(signal: AbortSignal): Promise<void>;
  /** 补画期间遮住舞台加载过程的全屏黑底；补画完成后关闭，露出对应的剧情画面。 */
  setBackdrop?(covered: boolean): void;
  prefetchMap?(map: string): void;
  /** `pendingEntrances`：本幕稍后会出场的别名；舞台开场先隐藏这些演员在地图上的现成实例。 */
  execute(action: Exclude<PerformanceAction, { type: 'parallel' }>, playback: PerformancePlayback, pendingEntrances?: readonly string[]): Promise<void>;
  parallel?(actions: PerformanceAction[], playback: PerformancePlayback): Promise<void>;
  finish(completed: boolean, signal?: AbortSignal): Promise<void>;
  getStageState?(): StoryStageSnapshot | undefined;
  /** 演出从正式世界接管时记录的主角真实入场位置，供 `retainPlayerPosition` 判断是否发生了位移。 */
  getBaselineLocation?(): TravelDestination | undefined;
  getWorldChanges?(): readonly StoryEntityState[];
  committed?(): void;
  restoreStage?(stage: StoryStageSnapshot, signal: AbortSignal): Promise<void>;
  release?(): void | Promise<void>;
}

/**
 * 本幕稍后会出场的别名。演出动作按顺序执行，所以只看到下一个舞台动作为止：
 * 下一幕的 appear 属于下一段调度，不能拿来隐藏本幕已经需要出镜的演员。
 */
export function pendingEntranceAliases(actions: readonly (PerformanceAction | { type: 'dialogue' | 'choice' | 'quest-popup' })[]): readonly string[] {
  const aliases: string[] = [], seen = new Set<string>();
  const walk = (action: PerformanceAction | { type: 'dialogue' | 'choice' | 'quest-popup' }): void => {
    if (action.type === 'stage') return;
    if (action.type === 'parallel') { for (const child of action.actions) walk(child); return; }
    if ((action.type === 'appear' || action.type === 'show') && !seen.has(action.target)) {
      seen.add(action.target); aliases.push(action.target);
    }
  };
  for (const action of actions) {
    if (action.type === 'stage') break;
    walk(action);
  }
  return aliases;
}

export function performanceTargets(action: PerformanceAction): string[] {
  if (action.type === 'parallel') return action.actions.flatMap(performanceTargets);
  if (action.type === 'world-object') {
    const command = action.command;
    if (command.kind === 'place') return [action.mode === 'create' ? `entity:${command.entity.id}`
      : action.target ?? `character:${command.entity.characterId ?? command.entity.id}`];
    if (command.kind === 'remove-character') return [`character:${command.characterId}`];
    return [`entity:${command.id}`];
  }
  if (action.type === 'camera' || action.type === 'camera-point') return ['camera'];
  if (action.type === 'fade') return ['fade'];
  if (action.type === 'music') return ['music'];
  if (action.type === 'walk' && action.followCamera) return [action.target, 'camera'];
  if ('target' in action && action.type !== 'effect') return [action.target];
  return [];
}

/**
 * 剧情命令 `0x32` 打开的地图效果：原版 `MAP_SetEffect(1)` 写 `MAP_nBaseEffect=1`，此后每帧
 * 把世界层包进 `GRP_AddColorTone(2,0)`——按 BT.601 亮度重新着色（见 findings 181 的 F-04）。
 * 4×5 行主序，Phaser 的 `ColorMatrix` 直接读它；系数据原版逐像素式
 * `L = (77R + 151G + 28B) >> 8`、`R' = B' = 230L >> 8`、`G' = 220L >> 8` 展开。
 */
export const mapEffectTone: number[] = [
  17710 / 65536, 34730 / 65536, 6440 / 65536, 0, 0,
  16940 / 65536, 33220 / 65536, 6160 / 65536, 0, 0,
  17710 / 65536, 34730 / 65536, 6440 / 65536, 0, 0,
  0, 0, 0, 1, 0,
];

const CAMERA_FRAMES_PER_SECOND = 60;

/** 原版短距离每逻辑帧移动 12 像素，长距离按距离的十分之一移动。 */
export function cameraDuration(distance: number): number {
  if (distance < .01) return 0;
  const step = distance > 120 ? Math.floor(distance / 10) : 12;
  return Math.ceil(distance / step) * CAMERA_FRAMES_PER_SECOND;
}


/** 存档和恢复只接收含完整场景的检查点。 */
export function validateStoryStageSnapshot(value: unknown): asserts value is StoryStageSnapshot {
  if (!value || typeof value !== 'object') throw new Error('剧情检查点舞台无效');
  const stage = value as StoryStageSnapshot;
  if (stage.type !== 'stage' || typeof stage.map !== 'string' || !stage.map || !Number.isFinite(stage.x) || !Number.isFinite(stage.y)
    || !['north', 'south', 'east', 'west'].includes(stage.facing) || typeof stage.playerVisible !== 'boolean'
    || !Array.isArray(stage.cast) || stage.cast.some(member => !member || typeof member.id !== 'string' || !member.id
      || typeof member.actor !== 'string' || !member.actor || !Number.isFinite(member.x) || !Number.isFinite(member.y)
      || typeof member.visible !== 'boolean' || !['north', 'south', 'east', 'west'].includes(member.facing)
      || member.unpositioned !== undefined && typeof member.unpositioned !== 'boolean'
      || member.characterId !== undefined && (typeof member.characterId !== 'string' || !member.characterId))
    || new Set(stage.cast.map(member => member.id)).size !== stage.cast.length) throw new Error('剧情检查点舞台无效');
  validateSceneSnapshot(stage.scene);
  if (stage.scene.map !== stage.map) throw new Error('剧情检查点场景与舞台地图不一致');
  if (stage.scenes !== undefined) {
    if (!Array.isArray(stage.scenes)) throw new Error('剧情检查点已准备地图无效');
    const maps = new Set([stage.map]);
    for (const scene of stage.scenes) {
      validateSceneSnapshot(scene);
      if (maps.has(scene.map) || !scene.actors.some(actor => actor.id === 'player')) throw new Error('剧情检查点已准备地图重复或缺少玩家');
      maps.add(scene.map);
    }
  }
  if (!Array.isArray(stage.bindings) || stage.bindings.some(pair => !Array.isArray(pair) || pair.length !== 2
    || pair.some(id => typeof id !== 'string' || !id))) throw new Error('剧情检查点演员绑定无效');
  const bindings = new Map(stage.bindings), actors = new Map(stage.scene.actors.map(actor => [actor.id, actor]));
  const aliases = new Set(['player', ...stage.cast.map(member => member.id)]);
  if (bindings.get('player') !== 'player' || bindings.size !== stage.bindings.length || bindings.size !== aliases.size
    || new Set(bindings.values()).size !== bindings.size
    || [...bindings].some(([alias, id]) => !aliases.has(alias) || !actors.has(id))) throw new Error('剧情检查点演员绑定缺失或重复');
  const player = actors.get('player')!;
  if (player.x !== stage.x || player.y !== stage.y || player.facing !== stage.facing || player.visible !== stage.playerVisible)
    throw new Error('剧情检查点主角状态与场景不一致');
  for (const member of stage.cast) {
    const actor = actors.get(bindings.get(member.id)!)!;
    const actorMemberId = actor.ref.source === 'party' ? actor.ref.memberId : undefined;
    const partyInstance = member.memberId !== undefined && member.memberId !== 'player'
      && actorMemberId === member.memberId && actor.id === `member:${member.memberId}`;
    const characterIdConflicts = member.characterId !== undefined
      && (actor.characterId === undefined ? !partyInstance : actor.characterId !== member.characterId);
    if (member.actor !== actor.actor || member.x !== actor.x || member.y !== actor.y || member.facing !== actor.facing
      || member.visible !== actor.visible || !!member.unpositioned !== !!actor.unpositioned
      || characterIdConflicts
      || member.worldEntityId !== undefined && actorWorldPlacement(actor)?.entityId !== member.worldEntityId
      || member.memberId !== undefined && actorMemberId !== member.memberId
      || member.enemyId !== undefined && actor.enemyId !== member.enemyId)
      throw new Error('剧情检查点演员身份不一致：' + member.id);
  }
  if (stage.mapEffect !== undefined && typeof stage.mapEffect !== 'boolean'
    || stage.camera && (!Number.isFinite(stage.camera.x) || !Number.isFinite(stage.camera.y))
    || stage.curtain && (!Number.isFinite(stage.curtain.opacity) || stage.curtain.opacity < 0 || stage.curtain.opacity > 1
      || !Number.isSafeInteger(stage.curtain.color) || stage.curtain.color < 0 || stage.curtain.color > 0xffffff)
    || stage.audio && [stage.audio.music, stage.audio.ambience].some(id => id !== null && (typeof id !== 'string' || !id)))
    throw new Error('剧情检查点镜头或音频无效');
}
