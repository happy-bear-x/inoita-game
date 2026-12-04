import type Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import type { StoryContext } from '../application/ports.ts';
import type { SaveWorldResult, StoryWorldViewSnapshot } from '../application/world-snapshot.ts';
import type { ClipName, EntityPlacement, ExitFacing, Facing, TravelDestination, WorldMap } from '../domain/content.ts';
import { freezeSnapshot, storyDevMode } from '../domain/dev-mode.ts';
import { resolveMapActors } from '../domain/map-placement.ts';
import { actorWorldPlacement, type SceneActorState, type SceneSnapshot } from '../domain/scene-snapshot.ts';
import type { SpringCatalog } from '../domain/springs.ts';
import type { StoryStageSnapshot } from '../domain/story-performance.ts';
import type { BasicAttackRepeat } from '../domain/basic-attack-repeat.ts';
import { characterAnimationState, type CharacterVisual } from '../rendering/characters.ts';
import { characterAssets, characterSceneClips } from '../rendering/combat-asset-descriptors.ts';
import type { MovementWorld } from '../rendering/movement-world.ts';
import type { PendingAsset } from '../rendering/scene-assets.ts';
import type { PickupMessages } from '../rendering/pickup-messages.ts';
import type { MinimapInteraction, MinimapTask } from '../ui/hud/story-minimap.ts';
import type { WorldHud } from '../ui/world-hud.ts';
import type { CheckpointCaptureReason } from './world-checkpoint.ts';
import type { WorldCombat, WorldCombatState } from './world-combat.ts';
import { hasQuestIcon, type WorldCharacter, type WorldInteractionCoordinator } from './world-interactions.ts';
import type { WorldLootCoordinator } from './world-loot.ts';
import type { WorldOutfits } from './world-outfits.ts';
import type { WorldTriggerCoordinator } from './world-triggers.ts';

export interface WorldRestartOptions {
  map: string;
  x: number;
  y: number;
  facing?: ExitFacing;
  checkpoint?: WorldCombatState;
  generatedEntities?: EntityPlacement[];
  silentEntry?: boolean;
  preparedScene?: SceneSnapshot;
  triggerContacts?: StoryWorldViewSnapshot['triggerContacts'];
}

export interface WorldStoryProjectionHost {
  readonly app: StoryContext;
  readonly map?: WorldMap;
  readonly player?: WorldCharacter;
  readonly movement?: MovementWorld;
  readonly combat?: WorldCombat;
  readonly worldHud?: WorldHud;
  readonly springCatalog?: SpringCatalog;
  readonly pickupMessages?: PickupMessages;
  readonly autoAttack: BasicAttackRepeat;
  readonly outfits: WorldOutfits;
  readonly triggers: WorldTriggerCoordinator;
  readonly loot: WorldLootCoordinator<CharacterVisual>;
  readonly interactions: WorldInteractionCoordinator;
  readonly storyEntityAssets: AssetLease[];
  readonly projectedActorIds: Set<string>;
  readonly chestFades: Map<string, Phaser.Tweens.Tween>;
  readonly loadingWorld: boolean;
  readonly destroyed: boolean;
  readonly worldObjectsReady: boolean;
  facing: Facing;
  characters: WorldCharacter[];
  entities: EntityPlacement[];
  baseEntities: EntityPlacement[];
  charactersRevision: number;
  interactionRevision: number;
  lastProjectedLocation?: string;
  checkpointPending: boolean;
  pendingCheckpointReason: CheckpointCaptureReason;
  stageWorldCovered(): boolean;
  worldReady(): boolean;
  recoverWorld(signal?: AbortSignal): Promise<void>;
  restartStoryWorld(
    location: TravelDestination,
    signal: AbortSignal,
    options: Pick<WorldRestartOptions, 'checkpoint' | 'generatedEntities' | 'silentEntry' | 'preparedScene' | 'triggerContacts'>,
  ): Promise<void>;
  loadAssets(needed: PendingAsset[]): Promise<AssetLease>;
  createActor(entity: EntityPlacement): WorldCharacter;
  setClip(character: WorldCharacter, name: ClipName): void;
  drainSpring(character: WorldCharacter): void;
  syncQuestMarker(character: WorldCharacter): void;
  createQuestMarker(character: WorldCharacter): void;
  removeQuestMarker(character: WorldCharacter): void;
  noticeQuestChanges(): void;
  refreshLoadout(): void;
  refreshState(): void;
  rebuildInteractionIndex(): void;
  rebuildTriggerIndex(): void;
  syncHud(): void;
  syncControlledCharacter(resetExitTrigger?: boolean): void;
  discardWorldWork(): void;
  projectEquipment(signal: AbortSignal): Promise<void>;
  resetPeriodicCheckpointBaseline(): void;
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
}

