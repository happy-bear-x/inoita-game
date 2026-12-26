import Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import type { StoryContext } from '../application/ports.ts';
import { SCENE_KEYS } from '../application/scene-keys.ts';
import type { SaveWorldResult, StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import { BasicAttackRepeat } from '../domain/basic-attack-repeat.ts';
import type { BattleStatKey } from '../domain/battle-semantics.ts';
import type { Cooldown } from '../domain/combat.ts';
import { applyAttributeModifiers } from '../domain/combat-operation.ts';
import type { ActorDefinition, ClipName, EntityPlacement, Facing, MapExit, TravelDestination, WorldMap } from '../domain/content.ts';
import type { DropCatalog, DropReward } from '../domain/drops.ts';
import type { EquipmentSlot, ItemResult } from '../domain/items.ts';
import type { PassiveModifier } from '../domain/passive-skills.ts';
import type { RecoveryResult } from '../domain/recovery-items.ts';
import type { SceneSnapshot } from '../domain/scene-snapshot.ts';
import type { SpringCatalog } from '../domain/springs.ts';
import type { StoryStageSnapshot } from '../domain/story-performance.ts';
import { settleDefeatRetryEncounters } from '../domain/story-defeat-settlement.ts';
import { StoryExecutionBudgetError } from '../domain/story-runtime.ts';
import { isBodyWalking } from '../rendering/arcade-movement.ts';
import { createCharacter, PLAYER_MOVE_SPEED, setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import type { GroundLootView } from '../rendering/ground-loot.ts';
import type { MapLayerHandles } from '../rendering/map-layers.ts';
import type { MapWeatherHandle } from '../rendering/map-weather.ts';
import type { MovementWorld } from '../rendering/movement-world.ts';
import { OverheadStatus } from '../rendering/overhead-status.ts';
import type { PickupMessages } from '../rendering/pickup-messages.ts';
import { QuestMarker } from '../rendering/quest-marker.ts';
import { loadSceneAssets, type PendingAsset } from '../rendering/scene-assets.ts';
import type { ShortcutSlot } from '../ui/hud/action-controls.ts';
import { worldZoom } from '../ui/viewport.ts';
import { WorldHud } from '../ui/world-hud.ts';
import type { WorldCheckpointPolicy, CheckpointCaptureReason } from './world-checkpoint.ts';
import { createWorldCollaborators } from './world-collaborators.ts';
import type { WorldCombat } from './world-combat.ts';
import type { CombatWorldHost } from './world-combat-host.ts';
import {
  buildWorldDiagnosticSnapshot,
  disposeWorldScene,
  openWorldEntry,
  type SceneOptions,
} from './world-entry.ts';
import type { WorldInteractionCoordinator, WorldCharacter } from './world-interactions.ts';
import type { WorldLootCoordinator } from './world-loot.ts';
import type { WorldOutfits } from './world-outfits.ts';
import type { WorldPrefetcher } from './world-prefetch.ts';
import type { WorldReadiness } from './world-readiness.ts';
import type { WorldShortcutController } from './world-shortcuts.ts';
import type { WorldStoryProjectionSync } from './world-story-projection.ts';
import type { WorldTriggerCoordinator } from './world-triggers.ts';

export type { CheckpointCaptureReason } from './world-checkpoint.ts';
export type { SceneOptions } from './world-entry.ts';

const MAX_FRAME_DELTA_MS = 120;
const MINIMAP_ENEMY_REFRESH_MS = 100;

export class WorldScene extends Phaser.Scene implements CombatWorldHost {
  get phaserScene(): Phaser.Scene { return this; }
  readonly chestFades = new Map<string, Phaser.Tweens.Tween>();
  readonly app: StoryContext;
  readonly readiness: WorldReadiness<SceneOptions>;
  readonly outfits: WorldOutfits;
  readonly shortcuts: WorldShortcutController;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly triggers: WorldTriggerCoordinator;
  readonly prefetch: WorldPrefetcher;
  readonly interactions: WorldInteractionCoordinator;
  readonly checkpointPolicy: WorldCheckpointPolicy;
  readonly storyProjection: WorldStoryProjectionSync;
  get exitTrigger() { return this.triggers.exitTrigger; }
  set exitTrigger(value) { this.triggers.exitTrigger = value; }

  options!: SceneOptions;
  characters: WorldCharacter[] = [];
  readonly questMarkerCharacters = new Set<WorldCharacter>();
  near: WorldCharacter | null = null;
  private hudSignature = '';
  /** @internal */ targetStatusCache?: { tick: number; actor: string; status: ReturnType<WorldCombat['targetStatus']>; hostile: boolean };
  loadingWorld = true;
  /** 出口换图已受理、正在等旧图剧情演完；期间不重复受理。 */
  changingMap = false;
  destroyed = false;
  stageOccluded = false;
  readonly storyEntityAssets: AssetLease[] = [];
  readonly projectedActorIds = new Set<string>();
  /** @internal */ lastProjectedLocation?: string;
  baseEntities: EntityPlacement[] = [];
  interactionRevision = 0;
  charactersRevision = 0;
  worldHud?: WorldHud;
  overheadStatus?: OverheadStatus;
  private nextMinimapEnemyUpdate = 0;
  request = new AbortController();
  /** @internal */ mapAssets?: AssetLease;
  map?: WorldMap;
  entities: EntityPlacement[] = [];
  player?: WorldCharacter;
  /** @internal */ noclipVisual?: CharacterVisual;
  facing: Facing = 'south';
  movement?: MovementWorld;
  /** @internal */ lastPlayerPosition?: { x: number; y: number };
  /** @internal */ entryInputGate = false;
  /** @internal */ mapLayers?: MapLayerHandles;
  /** @internal */ mapWeather?: MapWeatherHandle;
  /** @internal */ unsubscribeWeather?: () => void;
  /** @internal */ unsubscribe?: () => void;
  combat?: WorldCombat;
  dropCatalog?: DropCatalog;
  springCatalog?: SpringCatalog;
  groundLootView?: GroundLootView;
  pickupMessages?: PickupMessages;
  readonly autoAttack = new BasicAttackRepeat();
  checkpointPending = false;
  private get pendingCheckpointReason(): CheckpointCaptureReason {
    return this.checkpointPolicy.pendingReason;
  }
  private set pendingCheckpointReason(reason: CheckpointCaptureReason) {
    this.checkpointPolicy.pendingReason = reason;
  }

  constructor(app: StoryContext) {
    super({ key: SCENE_KEYS.world, physics: { default: 'arcade', arcade: { gravity: { x: 0, y: 0 }, debug: false } } });
    this.app = app;
    const collaborators = createWorldCollaborators(this, {
      worldObjectsReady: () => this.worldObjectsReady,
      stageWorldCovered: () => this.stageWorldCovered(),
      syncQuestMarker: character => this.syncQuestMarker(character),
      rebuildInteractionIndex: () => this.rebuildInteractionIndex(),
      rebuildTriggerIndex: () => this.rebuildTriggerIndex(),
      playStory: work => this.playStory(work),
      resetPeriodicCheckpointBaseline: () => this.resetPeriodicCheckpointBaseline(),
      getPendingCheckpointReason: () => this.pendingCheckpointReason,
      setPendingCheckpointReason: reason => { this.pendingCheckpointReason = reason; },
    });
    this.readiness = collaborators.readiness;
    this.outfits = collaborators.outfits;
    this.shortcuts = collaborators.shortcuts;
    this.loot = collaborators.loot;
    this.triggers = collaborators.triggers;
    this.prefetch = collaborators.prefetch;
    this.interactions = collaborators.interactions;
    this.checkpointPolicy = collaborators.checkpointPolicy;
    this.storyProjection = collaborators.storyProjection;
  }

  init(options: SceneOptions): void {
    this.outfits.reset();
    this.request.abort();
    this.request = new AbortController();
    this.unsubscribeWeather?.();
    this.unsubscribeWeather = undefined;
    this.mapWeather?.destroy();
    this.mapWeather = undefined;
    this.mapLayers?.destroy();
    this.mapLayers = undefined;
    this.player = undefined;
    this.noclipVisual = undefined;
    this.map = undefined;
    this.options = options;
    this.characters = [];
    this.questMarkerCharacters.clear();
    this.near = null;
    this.loadingWorld = true;
    this.changingMap = false;
    this.destroyed = false;
    this.readiness.claimInit(options);
    this.stageOccluded = false;
    this.movement = undefined;
    this.lastPlayerPosition = undefined;
    this.combat = undefined;
    this.checkpointPolicy.reset(!options.checkpoint && !options.fromCheckpoint);
    this.shortcuts.reset();
    this.dropCatalog = undefined;
    this.springCatalog = undefined;
    this.groundLootView = undefined;
    this.pickupMessages = undefined;
    this.loot.reset();
    this.prefetch.reset();
    this.triggers.reset(options.triggerContacts);
    this.baseEntities = [];
    this.storyProjection.resetSignature();
    this.interactions.reset();
    this.interactionRevision = 0;
    this.charactersRevision = 0;
    this.projectedActorIds.clear();
  }

  create(): void {
    this.readiness.settleCreateStarted();
    globalThis.storyDiagnostics?.record('start-phase', { phase: 'world-create' });
    if (this.options.signal?.aborted) {
      this.destroyed = true;
      this.readiness.abortCreate(this.options.signal.reason);
      this.options.onError?.(this.options.signal.reason);
      this.scene.stop();
      return;
    }
    const externalSignal = this.options.signal;
    const cancelLoad = () => this.request.abort(externalSignal?.reason);
    externalSignal?.addEventListener('abort', cancelLoad, { once: true });
    this.events.once('shutdown', () => externalSignal?.removeEventListener('abort', cancelLoad));
    this.cameras.main.setBackgroundColor('#000000');
    this.events.once('shutdown', () => disposeWorldScene(this, {
      resizeView: this.resizeView,
      afterMovement: this.afterMovement,
      onPointerDown: this.onPointerDown,
    }));
    this.worldHud = new WorldHud(this, this.app.domUi);
    this.layoutHud();
    this.scale.on('resize', this.resizeView, this);
    this.events.on(Phaser.Scenes.Events.POST_UPDATE, this.afterMovement, this);
    this.input.on(Phaser.Input.Events.POINTER_DOWN, this.onPointerDown, this);
    const wake = () => {
      this.app.ui.setMode('game');
      this.refreshState();
      this.resizeView();
      this.app.ui.loaded();
      this.app.syncLifecycle?.();
    };
    this.events.on('wake', wake);
    this.events.once('shutdown', () => this.events.off('wake', wake));
    const options = this.options;
    this.readiness.trackOpen(
      options,
      this.open(options),
      this.request.signal,
      () => this.options === options,
      error => this.failure(error),
    );
  }

  /** @internal */ setMapUndefined(): void { this.map = undefined; }
  private get worldObjectsReady(): boolean { return !!this.map && !!this.player && !!this.movement; }
  worldReady(): boolean { return this.worldObjectsReady && !this.loadingWorld && !this.destroyed; }
  beginWorldSwitch(): void { this.readiness.beginSwitch(); }
  waitWorldReady(signal?: AbortSignal): Promise<void> { return this.readiness.waitWorldReady(signal); }
  recoverWorld(signal?: AbortSignal): Promise<void> { return this.readiness.recoverWorld(signal); }

  private stageWorldCovered(): boolean {
    const stage = this.scene?.get?.(SCENE_KEYS.storyStage) as { worldCovered?: boolean } | undefined;
    return stage?.worldCovered === true;
  }

  setStageOccluded(occluded: boolean): void {
    if (this.destroyed || this.stageOccluded === occluded) return;
    this.stageOccluded = occluded;
    const camera = this.cameras?.main;
    if (camera) {
      if (occluded) camera.preRender?.();
      camera.setVisible(!occluded);
    }
    if (this.physics?.world) {
      if (occluded) this.physics.pause();
      else this.physics.resume();
    }
    const paused = occluded || !this.canCombatControl;
    this.pickupMessages?.setPaused(paused);
    this.groundLootView?.setPaused(paused);
    this.mapWeather?.setPaused(paused);
    this.updateQuestMarkerPositions();
  }

  private syncStageOcclusion(): void { this.setStageOccluded(this.stageWorldCovered()); }

  open(options: SceneOptions): Promise<void> {
    return openWorldEntry(this, {
      applyNoclip: actor => this.applyNoclip(actor),
      rebuildTriggerIndex: () => this.rebuildTriggerIndex(),
      restoreDrainedSprings: () => this.restoreDrainedSprings(),
      syncStageOcclusion: () => this.syncStageOcclusion(),
      resetPeriodicCheckpointBaseline: () => this.resetPeriodicCheckpointBaseline(),
      setPendingCheckpointReason: reason => { this.pendingCheckpointReason = reason; },
      playStory: work => this.playStory(work),
    }, options);
  }

  loadAssets(needed: PendingAsset[]): Promise<AssetLease> {
    return loadSceneAssets(this, needed, { lifetime: 'manual' });
  }

  combatEnemyIds(): string[] { return this.prefetch.combatEnemyIds(); }
  ensureStoryAssets(scripts: readonly string[], signal: AbortSignal): Promise<void> { return this.prefetch.ensureStoryAssets(scripts, signal); }
  prefetchStoryEntry(mapId: string, script: string | undefined, signal: AbortSignal): Promise<void> { return this.prefetch.prefetchStoryEntry(mapId, script, signal); }
  prefetchMap(destination: string): void { this.prefetch.prefetchMap(destination); }
  prefetchVisibleExit(position: { x: number; y: number }, previous: { x: number; y: number }): void { this.prefetch.prefetchVisibleExit(position, previous); }
  changeEquipment(entry: string | undefined, slot: EquipmentSlot, signal?: AbortSignal, memberId = 'player'): Promise<void> {
    return this.outfits.changeEquipment(entry, slot, signal, memberId);
  }
  releasePartyPreview(): void { this.outfits.releasePartyPreview(); }
  previewAppearance(id: string): ActorDefinition | undefined { return this.outfits.previewAppearance(id); }
  preparePartyMember(id: string, signal?: AbortSignal, options?: { full?: boolean; pin?: boolean }): Promise<void> {
    return this.outfits.preparePartyMember(id, signal, options);
  }
  equipmentAppearance(id: string): ActorDefinition | undefined { return this.outfits.equipmentAppearance(id); }
  preparePlayerAppearance(): Promise<void> { return this.outfits.preparePlayerAppearance(); }
  projectEquipment(signal: AbortSignal): Promise<void> { return this.outfits.projectEquipment(signal); }
  summonLampMerchant(entry: string, signal: AbortSignal): Promise<void> {
    return this.interactions.summonLampMerchant(entry, signal);
  }

  createActor(entity: EntityPlacement): WorldCharacter {
    const appearanceId = this.app.session.storyWorld.actorAppearance(entity.actor);
    const actor =
      entity.id === 'player'
        ? this.outfits.equippedActor ?? this.app.session.character?.appearance ?? this.app.world.actors[appearanceId]
        : this.app.world.actors[appearanceId];
    const character: WorldCharacter = { ...createCharacter(this, actor, entity), marker: null };
    const facing =
      this.app.session.storyWorld.entity(entity.id)?.facing ??
      entity.facing ??
      (entity.flip && actor.clips['idle-east'] ? 'east' : undefined);
    if (facing) this.setClip(character, `idle-${facing}`);
    const player = entity.id === 'player';
    this.movement!.register(character, player, player, player ? 'party' : 'neutral');
    character.collisionEnabled = () => this.movement!.actor(character).enabled();
    if (actor.chest) this.interactions.bindChestInteraction(character);
    if (entity.id === 'player') {
      this.overheadStatus?.destroy();
      this.overheadStatus = new OverheadStatus(this, character, this.app.statusHud, () => this.app.session.player, listener =>
        this.app.session.subscribe(listener),
      );
      this.overheadStatus.setVisible(false);
    }
    return character;
  }

  createQuestMarker(character: WorldCharacter): void {
    if (character.marker) return;
    character.marker = new QuestMarker(this);
    this.questMarkerCharacters.add(character);
    this.syncQuestMarker(character);
  }

  removeQuestMarker(character: WorldCharacter): void {
    this.questMarkerCharacters.delete(character);
    character.marker?.destroy();
    character.marker = null;
  }

  private syncQuestMarker(character: WorldCharacter): void {
    const marker = character.marker;
    if (!marker) return;
    marker.retryTexture();
    marker.position(character.container.x, character.container.y);
    marker.setAlpha(character.container.alpha);
    marker.setVisible(character.container.visible && !this.stageOccluded);
  }

  updateQuestMarkerPositions(): void {
    if (!this.questMarkerCharacters.size) return;
    for (const character of this.questMarkerCharacters) this.syncQuestMarker(character);
  }

  setClip(character: WorldCharacter, name: ClipName): void { setCharacterClip(this, character, name); }
  setPlayerIdleClip(): void { if (this.player) this.setClip(this.player, `idle-${this.facing}`); }
  refreshCombatHud(cooldowns?: Readonly<Record<string, Cooldown>>): void { this.shortcuts.refreshCombatHud(cooldowns); }
  refreshCombatHudIfTickChanged(): void { this.shortcuts.refreshIfTickChanged(); }
  refreshLoadout(): void { this.shortcuts.refreshLoadout(); }

  switchControlled(id: string): boolean {
    if (!this.canControl) return false;
    if (!this.combat?.switchControl(id)) return false;
    this.autoAttack.release();
    return true;
  }

  switchMember(direction: -1 | 1): void {
    if (!this.canControl) return;
    if (this.combat?.switchMember(direction)) this.autoAttack.release();
  }

  getControlLayoutPreview(): readonly ShortcutSlot[] { return this.worldHud?.snapshot() ?? []; }
  useShortcutItem(itemId: string): void { this.shortcuts.useItem(itemId); }
  refreshMinimapInteractions(): void { this.interactions.refreshMinimapInteractions(); }
  noticeQuestChanges(): void { this.checkpointPolicy.noticeQuestChanges(); }
  private rebuildTriggerIndex(): void { this.triggers.rebuildIndex(this.app.campaign, this.map?.id, this.characters); }
  private rebuildInteractionIndex(): void { this.interactions.rebuildIndex(); }
  refreshStateSignature(): string { return this.storyProjection.refreshStateSignature(); }
  refreshState(): void { this.storyProjection.refreshState(); }

  resizeView(): void {
    this.layoutHud();
    if (!this.map) return;
    const camera = this.cameras.main;
    const zoom = worldZoom(this);
    camera.setZoom(zoom).setRoundPixels(true);
    const width = Math.max(this.map.width, this.scale.width / zoom);
    const height = Math.max(this.map.height, this.scale.height / zoom);
    camera.setBounds((this.map.width - width) / 2, (this.map.height - height) / 2, width, height);
  }

  private layoutHud(): void { this.worldHud?.layout(this.scale.width, this.scale.height); }

  resetInput(): void {
    const controlled = this.combat?.controlledVisual ?? this.player;
    if (controlled && this.movement) this.movement.stop(controlled);
    this.combat?.setPaused(!this.canCombatControl);
    this.worldHud?.resetInput();
    this.syncHud();
  }

  trimTextures(): void {
    if (!this.mapAssets) return;
    this.app.retainMapAssets(this.mapAssets);
    this.mapAssets = undefined;
  }

  private recordFailure(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const snapshot = this.diagnosticSnapshot();
    globalThis.storyDiagnostics?.record('world-failure', {
      message,
      stack: error instanceof Error ? error.stack : undefined,
      map: snapshot.map,
      player: snapshot.player,
      corrections: snapshot.corrections,
      storyExecution: error instanceof StoryExecutionBudgetError ? error.details : undefined,
    });
    return message;
  }

  failure(error: unknown): void {
    if (this.destroyed) return;
    console.error(error);
    this.app.ui.setWorldRebuildCover(false);
    this.app.ui.error(this.recordFailure(error), () => {
      const options = this.readiness.baseOptions ?? this.options;
      if (options) void this.readiness.restartWorld(options).catch(next => this.failure(next));
    });
  }

  attackKey(): void {
    if (!this.canControl) return;
    this.updateInteractionTarget();
    if (this.near && this.interact()) return;
    this.startBasicAttack();
  }

  private onPointerDown(pointer: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]): void {
    if (pointer.button !== 0 || pointer.wasTouch || this.stageOccluded || !this.canControl) return;
    if (objects.some(object => object.getData('uiAction'))) return;
    if (objects.some(object => object.getData('enemy'))) {
      this.startBasicAttack();
      return;
    }
    this.attackKey();
  }

  startBasicAttack(): void {
    this.autoAttack.engage();
    this.combat?.attack();
    if (this.combat && this.combat.attackState === 'idle' && !this.combat.basicLocked) this.autoAttack.release();
  }

  offensiveSkillCompleted(actorId: string): void {
    if (this.canControl && this.combat?.controlledId === actorId) this.autoAttack.engageAfterSkill();
  }

  interact(): boolean { return this.interactions.interact(); }
  controlledPosition(): { x: number; y: number } { return this.interactions.controlledPosition(); }
  drainSpring(character: WorldCharacter): void { this.interactions.drainSpring(character, this); }
  private restoreDrainedSprings(): void { this.interactions.restoreDrainedSprings(character => this.drainSpring(character)); }
  openChest(character: WorldCharacter): void { this.interactions.openChest(character); }
  updateInteractionTarget(): void { this.interactions.updateInteractionTarget(); }

  private playStory(work: () => Promise<boolean>): Promise<boolean> {
    return work().catch(error => {
      console.error(error);
      this.app.ui.error(this.recordFailure(error), () => {
        this.app.ui.loaded();
        void this.recoverWorld()
          .then(() => {
            if (!this.destroyed) return this.playStory(() => this.app.director.retry());
            return false;
          })
          .catch(next => this.failure(next));
      });
      return false;
    });
  }

  prepareToLeaveWorld(): void {
    this.combat?.settleForSave();
    this.combat?.finishMapVisit();
  }

  discardWorldWork(): void { this.combat?.discardPendingDefeats(); }
  useRecoveryItem(entry: string, memberId?: string): RecoveryResult {
    return this.combat?.useRecoveryItem(entry, memberId) ?? { used: false, reason: 'unavailable' };
  }

  changeMap(exit: MapExit): void {
    if (this.loadingWorld || this.changingMap || !this.exitAvailable(exit)) return;
    this.changingMap = true;
    this.near = null;
    void this.leaveForExit(exit);
  }

  private async leaveForExit(exit: MapExit): Promise<void> {
    try {
      const origin = this.app.session.storyWorld?.currentLocation?.map;
      this.prepareToLeaveWorld();
      // 结算排出的 Boss/任务剧情触发排在微任务里。先让它们在旧地图起演，再等演完才切换地图，
      // 否则微任务读到的新位置会把旧地图剧情解析到新地图上演。演出期间不置 loadingWorld，
      // 否则 worldReady() 变假，剧情自身的地图归一化会直接失败。
      await Promise.resolve();
      await this.app.director?.whenIdle?.();
      if (this.destroyed) return;
      if (!this.app.session.hasLivingMember || this.app.session.hasWaitingStoryRun) {
        // 团灭或剧情转入遭遇战：留在本图处理，放开出口等待下次触发。
        this.changingMap = false;
        return;
      }
      if (this.app.session.storyWorld?.currentLocation?.map !== origin) return;
      this.loadingWorld = true;
      this.app.session.applyStoryCommands([
        { type: 'travel', destination: { map: exit.destination, ...exit.spawn, facing: exit.facing === 'any' ? 'south' : exit.facing } },
      ]);
      this.app.ui.loading('正在前往新的地方…');
      this.beginWorldSwitch();
      this.scene.restart({ map: exit.destination, x: exit.spawn.x, y: exit.spawn.y, facing: exit.facing });
    } catch (error) {
      this.changingMap = false;
      this.failure(error);
    }
  }

  get canControl(): boolean {
    return (
      this.sys.isActive() &&
      !this.loadingWorld &&
      this.app.ui.ready &&
      !this.app.ui.controlLayoutEditing &&
      !this.app.ui.keyBindingEditing &&
      !this.app.locked &&
      !this.app.suspended &&
      !this.app.director?.busy
    );
  }

  get canCombatControl(): boolean { return this.canControl; }
  get inCombat(): boolean { return this.combat?.inCombat ?? false; }
  combatAttribute(id: string, attribute: BattleStatKey, base: number, passives: readonly PassiveModifier[]): number {
    return this.combat?.effectiveAttribute(id, attribute, base, passives) ?? applyAttributeModifiers(attribute, base, passives);
  }
  combatStealthed(id: string): boolean { return this.combat?.stealthed(id) ?? false; }

  diagnosticSnapshot() {
    return buildWorldDiagnosticSnapshot({
      app: this.app,
      map: this.map,
      loadingWorld: this.loadingWorld,
      timeNow: this.time.now,
      active: this.sys.isActive(),
      paused: this.sys.isPaused(),
      canControl: this.canControl,
      canCombatControl: this.canCombatControl,
      player: this.player,
      movement: this.movement,
      combat: this.combat,
      near: this.near,
      facing: this.facing,
    });
  }

  refreshGroundLoot(): void { this.loot.refresh(); }
  lootLanding(map: string, x: number, y: number): { x: number; y: number } { return this.loot.landing(map, x, y); }
  receiveGroundReward(reward: DropReward, options?: { presentMana?: boolean }): boolean {
    return this.loot.receiveReward(reward, options);
  }
  collectGroundLoot(position: { x: number; y: number }): void {
    this.loot.collectNearby(position, (reward, options) => this.receiveGroundReward(reward, options));
  }
  collectMapGroundLoot(): void {
    this.loot.collectAllOnMap((reward, options) => this.receiveGroundReward(reward, options));
  }
  refreshCombatTarget(): void { this.worldHud?.setTarget(this.combat?.targetStatus()); }
  revivePartyMember(id: string, item: string): ItemResult {
    if (!this.combat) throw new Error('请等待地图加载');
    return this.combat.revive(id, item);
  }
  activeStoryRegions(excludeAt?: { x: number; y: number }) {
    return this.triggers.activeRegions(this.map, this.app.campaign, this.app.session, this.app.director, this.characters, excludeAt);
  }

  syncControlledCharacter(resetExitTrigger = false): void {
    const actor = this.combat?.controlledVisual ?? this.player;
    this.applyNoclip(actor);
    if (actor?.container.active) this.cameras.main.startFollow(actor.container, true, 1, 1);
    this.lastPlayerPosition = actor ? this.movement?.position(actor) : undefined;
    if (this.map && this.lastPlayerPosition) {
      if (resetExitTrigger) this.triggers.setExitTrigger(this.map.exits, this.lastPlayerPosition);
      else this.triggers.syncExitPosition(this.lastPlayerPosition);
      this.triggers.pruneOccupiedRegions(this.lastPlayerPosition, this.app.campaign, this.map.id, this.characters);
    }
    this.shortcuts.refreshLoadout();
    this.refreshCombatTarget();
    this.syncHud();
  }

  rescuePlayer() { return this.storyProjection.rescuePlayer(); }

  private applyNoclip(actor: CharacterVisual | undefined): void {
    if (!this.movement) return;
    const previous = this.noclipVisual;
    if (previous && (previous !== actor || !this.app.gmNoclip)) this.movement.setNoclip(previous, false);
    this.noclipVisual = this.app.gmNoclip && actor ? actor : undefined;
    if (this.noclipVisual) this.movement.setNoclip(this.noclipVisual, true);
  }

  setNoclip(enabled: boolean): { ok: boolean } {
    this.app.gmNoclip = enabled;
    this.applyNoclip(this.combat?.controlledVisual ?? this.player);
    return { ok: true };
  }

  setSpeedMultiplier(multiplier: number): { ok: boolean } {
    this.app.gmSpeedMultiplier = multiplier;
    return { ok: true };
  }

  setInvincible(actorId: string, enabled: boolean): { ok: boolean; reason?: string } {
    if (!this.app.session.hero) return { ok: false, reason: '当前会话没有角色系统' };
    this.app.session.setInvincible(actorId, enabled);
    return { ok: true };
  }

  setInfiniteMana(actorId: string, enabled: boolean): { ok: boolean; reason?: string } {
    if (!this.app.session.hero) return { ok: false, reason: '当前会话没有角色系统' };
    this.app.session.setInfiniteMana(actorId, enabled);
    return { ok: true };
  }

  setOneHitKill(actorId: string, enabled: boolean): { ok: boolean; reason?: string } {
    if (!this.app.session.hero) return { ok: false, reason: '当前会话没有角色系统' };
    this.app.session.setOneHitKill(actorId, enabled);
    return { ok: true };
  }

  reviveMember(id: string): { ok: boolean; reason?: string } {
    const session = this.app.session;
    const member = id === 'player' ? session.hero : session.party?.get(id);
    if (!member) return { ok: false, reason: `没有上阵角色：${id}` };
    member.clearCombatResourceLimits();
    member.setHealth(member.player.maxHealth);
    member.setMana(member.player.maxMana);
    this.combat?.reviveForDebug(id);
    return { ok: true };
  }

  private resetPeriodicCheckpointBaseline(): void { this.checkpointPolicy.resetPeriodicBaseline(); }
  private shouldRefreshPeriodicCheckpoint(): boolean { return this.checkpointPolicy.shouldRefreshPeriodic(); }
  captureCheckpoint(options: { reason?: CheckpointCaptureReason } = {}): boolean {
    return this.checkpointPolicy.captureCheckpoint(options);
  }
  captureEntryCheckpoint(): void { this.checkpointPolicy.captureEntryCheckpoint(); }
  checkpointStoryWorld(reason: CheckpointCaptureReason = 'story'): void { this.captureCheckpoint({ reason }); }

  async normalizeForStory(signal: AbortSignal): Promise<void> {
    this.resetInput();
    await this.combat?.normalizeForStory(signal);
    signal.throwIfAborted();
    this.collectMapGroundLoot();
  }

  captureStoryScene(includeActorAppearance = true): SceneSnapshot {
    return this.storyProjection.captureStoryScene(includeActorAppearance);
  }
  restoreTriggerContacts(contacts: StoryWorldViewSnapshot['triggerContacts']): void {
    this.triggers.restoreContacts(contacts);
  }
  captureStoryWorld(includeActorAppearance = true): StoryWorldViewSnapshot {
    return this.storyProjection.captureStoryWorld(includeActorAppearance);
  }
  captureSaveWorld(): SaveWorldResult { return this.storyProjection.captureSaveWorld(); }
  restartStoryWorld(
    location: TravelDestination,
    signal: AbortSignal,
    options: Pick<SceneOptions, 'checkpoint' | 'generatedEntities' | 'silentEntry' | 'preparedScene' | 'triggerContacts'>,
  ): Promise<void> {
    return this.readiness.restartStoryWorld({ ...location, ...options, suppressEntry: true }, signal);
  }
  restoreScenePositions(snapshot: SceneSnapshot): void { this.storyProjection.restoreScenePositions(snapshot); }
  restoreStoryWorld(snapshot: unknown, signal: AbortSignal): Promise<void> {
    return this.storyProjection.restoreStoryWorld(snapshot, signal);
  }
  settleStoryPlayback(): void {
    if (!this.worldReady() || this.stageOccluded || !this.combat) return;
    if (this.app.ui?.mode !== 'game' || this.app.suspended) return;
    if (this.app.director?.busy) return;
    this.combat.settleFriendlyUnitsAroundHero();
  }
  projectStoryWorld(
    stage: StoryStageSnapshot | undefined,
    signal: AbortSignal,
    restoredLocation?: TravelDestination,
    options?: { restoring?: boolean },
  ): Promise<void> {
    return this.storyProjection.projectStoryWorld(stage, signal, restoredLocation, options);
  }

  exitAvailable(exit: MapExit): boolean {
    return this.triggers.exitAvailable(this.map, exit, this.app.session, this.app.campaign);
  }

  handleCombatDefeat(): void { this.showCombatDefeat(); }
  private showCombatDefeat(): void {
    if (this.app.director?.busy) this.app.director.cancel();
    // 团灭界面接管输入后，战斗与任务剧情不得再起演；放锁由 showDefeat 统一处理。
    this.app.director?.holdTriggers?.();
    const settled = this.settleDefeatEncountersAsLost();
    this.app.ui.showDefeat({
      load: () => this.app.openDefeatLoad?.() ?? false,
      restore: async () => {
        await settled;
        if (!this.app.checkpoint.available) throw new Error('没有可恢复的检查点');
        if (this.app.checkpoint.hasLivingParty === false) throw new Error('检查点里没有可战斗的队员');
        if (!this.app.restoreCheckpoint) throw new Error('当前环境无法返回检查点');
        await this.app.restoreCheckpoint();
      },
    });
  }

  /**
   * 团灭时只把配置了明确败退重试契约的剧情遭遇按正式 `lost` 分支结算，
   * 并把败退结果并入内存检查点；其它遭遇保持战前状态，恢复检查点后可以重新触发。
   */
  private async settleDefeatEncountersAsLost(): Promise<void> {
    const director = this.app.director;
    const session = this.app.session;
    if (!director || !session?.storyWorld) return;
    const mapId = this.map?.id ?? session.storyWorld.currentLocation?.map;
    if (await settleDefeatRetryEncounters(director, session, mapId)) {
      this.app.checkpoint?.mergePreservedProgress?.(session);
    }
  }

  syncHud(): void {
    const enabled = this.canControl;
    const backgroundVisible =
      enabled || (this.sys.isActive() && !this.loadingWorld && this.app.ui.ready && this.app.ui.controlLayoutEditing && !this.app.suspended);
    this.overheadStatus?.setVisible(backgroundVisible);
    this.app.domUi?.setLayerVisible('world', backgroundVisible && !this.stageOccluded);
    const target = this.near?.container.visible ? this.near : null;
    const tick = this.app.session?.combatTick;
    const actorId = target?.entity.id ?? '';
    let targetStatus: ReturnType<WorldCombat['targetStatus']>;
    let hostile: boolean;
    if (tick === undefined) {
      targetStatus = this.combat?.targetStatus?.();
      hostile = !!this.combat?.hasHostileTarget?.();
    } else {
      let targetCache = this.targetStatusCache;
      if (!targetCache || targetCache.tick !== tick || targetCache.actor !== actorId) {
        targetCache = { tick, actor: actorId, status: this.combat?.targetStatus?.(), hostile: !!this.combat?.hasHostileTarget?.() };
        this.targetStatusCache = targetCache;
      }
      targetStatus = targetCache.status;
      hostile = targetCache.hostile;
    }
    this.worldHud?.sync({
      enabled,
      backgroundVisible,
      targetName: target ? target.entity.name || target.actor.name : null,
      hasTarget: !!target,
      hostile,
      targetStatus,
    });
    const signature = `${enabled}|${target?.entity.id ?? ''}|${hostile}|${targetStatus ? `${targetStatus.id}|${targetStatus.name}|${targetStatus.level}|${targetStatus.health}/${targetStatus.maxHealth}|${targetStatus.sceneLevel}` : ''}`;
    if (signature === this.hudSignature) return;
    this.hudSignature = signature;
    for (const tween of this.chestFades.values()) {
      if (enabled) tween.resume();
      else tween.pause();
    }
  }

  override update(_time: number, delta: number): void {
    this.app.domUi?.setLayerVisible('world', this.canControl && !this.stageOccluded);
    if (this.stageOccluded) {
      this.syncStageOcclusion();
      if (this.stageOccluded) return;
    }
    const stepDelta = Math.min(delta, MAX_FRAME_DELTA_MS);
    this.worldHud?.updateFps();
    if (!this.canControl) this.syncHud();
    if (!this.player || !this.movement) return;
    const controlled = this.combat?.controlledVisual ?? this.player;
    this.pickupMessages?.setPaused(!this.canCombatControl);
    if (this.canControl && !this.app.director.busy && this.combat?.canCheckpoint) {
      if (this.checkpointPending) {
        this.captureCheckpoint({ reason: this.pendingCheckpointReason });
      } else if (this.shouldRefreshPeriodicCheckpoint()) {
        this.captureCheckpoint({ reason: 'periodic' });
      }
    }
    this.combat?.update(stepDelta, this.canCombatControl);
    this.triggers.settleCompletedEncounters(
      this.canCombatControl,
      this.app.director,
      this.combat?.completedStoryEncounters,
      work => this.playStory(work),
    );
    this.worldHud?.updateStatus();
    this.groundLootView?.setPaused(!this.canCombatControl);
    this.mapWeather?.setPaused(!this.canCombatControl);
    if (this.canCombatControl) {
      this.loot.advance(stepDelta);
      this.mapWeather?.update(stepDelta);
    }
    this.refreshCombatHudIfTickChanged();
    if (!this.canControl) {
      this.movement.stop(controlled);
      return;
    }
    if (this.combat?.playerCannotMove()) {
      this.movement.stop(controlled);
      return;
    }
    if (this.combat?.castingSkill) return;
    const axis = this.worldHud?.axis ?? { x: 0, y: 0 };
    const length = Math.hypot(axis.x, axis.y);
    if (this.entryInputGate) {
      if (length === 0) this.entryInputGate = false;
      else {
        this.movement.stop(controlled);
        return;
      }
    }
    if (length > 0) {
      this.combat?.cancelAttack();
      this.combat?.clearTarget();
      this.combat?.cancelAmbushOnDirection();
      this.autoAttack.release();
    }
    if (this.combat?.attackState !== 'idle') return;
    if (length === 0 && this.autoAttack.next({ targetId: this.combat?.targetId, attackState: this.combat?.attackState ?? 'idle' })) {
      this.combat?.attack();
      if (this.combat && this.combat.attackState === 'idle' && !this.combat.basicLocked) this.autoAttack.release();
    }
    this.movement.drive(controlled, axis, this.combat?.movementSpeedForPlayer() ?? PLAYER_MOVE_SPEED);
    if (length > 0 && this.combat) {
      this.combat.facing = Math.abs(axis.x) > Math.abs(axis.y) ? (axis.x < 0 ? 'west' : 'east') : axis.y < 0 ? 'north' : 'south';
    }
  }

  afterMovement(): void {
    this.updateQuestMarkerPositions();
    if (!this.player || !this.movement) return;
    const controlled = this.combat?.controlledVisual ?? this.player;
    const pos = this.movement.position(controlled);
    const previous = this.lastPlayerPosition ?? pos;
    const moving = Math.hypot(pos.x - previous.x, pos.y - previous.y) > 0.01;
    this.lastPlayerPosition = pos;
    if (!this.canControl) return;
    this.worldHud?.minimap?.updatePlayer(pos);
    const body = this.movement.body(controlled);
    const walking = isBodyWalking(body);
    if (!this.combat?.playerCannotAct() && this.combat?.attackState !== 'attacking') {
      setCharacterClip(this, controlled, `${walking ? 'walk' : 'idle'}-${this.combat?.facing ?? this.facing}`);
    }
    this.combat?.afterMovement();
    if (this.worldHud?.minimap && this.combat && this.time.now >= this.nextMinimapEnemyUpdate) {
      this.nextMinimapEnemyUpdate = this.time.now + MINIMAP_ENEMY_REFRESH_MS;
      this.worldHud.minimap.updateEnemies(this.combat.specialEnemyMarkers());
    }
    this.collectGroundLoot(pos);
    this.updateInteractionTarget();
    this.syncHud();
    const triggerResult = this.triggers.stepAfterMovement({
      map: this.map!,
      campaign: this.app.campaign,
      session: this.app.session,
      director: this.app.director,
      characters: this.characters,
      pos,
      previousPos: previous,
      moving,
      playStory: work => this.playStory(work),
      onExit: exit => this.changeMap(exit),
    });
    if (triggerResult === 'none' && moving) this.prefetchVisibleExit(pos, previous);
  }
}
