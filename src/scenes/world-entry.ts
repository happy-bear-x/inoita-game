import Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import { displaySettings } from '../application/display-settings.ts';
import { buildEntryPlan } from '../application/entry-plan.ts';
import { loadEntryPlan } from '../application/entry-loading.ts';
import type { StoryContext } from '../application/ports.ts';
import type { StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import type { ClipName, EntityPlacement, ExitFacing, Facing, WorldMap } from '../domain/content.ts';
import { cachedDropCatalog, type DropCatalog } from '../domain/drops.ts';
import { placementMayBeInactive, resolveMapActors } from '../domain/map-placement.ts';
import { collisionAt, NavigationWorld } from '../domain/navigation-world.ts';
import { pressureEnemy } from '../domain/pressure-enemies.ts';
import { QuestEnemyWatch } from '../domain/quest-enemies.ts';
import { generateMapEntities } from '../domain/scene-visit.ts';
import type { SceneSnapshot } from '../domain/scene-snapshot.ts';
import { parseSprings, type SpringCatalog } from '../domain/springs.ts';
import { WorldEnemyRoster } from '../domain/world-enemies.ts';
import type { CharacterVisual } from '../rendering/characters.ts';
import { createEffect } from '../rendering/effects.ts';
import { GroundLootView } from '../rendering/ground-loot.ts';
import { drawMapLayers, type MapLayerHandles } from '../rendering/map-layers.ts';
import { createMapWeather, type MapWeatherHandle } from '../rendering/map-weather.ts';
import { MovementWorld } from '../rendering/movement-world.ts';
import type { OverheadStatus } from '../rendering/overhead-status.ts';
import { PickupMessages } from '../rendering/pickup-messages.ts';
import { loadSceneAssets, missingSceneAssets, retainLoadedSceneAssets } from '../rendering/scene-assets.ts';
import type { WorldHud } from '../ui/world-hud.ts';
import type { CheckpointCaptureReason, WorldCheckpointPolicy } from './world-checkpoint.ts';
import { WorldCombat, type WorldCombatState } from './world-combat.ts';
import type { CombatWorldHost } from './world-combat-host.ts';
import type { WorldCharacter, WorldInteractionCoordinator } from './world-interactions.ts';
import type { WorldLootCoordinator } from './world-loot.ts';
import type { WorldOutfits } from './world-outfits.ts';
import type { WorldPrefetcher } from './world-prefetch.ts';
import type { WorldReadiness } from './world-readiness.ts';
import type { WorldShortcutController } from './world-shortcuts.ts';
import type { WorldStoryProjectionSync } from './world-story-projection.ts';
import type { WorldTriggerCoordinator } from './world-triggers.ts';

const PRESSURE_SPAWN_INTERVAL_MS = 900;

export interface SceneOptions {
  initialEntry?: boolean;
  checkpoint?: WorldCombatState;
  suppressEntry?: boolean;
  silentEntry?: boolean;
  resumeStory?: boolean;
  fromCheckpoint?: boolean;
  onReady?: () => void;
  onError?: (error: unknown) => void;
  signal?: AbortSignal;
  generatedEntities?: EntityPlacement[];
  preparedScene?: SceneSnapshot;
  triggerContacts?: StoryWorldViewSnapshot['triggerContacts'];
  map: string;
  x: number;
  y: number;
  facing?: ExitFacing;
}

export interface WorldEntryHost extends CombatWorldHost {
  readonly phaserScene: Phaser.Scene;
  readonly app: StoryContext;
  readonly request: AbortController;
  readonly outfits: WorldOutfits;
  readonly shortcuts: WorldShortcutController;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly triggers: WorldTriggerCoordinator;
  readonly prefetch: WorldPrefetcher;
  readonly readiness: WorldReadiness<SceneOptions>;
  readonly storyProjection: WorldStoryProjectionSync;
  readonly projectedActorIds: Set<string>;
  readonly worldHud?: WorldHud;
  readonly stageOccluded: boolean;
  readonly canControl: boolean;
  readonly canCombatControl: boolean;
  map?: WorldMap;
  mapAssets?: AssetLease;
  mapLayers?: MapLayerHandles;
  mapWeather?: MapWeatherHandle;
  unsubscribeWeather?: () => void;
  unsubscribe?: () => void;
  pressureStartPoints: { x: number; y: number }[];
  dropCatalog?: DropCatalog;
  springCatalog?: SpringCatalog;
  baseEntities: EntityPlacement[];
  entities: EntityPlacement[];
  characters: WorldCharacter[];
  charactersRevision: number;
  groundLootView?: GroundLootView;
  pickupMessages?: PickupMessages;
  movement?: MovementWorld;
  player?: WorldCharacter;
  lastPlayerPosition?: { x: number; y: number };
  entryInputGate: boolean;
  facing: Facing;
  combat?: WorldCombat;
  loadingWorld: boolean;
  checkpointPending: boolean;
  lastProjectedLocation?: string;
  near: WorldCharacter | null;
  createActor(entity: EntityPlacement): WorldCharacter;
  setClip(character: WorldCharacter, name: ClipName): void;
  refreshState(): void;
  restoreScenePositions(snapshot: SceneSnapshot): void;
  syncControlledCharacter(resetExitTrigger?: boolean): void;
  restoreTriggerContacts(contacts: StoryWorldViewSnapshot['triggerContacts']): void;
  resizeView(): void;
  trimTextures(): void;
  captureEntryCheckpoint(): void;
  ensureStoryAssets(scripts: readonly string[], signal: AbortSignal): Promise<void>;
  attackKey(): void;
  useShortcutItem(itemId: string): void;
  switchMember(direction: -1 | 1): void;
  switchControlled(id: string): boolean;
}

export interface WorldEntryHooks {
  applyNoclip(actor: CharacterVisual | undefined): void;
  rebuildTriggerIndex(): void;
  restoreDrainedSprings(): void;
  syncStageOcclusion(): void;
  resetPeriodicCheckpointBaseline(): void;
  setPendingCheckpointReason(reason: CheckpointCaptureReason): void;
  playStory(work: () => Promise<boolean>): Promise<boolean>;
}

export interface WorldShutdownHost {
  readonly app: StoryContext;
  readonly map?: WorldMap;
  readonly loadingWorld: boolean;
  destroyed: boolean;
  readonly readiness: WorldReadiness<SceneOptions>;
  readonly chestFades: Map<string, Phaser.Tweens.Tween>;
  readonly request: AbortController;
  unsubscribe?: () => void;
  readonly scale: Phaser.Scale.ScaleManager;
  readonly events: Phaser.Events.EventEmitter;
  readonly input: Phaser.Input.InputPlugin;
  pressureSpawner?: Phaser.Time.TimerEvent;
  pressureStartPoints: { x: number; y: number }[];
  combat?: WorldCombat;
  characters: WorldCharacter[];
  readonly questMarkerCharacters: Set<WorldCharacter>;
  mapAssets?: AssetLease;
  readonly storyEntityAssets: AssetLease[];
  groundLootView?: GroundLootView;
  pickupMessages?: PickupMessages;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly shortcuts: WorldShortcutController;
  readonly triggers: WorldTriggerCoordinator;
  readonly prefetch: WorldPrefetcher;
  readonly interactions: WorldInteractionCoordinator;
  readonly outfits: WorldOutfits;
  readonly checkpointPolicy: WorldCheckpointPolicy;
  readonly projectedActorIds: Set<string>;
  movement?: MovementWorld;
  unsubscribeWeather?: () => void;
  mapWeather?: MapWeatherHandle;
  mapLayers?: MapLayerHandles;
  worldHud?: WorldHud;
  overheadStatus?: OverheadStatus;
  entities: EntityPlacement[];
  baseEntities: EntityPlacement[];
  player?: WorldCharacter;
  near: WorldCharacter | null;
  noclipVisual?: CharacterVisual;
  targetStatusCache?: unknown;
  setMapUndefined(): void;
  removeQuestMarker(character: WorldCharacter): void;
}

export interface WorldShutdownHooks {
  resizeView(): void;
  afterMovement(): void;
  onPointerDown(pointer: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]): void;
}