/** Coordinates formal world projection, snapshot capture/restoration, and player unstuck rescue. */
export class WorldStoryProjectionSync {
  private readonly host: WorldStoryProjectionHost;
  private refreshStateSignatureValue?: string;
  private refreshLoadoutSignatureValue?: string;

  constructor(host: WorldStoryProjectionHost) {
    this.host = host;
  }

  resetSignature(): void {
    this.refreshStateSignatureValue = undefined;
    this.refreshLoadoutSignatureValue = undefined;
  }

  refreshStateSignature(): string {
    const host = this.host;
    const session = host.app.session;
    return [
      host.map?.id ?? '',
      host.combat?.controlledId ?? 'player',
      host.charactersRevision,
      session.questBook?.version ?? 0,
      session.storyWorld?.revision ?? 0,
      session.chests?.revision ?? 0,
      session.legendaryWeapons?.revision ?? 0,
      session.runtimeRevision ?? (session.runtimeState?.sequence ?? 0) + (session.runtimeState?.completedEvents?.length ?? 0),
      session.player?.level ?? 0,
      session.restorationVersion ?? 0,
    ].join('|');
  }

  private refreshLoadoutSignature(): string {
    const host = this.host;
    const session = host.app.session;
    const controlledMember = host.combat?.controlledMember;
    const skills = controlledMember && 'skills' in controlledMember ? controlledMember.skills : session.skills;
    const mana = (controlledMember?.player ?? session.hero?.player ?? session.player)?.mana ?? 0;
    return [
      host.combat?.controlledId ?? 'player',
      skills?.version ?? 0,
      session.bag?.revision ?? 0,
      mana,
      session.recovery?.cooldown?.remainingMs ?? 0,
      session.restorationVersion ?? 0,
    ].join('|');
  }

  refreshState(): void {
    const host = this.host;
    const { session } = host.app;
    session.refresh?.();
    const loadoutSignature = this.refreshLoadoutSignature();
    if (loadoutSignature !== this.refreshLoadoutSignatureValue) {
      this.refreshLoadoutSignatureValue = loadoutSignature;
      host.refreshLoadout();
    }
    host.noticeQuestChanges();
    const stateSignature = this.refreshStateSignature() + (host.worldHud?.minimap ? '|minimap' : '');
    if (stateSignature === this.refreshStateSignatureValue) return;
    this.refreshStateSignatureValue = stateSignature;
    host.interactionRevision++;
    const taskMarkers: MinimapTask[] = [];
    const interactionMarkers: MinimapInteraction[] = [];
    for (const character of host.characters) {
      const opened = host.interactions.chestOpened(character);
      const consumed = host.interactions.legendarySwordConsumed(character);
      const present = !host.map || session.storyWorld.actorVisible(host.map.id, character.entity.actor, character.entity.characterId);
      const visible = present && session.visible(character.entity) && (!opened || host.chestFades.has(character.entity.id)) && !consumed;
      character.container.setVisible(visible);
      host.movement?.setEnabled(character, visible && !opened && !consumed);
      const status = session.marker(character.entity.actor, character.entity.characterId);
      const marked = session.markerActor(character.entity.actor, character.entity.characterId);
      const nearTalk =
        character.entity.id !== 'player' &&
        visible &&
        !opened &&
        !consumed &&
        !hasQuestIcon(status, marked) &&
        !!session.hasNearEvent?.(character.entity, host.map?.id);
      const markerFile =
        marked && status
          ? host.app.storyInterface.assets[`minimap-${status}`]
          : nearTalk
            ? host.app.storyInterface.assets['minimap-talk']
            : undefined;
      if (character.entity.id !== 'player' && !character.marker && markerFile) {
        host.createQuestMarker(character);
      }
      if (character.marker) {
        character.marker.setFile(markerFile);
        host.syncQuestMarker(character);
      }
      if (character.entity.id !== 'player' && visible && hasQuestIcon(status, marked)) {
        taskMarkers.push({ id: character.entity.id, x: character.container.x, y: character.container.y, status });
      }
      if (host.worldHud?.minimap && host.interactions.showsInteractionMarker(character, status, marked, opened, consumed)) {
        interactionMarkers.push({ id: character.entity.id, x: character.container.x, y: character.container.y });
      }
    }
    if (!host.map || !host.worldHud?.minimap) return;
    if (host.player) host.worldHud.minimap.updatePlayer((host.combat?.controlledVisual ?? host.player).container);
    host.worldHud.minimap.updateTasks(taskMarkers);
    host.worldHud.minimap.updateInteractions(interactionMarkers);
  }

