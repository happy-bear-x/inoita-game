import { faceTarget, resolveBasicAttack } from '../domain/basic-attack.ts';
import {
  LOGIC_FRAME_MS,
  enemySkills,
  skillForMember,
  type EnemyDefinition,
  type PlacedEnemy,
  type SkillAction,
} from '../domain/battle.ts';
import { combatActor, refreshCombatActors } from '../domain/combat-actor-lookup.ts';
import type { SummonUnitSpawnRequest } from '../domain/combat-settlement.ts';
import { ENEMY_IDLE_THINK_FRAMES, EnemyController, type EnemyPort } from '../domain/enemy-ai.ts';
import { FriendlySummonController } from '../domain/friendly-summon-ai.ts';
import { overlapsFootRect, type Point } from '../domain/navigation.ts';
import type { NavigationShape } from '../domain/navigation-world.ts';
import { canTraverse } from '../domain/pathfinding.ts';
import { planSummonSpot } from '../domain/skill-geometry.ts';
import { skillSoundNames, skillSummonNames } from '../domain/skill-action.ts';
import { learnedSkillIds } from '../domain/skill-configuration.ts';
import { stableSeed } from '../domain/stable-seed.ts';
import { releasesSummonVitals, summonedChildren } from '../domain/summon-lifecycle.ts';
import type { SummonStats } from '../domain/summon-stats.ts';
import { costumeRecipe } from '../domain/wardrobe.ts';
import { createCharacter, type CharacterVisual } from '../rendering/characters.ts';
import { classSummonEnemyIds, enemyCombatAssets } from '../rendering/combat-assets.ts';
import { CombatPresenter } from '../rendering/combat-presenter.ts';
import { loadSceneAssets, retainLoadedSceneAssets } from '../rendering/scene-assets.ts';
import {
  AWARENESS_SWEEP_FRAMES,
  FLOW_FIELD_BODY_PADDING_PX,
  FLOW_FIELD_BUCKET_PX,
  FLOW_FIELD_MIN_BODY_RADIUS_PX,
  PRESSURE_ENEMY_ID,
  PRESSURE_SPAWN_ATTEMPTS,
  PRESSURE_SPAWN_MAX_DISTANCE,
  PRESSURE_SPAWN_MIN_DISTANCE,
  SUMMON_RECALL_DIRECTIONS,
  SUMMON_RECALL_ENTITY_CLEARANCE_PX,
  SUMMON_RECALL_QUIET_MS,
  SUMMON_RECALL_RADII_PX,
  type MapEnemy,
  type WorldCombatHost,
} from './world-combat-types.ts';
import { PRESSURE_DEFAULT_MAX_ENEMIES, normalizePressureEnemyHealth, normalizePressureMaxEnemies } from '../domain/pressure-enemies.ts';

/** Coordinates enemy lifecycle, AI ports, summons, roster diff sync, and pressure spawning. */
export class WorldCombatEnemyManager {
  private readonly host: WorldCombatHost;

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  prepareCombatSounds(): void {
    const host = this.host;
    if (!host.app.audio) return;
    const catalog = host.app.battleCatalog;
    const skillIds = new Set<string>();
    const actionSounds = new Set<string>();
    const weaponKinds = new Set<string>();
    const enemyIds = new Set(host.scene.combatEnemyIds?.() ?? []);
    for (const spawn of host.roster.spawns) enemyIds.add(spawn.enemyId);
    if (host.pressureEnemyId) enemyIds.add(host.pressureEnemyId);
    for (const enemy of host.arena) enemyIds.add(enemy.definition.id);
    const collectAction = (value: SkillAction | null | undefined) => {
      if (!value) return;
      for (const name of skillSoundNames(value)) actionSounds.add(name);
      for (const id of skillSummonNames(value)) enemyIds.add(id);
      for (const unit of value.combatUnits ?? []) if (unit.effect === 'summon' && unit.creature) enemyIds.add(unit.creature);
    };
    for (const id of host.activeParty) {
      const member = host.memberOf(id);
      if (!member) continue;
      const equipped = member.bag.equipmentItems(member.bag.equipmentFor(id));
      for (const hand of ['main-hand', 'off-hand'] as const) {
        const item = equipped[hand];
        weaponKinds.add(item ? (host.app.items.items[item]?.kind ?? 'unarmed') : 'unarmed');
      }
      const learned = learnedSkillIds(catalog, member.classId, host.skillConfiguration(id, member));
      const recipe = costumeRecipe(host.app.wardrobe, host.app.items, equipped, member.classId);
      for (const skillId of learned) {
        skillIds.add(skillId);
        const skill = skillForMember(catalog, id, skillId);
        collectAction(skill?.action);
        collectAction(skill?.followUpAction);
        collectAction(recipe.actions[skillId]);
      }
      for (const summoned of classSummonEnemyIds(catalog, member.classId, learned)) enemyIds.add(summoned);
    }
    for (const id of enemyIds) {
      const enemy = catalog.enemies.find(value => value.id === id);
      if (!enemy) continue;
      for (const skill of enemySkills(enemy)) collectAction(skill.action);
      collectAction(enemy.commandAction?.action);
    }
    const prepared = host.app.audio?.prepareCombat(skillIds, actionSounds, { weaponKinds, enemyIds });
    void prepared?.catch(error => console.warn('战斗音效准备失败', error));
  }

