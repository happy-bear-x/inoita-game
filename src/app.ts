import type {MenuContext} from './application/ports.ts';
import type {CraftingCatalog} from './domain/crafting.ts';
import { type RecoveryResult } from './domain/recovery-items.ts';
import type { StatusHudSkin } from './domain/status-hud.ts';
import type { CharacterStatsCatalog } from './domain/character-stats.ts';
import type { MenuPanels } from './domain/menu-panels.ts';
import type { ControlSkin } from './domain/control-skin.ts';
import type Phaser from 'phaser';
import type { WorldIndex } from './domain/content.ts';
import type { Campaign } from './domain/campaign.ts';
import type { Session } from './domain/session.ts';
import type { StoryDirector } from './domain/story-director.ts';
import type { GmActions } from './debug/gm-actions.ts';
import { GmMode } from './debug/gm-mode.ts';
import type { GameUI } from './ui/game-ui.ts';
import type { BattleCatalog } from './domain/battle.ts';
import type { StoryUI } from './ui/story-ui.ts';
import type { StoryInterface } from './domain/story-interface.ts';
import type { StoryClassCatalog } from './domain/story-class.ts';
import type { ItemCatalog, EquipmentSlot, ItemResult } from './domain/items.ts';
import { SessionCheckpoint } from './domain/session-checkpoint.ts';
import { SaveSlots } from './domain/save-game.ts';
import { createBrowserSaveStorage } from './application/save-storage.ts';
import { CloudSaveClient } from './application/cloud-save.ts';
import { cloudBaseUrl } from './application/endpoints.ts';
import type { SaveWorldResult, StoryWorldViewSnapshot } from './application/world-snapshot.ts';
import type { WardrobeCatalog } from './domain/wardrobe.ts';
import type { GameAudio } from './application/game-audio.ts';
import type { ShopCatalog } from './domain/shop.ts';
import type { CompanionCatalog } from './domain/party.ts';
import type { DomUi } from './ui/dom/dom-ui.ts';
import type { OutfitPool } from './rendering/outfit-pool.ts';

import type { GameMode } from './application/control-state.ts';
import { ContentLoader } from './application/content-loader.ts';
import type { AssetLease } from './application/assets.ts';
import { StoryAssetPreparation } from './application/story-asset-preparation.ts';
import { ControlLayoutPreferences } from './ui/control-layout.ts';
import { keyBindings as defaultKeyBindings } from './application/key-bindings.ts';
import { InputRouter } from './application/input-router.ts';
import { defaultPressureSettings, type PressureSettings } from './domain/pressure-enemies.ts';

/**
 * 运行上下文：启动时先建界面，资源取回来之后再补上内容、状态和 Phaser 实例。
 * 场景和界面通过各自的能力接口访问已装配的依赖。
 *
 * **成员不是同时有值的**，按装配时机分五组。排查「这个能力为什么是空的」时先看这里：
 * 可选成员在 `?.` 下会静默跳过，不问一句是哪个阶段，很容易往错的方向查。
 *
 * 1. 构造时就有：`ui`（构造参数）、`content`、`checkpoint`、`saves`、`cloud`。
 * 2. `prepareStory()` 完成后一次 `Object.assign` 写入 13 个内容目录：`world`、`campaign`、
 *    `storyInterface`、`battleCatalog`、`characterStats`、`menuPanels`、`items`、`wardrobe`、
 *    `statusHud`、`controlSkin`、`shops`、`companions`、`crafting`。
 *    `storyClasses` 早一步，在 `enterGame()` 里选职业之前单独加载。
 * 3. `boot()`（Phaser 就绪）里接线：`game`、`enterGame`、`returnToMenu`、`startStory`、
 *    `prefetchStory`、`prefetchCommon`、`storyUI`、`openCrafting`、`openShop`、`syncLifecycle`。
 * 4. `session-lifecycle.installSession()`（新游戏、读档、压测共用）里接线：`session`、
 *    `storySignal`、`director`、`summonLampMerchant`、`changeEquipment`、`equipmentAppearance`、
 *    `previewAppearance`、`useRecoveryItem`、`preparePartyMember`、`releasePartyPreview`、
 *    `combatAttribute`、`combatStealthed`、`revivePartyMember`；GM 动作层也在这里按开关创建。
 * 5. **由场景填、不由 main.ts 填**：`audio` 由音效场景启动时写入；`uiAssets` 由正式界面场景
 *    登记；常驻战斗资源和地图素材租约由世界场景取得并释放。
 */