  captureStoryScene(includeActorAppearance = true): SceneSnapshot {
    const host = this.host;
    if (!host.worldReady()) throw new Error('正式地图尚未就绪');
    const map = host.map!;
    const movement = host.movement!;
    const { session } = host.app;
    const actors: SceneActorState[] = [host.player!, ...host.characters.filter(character => character !== host.player)].map(character => {
      const player = character === host.player;
      const visible =
        session.storyWorld.actorVisible(map.id, character.entity.actor, character.entity.characterId) &&
        session.visible(character.entity) &&
        !host.interactions.chestOpened(character) &&
        !host.interactions.legendarySwordConsumed(character);
      const facing = player ? host.facing : character.facing ?? undefined;
      const animation = characterAnimationState(character);
      return {
        id: player ? 'player' : `entity:${character.entity.id}`,
        ref: player
          ? { source: 'party', memberId: 'player' }
          : { source: 'world', map: map.id, entityId: character.entity.id },
        actor: character.entity.actor,
        characterId: character.entity.characterId,
        authority: player ? undefined : character.entity.authority ?? 'story',
        townPose: player ? host.outfits.playerTownPose : undefined,
        ...movement.position(character),
        facing: facing ?? 'south',
        visible,
        flip: character.entity.flip,
        ...(includeActorAppearance ? { appearance: storyDevMode() ? freezeSnapshot(character.actor) : character.actor } : {}),
        clip: character.clipName ?? undefined,
        alpha: character.container.alpha,
        animationProgress: animation.progress,
        animationPlaying: animation.playing,
      };
    });
    const visit = host.combat?.captureStoryVisit();
    return {
      map: map.id,
      actors: [...actors, ...(host.combat?.captureStoryActors(includeActorAppearance, map.id) ?? [])],
      ...(visit ? { visit: { generatedEntities: structuredClone(host.baseEntities), ...visit } } : {}),
    };
  }

  captureStoryWorld(includeActorAppearance = true): StoryWorldViewSnapshot {
    const host = this.host;
    if (!host.worldReady()) throw new Error('正式地图尚未就绪');
    return {
      location: { map: host.map!.id, ...host.movement!.position(host.player!), facing: host.facing },
      world: host.combat?.captureState(),
      generatedEntities: structuredClone(host.baseEntities),
      triggerContacts: host.triggers.captureContacts(),
      scene: host.captureStoryScene(includeActorAppearance),
      audio: host.app.audio?.captureStoryAudio(),
    };
  }