  private enemyHome(placed: PlacedEnemy, position: Point, shape: NavigationShape): Point {
    const origin = this.host.roster.source(placed.key);
    if (!origin) return position;
    return this.host.movement.navigation.nearestBody(shape, origin) ?? this.host.movement.navigation.nearest(shape, origin);
  }

  buildEnemy(placed: PlacedEnemy, definition: EnemyDefinition): MapEnemy {
    const host = this.host;
    const actor = definition.actor;
    const box = actor.collision!;
    const position =
      host.movement.navigation.nearestBody({ collision: box }, placed) ?? host.movement.navigation.nearest({ collision: box }, placed);
    const home = this.enemyHome(placed, position, { collision: box });
    const visual = createCharacter(host.scene.phaserScene, actor, { id: placed.key, actor: actor.id, ...position });
    const friendly = !!placed.summonedBy && !!host.memberOf(placed.summonedBy);
    const body = host.movement.register(visual, definition.behavior.canMove, friendly && definition.behavior.canMove, friendly ? 'party' : 'hostile');
    const presenter = new CombatPresenter(
      host.scene.phaserScene,
      host.app.battleCatalog,
      id => host.visualOf(id),
      () => host.combatants(),
      host.combatEffects,
    );
    const assets = retainLoadedSceneAssets(host.scene.phaserScene, enemyCombatAssets(host.app.battleCatalog, definition));
    const enemy: MapEnemy = {
      key: placed.key,
      definition,
      visual,
      body,
      facing: 'south',
      presenter,
      assets,
      summonedBy: placed.summonedBy,
      summonTauntChance: placed.summonTauntChance,
      summonedBySkill: placed.summonedBySkill,
    };
    if (position.x !== placed.x || position.y !== placed.y) host.roster.moveEnemy(placed.key, position.x, position.y);
    const skills = enemySkills(definition);
    if (definition.basicAttack || skills.length) {
      const attack = definition.basicAttack ? resolveBasicAttack(host.app.battleCatalog, { actor, basicAttack: definition.basicAttack }) : null;
      const behavior = placed.summonedBy ? { ...definition.behavior, wander: undefined } : definition.behavior;
      const port = this.createEnemyAiPort(enemy, definition, visual, home, placed, presenter);
      enemy.controller = friendly
        ? this.createFriendlySummonController(enemy, placed.summonedBy!, definition, visual, behavior, attack, port)
        : new EnemyController(enemy.key, behavior, attack, port, skills);
    }
    if (enemy.controller?.combatController) host.runtime.registerActor(enemy.key, enemy.controller.combatController);
    host.makeSelectable(enemy);
    return enemy;
  }