export interface WorldPressureHost {
  readonly app: StoryContext;
  readonly combat?: WorldCombat;
  readonly request: AbortController;
  readonly destroyed: boolean;
  readonly scene: Phaser.Scenes.ScenePlugin;
  readonly time: Phaser.Time.Clock;
  readonly pressureStartPoints: { x: number; y: number }[];
  pressureSpawner?: Phaser.Time.TimerEvent;
}

export interface WorldDiagnosticHost {
  readonly app: StoryContext;
  readonly map?: WorldMap;
  readonly loadingWorld: boolean;
  readonly timeNow: number;
  readonly active: boolean;
  readonly paused: boolean;
  readonly canControl: boolean;
  readonly canCombatControl: boolean;
  readonly player?: WorldCharacter;
  readonly movement?: MovementWorld;
  readonly combat?: WorldCombat;
  readonly near: WorldCharacter | null;
  readonly facing: Facing;
}

function openingPending(host: WorldEntryHost): boolean {
  const completed = host.app.session.runtimeState.completedEvents;
  return host.app.campaign.events.some(event => event.source === 'start' && !completed.includes(event.id));
}

function hasPendingEntryStory(host: WorldEntryHost, mapId: string): boolean {
  if (openingPending(host)) return true;
  const completed = host.app.session.runtimeState?.completedEvents ?? [];
  return host.app.campaign.events.some(
    event =>
      event.source === 'map-entry' &&
      (event.map === mapId || event.key === mapId) &&
      (!completed.includes(event.id) || !!event.repeat) &&
      (!event.condition || host.app.session.evaluateCondition(event.condition)),
  );
}

