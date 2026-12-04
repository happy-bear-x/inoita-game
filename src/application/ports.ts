import type { AssetLease } from './assets.ts';
import type { CloudSavePort } from './cloud-save.ts';
import type { ContentLoader } from './content-loader.ts';
import type { GameMode } from './control-state.ts';
import type { GameAudio } from './game-audio.ts';
import type { InputRouter } from './input-router.ts';
import type { KeyBindingPreferences } from './key-bindings.ts';
import type { StatusReportResult } from './status-report.ts';
import type { StoryAssetPreparation } from './story-asset-preparation.ts';
import type { SaveWorldResult, StoryWorldViewSnapshot } from './world-snapshot.ts';
import type { GmActions } from '../debug/gm-actions.ts';
import type { BattleStatKey } from '../domain/battle-semantics.ts';
import type { BattleCatalog } from '../domain/battle.ts';
import type { Campaign } from '../domain/campaign.ts';
import type { ChangelogCatalog } from '../domain/changelog.ts';
import type { CharacterStatsCatalog } from '../domain/character-stats.ts';
import type { ActorDefinition, WorldIndex } from '../domain/content.ts';
import type { ControlSkin } from '../domain/control-skin.ts';
import type { CraftingCatalog } from '../domain/crafting.ts';
import type { EquipmentSlot, ItemCatalog, ItemResult } from '../domain/items.ts';
import type { MenuPanels } from '../domain/menu-panels.ts';
import type { CompanionCatalog } from '../domain/party.ts';
import type { PassiveModifier } from '../domain/passive-skills.ts';
import type { PressureSettings } from '../domain/pressure-enemies.ts';
import type { RecoveryResult } from '../domain/recovery-items.ts';
import type { SaveGame, SaveSlotRef, SaveSlots } from '../domain/save-game.ts';
import type { SessionCheckpoint } from '../domain/session-checkpoint.ts';
import type { Session } from '../domain/session.ts';
import type { ShopCatalog } from '../domain/shop.ts';
import type { StatusHudSkin } from '../domain/status-hud.ts';
import type { StoryClassCatalog } from '../domain/story-class.ts';
import type { StoryDirector } from '../domain/story-director.ts';
import type { StoryInterface } from '../domain/story-interface.ts';
import type { WardrobeCatalog } from '../domain/wardrobe.ts';
import type { OutfitPool } from '../rendering/outfit-pool.ts';
import type { ControlLayoutPreferences } from '../ui/control-layout.ts';
import type { DomUi } from '../ui/dom/dom-ui.ts';
import type { GameUI } from '../ui/game-ui.ts';
import type { ShortcutSlot } from '../ui/hud/action-controls.ts';
import type { UiAssetHost } from '../ui/ui-asset-host.ts';

export interface AudioSceneContext {
  audio?: GameAudio;
  readonly suspended: boolean;
  readonly mode: GameMode;
}

export interface FormalUiSceneContext<TScene = never, TPreviewFactory = never> extends FormalUiContext {
  readonly inputRouter: InputRouter;
  uiAssets?: UiAssetHost;
  readonly storyUI: {
    readonly menuOpen: boolean;
    attach(scene: TScene, createPreview?: TPreviewFactory): void;
  };
}

export interface StoryClassContext {
  readonly inputRouter: InputRouter;
  readonly storyClasses: StoryClassCatalog;
  readonly debugMode?: boolean;
  readonly ui: Pick<GameUI, 'ready' | 'loading' | 'loaded' | 'error'>;
  readonly suspended: boolean;
  startStory?: (classId: string) => void;
  prefetchStory?: () => void;
  returnToMenu?: () => void;
  syncLifecycle?: () => void;
}

/** 正式对白、选项和弹窗视图需要的能力；UI 只依赖这份端口，不依赖 StoryApp。 */
export interface FormalUiContext {
  readonly ui: GameUI;
  readonly domUi?: DomUi;
  readonly storyInterface: StoryInterface;
  readonly director?: StoryDirector;
  readonly storyUI?: { readonly menuOpen: boolean };
  readonly controlSkin: ControlSkin;
  readonly checkpoint: SessionCheckpoint<StoryWorldViewSnapshot>;
  resumeSlot?: (slot: SaveSlotRef, signal?: AbortSignal) => Promise<void>;
}

type SceneUI = Pick<
  GameUI,
  | 'ready'
  | 'locked'
  | 'mode'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'showInstant'
  | 'resetInput'
  | 'setMode'
  | 'showDefeat'
  | 'closeDefeat'
  | 'controlLayoutEditing'
  | 'keyBindingEditing'
  | 'preloadPortraits'
  | 'setWorldRebuildCover'
  | 'setSkipBackdrop'
>;

