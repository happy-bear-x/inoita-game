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

/** 运行上下文：按装配阶段逐步挂载 UI、内容目录、Phaser 实例、会话回调与资源租约。 */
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

  game?: Phaser.Game;
  domUi?: DomUi;
  storyUI!: StoryUI;
  validateCloudSave!: MenuContext['validateCloudSave'];
  enterGame?: (slot?: number) => Promise<void>;
  returnToMenu?: () => void;
  startStory?: (classId: string) => void;
  prefetchStory?: () => void;
  prefetchCommon?: () => void;
  resumeSlot?: (slot: import('./domain/save-game.ts').SaveSlotRef, signal?: AbortSignal) => Promise<void>;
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
  captureControlPreview?: () => readonly import('./ui/hud/action-controls.ts').ShortcutSlot[];
  autoSave?: () => void;
  rescuePlayer?: () => { ok: boolean; reason?: string; moved?: boolean };
  /** 装配前抛错以免世界内交互静默无响应。 */
  openCrafting: (actorId: string) => void = () => { throw new Error('合成面板尚未装配'); };
  openShop: (shopId: string, mapId: string) => void = () => { throw new Error('商店尚未装配'); };

  session!: Session;
  director!: StoryDirector;
  saveSlot?: number;
  storySignal?: AbortSignal;
  outfits?: OutfitPool;
  /** GM 调试开关关闭时保持 undefined，禁用一切调试路径。 */
  gm?: GmActions;
  gmNoclip = false;
  gmSpeedMultiplier = 1;
  storyJumpActive = false;
  summonLampMerchant?: (entry: string, signal: AbortSignal) => Promise<void>;
  changeEquipment?: (entry: string | undefined, slot: EquipmentSlot, signal?: AbortSignal, memberId?: string) => Promise<void>;
  equipmentAppearance?: (memberId: string) => import('./domain/content.ts').ActorDefinition | undefined;
  previewAppearance?: (memberId: string) => import('./domain/content.ts').ActorDefinition | undefined;
  preparePartyMember?: (id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }) => Promise<void>;
  releasePartyPreview?: () => void;
  combatAttribute?: (
    actorId: string,
    attribute: import('./domain/battle-semantics.ts').BattleStatKey,
    base: number,
    passives: readonly import('./domain/passive-skills.ts').PassiveModifier[],
  ) => number;
  combatStealthed?: (actorId: string) => boolean;
  revivePartyMember?: (id: string, item: string) => ItemResult;
  useRecoveryItem?: (entry: string, memberId?: string) => RecoveryResult;

  audio?: GameAudio;
  uiAssets?: import('./ui/ui-asset-host.ts').UiAssetHost;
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

  openDefeatLoad(): boolean { return this.storyUI?.openDefeatLoad() ?? false; }

  releaseResidentCombat(): void {
    this.residentCombatAssets?.release();
    this.residentCombatAssets = undefined;
    this.residentCombatClassId = undefined;
    this.residentCombatReady = false;
  }

  releaseCommonAssets(): void {
    for (const lease of this.commonAssetLeases.splice(0)) lease.release();
  }

  loadChangelog(signal?: AbortSignal): Promise<import('./domain/changelog.ts').ChangelogCatalog> {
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

  /** 校验 expected 避免延迟退出的旧场景清理新会话。 */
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