export class StoryApp {
  // ── 1. Construction & Persistent User Preferences ───────────────────────
  /** 覆盖层界面。 */
  readonly ui: GameUI;
  /** 全局键盘路由。场景只在启动时桥接一次原始事件，按键按作用域只交给一层。 */
  readonly inputRouter = new InputRouter();
  readonly controlLayout = new ControlLayoutPreferences();
  /** 键位是本机设置，和布局一样不进存档。 */
  readonly keyBindings = defaultKeyBindings;
  readonly content = new ContentLoader();
  readonly checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  /** 自动槽与十个手动存档槽的本地持久化；浏览器经 IndexedDB 突破 localStorage 容量上限。 */
  readonly saves = new SaveSlots<StoryWorldViewSnapshot>(createBrowserSaveStorage());
  /** 云存档客户端：构造只读本地 token，不联网；地址由 application/endpoints.ts 统一解析。 */
  readonly cloud = new CloudSaveClient({ baseUrl: cloudBaseUrl });
  /** GM（调试）开关本身：一直存在，标题页手势与 `?gm` 都作用在它上面。 */
  readonly gmMode = new GmMode();
  /** 当前剧情预取的目标资源，交接或退出时释放。 */
  readonly storyAssetPreparation = new StoryAssetPreparation();

  // ── 2. Loaded Content Catalogs ──────────────────────────────────────────
  storyClasses!: StoryClassCatalog;
  world!: WorldIndex;
  campaign!: Campaign;
  storyInterface!: StoryInterface;
  battleCatalog!: BattleCatalog;
  characterStats!: CharacterStatsCatalog;
  menuPanels!: MenuPanels;
  items!: ItemCatalog;
  wardrobe!: WardrobeCatalog;
  statusHud!: StatusHudSkin;
  controlSkin!: ControlSkin;
  shops!: ShopCatalog;
  crafting!: CraftingCatalog;
  companions!: CompanionCatalog;

  // ── 3. Boot / UI & Flow Callbacks ───────────────────────────────────────
  /** Phaser 实例，启动完成后才有。 */
  game?: Phaser.Game;
  /** 画布上方的 DOM 文字层；启动时创建，场景和界面通过它写文字。 */
  domUi?: DomUi;
  storyUI!: StoryUI;
  validateCloudSave!: MenuContext['validateCloudSave'];
  enterGame?: (slot?: number) => Promise<void>;
  returnToMenu?: () => void;
  startStory?: (classId: string) => void;
  prefetchStory?: () => void;
  /** 标题页后台预载与存档无关的公共素材；不阻塞菜单。 */
  prefetchCommon?: () => void;
  /** 标题页与游戏内设置共用的读档入口，装配点在 `main.ts`。 */
  resumeSlot?: (slot: import('./domain/save-game.ts').SaveSlotRef, signal?: AbortSignal) => Promise<void>;
  /** 阵亡界面「返回检查点」入口，装配点在 `main.ts`。 */
  restoreCheckpoint?: (signal?: AbortSignal) => Promise<void>;
  /** 手动存档落盘后尝试刷新安全检查点，装配点在 `main.ts`。 */
  checkpointAfterManualSave?: () => void;
  syncLifecycle?: () => void;
  startPressureTest?: () => Promise<void>;
  changePressureClass?: (classId: string) => Promise<void>;
  updatePressureSettings?: (patch: Partial<PressureSettings>) => void;
  pressureEnemyCount?: () => number;
  pausePressure?: (paused: boolean) => void;
  /** 压测模式：不写自动存档/检查点/手动存档，退出时清掉。 */
  pressureMode?: boolean;
  /** 挑战模式的调试参数：换职业重开期间保留，退出回主菜单时恢复默认。 */
  pressureSettings: PressureSettings = defaultPressureSettings();
  /** 当前是否开启调试模式；`main.ts` 会把 `?gm` 地址参数一并并入。 */
  isDebugMode: () => boolean = () => this.gmMode.on;
  /** 取当前地图与世界的存档快照；地图、战斗还没就绪时返回 undefined。 */
  captureSaveWorld?: () => SaveWorldResult;
  /** 保存时截当前游戏画面作为存档缩略图。 */
  captureSaveThumbnail?: () => Promise<string | undefined>;
  captureControlPreview?: () => readonly import('./ui/hud/action-controls.ts').ShortcutSlot[];
  /** 自动存档触发口：世界侧把时机交给装配好的 `AutoSaver`。 */
  autoSave?: () => void;
  /** 系统菜单的「脱离卡死」；由 main.ts 接到当前世界场景。 */
  rescuePlayer?: () => { ok: boolean; reason?: string; moved?: boolean };
  /**
   * 这两个能力在装配完成前**抛错而不是静默什么都不做**：它们只由玩家在世界里点融合器／
   * 商人触发，没反应会被当成游戏坏了，留不下任何线索。装配点在 `main.ts` 的启动收尾。
   */
  openCrafting: (actorId: string) => void = () => { throw new Error('合成面板尚未装配'); };
  openShop: (shopId: string, mapId: string) => void = () => { throw new Error('商店尚未装配'); };