  captureSaveWorld(): SaveWorldResult {
    const host = this.host;
    if (host.app.pressureMode) return { ok: false, reason: 'pressure' };
    if (!host.worldObjectsReady || host.destroyed) return { ok: false, reason: 'not-ready' };
    if (host.loadingWorld || host.app.ui.loadingState) return { ok: false, reason: 'loading' };
    if (!host.app.session.hasLivingMember) {
      globalThis.storyDiagnostics?.record('save-refused-no-survivor', { map: host.map!.id });
      return { ok: false, reason: 'no-survivors' };
    }
    // 手动存档时菜单仍开着：结算击杀会排进自动剧情触发，若此刻起演会被菜单挡在背后。
    // 暂挂到菜单关闭再补演，存档本身照常结算并落盘。
    if (host.app.storyUI?.menuOpen) host.app.director.deferAutomaticTriggers();
    host.combat?.settleForSave();
    return { ok: true, map: { id: host.map!.id, name: host.map!.name }, world: host.captureStoryWorld(false) };
  }

  restoreScenePositions(snapshot: SceneSnapshot): void {
    const host = this.host;
    if (snapshot.map !== host.map?.id || !host.movement) return;
    const pose = snapshot.actors.find(actor => actor.id === 'player')?.townPose;
    host.outfits.adoptSceneTownPose(pose);
    const placements: { visual: WorldCharacter; position: { x: number; y: number }; enabled: boolean }[] = [];
    for (const actor of snapshot.actors) {
      const placement = actorWorldPlacement(actor);
      if (!placement || actor.removed || actor.unpositioned) continue;
      const character = host.characters.find(entry => entry.entity.id === placement.entityId);
      if (!character) continue;
      if (actor.appearance) {
        character.actor = structuredClone(actor.appearance);
        host.movement.refreshShape(character);
      }
      host.setClip(character, `idle-${actor.facing}`);
      character.container.setAlpha(actor.alpha ?? 1).setVisible(actor.visible);
      placements.push({ visual: character, position: { x: actor.x, y: actor.y }, enabled: actor.visible });
    }
    host.movement.placeAll(placements, { evictOccupied: true, displaceable: host.player ? [host.player] : [] });
    host.interactionRevision++;
    host.rebuildInteractionIndex();
    host.interactions.refreshMinimapInteractions();
  }

  async restoreStoryWorld(snapshot: unknown, signal: AbortSignal): Promise<void> {
    const host = this.host;
    const state = snapshot as StoryWorldViewSnapshot;
    if (!state?.location?.map) throw new Error('正式剧情世界快照无效');
    signal.throwIfAborted();
    host.discardWorldWork();
    host.triggers.encounterResults.clear();
    if (host.map?.id === state.location.map && !host.loadingWorld) {
      for (const tween of host.chestFades.values()) tween.stop();
      host.chestFades.clear();
      host.autoAttack.release();
      host.pickupMessages?.clear();
      host.baseEntities = structuredClone(state.generatedEntities);
      await host.projectStoryWorld(undefined, signal, state.location, { restoring: !!state.world });
      if (state.world) await host.combat?.restoreState(state.world, signal, state.scene?.visit?.breakableRolls);
      if (state.scene) {
        host.restoreScenePositions(state.scene);
        await host.projectEquipment(signal);
      }
      if (host.app.session) {
        for (const character of host.characters) {
          if (character.actor.chest && !host.interactions.chestOpened(character)) {
            character.container.setAlpha(1);
            host.interactions.bindChestInteraction(character);
          }
        }
        this.refreshStateSignatureValue = undefined;
        host.refreshState();
        host.loot.refresh();
      }
      host.syncControlledCharacter(true);
      host.restoreTriggerContacts(state.triggerContacts);
      host.checkpointPending = false;
      host.pendingCheckpointReason = 'entry';
      if (host.app.session) host.resetPeriodicCheckpointBaseline();
      signal.throwIfAborted();
      if (state.audio) host.app.audio?.restoreStoryAudio(state.audio);
      return;
    }
    await host.restartStoryWorld(state.location, signal, {
      checkpoint: state.world,
      generatedEntities: state.generatedEntities,
      preparedScene: state.scene,
      triggerContacts: state.triggerContacts,
    });
    signal.throwIfAborted();
    if (state.audio) host.app.audio?.restoreStoryAudio(state.audio);
  }

