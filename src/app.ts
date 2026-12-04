import type Phaser from 'phaser';
import type { AssetLease } from './application/assets.ts';
import { CloudSaveClient } from './application/cloud-save.ts';
import { ContentLoader } from './application/content-loader.ts';
import type { GameMode } from './application/control-state.ts';
import { cloudBaseUrl } from './application/endpoints.ts';
import type { GameAudio } from './application/game-audio.ts';
import { InputRouter } from './application/input-router.ts';
import { keyBindings as defaultKeyBindings } from './application/key-bindings.ts';
import type { MenuContext } from './application/ports.ts';
import { createBrowserSaveStorage } from './application/save-storage.ts';
import type { StatusReportResult } from './application/status-report.ts';
import { StoryAssetPreparation } from './application/story-asset-preparation.ts';
import type { SaveWorldResult, StoryWorldViewSnapshot } from './application/world-snapshot.ts';
import type { GmActions } from './debug/gm-actions.ts';
import { GmMode } from './debug/gm-mode.ts';
import type { BattleStatKey } from './domain/battle-semantics.ts';
import type { BattleCatalog } from './domain/battle.ts';
import type { Campaign } from './domain/campaign.ts';
import type { ChangelogCatalog } from './domain/changelog.ts';
import type { CharacterStatsCatalog } from './domain/character-stats.ts';
import type { ActorDefinition, WorldIndex } from './domain/content.ts';
import type { ControlSkin } from './domain/control-skin.ts';
import type { CraftingCatalog } from './domain/crafting.ts';
import type { EquipmentSlot, ItemCatalog, ItemResult } from './domain/items.ts';
import type { MenuPanels } from './domain/menu-panels.ts';
import type { CompanionCatalog } from './domain/party.ts';
import type { PassiveModifier } from './domain/passive-skills.ts';
import { defaultPressureSettings, type PressureSettings } from './domain/pressure-enemies.ts';
import type { RecoveryResult } from './domain/recovery-items.ts';
import { SaveSlots, type SaveSlotRef } from './domain/save-game.ts';
import { SessionCheckpoint } from './domain/session-checkpoint.ts';
import type { Session } from './domain/session.ts';
import type { ShopCatalog } from './domain/shop.ts';
import type { StatusHudSkin } from './domain/status-hud.ts';
import type { StoryClassCatalog } from './domain/story-class.ts';
import type { StoryDirector } from './domain/story-director.ts';
import type { StoryInterface } from './domain/story-interface.ts';
import type { WardrobeCatalog } from './domain/wardrobe.ts';
import type { OutfitPool } from './rendering/outfit-pool.ts';
import { ControlLayoutPreferences } from './ui/control-layout.ts';
import type { DomUi } from './ui/dom/dom-ui.ts';
import type { GameUI } from './ui/game-ui.ts';
import type { ShortcutSlot } from './ui/hud/action-controls.ts';
import type { StoryUI } from './ui/story-ui.ts';
import type { UiAssetHost } from './ui/ui-asset-host.ts';

export interface StoryAppCatalogs {
  storyClasses: StoryClassCatalog;
  world: WorldIndex;
  campaign: Campaign;
  storyInterface: StoryInterface;
  battleCatalog: BattleCatalog;
  characterStats: CharacterStatsCatalog;
  menuPanels: MenuPanels;
  items: ItemCatalog;
  wardrobe: WardrobeCatalog;
  statusHud: StatusHudSkin;
  controlSkin: ControlSkin;
  shops: ShopCatalog;
  crafting: CraftingCatalog;
  companions: CompanionCatalog;
}

interface StoryAppShellState {
  storyUI?: StoryUI;
}

interface StoryAppSessionState {
  session?: Session;
  director?: StoryDirector;
}

/** 运行上下文：按装配阶段（常驻基础 → 内容目录 → 场景壳体 → 活跃会话）逐步挂载依赖。 */
export class StoryApp {
  readonly ui: GameUI;
  readonly inputRouter = new InputRouter();
  readonly controlLayout = new ControlLayoutPreferences();
  readonly keyBindings = defaultKeyBindings;
  readonly content = new ContentLoader();
  readonly checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  readonly saves = new SaveSlots<StoryWorldViewSnapshot>(createBrowserSaveStorage());
  readonly cloud = new CloudSaveClient({ baseUrl: cloudBaseUrl });
  readonly gmMode = new GmMode();
  readonly storyAssetPreparation = new StoryAssetPreparation();

