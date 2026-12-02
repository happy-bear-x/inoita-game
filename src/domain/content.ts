export type Facing = 'north' | 'south' | 'east' | 'west';

export type PlacementAuthority = 'registered' | 'npc' | 'story' | 'static';

export type ExitFacing = Facing | 'any';

export const STORY_POSE_NAMES = ['stand', 'fall-down', 'heavy-blow', 'recovery', 'lie-down', 'lie-side',
  'sway', 'cry', 'look-around', 'pick-up', 'give', 'demon-lord-attack', 'demon-lord-skill', 'skill-2'] as const;
export type StoryPose = typeof STORY_POSE_NAMES[number];

export type ClipName = `${'walk' | 'idle' | 'town-walk' | 'town-idle' | 'attack' | 'attack-2' | 'attack-3' | 'dual-attack' | 'dual-quick-attack' | 'frenzy-blade' | 'frenzy-two-handed' | 'frenzy-dagger' | 'frenzy-staff' | 'frenzy-spear' | 'die' | StoryPose}-${Facing}` | `skill-${string}-${Facing}`;

/** color-dodge 在 WebGL 下无原生对应模式，场景用 Blend 滤镜与抓取的背景合成。 */
export type BlendName = 'normal' | 'screen' | 'add' | 'multiply' | 'color-dodge';

export type EffectOperation = 'multiply' | 'add' | 'screen' | 'hard-light' | 'color-dodge' | 'overlay';

export type EffectBlend = 'normal' | 'multiply' | 'screen' | 'add' | 'backdrop';

export interface EffectLayer {
  key: string;
  file: string;
  blend: EffectBlend;
  operations: EffectOperation[];
}

export interface EffectClip {
  version: number;
  frameWidth: number;
  frameHeight: number;
  frames: number;
  originX: number;
  originY: number;
  frameRate: number;
  mirrorX: boolean;
  layers: EffectLayer[];
}

export interface CollisionBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnimationClip {
  frameWidth: number;
  frameHeight: number;
  frames: number;
  originX: number;
  originY: number;
  frameRate: number;
  /** 素材面向西，向东绘制时镜像。 */
  mirrorX: boolean;
  layers: AnimationLayer[];
}

interface AnimationLayer {
  key: string;
  file: string;
  blend: BlendName;
}

export type ChestKind = 'ordinary' | 'improved' | 'boss';

type ActorService = 'soul-healer' | 'fusion-machine' | 'legendary-sword' | 'innkeeper';

export interface ActorDefinition {
  chest?: ChestKind;
  service?: ActorService;
  id: string;
  name: string;
  description: string;
  clips: Partial<Record<ClipName, AnimationClip>>;
  portrait: string | null;
  collision?: CollisionBox;
  /** 静态地图机关是否阻挡攻击视线（门、栅栏、路障、巨石、未开宝箱等）；由内容显式声明。 */
  lineOfAttackBarrier?: boolean;
  effectAnchor?: { x: number; y: number };
  headAnchor?: { x: number; y: number };
}

interface PortraitDefinition {
  file: string;
  width: number;
  height: number;
}

interface PropDefinition {
  key: string;
  file: string;
}

interface MapReference {
  id: string;
  name: string;
  file: string;
}

export type WeatherKind = 'fog' | 'sunspot' | 'sunbeam' | 'shade' | 'lantern-glow' | 'cloud-shadow';

export interface MapWeatherPlacement {
  kind: WeatherKind;
  x: number;
  y: number;
}

export interface MapFeature {
  texture: string;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  width: number;
  flip: boolean;
  blend: BlendName;
}

export interface MapExit {
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  destination: string;
  spawn: { x: number; y: number };
  exitFacing: ExitFacing;
  facing: ExitFacing;
}

export type StoryWorldValue = string | number | boolean;
export type StoryEventConditionStatus = 'idle' | 'running' | 'waiting' | 'completed';