async function loadMapCatalogs(host: WorldEntryHost, options: SceneOptions, signal: AbortSignal): Promise<WorldMap> {
  const { world, campaign } = host.app;
  const reference = world.maps.find(map => map.id === options.map);
  if (!reference) throw new Error('这片区域的资源尚未准备好');
  const [loadedMap, rawDrops, rawSprings] = await Promise.all([
    host.app.content.map(reference.file, signal),
    host.app.content.drops(signal),
    host.app.content.springs(signal),
  ]);
  host.pressureStartPoints = host.app.pressureMode ? (loadedMap.enemySpawns ?? []).map(({ x, y }) => ({ x, y })) : [];
  const map = host.app.pressureMode ? { ...loadedMap, enemySpawns: [] } : loadedMap;
  signal.throwIfAborted();
  globalThis.storyDiagnostics?.record('start-phase', { phase: 'map-data-ready', map: map.id });
  host.map = map;
  host.outfits.playerTownPose = options.preparedScene?.actors.find(actor => actor.id === 'player')?.townPose;
  globalThis.storyDiagnostics?.record('map-enter', {
    map: map.id,
    x: options.x,
    y: options.y,
    initialEntry: !!options.initialEntry,
    resumeStory: !!options.resumeStory,
  }, false);
  host.app.session.enterMap(map.id, map.questItemSpawns ?? [], map, map.enemySpawns);
  host.dropCatalog = cachedDropCatalog(rawDrops, host.app.items, host.app.battleCatalog.enemies);
  host.springCatalog = parseSprings(rawSprings);
  const generated = options.preparedScene?.visit?.generatedEntities ?? options.generatedEntities;
  host.baseEntities = generated
    ? structuredClone(generated)
    : generateMapEntities(map, campaign, host.springCatalog, host.app.session.hero?.level ?? 1, Math.random, entity => !placementMayBeInactive(entity));
  host.entities = host.app.session.storyWorld.projectEntities(
    map.id,
    resolveMapActors({ base: host.baseEntities, map, campaign, active: entity => host.app.session.visible(entity) }),
    host.app.campaign.placements,
  );
  return map;
}

