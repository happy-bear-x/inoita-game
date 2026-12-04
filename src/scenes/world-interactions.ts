import Phaser from 'phaser';
import type { AssetLease } from '../application/assets.ts';
import type { StoryContext } from '../application/ports.ts';
import { faceTarget } from '../domain/basic-attack.ts';
import { canReachChest, CHEST_OPEN_MS } from '../domain/chests.ts';
import type { ActorDefinition, ClipName, EntityPlacement, Facing, QuestStatus, WorldMap } from '../domain/content.ts';
import type { DropCatalog } from '../domain/drops.ts';
import { pickNearestInteractionTarget, resolveInteraction } from '../domain/interaction.ts';
import { innRestQuote, payForInnRest } from '../domain/inns.ts';
import { summonLampMerchant as registerLampMerchant } from '../domain/lamp-merchant.ts';
import { pullLegendaryWeapon } from '../domain/legendary-weapon.ts';
import { applySpringRecovery, grantSpringSkillPoint, rollSpringEffect, springBuffScope, type SpringCatalog, type SpringPartyResources } from '../domain/springs.ts';
import { setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import { characterAssets, characterSceneClips } from '../rendering/combat-asset-descriptors.ts';
import type { MovementWorld } from '../rendering/movement-world.ts';
import type { PendingAsset } from '../rendering/scene-assets.ts';
import type { QuestMarker } from '../rendering/quest-marker.ts';
import type { MinimapInteraction } from '../ui/hud/story-minimap.ts';
import type { WorldHud } from '../ui/world-hud.ts';
import { InteractionTargetIndex } from './interaction-index.ts';
import type { WorldCombat } from './world-combat.ts';
import type { CheckpointCaptureReason } from './world-checkpoint.ts';

export interface WorldCharacter extends CharacterVisual {
  marker: QuestMarker | null;
}

interface InteractionScanCache {
  x: number;
  y: number;
  revision: number;
  quest: number;
  story: number;
  chests: number;
  legendary: number;
  restore: number;
  runtime: number;
  bag: number;
  money: number;
  level: number;
  map: string;
  owner: string;
}

export interface WorldInteractionHost {
  readonly app: StoryContext;
  readonly map?: WorldMap;
  readonly player?: WorldCharacter;
  readonly movement?: MovementWorld;
  readonly combat?: WorldCombat;
  readonly worldHud?: WorldHud;
  readonly dropCatalog?: DropCatalog;
  readonly springCatalog?: SpringCatalog;
  readonly characters: WorldCharacter[];
  readonly entities: EntityPlacement[];
  readonly chestFades: Map<string, Phaser.Tweens.Tween>;
  readonly storyEntityAssets: AssetLease[];
  readonly projectedActorIds: Set<string>;
  readonly tweens: Phaser.Tweens.TweenManager;
  readonly destroyed: boolean;
  readonly canControl: boolean;
  readonly canCombatControl: boolean;
  facing: Facing;
  near: WorldCharacter | null;
  interactionRevision: number;
  charactersRevision: number;
  loadAssets(needed: PendingAsset[]): Promise<AssetLease>;
  createActor(entity: EntityPlacement): WorldCharacter;
  setClip(character: WorldCharacter, name: ClipName): void;
  drainSpring(character: WorldCharacter): void;
  openChest(character: WorldCharacter): void;
  rebuildTriggerIndex(): void;
  refreshState(): void;
  syncHud(): void;
  lootLanding(map: string, x: number, y: number): { x: number; y: number };
  refreshGroundLoot(): void;
  playStory(work: () => Promise<boolean>): Promise<boolean>;
  checkpointStoryWorld(reason?: CheckpointCaptureReason): void;
}

export function hasQuestIcon(status: QuestStatus | null, marked: boolean): status is 'available' | 'active' | 'ready' {
  return marked && (status === 'available' || status === 'active' || status === 'ready');
}

/** Coordinates world target proximity scans and strategy dispatch for NPCs, chests, springs, shops, and shrines. */
export class WorldInteractionCoordinator {
  private readonly host: WorldInteractionHost;
  private readonly chestHandlers = new WeakMap<object, (...args: never[]) => void>();
  private lastScan?: InteractionScanCache;
  private interactionIndex?: InteractionTargetIndex<WorldCharacter>;
  private indexRevision?: number;
  private indexCharactersRevision?: number;

  constructor(host: WorldInteractionHost) {
    this.host = host;
  }

  reset(): void {
    this.lastScan = undefined;
    this.interactionIndex = undefined;
    this.indexRevision = undefined;
    this.indexCharactersRevision = undefined;
  }

  rebuildIndex(): void {
    const index = this.interactionIndex ?? (this.interactionIndex = new InteractionTargetIndex<WorldCharacter>());
    index.rebuild(this.host.characters);
    this.indexRevision = this.host.interactionRevision;
    this.indexCharactersRevision = this.host.charactersRevision;
  }

  chestOpened(character: WorldCharacter): boolean {
    const host = this.host;
    if (!host.map || !character.actor.chest) return false;
    return host.app.session.chests.isOpened(
      host.map.id,
      character.entity.id,
      host.app.session.storyWorld.isPlaced(character.entity.id),
    );
  }

  legendarySwordConsumed(character: WorldCharacter): boolean {
    const host = this.host;
    return character.actor.service === 'legendary-sword' && !!host.map && host.app.session.legendaryWeapons.isPulled(host.map.id, character.entity.id);
  }

  private minimapInteractable(character: WorldCharacter): boolean {
    const actor = character.actor;
    const entity = character.entity;
    return !!(
      actor.chest ||
      actor.service ||
      entity.spring ||
      this.host.app.shops?.shops[entity.actor] ||
      this.host.app.session.hasNearEvent?.(entity, this.host.map?.id)
    );
  }

  showsInteractionMarker(
    character: WorldCharacter,
    status: QuestStatus | null,
    marked: boolean,
    opened = this.chestOpened(character),
    consumed = this.legendarySwordConsumed(character),
  ): boolean {
    const host = this.host;
    if (!character.container.visible || opened || consumed) return false;
    if (character.entity.spring && host.map && host.app.session.springs.isEmpty(host.map.id, character.entity.id)) return false;
    if (!this.minimapInteractable(character)) return false;
    return !hasQuestIcon(status, marked);
  }

  refreshMinimapInteractions(): void {
    const host = this.host;
    const map = host.map;
    if (!map || !host.worldHud?.minimap) return;
    const session = host.app.session;
    const markers: MinimapInteraction[] = [];
    for (const character of host.characters) {
      const status = session.marker(character.entity.actor, character.entity.characterId);
      const marked = session.markerActor(character.entity.actor, character.entity.characterId);
      if (this.showsInteractionMarker(character, status, marked)) {
        markers.push({ id: character.entity.id, x: character.container.x, y: character.container.y });
      }
    }
    host.worldHud.minimap.updateInteractions(markers);
  }

  updateInteractionTarget(): void {
    const host = this.host;
    const controlled = host.combat?.controlledVisual ?? host.player;
    if (!controlled) {
      host.near = null;
      this.lastScan = undefined;
      return;
    }
    const session = host.app.session;
    const x = controlled.container.x;
    const y = controlled.container.y;
    const revision = host.interactionRevision;
    const quest = session.questBook?.version ?? 0;
    const story = session.storyWorld?.revision ?? 0;
    const chests = session.chests?.revision ?? 0;
    const legendary = session.legendaryWeapons?.revision ?? 0;
    const restore = session.restorationVersion ?? 0;
    const runtime =
      session.runtimeRevision ??
      (session.runtimeState?.sequence ?? 0) + (session.runtimeState?.completedEvents?.length ?? 0);
    const bag = session.bag?.revision ?? 0;
    const money = session.money ?? 0;
    const level = session.player?.level ?? 0;
    const map = host.map?.id ?? '';
    const owner = host.combat?.controlledId ?? 'player';
    const scan =
      this.lastScan ??
      (this.lastScan = {
        x: Number.NaN, y: Number.NaN, revision: -1, quest: -1, story: -1, chests: -1,
        legendary: -1, restore: -1, runtime: -1, bag: -1, money: -1, level: -1, map: '', owner: '',
      });
    if (
      x === scan.x && y === scan.y && revision === scan.revision && quest === scan.quest && story === scan.story &&
      chests === scan.chests && legendary === scan.legendary && restore === scan.restore && runtime === scan.runtime &&
      bag === scan.bag && money === scan.money && level === scan.level && map === scan.map && owner === scan.owner
    ) {
      return;
    }
    Object.assign(scan, { x, y, revision, quest, story, chests, legendary, restore, runtime, bag, money, level, map, owner });
    if (!this.interactionIndex || this.indexRevision !== revision || this.indexCharactersRevision !== host.charactersRevision) {
      this.rebuildIndex();
    }
    host.near = pickNearestInteractionTarget(controlled.container, this.interactionIndex!.near(x, y), session, {
      mapId: map || undefined,
      hasShop: actorId => !!host.app.shops?.shops[actorId],
      isUnavailable: character =>
        this.chestOpened(character) ||
        this.legendarySwordConsumed(character) ||
        !!(character.entity.spring && host.map && session.springs.isEmpty(host.map.id, character.entity.id)),
    });
  }

  controlledPosition(): { x: number; y: number } {
    return this.host.combat?.controlledVisual?.container ?? this.host.player?.container ?? { x: 0, y: 0 };
  }

  private turnToTarget(target: WorldCharacter): void {
    const facing = faceTarget(this.controlledPosition(), target.container);
    if (this.host.combat) this.host.combat.facing = facing;
    else this.host.facing = facing;
  }

  private takesQuestSlot(entity: EntityPlacement): boolean {
    const quest = this.host.app.session.npcQuestSlot(entity.actor, entity.characterId);
    return !!quest && ['available', 'ready'].includes(this.host.app.session.status(quest.id));
  }

  interact(): boolean {
    const host = this.host;
    if (!host.canControl) return false;
    this.updateInteractionTarget();
    if (!host.near) return false;
    const target = host.near;
    const chest = !!target.actor.chest;
    const spring = !!target.entity.spring;
    const service = target.actor.service;
    const shop = !chest && !spring && !service ? !!host.app.shops.shops[target.entity.actor] : false;
    const nearEvent = !!host.app.session.hasNearEvent?.(target.entity, host.map?.id);
    const questSlot = service
      ? (this.takesQuestSlot(target.entity) || nearEvent)
      : shop && !target.entity.objective
        ? (this.takesQuestSlot(target.entity) || nearEvent)
        : false;
    const action = resolveInteraction({ chest, spring, service, objective: !!target.entity.objective, questSlot, shop });
    globalThis.storyDiagnostics?.record('interact', {
      action: action.kind, target: target.entity.id, actor: target.entity.actor ?? null, map: host.map?.id ?? null,
    }, false);
    this.turnToTarget(target);
    switch (action.kind) {
      case 'chest': this.openChest(target); return true;
      case 'spring': this.drinkSpring(target); return true;
      case 'crafting': host.app.openCrafting?.(target.actor.id); return true;
      case 'soul-healer':
        host.playStory(() => host.app.director.visitHealer(target.actor, () => host.combat?.reviveAtHealer()));
        return true;
      case 'legendary-sword': this.pullLegendarySword(target); return true;
      case 'innkeeper': this.restAtInnkeeper(target); return true;
      case 'shop': host.app.openShop(target.entity.actor, host.map?.id ?? ''); return true;
      case 'story': host.playStory(() => host.app.director.interact(target.entity, target.actor)); return true;
    }
  }

  private pullLegendarySword(target: WorldCharacter): void {
    const host = this.host;
    const map = host.map;
    const drops = host.dropCatalog;
    if (!map || !drops || host.app.session.legendaryWeapons.isPulled(map.id, target.entity.id)) return;
    host.playStory(async () => {
      const uniqueBonus = host.app.session.party?.groupModifiers()['ancient-legendary-chance'] ?? 0;
      const result = pullLegendaryWeapon(
        host.app.session,
        host.app.characterStats,
        drops,
        map.id,
        target.entity.id,
        map.lootLevel ?? 0,
        Math.random,
        { x: target.entity.x, y: target.entity.y },
        uniqueBonus,
      );
      if (result.success) host.app.audio?.effect('UI_Ground_sword');
      host.app.ui.showInstant(result.message);
      host.refreshState();
      this.updateInteractionTarget();
      host.syncHud();
      host.app.autoSave?.();
      host.checkpointStoryWorld('legendary-sword');
      return true;
    });
  }

  private restAtInnkeeper(target: WorldCharacter): void {
    const host = this.host;
    const quote = innRestQuote(host.app.session);
    host.playStory(() =>
      host.app.director.visitInnkeeper(target.actor, quote, () => {
        payForInnRest(host.app.session, quote);
        host.app.autoSave?.();
        host.app.ui.showInstant('已恢复全部的生命和魔法。');
        host.syncHud();
      }),
    );
  }

  drainSpring(character: WorldCharacter, scene: Phaser.Scene): void {
    const empty = this.host.springCatalog?.empty;
    const actor: ActorDefinition | undefined = empty ? this.host.app.world.actors[empty] : undefined;
    if (!actor) throw new Error('泉水缺少喝空后的外观');
    character.actor = actor;
    this.host.movement?.refreshShape(character);
    this.host.interactionRevision++;
    setCharacterClip(scene, character, 'idle-south', true);
  }

  restoreDrainedSprings(drain: (character: WorldCharacter) => void): void {
    const host = this.host;
    if (!host.map) return;
    const empty = host.springCatalog?.empty;
    if (!empty) return;
    for (const character of host.characters) {
      if (character.entity.spring && character.actor.id !== empty && host.app.session.springs.isEmpty(host.map.id, character.entity.id)) {
        drain(character);
      }
    }
  }

  private springPartyMembers(): SpringPartyResources[] {
    const party = this.host.app.session.party;
    if (party) return party.activeMembers;
    const hero = this.host.app.session.hero;
    if (!hero) return [];
    return [{
      id: 'player',
      get player() { return hero.player; },
      setHealth: (value: number) => hero.setHealth(value),
      setMana: (value: number) => hero.setMana(value),
      grantSkillPoint: () => hero.grantSkillPoint(),
    }];
  }

  private drinkSpring(spring: WorldCharacter): void {
    const host = this.host;
    const catalog = host.springCatalog;
    const map = host.map;
    const controlled = host.combat?.controlledVisual ?? host.player;
    if (!catalog || !map || !controlled || !spring.container.visible) return;
    if (!canReachChest(controlled.container, spring.container)) return;
    const effect = rollSpringEffect(catalog, spring.entity.actor, Math.random);
    if (effect.kind === 'buff') {
      if (effect.buff) host.combat?.applySpringBuff(effect.buff, springBuffScope(effect.buff));
    } else if (effect.kind === 'heal' || effect.kind === 'heal-mana') {
      applySpringRecovery(effect, this.springPartyMembers());
    } else if (effect.kind === 'skill-point') {
      if (!grantSpringSkillPoint(this.springPartyMembers()).length) {
        host.app.ui.showInstant('主角已经阵亡，无法获得泉水的技能点。');
        return;
      }
    }
    if (effect.kind === 'spawn' && effect.enemy) {
      host.app.session.chests.spawnEnemy(map.id, spring.entity.id, effect.enemy, spring.container);
    }
    host.app.audio?.ui('heal');
    host.app.ui.showInstant(effect.text);
    host.app.session.springs.drain(map.id, spring.entity.id);
    host.drainSpring(spring);
    this.refreshMinimapInteractions();
    this.updateInteractionTarget();
    host.syncHud();
  }

  bindChestInteraction(character: WorldCharacter): void {
    const clip = character.actor.clips['idle-south'];
    if (!clip) return;
    const container = character.container;
    const left = -clip.frameWidth * (character.flipped ? 1 - clip.originX : clip.originX);
    container.setInteractive(
      new Phaser.Geom.Rectangle(left, -clip.frameHeight * clip.originY, clip.frameWidth, clip.frameHeight),
      Phaser.Geom.Rectangle.Contains,
    );
    const previous = this.chestHandlers.get(container);
    if (previous) container.off('pointerdown', previous);
    const handler = (_pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
      event.stopPropagation();
      this.host.openChest(character);
    };
    this.chestHandlers.set(container, handler as (...args: never[]) => void);
    container.on('pointerdown', handler);
  }

  openChest(character: WorldCharacter): void {
    const host = this.host;
    const controlled = host.combat?.controlledVisual ?? host.player;
    const kind = character.actor.chest;
    const map = host.map;
    if (
      !host.canCombatControl ||
      host.combat?.playerCannotAct() ||
      !controlled ||
      !kind ||
      !map ||
      !character.container.visible ||
      !canReachChest(controlled.container, character.container)
    ) {
      return;
    }
    if (!host.dropCatalog) throw new Error('宝箱缺少地图掉落数据');
    const position = character.container;
    const opened = host.app.session.openChest({
      map,
      entity: character.entity.id,
      kind,
      position,
      catalog: host.dropCatalog,
      stats: host.app.characterStats,
      landing: () => host.lootLanding(map.id, position.x, position.y),
    });
    if (!opened) return;
    character.container.disableInteractive();
    host.movement!.setEnabled(character, false);
    host.app.audio?.ui('chestOpen');
    host.refreshGroundLoot();
    host.combat?.syncChestEnemies();
    const tween = host.tweens.add({
      targets: character.container,
      alpha: 0,
      duration: CHEST_OPEN_MS,
      ease: (value: number) => Math.floor(value * 10) / 10,
      onComplete: () => {
        host.chestFades.delete(character.entity.id);
        character.container.setVisible(false);
        host.interactionRevision++;
      },
    });
    host.chestFades.set(character.entity.id, tween);
    this.refreshMinimapInteractions();
    this.updateInteractionTarget();
    host.syncHud();
  }

  async summonLampMerchant(entry: string, signal: AbortSignal): Promise<void> {
    const host = this.host;
    signal.throwIfAborted();
    const map = host.map;
    const movement = host.movement;
    const session = host.app.session;
    if (!map || !movement || !host.player || host.destroyed) throw new Error('当前地图无法召唤商人');
    const actor = host.app.world.actors[host.app.shops.lampShop];
    if (!actor) throw new Error('神灯商人素材缺失');
    const lease = await host.loadAssets(characterAssets(actor, characterSceneClips(actor)));
    let character: WorldCharacter | undefined;
    try {
      signal.throwIfAborted();
      if (host.destroyed || host.map !== map || host.app.session !== session) throw new Error('当前地图已变化');
      const origin = this.controlledPosition();
      const navigation = movement.navigation;
      const point = navigation.nearestReachableBody(
        actor,
        origin,
        undefined,
        undefined,
        [],
        candidate => navigation.terrainFree(candidate) && Math.hypot(candidate.x - origin.x, candidate.y - origin.y) <= 64,
      );
      if (!point) throw new Error('附近没有可以召唤商人的空位');
      let serial = 1;
      while (session.storyWorld.entity(`lamp-merchant-${serial}`)) serial++;
      const entity: EntityPlacement & { map: string } = { id: `lamp-merchant-${serial}`, actor: actor.id, map: map.id, authority: 'story', ...point };
      character = host.createActor(entity);
      movement.place(character, point);
      registerLampMerchant(session, entry, entity);
    } catch (error) {
      if (character) {
        movement.remove(character);
        character.container.destroy();
      }
      lease.release();
      throw error;
    }
    host.storyEntityAssets.push(lease);
    host.projectedActorIds.add(actor.id);
    host.characters.push(character);
    host.entities.push(character.entity);
    host.charactersRevision++;
    host.interactionRevision++;
    host.rebuildTriggerIndex();
    host.refreshState();
    host.syncHud();
  }
}
