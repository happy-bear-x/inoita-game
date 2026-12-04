import type { AssetLease } from '../application/assets.ts';
import { faceTarget } from '../domain/basic-attack.ts';
import { LOGIC_FRAME_MS, type EnemyPlayableSkill } from '../domain/battle.ts';
import type { CombatActorStats } from '../domain/combat-actor-stats.ts';
import { combatActor, refreshCombatActors } from '../domain/combat-actor-lookup.ts';
import { summonCommandAction } from '../domain/combat-settlement.ts';
import { CombatController } from '../domain/combat.ts';
import type { CompanionSkillProgression } from '../domain/companion-progression.ts';
import type { Facing } from '../domain/content.ts';
import type { GameRectangle, Point } from '../domain/navigation.ts';
import type { NavigationActor, NavigationShape } from '../domain/navigation-world.ts';
import { adjacentLivingMember, type PartyRoster } from '../domain/party.ts';
import { PartyController, type PartyPort } from '../domain/party-ai.ts';
import {
  canReachWithoutStoryRegions,
  choosePartyLanding,
  followOffset,
  isBlockedByStoryRegion,
  partyBodyOverlaps,
  wouldStepIntoStoryRegions,
  wrapSnapshotWithForbiddenRegions,
} from '../domain/party-placement.ts';
import { canTraverse } from '../domain/pathfinding.ts';
import { skillPlaybackEvents } from '../domain/skill-action.ts';
import { learnedSkillIds } from '../domain/skill-configuration.ts';
import type { StorySkillProgression } from '../domain/story-skills.ts';
import { summonLifetimeExpired } from '../domain/summon-lifecycle.ts';
import { PLAYER_MOVE_SPEED, createCharacter, setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import { partyMemberCombatAssets } from '../rendering/combat-assets.ts';
import { CombatPresenter } from '../rendering/combat-presenter.ts';
import { OverheadStatus } from '../rendering/overhead-status.ts';
import { loadSceneAssets } from '../rendering/scene-assets.ts';
import {
  FRIENDLY_SETTLE_MAX_DISTANCE_PX,
  REGROUP_COOLDOWN_MS,
  type ForbiddenRegionsCache,
  type MapAlly,
  type WorldCombatHost,
  type WorldCombatPartyOwner,
} from './world-combat-types.ts';
import { isAbortError, isStaleAppearanceError } from './world-outfits.ts';

/** 队伍战斗运行时拥有者：独占伙伴实例、控制器、同步状态机、跟随禁区缓存与切人记录。 */
export class WorldCombatPartyCoordinator implements WorldCombatPartyOwner {
  private readonly host: WorldCombatHost;
  allies: MapAlly[] = [];
  heroAi?: PartyController;
  readonly partyControllers = new Map<string, CombatController>();
  readonly partySkills = new Map<string, EnemyPlayableSkill[]>();
  readonly pendingAllies = new Set<string>();
  private readonly allyWaiters = new Set<() => void>();
  private allyLoadFailure?: unknown;
  private syncedPartyRevision = -1;
  partySyncPending = false;
  private partySyncInFlight = 0;
  private nextPartySyncAt = 0;
  syncedControlledId = 'player';
  controlRevision = 0;
  partyActionsSuspended = false;
  followerCatchUps = 0;
  readonly relocationFailures: { id: string; position: Point }[] = [];
  private readonly regroupCooldowns = new Map<string, number>();
  private forbiddenRegionsCache?: ForbiddenRegionsCache;
  private readonly lastSkillResets = new Map<
    string,
    { configuration: StorySkillProgression | CompanionSkillProgression; revision: number }
  >();
  private readonly soundedSkills = new WeakSet<object>();

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  seedSkillResets(): void {
    this.lastSkillResets.clear();
    for (const id of this.host.activeParty) {
      const configuration = id === 'player' ? this.host.app.session.skills : this.host.app.session.party?.get(id)?.skills;
      if (configuration) this.lastSkillResets.set(id, { configuration, revision: configuration.resetVersion });
    }
  }

  clearForbiddenRegionsCache(): void {
    this.forbiddenRegionsCache = undefined;
  }

  recordRelocationFailure(id: string, position: Point): void {
    this.relocationFailures.push({ id, position: { ...position } });
    if (this.relocationFailures.length > 8) this.relocationFailures.shift();
  }

  needsRestoreResync(party: PartyRoster): boolean {
    return (
      this.partySyncPending ||
      party.activeRevision !== this.syncedPartyRevision ||
      this.allies.some(ally => ally.member !== party.get(ally.id)) ||
      party.activeIds.slice(1).some(id => !this.allies.some(ally => ally.id === id))
    );
  }

  reconcileRestoredSyncState(party: PartyRoster): void {
    const allSynced =
      !this.partySyncPending &&
      party.activeIds.slice(1).every(id => {
        const ally = this.allies.find(entry => entry.id === id);
        return !!ally && ally.member === party.get(id);
      });
    if (allSynced) {
      this.syncedPartyRevision = party.activeRevision;
      this.partySyncPending = false;
    } else {
      this.partySyncPending = true;
    }
  }

  resetForRestore(): void {
    this.partyActionsSuspended = false;
    this.regroupCooldowns.clear();
    this.forbiddenRegionsCache = undefined;
  }

  async awaitNormalizedAllies(signal: AbortSignal): Promise<void> {
    const host = this.host;
    if (!this.pendingAllies.size) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.allyWaiters.delete(done);
        signal.removeEventListener('abort', abort);
      };
      const done = () => {
        if (this.pendingAllies.size && !host.closed) return;
        cleanup();
        if (host.closed) reject(new DOMException('正式战斗已关闭', 'AbortError'));
        else resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal.reason ?? new DOMException('剧情已取消', 'AbortError'));
      };
      this.allyWaiters.add(done);
      signal.addEventListener('abort', abort, { once: true });
    });
    signal.throwIfAborted();
    if (this.allyLoadFailure) throw this.allyLoadFailure;
  }

  createPartyController(
    id: string,
    visual: CharacterVisual,
    presenter: CombatPresenter,
    attack: ReturnType<CombatActorStats['equipmentAttack']>,
  ): { controller: CombatController; port: PartyPort } {
    const host = this.host;
    let controller!: CombatController;
    const setFacing = (value: Facing) => {
      if (id === 'player') host.scene.facing = value;
      else {
        const ally = combatActor(this.allies, id, actor => actor.id);
        if (ally) ally.facing = value;
      }
    };
    const port: PartyPort = {
      ...this.createPartyNavigationCallbacks(id, visual, setFacing),
      ...this.createPartyCombatCallbacks(id, visual, presenter, () => controller, setFacing),
    };
    controller = new CombatController(id, attack, port);
    controller.subscribe(snapshot => {
      if (host.controlledId === id) {
        host.scene.refreshCombatTarget();
        host.scene.refreshCombatHud(snapshot.cooldowns);
      }
    });
    this.partyControllers.set(id, controller);
    host.runtime.registerActor(id, controller);
    return { controller, port };
  }

  private createPartyNavigationCallbacks(id: string, visual: CharacterVisual, setFacing: (value: Facing) => void) {
    const host = this.host;
    const isFollower = () => id !== host.controlledId;
    return {
      facing: () => (id === 'player' ? host.scene.facing : (combatActor(this.allies, id, actor => actor.id)?.facing ?? 'south')),
      followCanStand: (point: Point) =>
        host.movement.canStand(visual, point) && (!isFollower() || !this.isBlockedByStoryRegion(point, this.forbiddenRegionsForFollower())),
      followNavigationSnapshot: () => {
        const snapshot = host.movement.navigation.captureStandability(host.movement.actor(visual), true);
        return isFollower() ? this.wrapSnapshotWithForbiddenRegions(snapshot, this.forbiddenRegionsForFollower()) : snapshot;
      },
      navigationBounds: () => host.movement.navigation.bounds,
      sameTerrainRegion: (from: Point, to: Point) => host.movement.navigation.sameTerrainRegion(from, to),
      pathBudget: host.pathBudget,
      navigationSnapshot: () => {
        const snapshot = host.movement.navigation.captureStandability(host.movement.actor(visual));
        return isFollower() ? this.wrapSnapshotWithForbiddenRegions(snapshot, this.forbiddenRegionsForFollower()) : snapshot;
      },
      moveToward: (position: Point) => {
        if (!host.conditions.canAutoApproach(id)) {
          host.movement.stop(visual);
          return;
        }
        if (isFollower() && this.wouldStepIntoStoryRegions(host.movement.position(visual), position, this.forbiddenRegionsForFollower())) {
          host.movement.stop(visual);
          return;
        }
        setFacing(faceTarget(host.movement.position(visual), position));
        host.movement.toward(visual, position, host.movementSpeed(id, PLAYER_MOVE_SPEED));
      },
      followPath: (nextWaypoint: () => Point | undefined, speedScale = 1) =>
        host.movement.followPath(
          visual,
          () => {
            if (!host.conditions.canMove(id)) return undefined;
            const next = nextWaypoint();
            if (next) setFacing(faceTarget(host.movement.position(visual), next));
            return next;
          },
          host.movementSpeed(id, PLAYER_MOVE_SPEED) * speedScale,
        ),
      stop: () => host.movement.stop(visual),
      canStand: (position: Point, clearanceActorId?: string) => {
        const clearanceVisual = clearanceActorId ? host.visualOf(clearanceActorId) : visual;
        if (!clearanceVisual || !host.movement.canStand(clearanceVisual, position)) return false;
        return !isFollower() || !this.isBlockedByStoryRegion(position, this.forbiddenRegionsForFollower());
      },
      regroup: () => this.catchUpFollower(id),
      canPlaceBody: (position: Point, clearanceActorId?: string) =>
        host.canPlaceBodyAt(visual, position, clearanceActorId) &&
        (!isFollower() || !this.isBlockedByStoryRegion(position, this.forbiddenRegionsForFollower())),
      canRelocateReach: (position: Point) =>
        this.canReachWithoutStoryRegions(host.movement.position(visual), position, isFollower() ? this.forbiddenRegionsForFollower() : []),
      canRelocateVerify: (position: Point) => {
        const actor = host.movement.actor(visual);
        const shape = actor.shape();
        const regions = isFollower() ? this.forbiddenRegionsForFollower() : [];
        return (
          host.movement.navigation.sameTerrainRegion(actor.position(), position) &&
          canTraverse(
            actor.position(),
            position,
            point =>
              host.movement.navigation.terrainFree(point) &&
              !host.movement.navigation.blockedByContent(shape, point, actor) &&
              !this.isBlockedByStoryRegion(point, regions),
          )
        );
      },
      relocate: (position: Point, clearance?: string) => {
        if (isFollower() && !this.canReachWithoutStoryRegions(host.movement.position(visual), position, this.forbiddenRegionsForFollower())) {
          return false;
        }
        return host.relocateVisual(visual, position, clearance);
      },
    };
  }

  private createPartyCombatCallbacks(
    id: string,
    visual: CharacterVisual,
    presenter: CombatPresenter,
    controllerRef: () => CombatController,
    setFacing: (value: Facing) => void,
  ): Omit<PartyPort, keyof ReturnType<WorldCombatPartyCoordinator['createPartyNavigationCallbacks']>> {
    const host = this.host;
    return {
      isPaused: () => host.runtime.paused,
      cooldowns: host.app.session.cooldowns.forActor(id),
      selectBasicAttack: (normal, step) => host.stats.selectBasicAttack(id, visual.actor, normal, step),
      actor: key => host.combatant(key),
      candidates: () => host.combatants(),
      nearbyCandidates: circles => host.nearbyCandidates(circles),
      partySlots: () => host.settlement.partyBuffSlots(),
      isAlive: key => host.isActorAlive(key),
      rangeBonusUnits: key => host.stats.actorAttribute(key, 'attackRangeBonusUnits'),
      hasLineOfAttack: (from, to) => host.movement.navigation.hasLineOfAttack(from, to),
      healScore: key => host.settlement.healScoreFor(key),
      healCandidates: () => host.settlement.healCandidates(),
      leader: () => host.combatant(host.controlledId),
      leaderFacing: () => this.facingOfControlled(),
      followSlot: () => host.app.session.party?.followSlotOf(host.controlledId, id),
      focusTarget: () => host.focusTargetId,
      partyTarget: () => host.settlement.currentTargetOf(host.controlledId),
      targetOf: actorId => host.settlement.currentTargetOf(actorId),
      isTank: actorId => host.stats.isTankRole(actorId),
      inCombat: () => !!host.focusTargetId || host.enemies.awareness.inCombat((host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS),
      skills: () => this.partySkills.get(id) ?? [],
      skillUses: skill => host.app.session.party?.catalog.autoSkills[skill]?.uses ?? [],
      isBoss: key => (combatActor(host.enemies.arena, key, enemy => enemy.key)?.definition.specialRank ?? 0) >= 2,
      hasBuff: (key, buff) => host.conditions.hasBuff(key, buff),
      ownedSummons: key =>
        host.enemies.arena.flatMap(enemy => {
          if (enemy.summonedBy !== key || host.pendingDefeats.has(enemy.key)) return [];
          const actor = host.combatant(enemy.key);
          const command = enemy.definition.commandAction;
          return actor ? [{ ...actor, commandAction: command && summonCommandAction(key, command) }] : [];
        }),
      hasCriticalAlly: () =>
        host.activeParty.some(key => {
          const hp = host.memberOf(key)?.player;
          return !!hp && hp.health > 0 && hp.health <= hp.maxHealth * 0.35;
        }),
      vitals: key => {
        const member = host.memberOf(key);
        if (member) return member.player;
        const hp = host.actorHealth(key);
        return hp && { health: hp.current, maxHealth: hp.maximum };
      },
      attacking: key => this.partyControllers.get(key)?.actionState() === 'attacking',
      attackRange: (key = id) =>
        (this.partyControllers.get(key)?.basicAttackRange ?? controllerRef().basicAttackRange) +
        host.stats.actorAttribute(key, 'attackRangeBonusUnits'),
      face: setFacing,
      play: (action, frame, complete) => {
        setFacing(action.facing);
        action.getAttackSpeedRate = () => host.conditions.attribute(id, 'attackSpeedRate', 1000, host.stats.partyPassives(id));
        return host.actions.playAction(presenter, action, frame, complete);
      },
      frame: (action, index, contact, unitsReady, areaContact) => {
        if (
          host.memberOf(action.caster.id) &&
          action.skill &&
          !this.soundedSkills.has(action) &&
          !action.skill.action.events.some(
            event => (event.kind === 'feedback' && event.sound) || ((event.kind === 'units' || event.kind === 'summon') && event.dispatch),
          ) &&
          skillPlaybackEvents(action.skill.action, index, action.skill.level).some(event => event.kind === 'units')
        ) {
          this.soundedSkills.add(action);
          host.app.audio?.playerSkill(action.skill.id);
        }
        host.actions.presentActionFrame(
          presenter,
          action,
          index,
          contact,
          unitsReady,
          event => host.actions.skillFeedback(action, event),
          (definition, work, afterDispatch) => host.settlement.runActionDispatch(action, definition, work, afterDispatch),
          areaContact,
        );
      },
      canSelectSkill: skill => host.stats.canSelectSkill(id, skill),
      manaCost: skill => host.stats.skillManaCost(id, skill.id, skill.level),
      canSpendMana: cost => host.conditions.isInfiniteMana(id) || (host.memberOf(id)?.player.mana ?? 0) >= cost,
      spendMana: cost => {
        const member = host.memberOf(id);
        if (!member) return false;
        return host.conditions.isInfiniteMana(id) ? true : member.spendMana(cost);
      },
      contact: event => host.settlement.attackContact(event),
      areaContact: event => host.settlement.basicAreaContact(event),
      prepareUnit: event => host.settlement.prepareSkillUnit(event),
      unit: event => host.settlement.skillUnit(event),
      runUnitSequence: work => host.hitResolution.run(work),
      unitFeedback: (hit, outcome, cue) => {
        presenter.showUnitFeedback(hit, outcome, cue);
        if (outcome === 'success' && host.memberOf(hit.casterId) && cue.sound) host.app.audio?.effect(cue.sound);
      },
      clearEffects: () => {
        host.runtime.cancel(id);
        presenter.clear();
      },
    };
  }

  async waitForPendingAllies(signal?: AbortSignal): Promise<void> {
    const host = this.host;
    if (!this.pendingAllies.size || host.closed) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.allyWaiters.delete(done);
        signal?.removeEventListener('abort', abort);
      };
      const done = () => {
        if (this.pendingAllies.size && !host.closed) return;
        cleanup();
        resolve();
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      };
      this.allyWaiters.add(done);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  async syncAllies(): Promise<void> {
    const host = this.host;
    const party = host.app.session.party;
    if (!party || host.closed) return;
    this.partySyncInFlight++;
    try {
      await this.syncPartyAllies(party);
    } finally {
      this.partySyncInFlight--;
    }
  }

  private pruneRemovedAllies(party: PartyRoster, active: Set<string>): void {
    const host = this.host;
    for (const ally of [...this.allies]) {
      if (active.has(ally.id) && this.partyControllers.has(ally.id) && ally.member === party.get(ally.id)) continue;
      host.defeats.deathTweens.get(ally.id)?.stop();
      host.defeats.deathTweens.delete(ally.id);
      host.defeats.fallen.delete(ally.id);
      ally.member.clearCombatResourceLimits();
      this.regroupCooldowns.delete(ally.id);
      ally.ai.dispose();
      ally.presenter.clear();
      ally.overhead.destroy();
      host.movement.remove(ally.visual);
      ally.visual.container.destroy();
      ally.assets?.release();
      if (host.hasRuntime) host.runtime.removeActor(ally.id);
      this.partyControllers.delete(ally.id);
      this.partySkills.delete(ally.id);
      host.conditions.remove(ally.id);
      host.threat.removeActor(ally.id);
      host.skillAssets.forgetAlly(ally.id);
      host.stats.forgetMemberCaches(ally.id);
      for (const enemy of host.enemies.arena) enemy.controller?.targetRemoved(ally.id);
      this.allies.splice(this.allies.indexOf(ally), 1);
      refreshCombatActors(this.allies);
    }
  }

  private async mountAlly(party: PartyRoster, id: string): Promise<'mounted' | 'retry' | 'skip' | 'abort'> {
    const host = this.host;
    const member = party.get(id);
    let actor = member && host.app.world.actors[member.definition.actor];
    if (!member || !actor?.collision) return 'skip';
    host.enemies.prepareCombatSounds();
    this.pendingAllies.add(id);
    this.allyLoadFailure = undefined;
    let lease: AssetLease | undefined;
    try {
      const learned = learnedSkillIds(host.app.battleCatalog, member.classId, member.skills);
      const signature = host.skillAssets.allySkillSignatureNow(member);
      const gate = host.skillAssets.allySkillGateNow(member);
      lease = await loadSceneAssets(
        host.scene.phaserScene,
        partyMemberCombatAssets(host.app.battleCatalog, host.app.wardrobe, member.classId, actor, learned, {
          items: host.app.items,
          equipment: host.hero.bag.equipmentItems(host.hero.bag.equipmentFor(id)),
        }),
        {},
      );
      if (host.closed || party.get(id) !== member || !party.activeIds.includes(id)) {
        lease.release();
        return 'skip';
      }
      if (host.skillAssets.allySkillSignatureNow(member) !== signature) {
        lease.release();
        this.partySyncPending = true;
        this.nextPartySyncAt = host.scene.time.now + 100;
        return 'retry';
      }
      await host.scene.preparePartyMember(id, undefined, { full: true });
      if (host.closed || party.get(id) !== member || !party.activeIds.includes(id)) {
        lease.release();
        return 'skip';
      }
      if (host.skillAssets.allySkillSignatureNow(member) !== signature) {
        lease.release();
        this.partySyncPending = true;
        this.nextPartySyncAt = host.scene.time.now + 100;
        return 'retry';
      }
      actor = host.scene.equipmentAppearance(id) ?? actor;
      const spawnLeader = host.controlledVisual ?? host.scene.player;
      const landing = this.partyLanding({ collision: actor.collision }, undefined, id, spawnLeader);
      if (!landing) globalThis.storyDiagnostics?.record('party-landing-fallback', { map: host.scene.map?.id, id });
      const position = landing ?? host.movement.position(spawnLeader);
      const visual = createCharacter(host.scene.phaserScene, actor, { id, actor: actor.id, ...position });
      const body = host.movement.register(visual, true, true, 'party');
      const presenter = new CombatPresenter(
        host.scene.phaserScene,
        host.app.battleCatalog,
        key => host.visualOf(key),
        () => host.combatants(),
        host.combatEffects,
      );
      const overhead = new OverheadStatus(
        host.scene.phaserScene,
        visual,
        host.app.statusHud,
        () => member.player,
        listener => host.app.session.subscribe(listener),
      );
      overhead.setVisible(true);
      const attack = host.stats.equipmentAttack(actor, id);
      const ally = {} as MapAlly;
      ally.id = id;
      ally.member = member;
      ally.visual = visual;
      ally.body = body;
      ally.facing = 'south';
      ally.presenter = presenter;
      ally.overhead = overhead;
      ally.assets = lease;
      this.allies.push(ally);
      refreshCombatActors(this.allies);
      const shared = this.createPartyController(id, visual, presenter, attack);
      ally.controller = shared.controller;
      this.partySkills.set(id, host.stats.partySkillsFor(id));
      ally.ai = new PartyController(id, shared.port, shared.controller);
      host.skillAssets.recordPreparedAlly(id, learned, signature, gate);
      if (!member.alive) host.defeats.markAlreadyFallen(id);
      return 'mounted';
    } catch (error) {
      lease?.release();
      if (isAbortError(error) || host.isSessionClosed()) return 'abort';
      if (isStaleAppearanceError(error)) {
        this.partySyncPending = true;
        this.nextPartySyncAt = host.scene.time.now + 100;
        return 'retry';
      }
      this.allyLoadFailure = error;
      this.partySyncPending = true;
      this.nextPartySyncAt = host.scene.time.now + 1000;
      if (!host.closed) throw error;
      return 'skip';
    } finally {
      this.pendingAllies.delete(id);
      if (!this.pendingAllies.size) for (const notify of [...this.allyWaiters]) notify();
    }
  }

  private async syncPartyAllies(party: PartyRoster): Promise<void> {
    const host = this.host;
    const revision = party.activeRevision;
    let retry = false;
    host.invalidatePauseState();
    const active = new Set(party.activeIds.slice(1));
    this.pruneRemovedAllies(party, active);
    host.roster.setPartySize(party.activeSize, host.app.battleCatalog.enemies);
    for (const id of active) {
      if (this.allies.some(ally => ally.id === id)) continue;
      if (this.pendingAllies.has(id)) {
        retry = true;
        continue;
      }
      const outcome = await this.mountAlly(party, id);
      if (outcome === 'abort' || host.closed) return;
      if (outcome === 'retry') retry = true;
    }
    host.invalidateCombatantsCache();
    this.syncControlled();
    host.enemies.prepareCombatSounds();
    if (!retry && party.activeRevision === revision) {
      this.syncedPartyRevision = revision;
      this.partySyncPending = false;
    } else {
      this.partySyncPending = true;
    }
  }

  shouldSyncParty(now: number): boolean {
    if (this.partySyncInFlight > 0 || now < this.nextPartySyncAt) return false;
    if (this.partySyncPending) return true;
    const party = this.host.app.session.party;
    return !!party && party.activeRevision !== this.syncedPartyRevision;
  }

  forbiddenRegionsForFollower(anchor?: Point): readonly GameRectangle[] {
    const host = this.host;
    if (!host.scene.activeStoryRegions || !host.movement) return [];
    const defaultLeader = host.controlledVisual ? host.movement.position(host.controlledVisual) : undefined;
    const leader = anchor ?? defaultLeader;
    if (!leader) return host.scene.activeStoryRegions(undefined);
    const tick = host.app.session?.combatTick ?? -1;
    const questVersion = host.app.session?.questBook?.stateVersion ?? -1;
    const storyWorldRevision = host.app.session?.storyWorld?.revision ?? -1;
    const cached = this.forbiddenRegionsCache;
    if (
      cached &&
      cached.tick === tick &&
      cached.questVersion === questVersion &&
      cached.storyWorldRevision === storyWorldRevision &&
      cached.leaderX === leader.x &&
      cached.leaderY === leader.y
    ) {
      return cached.regions;
    }
    const regions = host.scene.activeStoryRegions(leader);
    if (defaultLeader && leader.x === defaultLeader.x && leader.y === defaultLeader.y) {
      this.forbiddenRegionsCache = { tick, questVersion, storyWorldRevision, leaderX: leader.x, leaderY: leader.y, regions };
    }
    return regions;
  }

  isBlockedByStoryRegion(point: Point, regions: readonly GameRectangle[]): boolean {
    return isBlockedByStoryRegion(point, regions);
  }

  wouldStepIntoStoryRegions(from: Point, target: Point, regions: readonly GameRectangle[]): boolean {
    return wouldStepIntoStoryRegions(from, target, regions);
  }

  canReachWithoutStoryRegions(from: Point, to: Point, regions: readonly GameRectangle[]): boolean {
    return canReachWithoutStoryRegions(this.host.movement.navigation, from, to, regions);
  }

  wrapSnapshotWithForbiddenRegions<T extends { canStand(point: Point): boolean; canStandXY?(x: number, y: number): boolean }>(
    snapshot: T,
    regions: readonly GameRectangle[],
  ): T {
    return wrapSnapshotWithForbiddenRegions(snapshot, regions);
  }

  hasAllyInBlockedStoryRegion(): boolean {
    const host = this.host;
    if (host.closed || !host.movement) return false;
    const leaderId = host.controlledId;
    const leaderVisual = host.controlledVisual ?? host.scene.player;
    if (!leaderVisual) return false;
    const regions = this.forbiddenRegionsForFollower(host.movement.position(leaderVisual));
    if (!regions.length) return false;
    for (const id of host.activeParty) {
      if (id === leaderId) continue;
      if (id === 'player') {
        if (!host.scene.player || !host.hero.player.health || host.defeats.fallen.has('player') || !host.scene.player.container.active) continue;
        if (this.isBlockedByStoryRegion(host.movement.position(host.scene.player), regions)) return true;
        continue;
      }
      const ally = combatActor(this.allies, id, actor => actor.id);
      if (!ally || !ally.member.player.health || host.defeats.fallen.has(id) || !ally.visual.container.active) continue;
      if (this.isBlockedByStoryRegion(host.movement.position(ally.visual), regions)) return true;
    }
    return false;
  }

  partyLanding(
    shape: NavigationShape,
    ignore?: NavigationActor,
    id?: string,
    leader: CharacterVisual | undefined = this.host.scene.player,
  ): Point | undefined {
    const host = this.host;
    if (!host.movement || !leader) return undefined;
    const anchor = host.movement.position(leader);
    const leaderId = leader === host.player ? 'player' : host.controlledId;
    const leaderFacing = leader === host.player ? host.scene.facing : this.facingOfControlled();
    const slot = id ? host.app.session.party?.followSlotOf(leaderId, id) : undefined;
    const offset = slot === undefined ? undefined : followOffset(leaderFacing, 'back', slot);
    const preferred = offset ? { x: anchor.x + offset.x, y: anchor.y + offset.y } : undefined;
    const regions = this.forbiddenRegionsForFollower(anchor);
    const allowed = regions.length ? (point: Point) => !this.isBlockedByStoryRegion(point, regions) : undefined;
    const avoid = [
      anchor,
      ...(leader === host.player || host.movement.actor(host.player) === ignore || !host.hero.player.health || host.defeats.fallen.has('player')
        ? []
        : [host.movement.position(host.player)]),
      ...this.allies
        .filter(ally => host.movement.actor(ally.visual) !== ignore && ally.member.player.health > 0 && !host.defeats.fallen.has(ally.id))
        .map(ally => host.movement.position(ally.visual)),
    ];
    return choosePartyLanding(host.movement.navigation, shape, anchor, ignore, avoid, { preferred, allowed });
  }

  facingOfControlled(): Facing {
    return this.host.controlledId === 'player'
      ? this.host.scene.facing
      : (combatActor(this.allies, this.host.controlledId, actor => actor.id)?.facing ?? 'south');
  }

  regroupPartyAroundHero(anchorHero = true): void {
    const host = this.host;
    if (host.closed || !host.movement) return;
    this.forbiddenRegionsCache = undefined;
    const leaderId = anchorHero ? 'player' : host.controlledId;
    const leaderVisual = anchorHero ? host.scene.player : (host.controlledVisual ?? host.scene.player);
    if (!leaderVisual) return;
    for (const id of host.activeParty) {
      if (id === leaderId) continue;
      if (id === 'player') {
        if (!host.scene.player || !host.hero.player.health || host.defeats.fallen.has('player') || !host.scene.player.container.active) continue;
        this.heroAi?.cancel();
        const actor = host.movement.actor(host.scene.player);
        const landing = this.partyLanding(actor.shape(), actor, 'player', leaderVisual);
        if (!landing) continue;
        host.movement.place(host.scene.player, landing);
        setCharacterClip(host.scene.phaserScene, host.scene.player, `idle-${host.scene.facing}`, true);
        continue;
      }
      const ally = combatActor(this.allies, id, actor => actor.id);
      if (!ally || !ally.member.player.health || host.defeats.fallen.has(id) || !ally.visual.container.active) continue;
      ally.ai.cancel();
      const actor = host.movement.actor(ally.visual);
      const landing = this.partyLanding(actor.shape(), actor, id, leaderVisual);
      if (!landing) continue;
      host.movement.place(ally.visual, landing);
      setCharacterClip(host.scene.phaserScene, ally.visual, `idle-${ally.facing}`, true);
    }
  }

  private shouldSettleFriendly(visual: CharacterVisual, actor: NavigationActor, leaderVisual: CharacterVisual, id?: string): boolean {
    const host = this.host;
    const position = host.movement.position(visual);
    const leaderPos = host.movement.position(leaderVisual);
    if (Math.hypot(position.x - leaderPos.x, position.y - leaderPos.y) > FRIENDLY_SETTLE_MAX_DISTANCE_PX) return true;
    if (this.isBlockedByStoryRegion(position, this.forbiddenRegionsForFollower(leaderPos))) return true;
    const navigation = host.movement.navigation;
    if (!navigation.terrainFree(position) || !navigation.canPlaceBody(actor.shape(), position, actor)) return true;
    if (!id) return false;
    const shape = actor.shape();
    return [
      ...(id !== 'player' && host.hero.player.health > 0 && !host.defeats.fallen.has('player') ? [host.player] : []),
      ...this.allies.filter(other => other.id !== id && other.member.player.health > 0 && !host.defeats.fallen.has(other.id)).map(other => other.visual),
    ].some(other => partyBodyOverlaps(position, host.movement.position(other), shape));
  }

  settleFriendlyUnitsAroundHero(): void {
    const host = this.host;
    if (host.closed || !host.movement) return;
    this.forbiddenRegionsCache = undefined;
    const leaderId = host.controlledId;
    const leaderVisual = host.controlledVisual ?? host.scene.player;
    if (!leaderVisual || host.focusTargetId) return;
    for (const id of host.activeParty) {
      if (id === leaderId) continue;
      if (id === 'player') {
        if (!host.scene.player || !host.hero.player.health || host.defeats.fallen.has('player') || !host.scene.player.container.active) continue;
        const actor = host.movement.actor(host.scene.player);
        if ((this.heroAi && (this.heroAi.actionState() !== 'idle' || this.heroAi.selectedTargetId())) || !this.shouldSettleFriendly(host.scene.player, actor, leaderVisual, 'player')) {
          continue;
        }
        const landing = this.partyLanding(actor.shape(), actor, 'player', leaderVisual);
        if (!landing) continue;
        this.heroAi?.cancel();
        host.movement.place(host.scene.player, landing);
        setCharacterClip(host.scene.phaserScene, host.scene.player, `idle-${host.scene.facing}`, true);
        continue;
      }
      const ally = combatActor(this.allies, id, actor => actor.id);
      if (!ally || !ally.member.player.health || host.defeats.fallen.has(id) || !ally.visual.container.active) continue;
      const actor = host.movement.actor(ally.visual);
      if (ally.ai.actionState() !== 'idle' || ally.ai.selectedTargetId() || !this.shouldSettleFriendly(ally.visual, actor, leaderVisual, id)) continue;
      const landing = this.partyLanding(actor.shape(), actor, id, leaderVisual);
      if (!landing) continue;
      ally.ai.cancel();
      host.movement.place(ally.visual, landing);
      setCharacterClip(host.scene.phaserScene, ally.visual, `idle-${ally.facing}`, true);
    }
    for (const enemy of host.enemies.arena) {
      if (!enemy.summonedBy || !host.memberOf(enemy.summonedBy) || host.pendingDefeats.has(enemy.key) || !host.isActorAlive(enemy.key) || !enemy.visual.container.active) continue;
      if (summonLifetimeExpired(enemy.summonRemainingMs)) continue;
      if (enemy.controller && 'actionState' in enemy.controller && enemy.controller.actionState() !== 'idle') continue;
      const actor = host.movement.actor(enemy.visual);
      if (!this.shouldSettleFriendly(enemy.visual, actor, leaderVisual)) continue;
      const landing = this.partyLanding(actor.shape(), actor, undefined, leaderVisual);
      if (!landing) continue;
      enemy.controller?.cancel();
      host.movement.place(enemy.visual, landing);
      setCharacterClip(host.scene.phaserScene, enemy.visual, `idle-${enemy.facing}`, true);
    }
  }

  catchUpFollower(id: string): boolean {
    const host = this.host;
    if (host.closed || !host.movement || id === host.controlledId) return false;
    const ally = combatActor(this.allies, id, actor => actor.id);
    const visual = id === 'player' ? host.scene.player : ally?.visual;
    const ai = id === 'player' ? this.heroAi : ally?.ai;
    if (!visual || !ai || !(id === 'player' ? host.hero : ally?.member)?.player.health || host.defeats.fallen.has(id) || !visual.container.active) {
      return false;
    }
    if (ai.actionState() !== 'idle' || !host.conditions.canMove(id)) return false;
    const leader = host.controlledVisual;
    if (!leader) return false;
    const now = host.app.session.nowMs ?? 0;
    if ((this.regroupCooldowns.get(id) ?? 0) > now) return false;
    const actor = host.movement.actor(visual);
    const landing = this.partyLanding(actor.shape(), actor, id, leader);
    if (!landing) return false;
    ai.cancel();
    host.movement.place(visual, landing);
    this.regroupCooldowns.set(id, now + REGROUP_COOLDOWN_MS);
    setCharacterClip(host.scene.phaserScene, visual, `idle-${id === 'player' ? host.scene.facing : ally!.facing}`, true);
    this.followerCatchUps++;
    return true;
  }

  syncControlled(cancelActions = true): void {
    const host = this.host;
    const id = host.controlledId;
    host.feedback.cancelShake();
    host.combat = this.partyControllers.get(id);
    if (!host.combat && id !== 'player') return;
    if (id !== this.syncedControlledId) this.controlRevision++;
    this.syncedControlledId = id;
    if (cancelActions) {
      for (const ally of this.allies) ally.ai.cancel();
      this.heroAi?.cancel();
    }
    host.scene.syncControlledCharacter();
  }

  switchControl(id: string): boolean {
    const host = this.host;
    if (id === host.controlledId || !this.partyControllers.has(id)) return false;
    const previousId = host.controlledId;
    const previous = host.controlledVisual;
    if (!host.app.session.party?.switchControl(id)) return false;
    host.movement.stop(previous);
    const previousController = this.partyControllers.get(previousId);
    if (previousController?.actionState() === 'approaching') previousController.cancel(false, false);
    const nextController = this.partyControllers.get(id);
    if (nextController?.actionState() === 'approaching') nextController.cancel(false, false);
    (id === 'player' ? this.heroAi : combatActor(this.allies, id, actor => actor.id)?.ai)?.handoffToPlayer();
    this.syncControlled(false);
    return true;
  }

  switchMember(direction: -1 | 1): boolean {
    const party = this.host.app.session.party;
    if (!party) return false;
    const candidates = party.livingIds.filter(id => this.partyControllers.has(id));
    if (candidates.length < 2) return false;
    const target = adjacentLivingMember(candidates, this.host.controlledId, direction);
    if (!target || target === this.host.controlledId) return false;
    return this.switchControl(target);
  }

  onPartyChanged(): void {
    const host = this.host;
    if (host.closed) return;
    const active = new Set(host.activeParty);
    for (const id of active) {
      const configuration = id === 'player' ? host.app.session.skills : host.app.session.party?.get(id)?.skills;
      if (!configuration) continue;
      const previous = this.lastSkillResets.get(id);
      const revision = configuration.resetVersion;
      if (previous?.configuration === configuration) {
        if (previous.revision === revision) continue;
        previous.revision = revision;
        this.partyControllers.get(id)?.cancel(true);
        host.runtime.cancel(id);
        host.conditions.clearTemporary(id);
      } else {
        this.lastSkillResets.set(id, { configuration, revision });
      }
    }
    for (const id of this.lastSkillResets.keys()) if (!active.has(id)) this.lastSkillResets.delete(id);
    for (const [id, controller] of this.partyControllers) {
      if (active.has(id)) continue;
      this.partySyncPending = true;
      controller.cancel(true);
      host.runtime.removeActor(id);
      this.partyControllers.delete(id);
      host.conditions.remove(id);
      host.threat.removeActor(id);
      host.skillAssets.forgetAllySignature(id);
      host.stats.forgetMemberCaches(id);
      for (const key of host.enemies.summons.removeOwner(id)) host.removeEnemy(key);
      const visual = host.visualOf(id);
      if (visual) {
        host.movement.setEnabled(visual, false);
        visual.container.setVisible(false);
      }
    }
    host.skillAssets.scheduleRefresh();
  }

  dispose(): void {
    for (const notify of [...this.allyWaiters]) notify();
    this.heroAi?.dispose();
    this.heroAi = undefined;
    for (const ally of [...this.allies]) {
      ally.ai.dispose();
      ally.overhead.destroy();
      this.host.movement.remove(ally.visual);
      ally.visual.container.destroy();
      ally.assets?.release();
    }
    this.allies = [];
    this.partyControllers.clear();
    this.partySkills.clear();
    this.lastSkillResets.clear();
  }
}