  locationProjectionSignature(): string {
    const storyWorld = this.host.app.session.storyWorld as { readonly currentLocation?: TravelDestination; readonly locationRevision?: number };
    return storyWorld.locationRevision !== undefined
      ? `rev:${storyWorld.locationRevision}:${JSON.stringify(storyWorld.currentLocation)}`
      : JSON.stringify(storyWorld.currentLocation);
  }

  async projectStoryWorld(
    stage: StoryStageSnapshot | undefined,
    signal: AbortSignal,
    restoredLocation?: TravelDestination,
    options?: { restoring?: boolean },
  ): Promise<void> {
    const host = this.host;
    signal.throwIfAborted();
    const location = host.app.session.storyWorld.currentLocation;
    const signature = this.locationProjectionSignature();
    if (location && location.map !== host.map?.id) {
      signal.throwIfAborted();
      const covered = host.stageWorldCovered();
      if (!covered) {
        host.app.ui.setWorldRebuildCover(true);
        globalThis.storyDiagnostics?.record('story-rebuild-cover', { map: location.map });
      }
      const prepared = stage?.scene.map === location.map ? stage.scene : undefined;
      try {
        host.combat?.finishMapVisit();
        await host.restartStoryWorld(location, signal, { silentEntry: true, preparedScene: prepared });
      } catch (error) {
        if (!covered) host.app.ui.setWorldRebuildCover(false);
        throw error;
      }
      return;
    }
    if (location && !host.worldReady()) await host.recoverWorld(signal);
    if (!host.worldReady()) throw new Error('正式地图尚未就绪');
    host.app.director.onSkipProgress?.('assets-start');
    const projected = host.app.session.storyWorld.projectEntities(
      host.map!.id,
      resolveMapActors({ base: host.baseEntities, map: host.map!, campaign: host.app.campaign, active: entity => host.app.session.visible(entity) }),
      host.app.campaign.placements,
    );
    const projectedActors = projected.map(entity => host.app.session.storyWorld.actorAppearance(entity.actor));
    if (projected.some(entity => entity.spring) && host.springCatalog) projectedActors.push(host.springCatalog.empty);
    const needed = [...new Set(projectedActors)].filter(id => !host.projectedActorIds.has(id));
    if (needed.length) {
      const lease = await host.loadAssets(
        needed.flatMap(id => {
          const actor = host.app.world.actors[id];
          if (!actor) throw new Error(`剧情角色资源缺失：${id}`);
          return characterAssets(actor, characterSceneClips(actor));
        }),
      );
      if (signal.aborted || host.destroyed) {
        lease.release();
        signal.throwIfAborted();
        throw new Error('正式地图已经关闭');
      }
      host.storyEntityAssets.push(lease);
      for (const id of needed) host.projectedActorIds.add(id);
    }
    const projectedIds = new Set(projected.map(entity => entity.id));
    for (const character of [...host.characters]) {
      if (!projectedIds.has(character.entity.id)) {
        host.movement!.remove(character);
        host.removeQuestMarker(character);
        character.container.destroy();
        host.characters.splice(host.characters.indexOf(character), 1);
      }
    }
    for (const entity of projected) {
      const old = host.characters.find(character => character.entity.id === entity.id);
      if (old && old.actor.id !== host.app.session.storyWorld.actorAppearance(entity.actor)) {
        host.movement!.remove(old);
        host.removeQuestMarker(old);
        old.container.destroy();
        host.characters.splice(host.characters.indexOf(old), 1);
      }
      const character = host.characters.find(entry => entry.entity.id === entity.id) ?? host.createActor(entity);
      if (!host.characters.includes(character)) host.characters.push(character);
      character.entity = { ...entity };
      const facing = host.app.session.storyWorld.entity(entity.id)?.facing;
      if (facing) host.setClip(character, `idle-${facing}`);
    }
    host.charactersRevision++;
    host.interactions.restoreDrainedSprings(c => host.drainSpring(c));
    const positions = host.characters.map(character => ({
      visual: character,
      position: { x: character.entity.x, y: character.entity.y },
      enabled: host.app.session.visible(character.entity),
    }));
    const playerLocation = restoredLocation ?? (location && signature !== host.lastProjectedLocation ? location : undefined);
    if (playerLocation) positions.push({ visual: host.player!, position: playerLocation, enabled: true });
    host.movement!.placeAll(positions, { evictOccupied: true, displaceable: [host.player!] });
    if (playerLocation) {
      host.facing = playerLocation.facing;
      host.setClip(host.player!, `idle-${host.facing}`);
      host.lastProjectedLocation = signature;
    }
    const previousControl = host.combat?.syncedControlledMemberId;
    host.entities = projected;
    await host.combat?.projectStoryEnemies(signal, options);
    host.app.director.onSkipProgress?.('assets-ready');
    const nextTownPose =
      stage && stage.scene.map === host.map?.id
        ? stage.scene.actors.find(actor => actor.id === 'player')?.townPose
        : host.outfits.playerTownPose;
    host.outfits.adoptSceneTownPose(nextTownPose);
    await host.projectEquipment(signal);
    host.app.director.onSkipProgress?.('outfit-ready');
    signal.throwIfAborted();
    const controlChanged = previousControl !== undefined && previousControl !== (host.combat?.controlledId ?? 'player');
    const allyBlocked = !restoredLocation && !!host.combat?.hasAllyInBlockedStoryRegion?.();
    const stageEnded = !!stage && stage.scene.map === host.map!.id;
    const shouldResetControlled = !!(playerLocation || (!restoredLocation && (controlChanged || allyBlocked)));
    if (!restoredLocation && (playerLocation || controlChanged || allyBlocked || stageEnded)) {
      host.combat?.regroupPartyAroundHero(!!(playerLocation || controlChanged) || stageEnded);
    }
    if (stage?.scene.map === host.map!.id) host.combat?.adoptStoryPositions(stage.scene.actors);
    host.syncControlledCharacter(shouldResetControlled);
    host.rebuildTriggerIndex();
    host.refreshState();
    host.syncHud();
  }

