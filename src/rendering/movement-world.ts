import Phaser from 'phaser';
import { NavigationWorld, blocksActor, mirroredCollision, type NavigationFaction, type NavigationShape, type Placement } from '../domain/navigation-world.ts';
import { placementBlocksLineOfAttack, type GameRectangle, type Point } from '../domain/navigation.ts';
import type { CharacterVisual } from './characters.ts';
import { CHARACTER_FOOT_DEPTH_OFFSET } from './depths.ts';
import { DEFAULT_FOOT_COLLISION, movementBodyClass, type MovementBody } from './arcade-movement.ts';
import { WalkRoute } from '../domain/walk-route.ts';
import { MovementInterpolation } from './movement-interpolation.ts';
import { arcadeWorldElapsed } from './phaser-internals.ts';

const Body = movementBodyClass(Phaser.Physics.Arcade.Body);
const CORRECTION_HISTORY_LIMIT = 8;
const SETTLE_ATTEMPTS = 4;
interface Registration {
  visual: CharacterVisual; body: MovementBody; actor: Placement['actor']; ghost: { value: boolean };
  positionInto(out: Point): Point; unregister(): void; destroy(): void;
}

/** 每个场景持有一个移动世界，所有人物共享同一个持久碰撞关系。 */
export class MovementWorld {
  readonly navigation: NavigationWorld;
  private readonly scene: Phaser.Scene;
  private readonly group: Phaser.GameObjects.Group;
  private readonly collider: Phaser.Physics.Arcade.Collider;
  private readonly registrations = new Map<CharacterVisual, Registration>();
  private readonly bodyRegistrations = new WeakMap<object, Registration>();
  private readonly movableRegistrations = new Set<Registration>();
  private readonly temporaryRegistrations = new Set<Registration>();
  private readonly interpolation = new MovementInterpolation();
  private readonly corrections: { id: string; from: Point; to: Point }[] = [];
  get terrainCorrections(): readonly { id: string; from: Point; to: Point }[] { return this.corrections; }
  setNoclip(visual: CharacterVisual, enabled: boolean): void {
    const reg = this.registrations.get(visual);
    if (reg) {
      reg.body.noclip = enabled;
      reg.ghost.value = enabled;
    }
  }
  constructor(scene: Phaser.Scene, navigation: NavigationWorld) {
    this.scene = scene; this.navigation = navigation;
    // 同一场景换幕或换图会新建移动世界，但物理世界仍在计时；接上它已有的帧余量，高刷屏插值才不会从 0 起步被钳平。
    this.interpolation.alignToWorld(arcadeWorldElapsed(scene.physics.world));
    this.group = scene.add.group();
    this.collider = scene.physics.add.collider(this.group, this.group, undefined, (a, b) => {
      const first = 'body' in a ? a.body : a, second = 'body' in b ? b.body : b;
      const firstActor = first ? this.bodyRegistrations.get(first)?.actor : undefined;
      const secondActor = second ? this.bodyRegistrations.get(second)?.actor : undefined;
      if (!firstActor || !secondActor) return false;
      if (firstActor.ghost?.() || secondActor.ghost?.()) return false;
      return firstActor.enabled() && !!firstActor.shape().collision && secondActor.enabled() && !!secondActor.shape().collision
        && blocksActor(firstActor, secondActor);
    });
    scene.physics.world.on('worldstep', this.settleStep, this);
    scene.events.on(Phaser.Scenes.Events.PRE_UPDATE, this.beginFrame, this);
    scene.events.on(Phaser.Scenes.Events.POST_UPDATE, this.syncDepth, this);
    scene.events.on(Phaser.Scenes.Events.PRE_RENDER, this.renderPositions, this);
    scene.events.on(Phaser.Scenes.Events.RENDER, this.restorePositions, this);
  }
  register(visual: CharacterVisual, movable = true, terrainRecovery = movable, faction?: NavigationFaction): MovementBody {
    const current = this.registrations.get(visual);
    if (current) {
      current.actor.faction = faction ? () => faction : undefined;
      current.body.setMovable(movable, terrainRecovery); current.body.setImmovable(!movable);
      if (movable) {
        if (!this.movableRegistrations.has(current)) {
          const wasTemporary = this.temporaryRegistrations.delete(current);
          this.movableRegistrations.add(current);
          if (!wasTemporary) this.startSampling(current);
        }
      } else {
        const wasMovable = this.movableRegistrations.delete(current);
        const wasTemporary = this.temporaryRegistrations.delete(current);
        if (current.body.hasIntention) {
          this.temporaryRegistrations.add(current);
          if (!wasMovable && !wasTemporary) this.startSampling(current);
        } else {
          if (wasMovable || wasTemporary) this.interpolation.remove(visual.container);
          this.writeDepth(visual);
        }
      }
      this.navigation.refreshActor(current.actor); return current.body;
    }
    const body = new Body(this.scene.physics.world, visual.container);
    visual.container.body = body;
    const ghost = { value: false };
    let shapeSource: GameRectangle | undefined, shapeFlip: boolean | undefined, shapeKey: readonly number[] | undefined, shapeValue: NavigationShape | undefined;
    const currentShape = (): NavigationShape => {
      const source = visual.actor.collision, flip = visual.entity.flip;
      if (shapeValue && source === shapeSource && flip === shapeFlip
        && (!source || source.x === shapeKey![0] && source.y === shapeKey![1] && source.width === shapeKey![2] && source.height === shapeKey![3]))
        return shapeValue;
      shapeSource = source; shapeFlip = flip; shapeKey = source ? [source.x, source.y, source.width, source.height] : [];
      return shapeValue = { collision: mirroredCollision(source, flip) };
    };
    const actor = {
      shape: currentShape,
      position: () => body.footPosition(),
      positionInto: (out: Point) => body.footPositionInto(out),
      enabled: () => body.enable && visual.container.active && visual.container.visible,
      faction: faction ? () => faction : undefined,
      ghost: () => ghost.value,
      strictTerrain: () => body.recoversTerrain,
      content: () => body.contentActor,
      blocksLineOfAttack: () => body.contentActor && placementBlocksLineOfAttack(visual.actor, visual.entity),
    };
    body.initialize(this.navigation, actor, movable, terrainRecovery);
    body.setSize(DEFAULT_FOOT_COLLISION.width, DEFAULT_FOOT_COLLISION.height, false)
      .setOffset(DEFAULT_FOOT_COLLISION.x, DEFAULT_FOOT_COLLISION.y);
    body.updateFromGameObject();
    body.shape(actor.shape()); body.setImmovable(!movable);
    const unregister = this.navigation.register(actor);
    const destroy = () => this.remove(visual);
    const positionInto = (out: Point) => body.footPositionInto(out);
    const registration = { visual, body, actor, ghost, positionInto, unregister, destroy };
    this.registrations.set(visual, registration); this.bodyRegistrations.set(body, registration);
    if (movable) {
      this.movableRegistrations.add(registration);
      this.startSampling(registration);
    } else this.writeDepth(visual);
    this.scene.physics.world.add(body); this.group.add(visual.container);
    visual.container.once('destroy', destroy);
    return body;
  }
  actor(visual: CharacterVisual): Placement['actor'] { const r = this.registrations.get(visual); if (!r) throw new Error('人物未接入移动世界'); return r.actor; }
  private visualOf(actor: Placement['actor']): CharacterVisual {
    for (const [visual, registration] of this.registrations) if (registration.actor === actor) return visual;
    throw new Error('让位角色未接入移动世界');
  }
  body(visual: CharacterVisual): MovementBody { return this.registrations.get(visual)!.body; }
  refreshShape(visual: CharacterVisual): void {
    this.restorePositions();
    this.body(visual).shape(this.actor(visual).shape()); this.interpolation.reset(visual.container);
    this.navigation.refreshActor(this.actor(visual));
  }
  setEnabled(visual: CharacterVisual, enabled: boolean): void {
    const body = this.body(visual), changed = body.enable !== enabled;
    if (!enabled) this.stop(visual);
    body.enable = enabled;
    if (changed) this.interpolation.reset(visual.container);
  }
  /** 演出走位：开启后不与其他人或机关发生物理碰撞，寻路也只按地形。 */
  setGhost(visual: CharacterVisual, ghost: boolean): void {
    const registration = this.registrations.get(visual);
    if (registration) registration.ghost.value = ghost;
  }
  setPaused(visual: CharacterVisual, paused: boolean): void { this.body(visual).setPaused(paused); }
  stop(visual: CharacterVisual): void {
    const registration = this.registrations.get(visual);
    if (!registration) return;
    registration.body.halt();
    if (this.movableRegistrations.has(registration)) return;
    if (this.temporaryRegistrations.delete(registration)) {
      this.interpolation.remove(visual.container);
      this.navigation.refreshActor(registration.actor);
      this.writeDepth(visual);
    }
  }
  private trackIntention(visual: CharacterVisual): Registration {
    const registration = this.registrations.get(visual);
    if (!registration) throw new Error('人物未接入移动世界');
    if (!this.movableRegistrations.has(registration) && !this.temporaryRegistrations.has(registration)) {
      this.temporaryRegistrations.add(registration);
      this.startSampling(registration);
    }
    return registration;
  }
  private startSampling(registration: Registration): void {
    this.interpolation.register(registration.visual.container, registration.actor.position, registration.actor.enabled, registration.positionInto);
    this.writeDepth(registration.visual);
  }
  position(visual: CharacterVisual): Point { return this.body(visual).footPosition(); }
  displayPosition(visual: CharacterVisual): Point { return this.interpolation.position(visual.container); }
  drive(visual: CharacterVisual, axis: Point, speed: number): void { this.trackIntention(visual).body.drive(axis, speed); }
  toward(visual: CharacterVisual, point: Point, speed: number): void { this.trackIntention(visual).body.toward(point, speed); }
  followPath(visual: CharacterVisual, nextWaypoint: () => Point | undefined, speed: number): void {
    this.trackIntention(visual).body.walk({ next: nextWaypoint }, speed);
  }
  walkTo(visual: CharacterVisual, point: Point, speed: number): WalkRoute {
    const route = new WalkRoute(this.navigation, this.actor(visual), point, speed);
    this.trackIntention(visual).body.walk(route, speed); return route;
  }
  canStand(visual: CharacterVisual, point: Point): boolean { return this.navigation.canStand(this.actor(visual), point); }
  /** 移动体诊断：暂停、固定、速度、脚点与当前意图（走路/被驱赶/追目标）。 */
  state(visual: CharacterVisual): ReturnType<MovementBody['describe']> | undefined {
    return this.registrations.get(visual)?.body.describe();
  }
  placeContent(visual: CharacterVisual, position: Point, enabled: boolean): void {
    this.restorePositions();
    this.stop(visual);
    this.body(visual).reset(position.x, position.y);
    this.body(visual).updateFromGameObject();
    this.navigation.refreshActor(this.actor(visual));
    visual.container.setVisible(enabled);
    this.setEnabled(visual, enabled);
    this.interpolation.reset(visual.container);
    visual.container.setDepth(position.y + CHARACTER_FOOT_DEPTH_OFFSET);
  }
  placeAll(placements: { visual: CharacterVisual; position: Point; enabled?: boolean }[], options: { evictOccupied?: boolean; displaceable?: readonly CharacterVisual[] } = {}): void {
    this.restorePositions();
    let settled = placements;
    if (options.evictOccupied || options.displaceable?.length) {
      const queries = placements.map(p => ({ actor: this.actor(p.visual), position: p.position, enabled: p.enabled }));
      const displaceable = new Set((options.displaceable ?? []).map(visual => this.actor(visual)));
      const merged = new Map(settled.map(p => [p.visual, p]));
      for (const e of this.navigation.evictionsFor(queries, displaceable)) merged.set(this.visualOf(e.actor), { visual: this.visualOf(e.actor), position: e.position, enabled: e.enabled });
      settled = [...merged.values()];
    }
    let queries = settled.map(p => ({ actor: this.actor(p.visual), position: p.position, enabled: p.enabled }));
    const corrected = settled.map((p, index) => {
      const actor = queries[index]!.actor, strict = actor.strictTerrain?.() === true;
      const current = actor.position();
      if (!strict && current.x === p.position.x && current.y === p.position.y) return p;
      const valid = strict
        ? this.navigation.terrainFree(p.position) && this.navigation.canPlaceBody(actor.shape(), p.position, actor, queries)
        : this.navigation.canPlace(actor.shape(), p.position, actor, queries);
      if (valid) return p;
      const landing = strict
        ? this.navigation.nearestSettledBody(actor.shape(), p.position, actor, queries)
        : this.navigation.nearest(actor.shape(), p.position, actor, queries);
      if (!landing) {
        globalThis.storyDiagnostics?.record('placement-blocked', {
          map: this.navigation.name, actor: p.visual.entity.id, from: { ...p.position }, reason: strict ? 'no-settled-body' : 'no-standable'
        });
        return p;
      }
      this.corrections.push({ id: p.visual.entity.id, from: { ...p.position }, to: { ...landing } });
      if (this.corrections.length > CORRECTION_HISTORY_LIMIT) this.corrections.shift();
      return { ...p, position: landing };
    });
    if (corrected.some((p, index) => p !== settled[index])) {
      settled = corrected; queries = settled.map(p => ({ actor: this.actor(p.visual), position: p.position, enabled: p.enabled }));
    }
    for (let attempt = 0; attempt < SETTLE_ATTEMPTS && !this.navigation.canSettleAll(queries); attempt++) {
      let changed = false;
      for (let index = 0; index < settled.length; index++) {
        if (this.navigation.canSettleAll([queries[index]!])) continue;
        const placement = settled[index]!, actor = queries[index]!.actor;
        const strict = actor.strictTerrain?.() === true;
        let landing: Point | undefined;
        try {
          landing = strict
            ? this.navigation.nearestSettledBody(actor.shape(), placement.position, actor, queries)
            : this.navigation.nearest(actor.shape(), placement.position, actor, queries);
        } catch { landing = undefined; }
        if (!landing || (landing.x === placement.position.x && landing.y === placement.position.y)) continue;
        settled[index] = { ...placement, position: landing };
        queries[index] = { actor, position: landing, enabled: placement.enabled };
        this.corrections.push({ id: placement.visual.entity.id, from: { ...placement.position }, to: { ...landing } });
        if (this.corrections.length > CORRECTION_HISTORY_LIMIT) this.corrections.shift();
        changed = true;
      }
      if (!changed) break;
    }
    if (!this.navigation.canSettleAll(queries)) {
      const blocked = settled.filter((_entry, index) => !this.navigation.canSettleAll([queries[index]!]))
        .map(p => ({ actor: p.visual.entity.id, position: { ...p.position }, enabled: p.enabled }));
      globalThis.storyDiagnostics?.record('placement-blocked', {
        map: this.navigation.name, reason: 'settle-check', blocked
      });
    }
    for (const p of settled) {
      this.stop(p.visual); this.body(p.visual).reset(p.position.x, p.position.y); this.body(p.visual).updateFromGameObject();
      this.navigation.refreshActor(this.actor(p.visual));
      if (p.enabled !== undefined) { p.visual.container.setVisible(p.enabled); this.setEnabled(p.visual, p.enabled); }
      this.interpolation.reset(p.visual.container);
      p.visual.container.setDepth(p.position.y + CHARACTER_FOOT_DEPTH_OFFSET);
    }
  }
  place(visual: CharacterVisual, position: Point): void { this.placeAll([{ visual, position, enabled: visual.container.visible }]); }
  /**
   * 被内容机关压住时，把队伍单位搬到最近的、整盒不压地形也不压任何角色的落点。
   * 返回前后位置供 GM 诊断；没有压住或找不到落点时不移动。
   */
  recoverContent(visual: CharacterVisual): { from: Point; to: Point } | undefined {
    const registration = this.registrations.get(visual);
    if (!registration || !registration.body.recoversTerrain) return undefined;
    const actor = registration.actor, shape = actor.shape(), from = actor.position();
    if (!this.navigation.blockedByContent(shape, from, actor)) return undefined;
    const landing = this.navigation.nearestBody(shape, from, actor)
      ?? this.navigation.nearestReachableBody(shape, from, undefined, actor);
    if (!landing) return undefined;
    this.place(visual, landing);
    return { from: { ...from }, to: { ...landing } };
  }
  remove(visual: CharacterVisual): void {
    const r = this.registrations.get(visual); if (!r) return;
    this.movableRegistrations.delete(r);
    this.temporaryRegistrations.delete(r);
    this.interpolation.remove(visual.container);
    this.registrations.delete(visual); this.bodyRegistrations.delete(r.body); r.unregister(); visual.container.off('destroy', r.destroy);
    if (this.group.scene) this.group.remove(visual.container);
    r.body.halt(); r.body.destroy(); visual.container.body = null;
  }
  private beginFrame(_time: number, delta: number): void {
    const world = this.scene.physics.world;
    if (!world.isPaused && world.bodies.size) this.interpolation.beginFrame(delta);
  }
  private settleStep(delta: number): void {
    for (const r of this.registrations.values()) if (r.actor.enabled()) r.body.settleStep();
    this.interpolation.completeStep(delta * 1000 * this.scene.physics.world.timeScale);
  }
  /** 物理暂停时没有新步进，插值坐标不会变化；只保留 restore，避免把容器留在临时坐标。 */
  private renderPositions(): void { if (!this.scene.physics.world.isPaused) this.interpolation.apply(); }
  private restorePositions(): void { this.interpolation.restore(); }
  private syncDepth(): void {
    if (this.scene.physics.world.isPaused) return;
    for (const registration of this.movableRegistrations) this.writeDepth(registration.visual);
    for (const registration of this.temporaryRegistrations) this.writeDepth(registration.visual);
  }
  private writeDepth(visual: CharacterVisual): void {
    if (!visual.container.active) return;
    const depth = visual.container.y + CHARACTER_FOOT_DEPTH_OFFSET;
    // Phaser 的 setDepth 每次都会把 display list 标脏并重排；值没变就别写。
    if (visual.container.depth !== depth) visual.container.setDepth(depth);
  }
  destroy(): void {
    this.interpolation.destroy();
    this.scene.physics.world?.off('worldstep', this.settleStep, this);
    this.scene.events.off(Phaser.Scenes.Events.PRE_UPDATE, this.beginFrame, this);
    this.scene.events.off(Phaser.Scenes.Events.POST_UPDATE, this.syncDepth, this);
    this.scene.events.off(Phaser.Scenes.Events.PRE_RENDER, this.renderPositions, this);
    this.scene.events.off(Phaser.Scenes.Events.RENDER, this.restorePositions, this);
    this.collider.destroy();
    for (const visual of [...this.registrations.keys()]) this.remove(visual);
    this.group.destroy();
  }
}