  private readonly catalogs: Partial<StoryAppCatalogs> = {};
  private readonly shell: StoryAppShellState = {};
  private readonly activeSession: StoryAppSessionState = {};

  get storyClasses(): StoryClassCatalog { return this.catalogs.storyClasses as StoryClassCatalog; }
  set storyClasses(value: StoryClassCatalog) { this.catalogs.storyClasses = value; }
  get world(): WorldIndex { return this.catalogs.world as WorldIndex; }
  set world(value: WorldIndex) { this.catalogs.world = value; }
  get campaign(): Campaign { return this.catalogs.campaign as Campaign; }
  set campaign(value: Campaign) { this.catalogs.campaign = value; }
  get storyInterface(): StoryInterface { return this.catalogs.storyInterface as StoryInterface; }
  set storyInterface(value: StoryInterface) { this.catalogs.storyInterface = value; }
  get battleCatalog(): BattleCatalog { return this.catalogs.battleCatalog as BattleCatalog; }
  set battleCatalog(value: BattleCatalog) { this.catalogs.battleCatalog = value; }
  get characterStats(): CharacterStatsCatalog { return this.catalogs.characterStats as CharacterStatsCatalog; }
  set characterStats(value: CharacterStatsCatalog) { this.catalogs.characterStats = value; }
  get menuPanels(): MenuPanels { return this.catalogs.menuPanels as MenuPanels; }
  set menuPanels(value: MenuPanels) { this.catalogs.menuPanels = value; }
  get items(): ItemCatalog { return this.catalogs.items as ItemCatalog; }
  set items(value: ItemCatalog) { this.catalogs.items = value; }
  get wardrobe(): WardrobeCatalog { return this.catalogs.wardrobe as WardrobeCatalog; }
  set wardrobe(value: WardrobeCatalog) { this.catalogs.wardrobe = value; }
  get statusHud(): StatusHudSkin { return this.catalogs.statusHud as StatusHudSkin; }
  set statusHud(value: StatusHudSkin) { this.catalogs.statusHud = value; }
  get controlSkin(): ControlSkin { return this.catalogs.controlSkin as ControlSkin; }
  set controlSkin(value: ControlSkin) { this.catalogs.controlSkin = value; }
  get shops(): ShopCatalog { return this.catalogs.shops as ShopCatalog; }
  set shops(value: ShopCatalog) { this.catalogs.shops = value; }
  get crafting(): CraftingCatalog { return this.catalogs.crafting as CraftingCatalog; }
  set crafting(value: CraftingCatalog) { this.catalogs.crafting = value; }
  get companions(): CompanionCatalog { return this.catalogs.companions as CompanionCatalog; }
  set companions(value: CompanionCatalog) { this.catalogs.companions = value; }

  game?: Phaser.Game;
  domUi?: DomUi;
  get storyUI(): StoryUI { return this.shell.storyUI as StoryUI; }
  set storyUI(value: StoryUI) { this.shell.storyUI = value; }
  validateCloudSave: MenuContext['validateCloudSave'] = async () => { throw new Error('云存档校验器尚未装配'); };
  enterGame?: (slot?: number) => Promise<void>;
  returnToMenu?: () => void;
  startStory?: (classId: string) => void;
  prefetchStory?: () => void;
  prefetchCommon?: () => void;
  resumeSlot?: (slot: SaveSlotRef, signal?: AbortSignal) => Promise<void>;
  restoreCheckpoint?: (signal?: AbortSignal) => Promise<void>;
  checkpointAfterManualSave?: () => void;
  syncLifecycle?: () => void;
  startPressureTest?: () => Promise<void>;
  changePressureClass?: (classId: string) => Promise<void>;
  updatePressureSettings?: (patch: Partial<PressureSettings>) => void;
  pressureEnemyCount?: () => number;
  pausePressure?: (paused: boolean) => void;
  pressureMode?: boolean;
  pressureSettings: PressureSettings = defaultPressureSettings();
  isDebugMode: () => boolean = () => this.gmMode.on;
  captureSaveWorld?: () => SaveWorldResult;
  captureSaveThumbnail?: () => Promise<string | undefined>;
  latestSaveThumbnail?: () => string | undefined;
  captureControlPreview?: () => readonly ShortcutSlot[];
  autoSave?: () => void;
  rescuePlayer?: () => { ok: boolean; reason?: string; moved?: boolean };
  /** 装配前抛错以免世界内交互静默无响应。 */
  openCrafting: (actorId: string) => void = () => { throw new Error('合成面板尚未装配'); };
  openShop: (shopId: string, mapId: string) => void = () => { throw new Error('商店尚未装配'); };