  rescuePlayer(): { ok: boolean; reason?: string; from?: { x: number; y: number }; to?: { x: number; y: number }; moved?: boolean } {
    const host = this.host;
    const visual = host.combat?.controlledVisual ?? host.player;
    if (!visual || !host.movement || !host.map) return { ok: false, reason: '地图尚未加载' };
    const actor = host.movement.actor(visual);
    const shape = actor.shape();
    const navigation = host.movement.navigation;
    const from = host.movement.position(visual);
    const exit = host.map.exits[0];
    const anchor = exit ? { x: exit.x + exit.width / 2, y: exit.y + exit.height / 2 } : undefined;
    const inMain = !anchor || navigation.sameTerrainRegion(from, anchor);
    if (navigation.terrainFree(from) && navigation.bodyTerrainFree(shape, from) && navigation.canStand(actor, from) && inMain) {
      return { ok: true, moved: false, from };
    }
    const recovered = host.movement.recoverContent(visual);
    if (recovered && (!anchor || navigation.sameTerrainRegion(recovered.to, anchor))) {
      host.combat?.stopMoving();
      host.syncControlledCharacter(true);
      return { ok: true, moved: true, from: recovered.from, to: recovered.to };
    }
    const landing = anchor
      ? navigation.nearestSettledBody(shape, anchor, actor, [], point => navigation.sameTerrainRegion(anchor, point))
      : navigation.nearestBody(shape, from, actor) ?? navigation.nearestReachableBody(shape, from, undefined, actor);
    if (!landing) return { ok: false, reason: '附近没有可站的整盒落点', from };
    try {
      host.movement.place(visual, landing);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error), from };
    }
    host.combat?.stopMoving();
    host.syncControlledCharacter(true);
    return { ok: true, moved: true, from, to: landing };
  }
}