export interface StoryContext {
  /** 压测模式：不写存档/检查点，世界持续刷怪并自动复活队伍。 */
  readonly pressureMode?: boolean;
  /** 挑战调试参数：同屏上限与可选固定血量。 */
  readonly pressureSettings?: Readonly<PressureSettings>;
  readonly inputRouter: InputRouter;
  readonly domUi?: DomUi;
  readonly controlLayout: ControlLayoutPreferences;
  readonly keyBindings: KeyBindingPreferences;
  gmNoclip?: boolean;
  gmSpeedMultiplier?: number;
  /** 剧情跳转事务进行中：暂停自动存档与常规检查点写入。 */
  readonly storyJumpActive?: boolean;
  readonly checkpoint: SessionCheckpoint<StoryWorldViewSnapshot>;
  /** 阵亡返回检查点：经会话生命周期原子准备并重建世界，与读档共用同一套干净交接。 */
  restoreCheckpoint?: (signal?: AbortSignal) => Promise<void>;
  readonly storySignal?: AbortSignal;
  useRecoveryItem?: (entry: string, memberId?: string) => RecoveryResult;
  readonly audio?: GameAudio;
  readonly items: ItemCatalog;
  readonly characterStats: CharacterStatsCatalog;
  readonly shops: ShopCatalog;
  readonly crafting?: CraftingCatalog;
  openShop(shopId: string, mapId: string): void;
  openCrafting?(actorId: string): void;
  /** 阵亡界面打开读档页；返回 false 表示当前打不开，阵亡面板留在原地。 */
  openDefeatLoad?: () => boolean;
  readonly wardrobe: WardrobeCatalog;
  readonly outfits?: OutfitPool;
  readonly battleCatalog: BattleCatalog;
  readonly statusHud: StatusHudSkin;
  readonly menuPanels: MenuPanels;
  readonly controlSkin: ControlSkin;
  readonly storyInterface: StoryInterface;
  readonly world: WorldIndex;
  readonly campaign: Campaign;
  readonly session: Session;
  readonly director: StoryDirector;
  /** 菜单可见性：手动存档期间据此暂挂自动剧情，等菜单关闭再补演。 */
  readonly storyUI?: { readonly menuOpen: boolean };
  readonly content: Pick<ContentLoader, 'map' | 'drops' | 'springs' | 'shopEquipment' | 'wardrobePoses'>;
  readonly companions: CompanionCatalog;
  /** 玩家侧全部战斗视觉资源在首次进游戏时加载并常驻，避免战斗与入队时现场加载。 */
  residentCombatReady?: boolean;
  residentCombatAssets?: AssetLease;
  residentCombatClassId?: string;
  releaseResidentCombat?: () => void;
  readonly ui: SceneUI & Pick<GameUI, 'drawPortrait' | 'portrait' | 'canSkip' | 'loadingState' | 'failed'>;
  readonly locked: boolean;
  readonly suspended: boolean;
  readonly storyAssetPreparation?: StoryAssetPreparation;
  retainMapAssets(lease: AssetLease): void;
  retainMapPrefetch(lease: AssetLease): void;
  clearMapPrefetch(): void;
  releaseStoryPrefetch(id: string): void;
  clearStoryPrefetch(): void;
  syncLifecycle?: () => void;
  /** 自动存档触发：世界侧（进图等）交给装配好的 `AutoSaver`。 */
  autoSave?: () => void;
}