async function loadPlannedEntryAssets(host: WorldEntryHost, map: WorldMap, options: SceneOptions, signal: AbortSignal): Promise<string[]> {
  const { ui } = host.app;
  const scene = host.phaserScene;
  const residentClassId = host.app.session.hero?.classId ?? host.app.session.character?.classId;
  if (host.app.residentCombatReady && host.app.residentCombatClassId !== residentClassId) {
    if (host.app.releaseResidentCombat) host.app.releaseResidentCombat();
    else {
      host.app.residentCombatAssets?.release();
      host.app.residentCombatAssets = undefined;
      host.app.residentCombatClassId = undefined;
      host.app.residentCombatReady = false;
    }
  }
  const includeResidentCombat = !host.app.residentCombatReady;
  const plan = buildEntryPlan({
    currentMap: map,
    currentEntities: host.entities,
    inputs: host.prefetch.assetInputs(),
    completedEvents: host.app.session.runtimeState.completedEvents,
    questStatus: id => host.app.session.status(id),
    activeScripts: host.prefetch.activeStoryScripts(),
    checkpoint: options.checkpoint,
    includeResidentCombat,
  });
  globalThis.storyDiagnostics?.record('start-phase', {
    phase: 'entry-plan-ready',
    map: map.id,
    assets: plan.shared.length + plan.current.assets.length + (plan.residentCombat?.length ?? 0),
  });
  const planned = [...plan.shared, ...plan.current.assets, ...(plan.residentCombat ?? [])];
  const silent = options.silentEntry === true;
  const missing = missingSceneAssets(scene, planned).length;
  if (silent) {
    globalThis.storyDiagnostics?.record('story-silent-entry-missing', { map: map.id, missing });
    ui.resetInput();
  }
  host.app.director.onSkipProgress?.('assets-start');
  if (silent) await host.app.storyAssetPreparation?.wait(map.id);
  signal.throwIfAborted();
  const loaded = await loadEntryPlan(
    plan,
    {
      load: (assets, progress) => loadSceneAssets(scene, assets, { progress, lifetime: 'manual', signal }),
      report: silent ? () => {} : (label, value) => ui.loading(label, value),
      preloadPortraits: (files, portraitSignal, progress) => ui.preloadPortraits(files, portraitSignal, progress),
      prepareSounds: (names, soundSignal) => {
        soundSignal.throwIfAborted();
        return host.app.audio?.prepareStoryEffects(names, soundSignal) ?? Promise.resolve();
      },
    },
    {
      signal,
      start: options.initialEntry ? 0.5 : 0,
      end: plan.scripts.length ? 0.9 : 1,
      preparePresentation: !silent,
      onPhase: phase => host.app.director.onSkipProgress?.(phase),
    },
  );
  if (signal.aborted) {
    loaded.currentLease.release();
    signal.throwIfAborted();
  }
  host.mapAssets = loaded.currentLease;
  globalThis.storyDiagnostics?.record('start-phase', { phase: 'scene-assets-ready', map: map.id });
  if (includeResidentCombat) {
    host.app.residentCombatAssets = retainLoadedSceneAssets(scene, plan.residentCombat ?? []);
    host.app.residentCombatClassId = residentClassId;
    host.app.residentCombatReady = true;
  }
  host.app.releaseStoryPrefetch(map.id);
  for (const id of plan.current.visuals.actorIds) host.projectedActorIds.add(id);
  host.app.clearMapPrefetch();
  return plan.scripts;
}