  private createEnemyAiPort(
    enemy: MapEnemy,
    definition: EnemyDefinition,
    visual: CharacterVisual,
    home: Point,
    placed: PlacedEnemy,
    presenter: CombatPresenter,
  ): EnemyPort {
    const host = this.host;
    return {
      isPaused: () => host.runtime.paused,
      cooldowns: host.app.session.cooldowns.forActor(enemy.key),
      threat:
        placed.summonedBy && host.memberOf(placed.summonedBy)
          ? undefined
          : {
              select: current => host.threat.select(enemy.key, current),
              notice: source => host.threat.notice(enemy.key, source),
              has: source => host.threat.has(enemy.key, source),
              clear: () => host.threat.clearOwner(enemy.key),
            },
      canFinishApproach: target => (!!placed.summonedBy && !!host.memberOf(placed.summonedBy)) || host.threat.has(enemy.key, target),
      engaged: targetId => {
        const source = host.combatant(enemy.key);
        const target = host.combatant(targetId);
        if (source && target) host.awareness.contact(source, target, (host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS);
      },
      actor: id => host.combatant(id),
      candidates: () => host.combatants(),
      nearbyCandidates: circles => host.nearbyCandidates(circles),
      partySlots: () => host.settlement.partyBuffSlots(),
      isAlive: id => host.isActorAlive(id),
      health: id => host.actorHealth(id),
      rangeBonusUnits: key => host.stats.actorAttribute(key, 'attackRangeBonusUnits'),
      facing: () => enemy.facing,
      home: () => home,
      navigationBounds: () => host.movement.navigation.bounds,
      pathBudget: host.pathBudget,
      navigationSnapshot: () => host.movement.navigation.captureStandability(host.movement.actor(visual)),
      flowField: (targetId, target) => {
        const mover = host.movement.actor(visual);
        const shape = mover.shape();
        const shapeBox = shape.collision;
        const shapeKey = shapeBox ? `${shapeBox.width}x${shapeBox.height}` : 'none';
        const goalBucket = `${Math.floor(target.position.x / FLOW_FIELD_BUCKET_PX)},${Math.floor(target.position.y / FLOW_FIELD_BUCKET_PX)}`;
        const navigation = host.movement.navigation;
        return host.flowFields.request(
          `${targetId}@${goalBucket}@${shapeKey}`,
          target.position,
          () => ({
            bounds: navigation.bounds,
            canStand: point => navigation.terrainFree(point) && !navigation.blockedByContent(shape, point, mover),
          }),
          Math.max(
            FLOW_FIELD_MIN_BODY_RADIUS_PX,
            Math.hypot(target.bounds.width, target.bounds.height) / 2 + FLOW_FIELD_BODY_PADDING_PX,
          ),
          (host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS,
        );
      },
      moveToward: pos => {
        if (!host.conditions.canAutoApproach(enemy.key)) {
          host.movement.stop(visual);
          return;
        }
        host.movement.toward(visual, pos, host.movementSpeed(enemy.key, definition.behavior.moveSpeedPxPerSecond));
        if (definition.behavior.canTurn) enemy.facing = faceTarget(host.movement.position(visual), pos);
      },
      followPath: nextWaypoint =>
        host.movement.followPath(
          visual,
          () => {
            if (!host.conditions.canMove(enemy.key)) return undefined;
            const next = nextWaypoint();
            if (next && definition.behavior.canTurn) enemy.facing = faceTarget(host.movement.position(visual), next);
            return next;
          },
          host.movementSpeed(enemy.key, definition.behavior.moveSpeedPxPerSecond),
        ),
      stop: () => host.movement.stop(visual),
      canStand: (pos, clearanceActorId) => {
        const clearanceVisual = clearanceActorId ? host.visualOf(clearanceActorId) : visual;
        return !!clearanceVisual && host.movement.canStand(clearanceVisual, pos);
      },
      canPlaceBody: (pos, clearanceActorId) => host.canPlaceBodyAt(visual, pos, clearanceActorId),
      canRelocateReach: pos => host.movement.navigation.sameTerrainRegion(host.movement.actor(visual).position(), pos),
      canRelocateVerify: pos => {
        const mover = host.movement.actor(visual);
        const shape = mover.shape();
        return (
          host.movement.navigation.sameTerrainRegion(mover.position(), pos) &&
          canTraverse(
            mover.position(),
            pos,
            point => host.movement.navigation.terrainFree(point) && !host.movement.navigation.blockedByContent(shape, point, mover),
          )
        );
      },
      relocate: (pos, clearance) => host.relocateVisual(enemy.visual, pos, clearance),
      face: direction => {
        enemy.facing = direction;
      },
      play: (action, frame, complete) => {
        enemy.facing = action.facing;
        action.getAttackSpeedRate = () => host.conditions.attribute(enemy.key, 'attackSpeedRate', 1000);
        return host.playAction(presenter, action, frame, complete);
      },
      frame: (action, index, contact, unitsReady, areaContact) =>
        host.presentActionFrame(
          presenter,
          action,
          index,
          contact,
          unitsReady,
          event => host.skillFeedback(action, event),
          (dispatchDef, work, afterDispatch) => host.settlement.runActionDispatch(action, dispatchDef, work, afterDispatch),
          areaContact,
        ),
      contact: event => host.settlement.attackContact(event),
      areaContact: event => host.settlement.basicAreaContact(event),
      prepareUnit: event => host.settlement.prepareSkillUnit(event),
      unit: event => host.settlement.skillUnit(event),
      runUnitSequence: work => host.hitResolution.run(work),
      unitFeedback: (hit, outcome, cue) => {
        presenter.showUnitFeedback(hit, outcome, cue);
        if (outcome === 'success' && hit.casterId === host.controlledId && cue.sound) host.app.audio?.effect(cue.sound);
      },
      clearEffects: () => {
        host.runtime.cancel(enemy.key);
        presenter.clear();
      },
    };
  }

  private createFriendlySummonController(
    enemy: MapEnemy,
    summonedBy: string,
    definition: EnemyDefinition,
    visual: CharacterVisual,
    behavior: EnemyDefinition['behavior'],
    attack: ReturnType<typeof resolveBasicAttack> | null,
    port: EnemyPort,
  ): FriendlySummonController {
    const host = this.host;
    const kind = enemy.summonedBySkill === 'beast-companion' || definition.id === 'enemy-beast-companion-1' ? 'beast' : 'hell-soldier';
    return new FriendlySummonController(enemy.key, summonedBy, kind, behavior, attack, {
      ...port,
      tactics: () => host.awareness.tactics(summonedBy, host.activeParty, host.focusTargetId),
      navigationSnapshot: () =>
        host.wrapSnapshotWithForbiddenRegions(
          host.movement.navigation.captureStandability(host.movement.actor(visual)),
          host.forbiddenRegionsForFollower(),
        ),
      moveToward: pos => {
        if (host.wouldStepIntoStoryRegions(host.movement.position(visual), pos, host.forbiddenRegionsForFollower())) {
          host.movement.stop(visual);
          return;
        }
        port.moveToward(pos);
      },
      canStand: (pos, clearanceActorId) =>
        port.canStand(pos, clearanceActorId) && !host.isBlockedByStoryRegion(pos, host.forbiddenRegionsForFollower()),
      canPlaceBody: (pos, clearanceActorId) =>
        host.canPlaceBodyAt(visual, pos, clearanceActorId) && !host.isBlockedByStoryRegion(pos, host.forbiddenRegionsForFollower()),
      canRelocateReach: pos =>
        host.canReachWithoutStoryRegions(host.movement.position(visual), pos, host.forbiddenRegionsForFollower()),
      canRelocateVerify: pos => {
        const regions = host.forbiddenRegionsForFollower();
        if (regions.length && !canTraverse(host.movement.position(visual), pos, p => !host.isBlockedByStoryRegion(p, regions))) {
          return false;
        }
        return port.canRelocateVerify ? port.canRelocateVerify(pos) : true;
      },
      relocate: (pos, clearance) => {
        if (!host.canReachWithoutStoryRegions(host.movement.position(visual), pos, host.forbiddenRegionsForFollower())) return false;
        return host.relocateVisual(enemy.visual, pos, clearance);
      },
      tryRecall: () => host.tryRecallSummon(enemy),
      autonomousTarget: id => {
        const target = combatActor(host.arena, id, entry => entry.key);
        return !!target && !target.definition.displayOnlyReason && target.definition.behavior.aggression !== 'none';
      },
    });
  }

  summonFactory() {
    const host = this.host;
    return {
      begin: (casterId: string) => {
        for (const key of host.summons.beginSummon(casterId)) host.removeEnemy(key);
      },
      create: (
        casterId: string,
        enemyId: string,
        spot: Point,
        summonedStats?: SummonStats,
        summonTauntChance?: number,
        summonedBySkill?: string,
      ): CharacterVisual | undefined => {
        if (host.closed || host.defeated || !host.movement) return;
        const definition = host.app.battleCatalog.enemies.find(enemy => enemy.id === enemyId);
        if (!definition?.actor.collision) return;
        if (!host.movement.navigation.canPlaceBody({ collision: definition.actor.collision }, spot)) return;
        if (host.memberOf(casterId) && host.isBlockedByStoryRegion(spot, host.forbiddenRegionsForFollower())) return;
        const placed = host.roster.placeEnemy(enemyId, spot.x, spot.y);
        placed.summonedBy = casterId;
        placed.summonedStats = summonedStats;
        placed.summonTauntChance = summonTauntChance;
        placed.summonedBySkill = summonedBySkill;
        if (host.memberOf(casterId)) placed.level = host.memberOf(casterId)!.level;
        const enemy = this.buildEnemy(placed, definition);
        host.arena.push(enemy);
        refreshCombatActors(host.arena);
        host.summons.register(casterId, enemy.key);
        return enemy.visual;
      },
    };
  }

  spawnSummonFromUnit(request: SummonUnitSpawnRequest): boolean {
    const host = this.host;
    if (!host.movement) return true;
    const factory = this.summonFactory();
    factory.begin(request.casterId);
    const casterVisual = host.visualOf(request.casterId);
    if (!casterVisual) return false;
    const navigation = host.movement.navigation;
    const regions = host.memberOf(request.casterId) ? host.forbiddenRegionsForFollower(request.casterPosition) : [];
    const allowed = regions.length ? (point: Point) => !host.isBlockedByStoryRegion(point, regions) : undefined;
    const preferred = planSummonSpot(
      request.casterPosition,
      casterVisual.actor.collision!,
      request.casterFacing,
      request.placement,
      point => navigation.canPlaceBody({ collision: request.bounds }, point) && (!allowed || allowed(point)),
    );
    const spot = navigation.nearestReachableBody({ collision: request.bounds }, request.casterPosition, preferred, undefined, [], allowed, allowed);
    if (!spot) return false;
    const visual = factory.create(
      request.casterId,
      request.enemyId,
      spot,
      request.derivedStats,
      request.tauntChanceThreshold,
      request.skillId,
    );
    if (visual) {
      const summon = host.arena.find(enemy => enemy.visual === visual)!;
      host.presenterFor(request.casterId)?.showEffects(summon.key, request.appearanceEffects ?? []);
      summon.summonRemainingMs = request.lifetimeMs;
    }
    return true;
  }

  spawnEnemy(placed: PlacedEnemy): void {
    const host = this.host;
    if (host.closed || host.arena.some(enemy => enemy.key === placed.key)) return;
    host.pausedValue = undefined;
    const definition = host.app.battleCatalog.enemies.find(enemy => enemy.id === placed.enemyId);
    if (!definition?.actor.collision) throw new Error(`敌人外观缺少碰撞范围：${placed.enemyId}`);
    host.arena.push(this.buildEnemy(placed, definition));
    refreshCombatActors(host.arena);
    host.invalidateCombatantsCache();
  }

  destroyEnemy(enemy: MapEnemy, preserveCooldown = false, keepSummonState = false): void {
    const host = this.host;
    if (!host.closed) this.releaseEnemyState(enemy, preserveCooldown, keepSummonState);
    host.settlement.forgetDealtDamage(enemy.key);
    host.threat.removeActor(enemy.key);
    for (const actor of host.arena) actor.controller?.targetRemoved(enemy.key);
    if (host.hasRuntime) host.runtime.removeActor(enemy.key);
    enemy.controller?.dispose();
    enemy.presenter.clear();
    host.movement.remove(enemy.visual);
    enemy.visual.container.destroy();
    enemy.assets?.release();
  }

  releaseEnemyState(enemy: MapEnemy, preserveCooldown = false, keepSummonState = false): void {
    const host = this.host;
    if ((host.app.pressureMode && !enemy.summonedBy) || releasesSummonVitals(enemy.summonedBy, keepSummonState)) {
      host.app.session.forgetEnemyVitals(enemy.key);
    }
    if (!preserveCooldown) host.app.session.cooldowns.removeActor(enemy.key);
  }

  finishMapVisit(): void {
    const host = this.host;
    host.hero.clearCombatResourceLimits();
    for (const ally of host.allies) ally.member.clearCombatResourceLimits();
    for (const enemy of host.arena) this.releaseEnemyState(enemy);
  }

  clearEnemies(preserveCooldown = false, keepSummonStates = false): void {
    const host = this.host;
    for (const enemy of host.arena) this.destroyEnemy(enemy, preserveCooldown, keepSummonStates);
    host.arena = [];
    host.threat.clear();
    host.invalidateCombatantsCache();
  }

  observeSummonCombat(): void {
    const host = this.host;
    const observations = host.summonObservations;
    observations.length = 0;
    for (const id of host.activeParty) {
      if (!host.isActorAlive(id)) continue;
      const actor = host.combatant(id);
      if (actor) observations.push({ actor, action: host.partyControllers.get(id)?.activeAction() });
    }
    for (const enemy of host.arena) {
      if (!host.isActorAlive(enemy.key)) continue;
      const actor = host.combatant(enemy.key);
      if (!actor) continue;
      const controller = enemy.controller;
      if (actor.team !== 'party' && !(controller instanceof EnemyController && controller.needsFrame())) continue;
      observations.push({
        actor,
        action: controller?.combatController?.activeAction(),
        chasingTargetId: actor.team !== 'party' && controller?.actionState() === 'chasing' ? controller.currentTargetId() : undefined,
      });
    }
    host.awareness.observe((host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS, observations);
  }

  tryRecallSummon(enemy: MapEnemy): boolean {
    const host = this.host;
    const owner = enemy.summonedBy && host.combatant(enemy.summonedBy);
    const actor = host.combatant(enemy.key);
    if (
      !owner || !actor || !host.isActorAlive(owner.id) || !host.isActorAlive(actor.id) ||
      host.runtime.paused || !host.runtime.idle || !host.conditions.canAct(enemy.key) ||
      !host.conditions.canMove(enemy.key) || host.partyActionsSuspended
    ) {
      return false;
    }
    const now = (host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS;
    if (host.awareness.quietFor(now) < SUMMON_RECALL_QUIET_MS) return false;
    const hostile = host.arena.filter(value => host.combatant(value.key)?.team === 'hostile' && host.isActorAlive(value.key));
    const activelyChasingParty = hostile.some(value => {
      const snapshot = value.controller?.snapshot();
      const action = value.controller?.combatController?.activeAction();
      const target = snapshot?.state === 'chasing' ? snapshot.targetId : action?.state === 'attacking' ? action.targetId : undefined;
      return target && host.combatant(target)?.team === 'party';
    });
    if (activelyChasingParty) return false;
    const safe = (point: Point) =>
      !hostile.some(value => {
        const position = host.movement.position(value.visual);
        return Math.floor(Math.max(Math.abs(position.x - point.x), Math.abs(position.y - point.y)) / 8) <= value.definition.behavior.awarenessRangeUnits;
      });
    if (!safe(owner.position) || !safe(actor.position)) return false;
    const ownerVisual = host.visualOf(owner.id);
    if (!ownerVisual) return false;
    const navigation = host.movement.navigation;
    const body = host.movement.actor(enemy.visual);
    const ownerBody = host.movement.actor(ownerVisual);
    const forbiddenRegions = host.forbiddenRegionsForFollower(owner.position);
    const localFree = (point: Point) =>
      navigation.terrainFree(point) &&
      !host.isBlockedByStoryRegion(point, forbiddenRegions) &&
      navigation.canPlace(body.shape(), point, body, [{ actor: ownerBody, position: owner.position, enabled: false }]);
    const seed = stableSeed(enemy.key);
    for (const radius of SUMMON_RECALL_RADII_PX) {
      for (let index = 0; index < SUMMON_RECALL_DIRECTIONS; index++) {
        const angle = (((index + (seed % 8)) % 8) * Math.PI) / 4;
        const point = { x: owner.position.x + Math.cos(angle) * radius, y: owner.position.y + Math.sin(angle) * radius };
        if (
          !host.canPlaceBodyAt(enemy.visual, point) ||
          host.isBlockedByStoryRegion(point, forbiddenRegions) ||
          !safe(point) ||
          host.scene.map?.exits.some(exit => overlapsFootRect(point, exit)) ||
          host.scene.map?.entities.some(entity => Math.hypot(point.x - entity.x, point.y - entity.y) < SUMMON_RECALL_ENTITY_CLEARANCE_PX) ||
          !canTraverse(owner.position, point, localFree)
        ) {
          continue;
        }
        host.relocateVisual(enemy.visual, point);
        return true;
      }
    }
    return false;
  }

  stopEnemies(): void {
    const host = this.host;
    host.enemiesRunning = false;
    for (const enemy of host.arena) {
      if (host.pendingDefeats.has(enemy.key)) continue;
      host.conditions.clearTemporary(enemy.key);
      enemy.controller?.cancel();
      enemy.presenter.clear();
      host.movement.stop(enemy.visual);
    }
  }

  updateEnemies(frame: number): void {
    const host = this.host;
    host.enemiesRunning = true;
    const nowMs = frame * LOGIC_FRAME_MS;
    const idleThink = frame % ENEMY_IDLE_THINK_FRAMES === 0;
    for (const enemy of host.arena) {
      if (host.pendingDefeats.has(enemy.key)) continue;
      const controller = enemy.controller;
      if (!controller || controller instanceof FriendlySummonController) continue;
      if (!idleThink && !controller.needsFrame()) continue;
      controller.step(nowMs);
    }
    if (frame % AWARENESS_SWEEP_FRAMES === 0) host.observeSummonCombat();
    for (const enemy of host.arena) {
      if (!host.pendingDefeats.has(enemy.key) && enemy.controller instanceof FriendlySummonController) enemy.controller.step();
    }
  }

  removeEnemy(key: string): void {
    const host = this.host;
    if (host.pendingDefeats.has(key)) {
      host.pendingDefeats.complete(key, false);
      return;
    }
    for (const child of summonedChildren(host.arena, key)) this.removeEnemy(child);
    if (!this.removeEnemyVisual(key)) return;
    host.roster.removeEnemy(key);
  }

  private removeEnemyVisual(key: string): boolean {
    const host = this.host;
    if (host.pendingDefeats.has(key)) {
      host.pendingDefeats.complete(key, false);
      return false;
    }
    const index = host.arena.findIndex(enemy => enemy.key === key);
    if (index < 0) return false;
    const [enemy] = host.arena.splice(index, 1);
    refreshCombatActors(host.arena);
    host.invalidateCombatantsCache();
    host.summonAwareness?.forget(key);
    this.destroyEnemy(enemy);
    host.conditions.remove(key);
    host.summons.remove(key);
    for (const controller of host.partyControllers.values()) controller.targetRemoved(key);
    if (host.focusTargetId === key) host.focusTargetId = undefined;
    host.scene.refreshCombatTarget();
    return true;
  }

  consumeRosterChanges(changes: { added: PlacedEnemy[]; removed: string[] }): void {
    for (const key of changes.removed) this.removeEnemyVisual(key);
    for (const placed of changes.added) this.spawnEnemy(placed);
    if (changes.added.length) this.host.reconcileZeroHealthEnemies('spawned', changes.added.map(placed => placed.key));
  }

  activeSummonsOf(ownerId: string): MapEnemy[] {
    return this.host.arena.filter(enemy => !this.host.pendingDefeats.has(enemy.key) && enemy.summonedBy === ownerId && !!enemy.definition.commandAction);
  }

  private pressureMaxEnemies(): number {
    return normalizePressureMaxEnemies(this.host.app.pressureSettings?.maxEnemies ?? PRESSURE_DEFAULT_MAX_ENEMIES);
  }

  private pressureEnemyMaxHealth(): number | undefined {
    return normalizePressureEnemyHealth(this.host.app.pressureSettings?.enemyMaxHealth);
  }

  async preparePressureEnemy(enemyId = PRESSURE_ENEMY_ID, signal?: AbortSignal): Promise<boolean> {
    const host = this.host;
    if (host.closed) return false;
    const definition = host.app.battleCatalog.enemies.find(enemy => enemy.id === enemyId);
    if (!definition) return false;
    const lease = await loadSceneAssets(host.scene.phaserScene, enemyCombatAssets(host.app.battleCatalog, definition), {
      lifetime: 'manual',
      signal,
    });
    if (host.closed || signal?.aborted) {
      lease.release();
      return false;
    }
    host.pressureAssets?.release();
    host.pressureAssets = lease;
    if (host.pressureEnemyId !== enemyId) {
      host.pressureEnemyId = enemyId;
      host.prepareCombatSounds();
    }
    return true;
  }

  canSpawnPressureEnemy(): boolean {
    return !this.host.closed && !this.host.defeated && !!this.host.movement && this.pressureEnemyCount() < this.pressureMaxEnemies();
  }

  spawnPressureEnemy(enemyId = PRESSURE_ENEMY_ID, initialPoint?: { x: number; y: number }): boolean {
    const host = this.host;
    if (host.closed || host.defeated || !host.movement) return false;
    if (this.pressureEnemyCount() >= this.pressureMaxEnemies()) return false;
    const definition = host.app.battleCatalog.enemies.find(enemy => enemy.id === enemyId);
    const collision = definition?.actor.collision;
    if (!definition || !collision) return false;
    const center = host.movement.position(host.controlledVisual);
    const overrideHealth = this.pressureEnemyMaxHealth();
    for (let attempt = 0; attempt < PRESSURE_SPAWN_ATTEMPTS; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const distance = PRESSURE_SPAWN_MIN_DISTANCE + Math.random() * (PRESSURE_SPAWN_MAX_DISTANCE - PRESSURE_SPAWN_MIN_DISTANCE);
      const point =
        attempt === 0 && initialPoint ? initialPoint : { x: center.x + Math.cos(angle) * distance, y: center.y + Math.sin(angle) * distance };
      if (!host.movement.navigation.canPlaceBody({ collision }, point)) continue;
      const placed = host.roster.placeEnemy(enemyId, point.x, point.y);
      if (overrideHealth !== undefined) host.roster.setEnemyMaxHealthOverride(placed.key, overrideHealth, definition);
      const enemy = this.buildEnemy(placed, definition);
      host.arena.push(enemy);
      refreshCombatActors(host.arena);
      return true;
    }
    return false;
  }

  pressureEnemyCount(): number {
    return this.host.arena.filter(enemy => !enemy.summonedBy && !this.host.pendingDefeats.has(enemy.key)).length;
  }

  applyPressureSettings(options: { applyHealth?: boolean } = {}): void {
    const host = this.host;
    if (host.closed) return;
    const limit = this.pressureMaxEnemies();
    const live = host.arena.filter(enemy => !enemy.summonedBy && !host.pendingDefeats.has(enemy.key));
    if (live.length > limit) {
      for (const enemy of live.slice(limit)) this.removeEnemy(enemy.key);
    }
    if (options.applyHealth) {
      const overrideHealth = this.pressureEnemyMaxHealth();
      for (const enemy of host.arena) {
        if (enemy.summonedBy || host.pendingDefeats.has(enemy.key)) continue;
        host.roster.setEnemyMaxHealthOverride(enemy.key, overrideHealth, enemy.definition);
        host.stats.resourceCapacityInputs(enemy.key);
      }
      host.scene.refreshCombatTarget();
    }
  }

  reviveFallenForPressure(): void {
    const host = this.host;
    const ids = host.app.session.party?.activeIds ?? ['player'];
    for (const id of ids) {
      if ((host.memberOf(id)?.player.health ?? 0) > 0) continue;
      host.scene.reviveMember(id);
    }
  }
}