export interface StoryUIContext {
  readonly pressureMode?: boolean;
  readonly pressureSettings?: Readonly<PressureSettings>;
  updatePressureSettings?: (patch: Partial<PressureSettings>) => void;
  pressureEnemyCount?: () => number;
  changePressureClass?: (classId: string) => Promise<void>;
  pausePressure?: (paused: boolean) => void;
  readonly inputRouter: InputRouter;
  readonly domUi?: DomUi;
  /** 菜单关闭时放行手动存档期间暂挂的自动剧情。 */
  readonly director?: Pick<StoryDirector, 'resumeAutomaticTriggers'>;
  /** 商店装备表按需加载（生产内容包与 shops.json 分开）。 */
  readonly content: Pick<ContentLoader, 'shopEquipment'>;
  readonly controlLayout: ControlLayoutPreferences;
  readonly keyBindings: KeyBindingPreferences;
  captureControlPreview?: () => readonly ShortcutSlot[];
  resumeSlot?: (slot: SaveSlotRef, signal?: AbortSignal) => Promise<void>;
  /** 文本输入：默认弹系统键盘输入框；测试注入一个直接返回内容的实现。 */
  promptText?: (initial: string) => Promise<string | undefined>;
  revivePartyMember?: (id: string, item: string) => ItemResult;
  summonLampMerchant?: (entry: string, signal: AbortSignal) => Promise<void>;
  preparePartyMember?: (id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }) => Promise<void>;
  /** 菜单关闭或离开队伍页：释放非上阵成员的合成外观。 */
  releasePartyPreview?: () => void;
  useRecoveryItem?: (entry: string, memberId?: string) => RecoveryResult;
  readonly audio?: GameAudio;
  /** 存档槽读写；三个槽的本地持久化由它独占。 */
  readonly saves: SaveSlots<StoryWorldViewSnapshot>;
  saveSlot?: number;
  /** 手动存档落盘后尝试刷新安全检查点，避免检查点旧于玩家刚刚保存的进度。 */
  checkpointAfterManualSave?: () => void;
  /** 当前地图与世界的存档快照；地图或战斗还没就绪时没有可存的东西。摘要由界面按菜单内容补上。 */
  captureSaveWorld?: () => SaveWorldResult;
  /** 保存时截当前游戏画面作为存档缩略图；失败或环境不支持时返回 undefined。 */
  captureSaveThumbnail?: () => Promise<string | undefined>;
  /** 最近一次成功捕获的本局缩略图；切后台或提前关页兜底落盘时复用。 */
  latestSaveThumbnail?: () => string | undefined;
  changeEquipment?: (entry: string | undefined, slot: EquipmentSlot, signal?: AbortSignal, memberId?: string) => Promise<void>;
  equipmentAppearance?: (memberId: string) => ActorDefinition | undefined;
  /** 菜单预览专用外观；世界角色正在用的整套外观另由 `equipmentAppearance` 提供。 */
  previewAppearance?: (memberId: string) => ActorDefinition | undefined;
  readonly battleCatalog: BattleCatalog;
  /**
   * 属性页读取当前战斗属性：把常驻被动、Buff 和临时属性一起叠到基础值上。
   * 菜单打开时战斗暂停，页面重绘时调用一次即可，不要挂到每帧循环。
   */
  combatAttribute?: (
    actorId: string,
    attribute: BattleStatKey,
    base: number,
    passives: readonly PassiveModifier[],
  ) => number;
  /** 属性页判断成员当前是否潜行，用来把潜行条件的被动算进去。 */
  combatStealthed?: (actorId: string) => boolean;
  readonly storyClasses: StoryClassCatalog;
  readonly menuPanels: MenuPanels;
  /** 登记快捷键那一屏与 HUD 共用同一套圆槽素材。 */
  readonly controlSkin: ControlSkin;
  readonly shops: ShopCatalog;
  readonly crafting?: CraftingCatalog;
  readonly characterStats: CharacterStatsCatalog;
  readonly ui: Pick<
    GameUI,
    | 'ready'
    | 'locked'
    | 'suspended'
    | 'mode'
    | 'lock'
    | 'resetInput'
    | 'showInstant'
    | 'controlLayoutEditing'
    | 'setControlLayoutEditing'
    | 'keyBindingEditing'
    | 'setKeyBindingEditing'
    | 'portrait'
    | 'defeated'
    | 'revealDefeat'
  >;
  returnToMenu?: () => void;
  /** GM（调试）动作层。**只在开关打开时存在**：关闭时没有它，系统页也就没有「调试」入口。 */
  readonly gm?: GmActions;
  /** 上报当前运行与剧情状态至诊断端点；所有玩家可用。 */
  reportStatus?: () => Promise<StatusReportResult>;
  /** 当前操控角色卡死时搬回主可行走区域；由 main.ts 接到世界场景。 */
  rescuePlayer?: () => { ok: boolean; reason?: string; moved?: boolean };
}

export interface MenuContext {
  readonly inputRouter: InputRouter;
  readonly ui: Pick<GameUI, 'setMode' | 'loading' | 'menuLoaded' | 'error' | 'ready' | 'suspended'>;
  /** GM（调试）开关：标题页的隐藏手势与角落指示读它，见 `docs/debugging-and-diagnostics.md`。 */
  readonly gmMode?: { readonly on: boolean; toggle(): boolean };
  /** 标题页更新日志：点开弹窗才请求，关闭后释放缓存。 */
  loadChangelog?: (signal?: AbortSignal) => Promise<ChangelogCatalog>;
  releaseChangelog?: () => void;
  readonly audio?: GameAudio;
  enterGame?: (slot?: number) => Promise<void>;
  /** 标题页后台预载与存档无关的公共素材；不阻塞菜单。 */
  prefetchCommon?: () => void;
  /** 挑战模式连点 5 次后进入压测战斗。 */
  startPressureTest?: () => Promise<void>;
  /** 标题页的「开始游戏」使用同一份存档槽。 */
  readonly saves: SaveSlots<StoryWorldViewSnapshot>;
  /** 云存档能力；缺失时云存档页只显示不可用，本机存档照常。 */
  readonly cloud?: CloudSavePort;
  /** 从某个有效存档槽恢复；空槽通过 enterGame 进入职业选择。 */
  resumeSlot?: (slot: SaveSlotRef, signal?: AbortSignal) => Promise<void>;
  /** 文本输入：默认弹系统键盘输入框；测试注入一个直接返回内容的实现。 */
  promptText?: (initial: string) => Promise<string | undefined>;
  validateCloudSave(game: SaveGame<StoryWorldViewSnapshot>, signal: AbortSignal, slot: SaveSlotRef): Promise<void>;
  /** 修改密码：默认弹三项密码表单；测试注入一个直接返回当前/新密码的实现。 */
  promptPasswordChange?: () => Promise<{ currentPassword: string; newPassword: string } | undefined>;
  syncLifecycle?: () => void;
}