  get session(): Session { return this.activeSession.session as Session; }
  set session(value: Session) { this.activeSession.session = value; }
  get director(): StoryDirector { return this.activeSession.director as StoryDirector; }
  set director(value: StoryDirector) { this.activeSession.director = value; }
  get hasActiveSession(): boolean { return !!this.activeSession.session; }
  saveSlot?: number;
  storySignal?: AbortSignal;
  outfits?: OutfitPool;
  /** GM 调试开关关闭时保持 undefined，禁用一切调试路径。 */
  gm?: GmActions;
  reportStatus?: () => Promise<StatusReportResult>;
  gmNoclip = false;
  gmSpeedMultiplier = 1;
  storyJumpActive = false;
  summonLampMerchant?: (entry: string, signal: AbortSignal) => Promise<void>;
  changeEquipment?: (entry: string | undefined, slot: EquipmentSlot, signal?: AbortSignal, memberId?: string) => Promise<void>;
  equipmentAppearance?: (memberId: string) => ActorDefinition | undefined;
  previewAppearance?: (memberId: string) => ActorDefinition | undefined;
  preparePartyMember?: (id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }) => Promise<void>;
  releasePartyPreview?: () => void;
  combatAttribute?: (
    actorId: string,
    attribute: BattleStatKey,
    base: number,
    passives: readonly PassiveModifier[],
  ) => number;
  combatStealthed?: (actorId: string) => boolean;
  revivePartyMember?: (id: string, item: string) => ItemResult;
  useRecoveryItem?: (entry: string, memberId?: string) => RecoveryResult;

  audio?: GameAudio;
  uiAssets?: UiAssetHost;
  commonAssetLeases: AssetLease[] = [];
  residentCombatReady = false;
  residentCombatAssets?: AssetLease;
  residentCombatClassId?: string;
  private mapAssetHistory: AssetLease[] = [];
  private mapPrefetch?: AssetLease;

  constructor(ui: GameUI) { this.ui = ui; }

  get mode() { return this.ui.mode; }
  set mode(value: GameMode) { this.ui.mode = value; }
  get debugMode(): boolean { return this.isDebugMode(); }
  get locked() { return this.ui.locked; }
  get suspended() { return this.ui.suspended; }

  openDefeatLoad(): boolean { return this.shell.storyUI?.openDefeatLoad() ?? false; }

  releaseResidentCombat(): void {
    this.residentCombatAssets?.release();
    this.residentCombatAssets = undefined;
    this.residentCombatClassId = undefined;
    this.residentCombatReady = false;
  }

  releaseCommonAssets(): void {
    for (const lease of this.commonAssetLeases.splice(0)) lease.release();
  }

  loadChangelog(signal?: AbortSignal): Promise<ChangelogCatalog> {
    return this.content.changelog(signal);
  }
  releaseChangelog(): void { this.content.releaseChangelog(); }

  retainMapAssets(lease: AssetLease): void {
    this.mapAssetHistory.push(lease);
    while (this.mapAssetHistory.length > 2) this.mapAssetHistory.shift()!.release();
  }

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

  /** GM 穿墙与倍速挂在常驻页面而非会话上，离局和装新会话都必须复位，避免正常游玩继承。 */
  resetGmSessionOverrides(): void {
    this.gmNoclip = false;
    this.gmSpeedMultiplier = 1;
  }

  clearSessionBindings(): void {
    this.resetGmSessionOverrides();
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
    this.reportStatus = undefined;
    this.storySignal = undefined;
    this.storyJumpActive = false;
    this.activeSession.session = undefined;
    this.activeSession.director = undefined;
  }

  /** 校验 expected 避免延迟退出的旧场景清理新会话。 */
  releaseSession(expected: Session | undefined): boolean {
    if (this.activeSession.session !== expected) return false;
    this.shell.storyUI?.releaseSession(expected);
    this.gm?.dispose(); this.gm = undefined;
    this.activeSession.director?.dispose();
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