async function mountWorldRuntime(
  host: WorldEntryHost,
  hooks: WorldEntryHooks,
  map: WorldMap,
  options: SceneOptions,
  signal: AbortSignal,
): Promise<void> {
  const { ui, world, campaign } = host.app;
  const scene = host.phaserScene;
  const equippedActor = await host.outfits.prepareEntryOutfit(signal);
  globalThis.storyDiagnostics?.record('start-phase', { phase: 'wardrobe-ready', map: map.id });
  host.app.director.onSkipProgress?.('outfit-ready');
  const hudSession = host.app.session;
  host.worldHud!.mount(
    host.app,
    map,
    {
      active: () => !signal.aborted && host.app.session === hudSession,
      player: () => host.combat?.controlledState,
      conditions: id => host.combat?.activeConditions(id) ?? [],
    },
    {
      attack: () => host.attackKey(),
      skill: key => { if (host.canControl) host.combat?.attack(key); },
      item: id => host.useShortcutItem(id),
      cycle: () => host.shortcuts.cyclePage(),
      slot: slot => host.shortcuts.triggerSlot(slot),
      member: direction => host.switchMember(direction),
      select: id => host.switchControlled(id),
      focus: () => { if (host.canControl) host.combat?.focusSelected(); },
    },
  );
  host.shortcuts.refreshLoadout();
  host.resizeView();
  host.mapLayers = drawMapLayers(scene, map, { keyPrefix: `${map.id}-dodge` });
  host.unsubscribeWeather?.();
  host.unsubscribeWeather = undefined;
  host.mapWeather?.destroy();
  host.mapWeather = createMapWeather(scene, map, { enabled: displaySettings.weather });
  if (map.weather?.length) {
    host.unsubscribeWeather = displaySettings.subscribeWeather(enabled => host.mapWeather?.setEnabled(enabled));
  }
  host.groundLootView = new GroundLootView(scene, host.app.items, (clip, x, y) => createEffect(scene, clip, x, y, true));
  host.loot.refresh();
  host.pickupMessages = new PickupMessages(scene, host.app.items, {
    anchor: id => {
      const character = host.loot.recipient(id);
      if (!character?.container.active) return undefined;
      return { ...host.movement!.displayPosition(character), headAnchor: character.actor.headAnchor ?? { x: 0, y: 0 } };
    },
    domUi: host.app.domUi,
    visible: () => host.canCombatControl && !host.stageOccluded && !host.app.ui.loadingState,
  });
  const mapNavigation = new NavigationWorld(map);
  mapNavigation.prepareTerrainRouting();
  host.movement = new MovementWorld(scene, mapNavigation);
  for (const entity of host.entities) host.characters.push(host.createActor(entity));
  host.charactersRevision++;
  hooks.rebuildTriggerIndex();
  hooks.restoreDrainedSprings();
  host.refreshState();
  const appearance = equippedActor ?? host.app.session.character?.appearance ?? world.actors[campaign.start.actor];
  const revised = host.app.session.storyWorld.currentLocation;
  const requested =
    options.x >= 0 && options.y >= 0 && options.x < map.width && options.y < map.height
      ? { x: options.x, y: options.y }
      : revised && revised.map === map.id ? { x: revised.x, y: revised.y } : { x: options.x, y: options.y };
  const spawn =
    host.movement.navigation.nearestBody({ collision: appearance.collision }, requested) ??
    host.movement.navigation.nearest(appearance, requested);
  host.triggers.setExitTrigger(map.exits, spawn);
  host.entryInputGate = true;
  host.player = host.createActor({ id: 'player', actor: campaign.start.actor, ...spawn });
  hooks.applyNoclip(host.player);
  host.lastPlayerPosition = { ...spawn };
  host.facing = options.facing === 'any' ? 'south' : options.facing || 'south';
  const currentLocation = host.app.session.storyWorld.currentLocation;
  if (currentLocation?.map === map.id && (currentLocation.x !== spawn.x || currentLocation.y !== spawn.y)) {
    host.app.session.movePlayer({ map: map.id, ...spawn, facing: host.facing });
  }
  host.setClip(host.player, `idle-${host.facing}`);
  scene.cameras.main.startFollow(host.player.container, true, 1, 1);
  const hero = host.app.session.hero;
  if (!hero) throw new Error('正式游戏缺少主角战斗数值');
  const drops = host.dropCatalog;
  if (!drops) throw new Error('掉落目录尚未就绪');
  const roster = new WorldEnemyRoster(
    host.app.session,
    map,
    (campaign.enemyPlacements ?? []).filter(enemy => enemy.map === map.id),
    new QuestEnemyWatch(host.app.session, drops.questItems),
    Math.random,
  );
  if (options.preparedScene?.visit) {
    const prepared = structuredClone(options.preparedScene.visit);
    for (const enemy of prepared.roster.enemies) {
      const actor = options.preparedScene.actors.find(candidate => candidate.enemyKey === enemy.key);
      if (actor) Object.assign(enemy, { x: actor.x, y: actor.y });
    }
    roster.adoptPreparedState(prepared);
  }
  host.combat = new WorldCombat(host, host.app, roster, hero, drops);
  await host.combat.start({ restore: !!options.checkpoint });
  if (options.preparedScene) {
    host.restoreScenePositions(options.preparedScene);
    host.combat.adoptStoryPositions(options.preparedScene.actors);
  }
  signal.throwIfAborted();
  if (options.checkpoint) await host.combat.restoreState(options.checkpoint, signal);
  host.syncControlledCharacter(true);
  if (options.triggerContacts) host.restoreTriggerContacts(options.triggerContacts);
  host.worldHud!.mountMinimap(map, host.app.storyInterface);
  host.resizeView();
  host.refreshState();
  host.unsubscribe = host.app.session.subscribe(() => host.refreshState());
  ui.drawPortrait = (actor, portrait, portraitSignal) => {
    const key = portrait === undefined ? (actor ? world.actors[actor]?.portrait : undefined) : portrait;
    return ui.portrait(key ? host.app.storyInterface.portraits[key] : undefined, portraitSignal);
  };
  host.loadingWorld = false;
  globalThis.storyDiagnostics?.record('start-phase', { phase: 'world-ready', map: map.id });
  host.app.director.onSkipProgress?.('objects-ready');
  hooks.syncStageOcclusion();
  host.app.audio?.enterMap(map.id);
  host.trimTextures();
  host.app.syncLifecycle?.();
}