  // ── 4. Session-Scoped State & World Callbacks ───────────────────────────
  /** 本次运行的故事状态。 */
  session!: Session;
  /** 剧情播放器。 */
  director!: StoryDirector;
  /** 本次游戏从标题选择或成功读写的手动存档槽序号。 */
  saveSlot?: number;
  storySignal?: AbortSignal;
  /** 同一局游戏的合成外观，换地图和剧情舞台共用。 */
  outfits?: OutfitPool;
  /** GM（调试）动作层。**只在开关打开时装配**：关闭时它是 undefined，任何调试路径都跑不起来。 */
  gm?: GmActions;
  gmNoclip = false;
  gmSpeedMultiplier = 1;
  /** 剧情跳转事务进行中暂停自动存档；交接后恢复并补写一次。 */
  storyJumpActive = false;
  summonLampMerchant?: (entry: string, signal: AbortSignal) => Promise<void>;
  changeEquipment?: (entry: string | undefined, slot: EquipmentSlot, signal?: AbortSignal, memberId?: string) => Promise<void>;
  equipmentAppearance?: (memberId: string) => import('./domain/content.ts').ActorDefinition | undefined;
  /** 菜单预览专用外观；世界角色正在用的整套外观另由 `equipmentAppearance` 提供。 */
  previewAppearance?: (memberId: string) => import('./domain/content.ts').ActorDefinition | undefined;
  preparePartyMember?: (id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }) => Promise<void>;
  /** 菜单关闭或离开队伍页：释放非上阵成员的合成外观。 */
  releasePartyPreview?: () => void;
  /** 属性页读取当前战斗属性；由世界场景在装配时接到战斗条件上。 */
  combatAttribute?: (
    actorId: string,
    attribute: import('./domain/battle-semantics.ts').BattleStatKey,
    base: number,
    passives: readonly import('./domain/passive-skills.ts').PassiveModifier[],
  ) => number;
  /** 属性页判断成员当前是否潜行。 */
  combatStealthed?: (actorId: string) => boolean;
  revivePartyMember?: (id: string, item: string) => ItemResult;
  useRecoveryItem?: (entry: string, memberId?: string) => RecoveryResult;

  // ── 5. Scene-Registered Resources & Map/Combat Leases ───────────────────
  audio?: GameAudio;
  /** 当前界面场景持有的菜单图片租约账。 */
  uiAssets?: import('./ui/ui-asset-host.ts').UiAssetHost;
  /** 标题页后台预载的公共素材租约；与存档无关，换会话不释放。 */
  commonAssetLeases: AssetLease[] = [];
  /** 玩家侧全部战斗视觉资源在首次进游戏时加载并常驻，避免战斗与入队时现场加载。 */
  residentCombatReady = false;
  residentCombatAssets?: AssetLease;
  residentCombatClassId?: string;
  /** 最近几张地图用到的纹理键，用来释放旧地图占的显存。 */
  private mapAssetHistory: AssetLease[] = [];
  private mapPrefetch?: AssetLease;

  constructor(ui: GameUI) { this.ui = ui; }

  get mode() { return this.ui.mode; }
  set mode(value: GameMode) { this.ui.mode = value; }
  get debugMode(): boolean { return this.isDebugMode(); }
  /** 播放剧情时锁住场景输入。 */
  get locked() { return this.ui.locked; }
  /** 竖屏或切到后台时暂停。 */
  get suspended() { return this.ui.suspended; }

  /** 阵亡界面的读档入口；世界场景通过 `StoryContext` 调用。 */
  openDefeatLoad(): boolean { return this.storyUI?.openDefeatLoad() ?? false; }

  /** 释放常驻包并重置会话标记；重复调用幂等。 */
  releaseResidentCombat(): void {
    this.residentCombatAssets?.release();
    this.residentCombatAssets = undefined;
    this.residentCombatClassId = undefined;
    this.residentCombatReady = false;
  }

  /** 释放公共素材租约；页面销毁时调用。 */
  releaseCommonAssets(): void {
    for (const lease of this.commonAssetLeases.splice(0)) lease.release();
  }

  /** 标题页更新日志只在点按钮时加载，关闭弹窗后释放请求缓存。 */
  loadChangelog(signal?: AbortSignal): Promise<import('./domain/changelog.ts').ChangelogCatalog> {
    return this.content.changelog(signal);
  }
  releaseChangelog(): void { this.content.releaseChangelog(); }

  retainMapAssets(lease: AssetLease): void {
    this.mapAssetHistory.push(lease);
    // 只留最近两张历史地图；预取额度另算。
    while (this.mapAssetHistory.length > 2) this.mapAssetHistory.shift()!.release();
  }

  /** 丢弃全部历史地图租约，供会话边界使用；调用方要先确认这些地图已不再被场景使用。 */
  clearMapHistory(): void {
    for (const lease of this.mapAssetHistory) lease.release();
    this.mapAssetHistory.length = 0;
  }

  retainMapPrefetch(lease: AssetLease): void {
    this.clearMapPrefetch();
    this.mapPrefetch = lease;
    while (this.mapAssetHistory.length + 1 > 3) this.mapAssetHistory.shift()!.release();
  }

  clearMapPrefetch(): void {
    this.mapPrefetch?.release();
    this.mapPrefetch = undefined;
  }

  releaseStoryPrefetch(id: string): void { this.storyAssetPreparation.release(id); }
  clearStoryPrefetch(): void { this.storyAssetPreparation.clear(); }

  /** 显式清空绑定在当前会话与世界场景上的运行期回调及状态引用。 */
  clearSessionBindings(): void {
    this.summonLampMerchant = undefined;
    this.changeEquipment = undefined;
    this.equipmentAppearance = undefined;
    this.previewAppearance = undefined;
    this.preparePartyMember = undefined;
    this.releasePartyPreview = undefined;
    this.combatAttribute = undefined;
    this.combatStealthed = undefined;
    this.revivePartyMember = undefined;
    this.useRecoveryItem = undefined;
    this.storySignal = undefined;
    this.storyJumpActive = false;
    (this as { session?: Session }).session = undefined;
    (this as { director?: StoryDirector }).director = undefined;
  }

  /** 场景退出后才解除旧局；迟到的退出回调不能清掉新会话。 */
  releaseSession(expected: Session | undefined): boolean {
    if (this.session !== expected) return false;
    this.storyUI?.releaseSession(expected);
    this.gm?.dispose(); this.gm = undefined;
    this.director?.dispose();
    this.checkpoint.clear();
    this.releaseResidentCombat();
    this.clearMapPrefetch();
    this.clearStoryPrefetch();
    this.clearMapHistory();
    this.content.clearSessionCaches();
    this.outfits?.destroy();
    this.outfits = undefined;
    this.saveSlot = undefined;
    this.clearSessionBindings();
    return true;
  }
}
