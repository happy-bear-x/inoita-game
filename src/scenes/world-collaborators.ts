import type Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import type { StoryContext } from '../application/ports.ts';
import { SCENE_KEYS } from '../application/scene-keys.ts';
import type { StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import type { BasicAttackRepeat } from '../domain/basic-attack-repeat.ts';
import type { ClipName, EntityPlacement, Facing, MapExit, TravelDestination, WorldMap } from '../domain/content.ts';
import type { DropCatalog, DropReward } from '../domain/drops.ts';
import type { ItemResult } from '../domain/items.ts';
import type { SceneSnapshot } from '../domain/scene-snapshot.ts';
import type { SpringCatalog } from '../domain/springs.ts';
import type { StoryStageSnapshot } from '../domain/story-performance.ts';
import { setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import type { GroundLootView } from '../rendering/ground-loot.ts';
import type { MovementWorld } from '../rendering/movement-world.ts';
import type { PickupMessages } from '../rendering/pickup-messages.ts';
import { loadSceneAssets, missingSceneAssets, type PendingAsset } from '../rendering/scene-assets.ts';
import { Wardrobe } from '../rendering/wardrobe.ts';
import type { WorldHud } from '../ui/world-hud.ts';
import { WorldCheckpointPolicy, type CheckpointCaptureReason } from './world-checkpoint.ts';
import type { WorldCombat } from './world-combat.ts';
import type { SceneOptions } from './world-entry.ts';
import { WorldInteractionCoordinator, type WorldCharacter } from './world-interactions.ts';
import { WorldLootCoordinator } from './world-loot.ts';
import { WorldOutfits } from './world-outfits.ts';
import { WorldPrefetcher } from './world-prefetch.ts';
import { WorldReadiness } from './world-readiness.ts';
import { WorldShortcutController } from './world-shortcuts.ts';
import { WorldStoryProjectionSync } from './world-story-projection.ts';
import { WorldTriggerCoordinator } from './world-triggers.ts';

export interface WorldCollaborators {
  readonly readiness: WorldReadiness<SceneOptions>;
  readonly outfits: WorldOutfits;
  readonly shortcuts: WorldShortcutController;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly triggers: WorldTriggerCoordinator;
  readonly prefetch: WorldPrefetcher;
  readonly interactions: WorldInteractionCoordinator;
  readonly checkpointPolicy: WorldCheckpointPolicy;
  readonly storyProjection: WorldStoryProjectionSync;
}

export interface WorldCollaboratorScene {
  readonly phaserScene: Phaser.Scene;
  readonly app: StoryContext;
  readonly request: AbortController;
  readonly chestFades: Map<string, Phaser.Tweens.Tween>;
  readonly storyEntityAssets: AssetLease[];
  readonly projectedActorIds: Set<string>;
  readonly autoAttack: BasicAttackRepeat;
  readonly options: SceneOptions;
  readonly destroyed: boolean;
  loadingWorld: boolean;
  readonly stageOccluded: boolean;
  readonly canControl: boolean;
  readonly canCombatControl: boolean;
  readonly map?: WorldMap;
  readonly player?: WorldCharacter;
  readonly movement?: MovementWorld;
  readonly combat?: WorldCombat;
  readonly worldHud?: WorldHud;
  readonly dropCatalog?: DropCatalog;
  readonly springCatalog?: SpringCatalog;
  readonly groundLootView?: GroundLootView;
  readonly pickupMessages?: PickupMessages;
  readonly outfits: WorldOutfits;
  readonly triggers: WorldTriggerCoordinator;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly interactions: WorldInteractionCoordinator;
  characters: WorldCharacter[];
  entities: EntityPlacement[];
  baseEntities: EntityPlacement[];
  facing: Facing;
  near: WorldCharacter | null;
  interactionRevision: number;
  charactersRevision: number;
  lastProjectedLocation?: string;
  checkpointPending: boolean;
  worldReady(): boolean;
  recoverWorld(signal?: AbortSignal): Promise<void>;
  restartStoryWorld(
    location: TravelDestination,
    signal: AbortSignal,
    options: Pick<SceneOptions, 'checkpoint' | 'generatedEntities' | 'silentEntry' | 'preparedScene' | 'triggerContacts'>,
  ): Promise<void>;
  loadAssets(needed: PendingAsset[]): Promise<AssetLease>;
  createActor(entity: EntityPlacement): WorldCharacter;
  setClip(character: WorldCharacter, name: ClipName): void;
  drainSpring(character: WorldCharacter): void;
  openChest(character: WorldCharacter): void;
  createQuestMarker(character: WorldCharacter): void;
  removeQuestMarker(character: WorldCharacter): void;
  noticeQuestChanges(): void;
  refreshLoadout(): void;
  refreshState(): void;
  syncHud(): void;
  syncControlledCharacter(resetExitTrigger?: boolean): void;
  discardWorldWork(): void;
  projectEquipment(signal: AbortSignal): Promise<void>;
  revivePartyMember(id: string, item: string): ItemResult;
  lootLanding(map: string, x: number, y: number): { x: number; y: number };
  refreshGroundLoot(): void;
  captureCheckpoint(options?: { reason?: CheckpointCaptureReason }): boolean;
  checkpointStoryWorld(reason?: CheckpointCaptureReason): void;
  captureStoryScene(includeActorAppearance?: boolean): SceneSnapshot;
  captureStoryWorld(includeActorAppearance?: boolean): StoryWorldViewSnapshot;
  restoreScenePositions(snapshot: SceneSnapshot): void;
  restoreTriggerContacts(contacts: StoryWorldViewSnapshot['triggerContacts']): void;
  projectStoryWorld(
    stage: StoryStageSnapshot | undefined,
    signal: AbortSignal,
    restoredLocation?: TravelDestination,
    options?: { restoring?: boolean },
  ): Promise<void>;
  exitAvailable(exit: MapExit): boolean;
}

export interface WorldCollaboratorHooks {
  worldObjectsReady(): boolean;
  stageWorldCovered(): boolean;
  syncQuestMarker(character: WorldCharacter): void;
  rebuildInteractionIndex(): void;
  rebuildTriggerIndex(): void;
  playStory(work: () => Promise<boolean>): Promise<boolean>;
  resetPeriodicCheckpointBaseline(): void;
  getPendingCheckpointReason(): CheckpointCaptureReason;
  setPendingCheckpointReason(reason: CheckpointCaptureReason): void;
}

export function createWorldCollaborators(
  world: WorldCollaboratorScene,
  hooks: WorldCollaboratorHooks,
): WorldCollaborators {
  const scene = world.phaserScene;
  const readiness = new WorldReadiness<SceneOptions>({
    worldReady: () => world.worldReady(),
    isDestroyed: () => world.destroyed,
    currentOptions: () => world.options,
    setLoadingWorld: loading => { world.loadingWorld = loading; },
    restartScene: options => scene.scene.restart(options),
  });
  const outfits = new WorldOutfits({
    get app() { return world.app; },
    get destroyed() { return world.destroyed; },
    get loadingWorld() { return world.loadingWorld; },
    get map() { return world.map; },
    get player() { return world.player; },
    get requestToken() { return world.request.signal; },
    createWardrobe: () =>
      new Wardrobe(scene, world.app.wardrobe, world.app.items, (ids, signal) => world.app.content.wardrobePoses(ids, signal), world.app.outfits),
    loadManualAssets: assets => world.loadAssets(assets),
    setPlayerClipIdle: restart => {
      if (!world.player) return;
      const clip: ClipName = `idle-${world.facing}`;
      if (restart) setCharacterClip(scene, world.player, clip, true);
      else world.setClip(world.player, clip);
    },
    refreshPlayerShape: () => {
      if (world.player) world.movement?.refreshShape(world.player);
    },
    onMemberAppearance: (memberId, actor) => world.combat?.updateMemberAppearance(memberId, actor),
    onEquipmentUpdated: memberId => world.combat?.updateEquipment(memberId),
    syncControlledCharacter: () => world.syncControlledCharacter(),
  });
  const shortcuts = new WorldShortcutController({
    get app() { return world.app; },
    get canControl() { return world.canControl; },
    get hudReady() { return !!world.worldHud?.ready; },
    setShortcutPage: slots => world.worldHud?.setShortcutPage(slots),
    combat: () => world.combat,
    revivePartyMember: (id, item) => world.revivePartyMember(id, item),
  });
  const loot = new WorldLootCoordinator<CharacterVisual>({
    get app() { return world.app; },
    get destroyed() { return world.destroyed; },
    get loadingWorld() { return world.loadingWorld; },
    get map() { return world.map; },
    get dropCatalog() { return world.dropCatalog; },
    get navigation() { return world.movement?.navigation; },
    get combat() { return world.combat; },
    get player() { return world.player; },
    syncView: drops => { world.groundLootView?.sync(drops); },
    enqueuePickup: (rewards: DropReward[], recipientId: string) => { world.pickupMessages?.enqueue(rewards, recipientId); },
  });
  const triggers = new WorldTriggerCoordinator();
  const prefetch = new WorldPrefetcher({
    get app() { return world.app; },
    get destroyed() { return world.destroyed; },
    get loadingWorld() { return world.loadingWorld; },
    get map() { return world.map; },
    get entities() { return world.entities; },
    get dropCatalog() { return world.dropCatalog; },
    get springCatalog() { return world.springCatalog; },
    get requestSignal() { return world.request.signal; },
    get now() { return scene.time.now; },
    get worldView() { return scene.cameras?.main?.worldView; },
    exitAvailable: exit => world.exitAvailable(exit),
    loadAssets: (assets, options) => loadSceneAssets(scene, assets, options),
    loadStoryEntryAssets: async (assets, signal) => {
      const loader = scene.scene.get(SCENE_KEYS.formalUi);
      const missing = missingSceneAssets(loader, assets).length;
      const lease = await loadSceneAssets(loader, assets, { lifetime: 'manual', background: true, signal });
      return { missing, lease };
    },
  });
  const interactions = new WorldInteractionCoordinator({
    get app() { return world.app; },
    get map() { return world.map; },
    get player() { return world.player; },
    get movement() { return world.movement; },
    get combat() { return world.combat; },
    get worldHud() { return world.worldHud; },
    get dropCatalog() { return world.dropCatalog; },
    get springCatalog() { return world.springCatalog; },
    get characters() { return world.characters; },
    get entities() { return world.entities; },
    get chestFades() { return world.chestFades; },
    get storyEntityAssets() { return world.storyEntityAssets; },
    get projectedActorIds() { return world.projectedActorIds; },
    get tweens() { return scene.tweens; },
    get destroyed() { return world.destroyed; },
    get canControl() { return world.canControl; },
    get canCombatControl() { return world.canCombatControl; },
    get facing() { return world.facing; },
    set facing(value) { world.facing = value; },
    get near() { return world.near; },
    set near(value) { world.near = value; },
    get interactionRevision() { return world.interactionRevision; },
    set interactionRevision(value) { world.interactionRevision = value; },
    get charactersRevision() { return world.charactersRevision; },
    set charactersRevision(value) { world.charactersRevision = value; },
    loadAssets: needed => world.loadAssets(needed),
    createActor: entity => world.createActor(entity),
    setClip: (character, name) => world.setClip(character, name),
    drainSpring: character => world.drainSpring(character),
    openChest: character => world.openChest(character),
    rebuildTriggerIndex: () => hooks.rebuildTriggerIndex(),
    refreshState: () => world.refreshState(),
    syncHud: () => world.syncHud(),
    lootLanding: (mapId, x, y) => world.lootLanding(mapId, x, y),
    refreshGroundLoot: () => world.refreshGroundLoot(),
    playStory: work => hooks.playStory(work),
    checkpointStoryWorld: reason => world.checkpointStoryWorld(reason),
  });
  const checkpointPolicy = new WorldCheckpointPolicy({
    get app() { return world.app; },
    get map() { return world.map; },
    get combat() { return world.combat; },
    get stageOccluded() { return world.stageOccluded; },
    get timeNow() { return scene.time.now; },
    get checkpointPending() { return world.checkpointPending; },
    set checkpointPending(value) { world.checkpointPending = value; },
    worldReady: () => world.worldReady(),
    captureCheckpoint: options => world.captureCheckpoint(options),
    captureStoryWorld: includeActorAppearance => world.captureStoryWorld(includeActorAppearance),
  });
  const storyProjection = new WorldStoryProjectionSync({
    get app() { return world.app; },
    get map() { return world.map; },
    get player() { return world.player; },
    get movement() { return world.movement; },
    get combat() { return world.combat; },
    get worldHud() { return world.worldHud; },
    get springCatalog() { return world.springCatalog; },
    get pickupMessages() { return world.pickupMessages; },
    get autoAttack() { return world.autoAttack; },
    get outfits() { return world.outfits; },
    get triggers() { return world.triggers; },
    get loot() { return world.loot; },
    get interactions() { return world.interactions; },
    get storyEntityAssets() { return world.storyEntityAssets; },
    get projectedActorIds() { return world.projectedActorIds; },
    get chestFades() { return world.chestFades; },
    get loadingWorld() { return world.loadingWorld; },
    get destroyed() { return world.destroyed; },
    get worldObjectsReady() { return hooks.worldObjectsReady(); },
    get facing() { return world.facing; },
    set facing(value) { world.facing = value; },
    get characters() { return world.characters; },
    set characters(value) { world.characters = value; },
    get entities() { return world.entities; },
    set entities(value) { world.entities = value; },
    get baseEntities() { return world.baseEntities; },
    set baseEntities(value) { world.baseEntities = value; },
    get charactersRevision() { return world.charactersRevision; },
    set charactersRevision(value) { world.charactersRevision = value; },
    get interactionRevision() { return world.interactionRevision; },
    set interactionRevision(value) { world.interactionRevision = value; },
    get lastProjectedLocation() { return world.lastProjectedLocation; },
    set lastProjectedLocation(value) { world.lastProjectedLocation = value; },
    get checkpointPending() { return world.checkpointPending; },
    set checkpointPending(value) { world.checkpointPending = value; },
    get pendingCheckpointReason() { return hooks.getPendingCheckpointReason(); },
    set pendingCheckpointReason(value) { hooks.setPendingCheckpointReason(value); },
    stageWorldCovered: () => hooks.stageWorldCovered(),
    worldReady: () => world.worldReady(),
    recoverWorld: signal => world.recoverWorld(signal),
    restartStoryWorld: (location, signal, options) => world.restartStoryWorld(location, signal, options),
    loadAssets: needed => world.loadAssets(needed),
    createActor: entity => world.createActor(entity),
    setClip: (character, name) => world.setClip(character, name),
    drainSpring: character => world.drainSpring(character),
    syncQuestMarker: character => hooks.syncQuestMarker(character),
    createQuestMarker: character => world.createQuestMarker(character),
    removeQuestMarker: character => world.removeQuestMarker(character),
    noticeQuestChanges: () => world.noticeQuestChanges(),
    refreshLoadout: () => world.refreshLoadout(),
    refreshState: () => world.refreshState(),
    rebuildInteractionIndex: () => hooks.rebuildInteractionIndex(),
    rebuildTriggerIndex: () => hooks.rebuildTriggerIndex(),
    syncHud: () => world.syncHud(),
    syncControlledCharacter: resetExitTrigger => world.syncControlledCharacter(resetExitTrigger),
    discardWorldWork: () => world.discardWorldWork(),
    projectEquipment: signal => world.projectEquipment(signal),
    resetPeriodicCheckpointBaseline: () => hooks.resetPeriodicCheckpointBaseline(),
    captureStoryScene: includeActorAppearance => world.captureStoryScene(includeActorAppearance),
    captureStoryWorld: includeActorAppearance => world.captureStoryWorld(includeActorAppearance),
    restoreScenePositions: snapshot => world.restoreScenePositions(snapshot),
    restoreTriggerContacts: contacts => world.restoreTriggerContacts(contacts),
    projectStoryWorld: (stage, signal, restoredLocation, options) =>
      world.projectStoryWorld(stage, signal, restoredLocation, options),
  });
  return { readiness, outfits, shortcuts, loot, triggers, prefetch, interactions, checkpointPolicy, storyProjection };
}