async function finalizeWorldEntry(
  host: WorldEntryHost,
  hooks: WorldEntryHooks,
  map: WorldMap,
  options: SceneOptions,
  planScripts: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const { ui, director } = host.app;
  const entryStoryPending = !options.suppressEntry && hasPendingEntryStory(host, map.id);
  // Defer entry checkpoint when an immediate map-entry cutscene or boss fight is about to run.
  if (!options.fromCheckpoint && (!host.app.checkpoint.available || (!options.checkpoint && !options.silentEntry && !entryStoryPending))) {
    host.captureEntryCheckpoint();
  } else {
    host.checkpointPending = false;
    hooks.setPendingCheckpointReason('entry');
    hooks.resetPeriodicCheckpointBaseline();
  }
  options.onReady?.();
  if (!options.resumeStory && !options.fromCheckpoint && !options.checkpoint) host.app.autoSave?.();
  host.lastProjectedLocation = host.storyProjection.locationProjectionSignature();
  host.app.session.setStoryWorldContext(() =>
    host.triggers.storyWorldContext(host.map, (host.combat?.controlledVisual ?? host.player)?.container, host.near, host.app.campaign));
  if (!options.silentEntry && !options.suppressEntry && planScripts.length) {
    try {
      await host.ensureStoryAssets(planScripts, signal);
    } catch (error) {
      signal.throwIfAborted();
      console.error(error);
      globalThis.storyDiagnostics?.record('story-entry-prefetch-failed', { map: map.id });
    }
  }
  if (options.resumeStory || options.fromCheckpoint) {
    // Snapshot restoration already projected the world, so skip redundant retry() projection/checkpointing.
    director.acknowledgeWorldRestored?.();
  }
  let entryStory: (() => Promise<boolean>) | undefined;
  if (!options.suppressEntry && !director.busy && openingPending(host)) {
    entryStory = () => director.start();
  } else if (!options.suppressEntry && !director.busy) {
    entryStory = () => director.enterMap(map.id);
  } else if (options.resumeStory && !director.busy) {
    entryStory = () => director.retry();
  }
  await host.readiness.holdEntryLoading(entryStory, ui, director, work => hooks.playStory(work));
  if (options.silentEntry) {
    host.app.ui.setWorldRebuildCover(false);
    globalThis.storyDiagnostics?.record('story-rebuild-cover-end', { map: map.id });
  }
}

export async function openWorldEntry(host: WorldEntryHost, hooks: WorldEntryHooks, options: SceneOptions): Promise<void> {
  const signal = host.request.signal;
  globalThis.storyDiagnostics?.record('start-phase', { phase: 'world-open', map: options.map });
  host.outfits.warmPlayerPoses(host.app.outfits, signal);
  if (options.silentEntry) host.app.ui.resetInput();
  else host.app.ui.loading('正在前往新的地方…', options.initialEntry ? 0.5 : 0);
  const map = await loadMapCatalogs(host, options, signal);
  const scripts = await loadPlannedEntryAssets(host, map, options, signal);
  await mountWorldRuntime(host, hooks, map, options, signal);
  await finalizeWorldEntry(host, hooks, map, options, scripts, signal);
}