export type StoryCondition =
  | { type: 'always'; value: boolean }
  | { type: 'all' | 'any'; conditions: StoryCondition[] }
  | { type: 'not'; condition: StoryCondition }
  | { type: 'quest'; quest: string; status: QuestStatus | 'accepted' | 'settled' }
  | { type: 'event'; event: string; status: StoryEventConditionStatus }
  | { type: 'choice'; choice: string; value: string }
  | { type: 'flag'; flag: string; value?: boolean }
  | { type: 'world'; key: string; value: StoryWorldValue };

export interface VisibilityRules {
  id: string;
  condition?: StoryCondition;
}

export interface EntityPlacement extends VisibilityRules {
  actor: string;
  /** 缺省时由 placementAuthority 按 ID 兼容解码。 */
  authority?: PlacementAuthority;
  characterId?: string;
  x: number;
  y: number;
  /** 单视图素材左右镜像标志（面向东）。 */
  flip?: boolean;
  name?: string;
  hint?: string;
  objective?: string;
  collectible?: boolean;
  afterInteractScript?: string;
  appear?: { atMost: number };
  downgrade?: { atLeast: number; actor: string };
  spring?: boolean;
}

export interface EnemySpawn {
  /** 仅允许 false（标记一次性敌人不刷新）。 */
  respawn?: false;
  id: string;
  enemyId: string;
  x: number;
  y: number;
  breakableEligible?: boolean;
}

export interface CampaignEnemyPlacement extends EnemySpawn {
  map: string;
  activeQuest: string;
  rewardItem: string;
  respawn: false;
}

export interface QuestItemSpawn {
  id: string;
  quest: string;
  item: string;
  x: number;
  y: number;
  respawnFrames: number;
}

export interface WorldMap {
  townPose?: boolean;
  lootLevel?: number;
  chestLevel?: number;
  chestLevelSource?: 'native' | 'neighbor' | 'floor' | 'override';
  id: string;
  name: string;
  width: number;
  height: number;
  tileSize: number;
  columns: number;
  rows: number;
  blocked: boolean[];
  water?: number[];
  ground: string;
  canopy: string;
  features: MapFeature[];
  weather?: MapWeatherPlacement[];
  entities: EntityPlacement[];
  enemySpawns?: EnemySpawn[];
  breakableSpawn?: 'bush' | 'jar';
  questItemSpawns?: QuestItemSpawn[];
  exits: MapExit[];
}

export interface WorldIndex {
  storyEffects?: Record<string, { clips: Record<string, EffectClip>; placement?: 'ground' | 'above-characters' }>;
  version: number;
  maps: MapReference[];
  actors: Record<string, ActorDefinition>;
  portraits: Record<string, PortraitDefinition>;
  props: PropDefinition[];
}

export interface DialogueLine {
  speaker: string;
  text: string;
  actor: string | null;
  portrait?: string | null;
  presentation?: 'screen';
}

export interface DialogueAction extends DialogueLine {
  type: 'dialogue';
}

export interface ChoiceOption {
  label: string;
  value: string;
  lines?: DialogueLine[];
}

export interface ChoiceAction {
  type: 'choice';
  prompt: string;
  description?: string;
  options: ChoiceOption[];
}

export type QuestStatus = 'locked' | 'available' | 'active' | 'ready' | 'completed';

export interface QuestGuidance {
  available: string;
  active: string;
  ready?: string;
  completed?: string;
  counterLabel?: string;
}

export interface TravelDestination {
  map: string;
  x: number;
  y: number;
  facing: Facing;
}

export interface QuestReward {
  experience: number;
  money: number;
  items: { item: string; quantity: number; classIds?: string[] }[];
}

export interface QuestRewardReceipt {
  experience: number;
  money: number;
  items: { item: string; quantity: number }[];
}

export interface StoryTrigger extends VisibilityRules {
  map: string;
  x: number;
  y: number;
  width: number;
  height: number;
  script: string;
}

export interface StartPlacement {
  map: string;
  x: number;
  y: number;
  actor: string;
  facing: ExitFacing;
  script: string;
}

export interface QuestGroupDefinition {
  id: string;
  title: string;
  kind: 'main' | 'side';
  questIds: string[];
}