export function disposeWorldScene(host: WorldShutdownHost, hooks: WorldShutdownHooks): void {
  globalThis.storyDiagnostics?.record('map-exit', { map: host.map?.id, loading: host.loadingWorld }, false);
  host.destroyed = true;
  host.readiness.handleShutdown();
  for (const tween of host.chestFades.values()) tween.stop();
  host.chestFades.clear();
  host.app.ui.closeDefeat();
  host.request.abort();
  host.unsubscribe?.();
  host.scale.off('resize', hooks.resizeView, host);
  host.events.off(Phaser.Scenes.Events.POST_UPDATE, hooks.afterMovement, host);
  host.pressureSpawner?.remove(false);
  host.pressureSpawner = undefined;
  host.pressureStartPoints = [];
  host.combat?.destroy();
  host.combat = undefined;
  for (const character of host.characters) host.removeQuestMarker(character);
  host.questMarkerCharacters.clear();
  host.mapAssets?.release();
  host.mapAssets = undefined;
  for (const lease of host.storyEntityAssets) lease.release();
  host.storyEntityAssets.length = 0;
  host.groundLootView?.destroy();
  host.groundLootView = undefined;
  host.pickupMessages?.destroy();
  host.pickupMessages = undefined;
  host.loot.reset();
  host.shortcuts.reset();
  host.triggers.reset();
  host.prefetch.reset();
  host.interactions.reset();
  host.movement?.destroy();
  host.movement = undefined;
  host.unsubscribeWeather?.();
  host.unsubscribeWeather = undefined;
  host.mapWeather?.destroy();
  host.mapWeather = undefined;
  host.mapLayers?.destroy();
  host.mapLayers = undefined;
  host.worldHud?.destroy();
  host.worldHud = undefined;
  host.input.off(Phaser.Input.Events.POINTER_DOWN, hooks.onPointerDown, host);
  host.overheadStatus?.destroy();
  host.overheadStatus = undefined;
  host.app.domUi?.setLayerVisible('world', false);
  host.outfits.destroy();
  host.projectedActorIds.clear();
  host.characters = [];
  host.entities = [];
  host.baseEntities = [];
  host.player = undefined;
  host.setMapUndefined();
  host.near = null;
  host.noclipVisual = undefined;
  host.targetStatusCache = undefined;
  host.unsubscribe = undefined;
  host.checkpointPolicy.clearRuntimeTimers();
  Reflect.deleteProperty(host, 'options');
}

export async function startWorldPressureSpawner(host: WorldPressureHost): Promise<void> {
  if (!host.app.pressureMode || host.pressureSpawner || !host.combat) return;
  const combat = host.combat;
  const signal = host.request.signal;
  let pending = false;
  const spawn = async (point?: { x: number; y: number }) => {
    if (pending || signal.aborted || host.destroyed || !host.app.pressureMode || !combat.canSpawnPressureEnemy()) return;
    const enemy = pressureEnemy(host.app.battleCatalog.enemies, host.app.session.hero?.level ?? 1);
    if (!enemy) return;
    pending = true;
    try {
      if ((await combat.preparePressureEnemy(enemy.id, signal)) && !signal.aborted && !host.destroyed && !host.scene?.isPaused()) {
        combat.spawnPressureEnemy(enemy.id, point);
      }
    } catch (error) {
      if (!signal.aborted) console.error('挑战怪物加载失败', error);
    } finally {
      pending = false;
    }
  };
  for (const point of host.pressureStartPoints) {
    if (signal.aborted) break;
    await spawn(point);
  }
  if (signal.aborted || host.destroyed || !host.app.pressureMode) return;
  host.pressureSpawner = host.time.addEvent({ delay: PRESSURE_SPAWN_INTERVAL_MS, loop: true, callback: () => { void spawn(); } });
}

export function buildWorldDiagnosticSnapshot(host: WorldDiagnosticHost) {
  const player = host.player;
  const movement = host.movement;
  let placement: Record<string, unknown> | null = null;
  const moveState = player && movement ? movement.state(player) : undefined;
  if (player && movement && moveState) {
    const foot = movement.position(player);
    const actor = movement.actor(player);
    const shape = actor.shape();
    const navigation = movement.navigation;
    const box = collisionAt(shape, foot) ?? null;
    const terrainFree = navigation.terrainFree(foot);
    const bodyTerrainFree = navigation.bodyTerrainFree(shape, foot);
    const inWall = !terrainFree || !bodyTerrainFree;
    placement = {
      foot,
      box,
      terrainFree,
      bodyTerrainFree,
      blockedByActors: bodyTerrainFree && !navigation.canPlaceBody(shape, foot, actor),
      nearestBody: inWall && shape.collision ? navigation.nearestBody(shape, foot, actor) ?? null : null,
      inWall,
      move: moveState,
    };
  }
  return {
    map: host.map?.id,
    loading: host.loadingWorld,
    scene: { time: host.timeNow, active: host.active, paused: host.paused },
    suspended: host.app.suspended,
    locked: host.app.locked,
    directorBusy: !!host.app.director?.busy,
    canControl: host.canControl,
    canCombatControl: host.canCombatControl,
    mapBounds: movement?.navigation.bounds ?? null,
    target: host.combat?.targetId,
    near: host.near?.entity.id ?? null,
    player: player ? { x: player.container.x, y: player.container.y, clip: player.clipName, facing: host.facing, ...placement } : null,
    corrections: movement?.terrainCorrections ?? [],
    combat: host.combat?.diagnostics() ?? null,
  };
}
