import { SCENE_KEYS } from '../application/scene-keys.ts';
import Phaser from 'phaser';
import type { StoryContext } from '../application/ports.ts';
import type { AssetLease } from '../application/assets.ts';
import type { ActorDefinition, ClipName, WorldMap } from '../domain/content.ts';
import type { EquipmentSlot } from '../domain/items.ts';
import type { SceneActorState } from '../domain/scene-snapshot.ts';
import { validateStoryStageSnapshot, type StoryCurtain, type StoryStageSnapshot } from '../domain/story-performance.ts';
import { assertScenePlan, planScene } from '../domain/scene-plan.ts';
import { NavigationWorld } from '../domain/navigation-world.ts';
import { MovementWorld } from '../rendering/movement-world.ts';
import { learnedSkillIds } from '../domain/skill-configuration.ts';
import { mergeAppearances } from '../rendering/appearance-ownership.ts';
import { characterAssets, type CharacterVisual } from '../rendering/characters.ts';
import { effectAssets } from '../rendering/effects.ts';
import { characterSceneClips } from '../rendering/combat-asset-descriptors.ts';
import { loadSceneAssets, type PendingAsset } from '../rendering/scene-assets.ts';
import { drawStoryCharacters, drawStoryMap } from '../rendering/story-map-view.ts';
import { mapSurfaceAssets } from '../rendering/map-layers.ts';
import { createMapWeather, type MapWeatherHandle } from '../rendering/map-weather.ts';
import { displaySettings } from '../application/display-settings.ts';
import { worldZoom } from '../ui/viewport.ts';
import type { Outfit } from '../rendering/outfit-pool.ts';
import { Wardrobe } from '../rendering/wardrobe.ts';

/** 舞台画出地图后用来盖住下方正式世界的底色；与 WorldScene 相机底色一致（world-scene.ts:171）。 */
export const STAGE_BACKDROP_COLOR = '#000000';
export const STAGE_TRANSPARENT_COLOR = 'rgba(0,0,0,0)';

function resolveMemberWardrobeInput(
  app: StoryContext,
  memberId: string,
  fallbackBase?: ActorDefinition,
): {
  base: ActorDefinition;
  equipment: Partial<Record<EquipmentSlot, string>>;
  classId?: string;
  learnedSkills?: ReadonlySet<string>;
} | undefined {
  if (!app.session?.bag) return undefined;
  const member = memberId === 'player' ? undefined : app.session.party?.get(memberId);
  const character = memberId === 'player' ? app.session.character : undefined;
  if (memberId !== 'player' && !member) return undefined;
  const base = character?.appearance ?? (member ? app.world.actors[member.definition.actor] : fallbackBase);
  if (!base) return undefined;
  const bag = app.session.bag;
  const equipment = member ? bag.equipmentItems(bag.equipmentFor(memberId)) : bag.equipmentItems();
  const classId = character?.classId ?? member?.classId;
  const skills = character ? app.session.skills : member?.skills;
  const learnedSkills = classId && app.battleCatalog ? learnedSkillIds(app.battleCatalog, classId, skills) : undefined;
  return { base, equipment, classId, learnedSkills };
}

/** 独立演出世界：正式地图的访问记录、战斗和摆放点均由 WorldScene 保留。 */
export class StoryStageScene extends Phaser.Scene {
  readonly app: StoryContext;
  map?: WorldMap;
  player?: CharacterVisual;
  readonly characters = new Map<string, CharacterVisual>();
  movement?: MovementWorld;
  private lease?: AssetLease;
  private readonly actorLeases = new Set<AssetLease>();
  private readonly preparedAssetKeys = new Set<string>();
  private clearMap?: () => void;
  private mapWeather?: MapWeatherHandle;
  private unsubscribeWeather?: () => void;
  private revision = 0;
  /** 舞台是否已经用不透明底色完全盖住正式世界。 */
  private covered = false;
  private readonly wardrobes = new Map<string, Wardrobe>();
  private readonly memberOutfits = new Map<string, Outfit>();
  private readonly actorMembers = new Map<string, string>();
  private earlyCurtain?: Phaser.GameObjects.Rectangle;
  constructor(app: StoryContext) {
    super({ key: SCENE_KEYS.storyStage, physics: { default: 'arcade', arcade: { gravity: { x: 0, y: 0 }, debug: false } } });
    this.app = app;
  }
  create(options?: { signal?: AbortSignal; onReady?: () => void; onError?: (error: unknown) => void; initialCurtain?: StoryCurtain }): void {
    // 等待舞台启动的调用方靠 onReady 结算；启动中途失败或就绪前关闭也必须结算，
    // 否则收尾会一直等一个永远不会来的 CREATE。
    let ready = false;
    const fail = (error: unknown) => { if (!ready) options?.onError?.(error); };
    try {
      // 首幕/淡入阶段舞台还没有地图，保持透明让正式世界可见；
      // 第一次成功画出舞台地图后由 showStage 切换为不透明。
      this.setWorldCovered(false);
      this.input.enabled = false;
      if (options?.initialCurtain && !options.signal?.aborted) this.showInitialCurtain(options.initialCurtain);
      this.scale.on('resize', this.resizeView, this);
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
        this.revision++;
        this.scale.off('resize', this.resizeView, this);
        this.releaseStage();
        this.wardrobes.clear();
        this.memberOutfits.clear();
        fail(new Error('剧情舞台在就绪前关闭'));
      });
      this.events.once(Phaser.Scenes.Events.CREATE, () => {
        ready = true;
        options?.onReady?.();
      });
    } catch (error) {
      fail(error);
      throw error;
    }
  }
  showInitialCurtain(curtain: StoryCurtain): void {
    this.clearEarlyCurtain();
    this.earlyCurtain = this.add.rectangle(-this.scale.width, -this.scale.height, this.scale.width * 3, this.scale.height * 3, curtain.color)
      .setOrigin(0).setScrollFactor(0).setDepth(20001).setAlpha(curtain.opacity);
  }
  clearEarlyCurtain(): void { this.earlyCurtain?.destroy(); this.earlyCurtain = undefined; }
  /**
   * 舞台一旦有自己的地图，就用不透明相机底色完全盖住下方仍在渲染的正式世界。
   * 还没画舞台地图（首幕淡入/lead-in）时保持透明，让玩家仍能看到世界。
   *
   * 相机背景先于本场景所有对象铺满整个视口，所以地图比视口小时四周显示黑边，
   * 而不是透出下面的旧地图。场景 SHUTDOWN 时 CameraManager 可能已经销毁主相机，
   * 这里用可选链避免清理路径抛错。
   */
  private setWorldCovered(covered: boolean): void {
    this.covered = covered;
    this.cameras?.main?.setBackgroundColor(covered ? STAGE_BACKDROP_COLOR : STAGE_TRANSPARENT_COLOR);
    // 正式世界保留 RUNNING（Loader 和 scene.restart 都要用），只停掉看不见的更新和绘制。
    const world = this.scene?.get?.(SCENE_KEYS.world) as { setStageOccluded?(value: boolean): void } | undefined;
    world?.setStageOccluded?.(covered);
  }
  /** 舞台画面是否已经完全不透明地盖住正式世界。 */
  get worldCovered(): boolean { return this.covered; }
  /**
   * 战斗中的敌人快照只带战斗外观，可能缺少剧情姿态（例如 `demon-lord-attack`）。
   * 舞台优先用剧情外观绘制敌人；剧情外观缺失时使用快照或战斗目录里的外观。
   * 玩家、队员和手写演员仍按原来的顺序选外观。
   */
  appearanceFor(actor: SceneActorState, stage: StoryStageSnapshot, playerAppearance?: ActorDefinition): ActorDefinition | undefined {
    const storyAppearance = () => this.app.world.actors[this.app.session.storyWorld.actorAppearance(actor.actor)];
    if (this.isWorldEnemy(actor, stage)) return storyAppearance() ?? actor.appearance
      ?? this.app.battleCatalog.enemies.find(enemy => enemy.id === actor.enemyId)?.actor;
    return actor.appearance ?? (actor.id === 'player' ? playerAppearance : undefined) ?? storyAppearance();
  }
  private isWorldEnemy(actor: SceneActorState, stage: StoryStageSnapshot): boolean {
    if (actor.enemyId || actor.enemyKey) return true;
    const aliases = new Set(stage.bindings.filter(([, id]) => id === actor.id).map(([alias]) => alias));
    return stage.cast.some(member => member.binding === 'world' && aliases.has(member.id)
      && (!!member.enemyId || member.actor.startsWith('enemy-')));
  }
  private createMemberWardrobe(): Wardrobe {
    return new Wardrobe(
      this,
      this.app.wardrobe,
      this.app.items,
      (ids, signal) => this.app.content.wardrobePoses(ids, signal),
      this.app.outfits,
    );
  }
  /** 新地图加载完成前保留上一幅画面；迟到的加载只释放自己的租约。 */
  async showStage(stage: StoryStageSnapshot, signal: AbortSignal, playerAppearance?: ActorDefinition): Promise<void> {
    signal.throwIfAborted(); validateStoryStageSnapshot(stage);
    const plan = planScene(stage.scene, stage.bindings); assertScenePlan(plan);
    const actors = plan.actors.map(entry => entry.actor);
    const revision = ++this.revision;
    const reference = this.app.world.maps.find(map => map.id === stage.map);
    if (!reference) throw new Error('这片区域的资源尚未准备好');
    const map = this.map?.id === stage.map ? this.map : await this.app.content.map(reference.file, signal);
    signal.throwIfAborted();
    const appearances = new Map<string, ActorDefinition>();
    const needed: PendingAsset[] = [...mapSurfaceAssets(map, this.app.world.props)];
    for (const actor of actors) {
      const appearance = this.appearanceFor(actor, stage, playerAppearance);
      if (!appearance) throw new Error('角色资源缺失：' + actor.actor);
      appearances.set(actor.id, appearance);
      const memberId = actor.id === 'player' ? 'player' : actor.memberId;
      const usesWardrobe = !!memberId && !!this.app.wardrobe && !!resolveMemberWardrobeInput(this.app, memberId);
      if (!usesWardrobe) needed.push(...characterAssets(appearance, characterSceneClips(appearance, actor.clip)));
    }
    needed.push(...this.app.wardrobe.textures.map(texture => ({ kind: 'image' as const, ...texture })));
    const lease = await loadSceneAssets(this, needed, { lifetime: 'manual', signal });
    const guard = () => {
      signal.throwIfAborted();
      if (revision !== this.revision || !this.sys.isActive()) throw new DOMException('演出舞台已更新', 'AbortError');
    };
    const outfits: { actorId: string; memberId: string; wardrobe: Wardrobe; outfit: Outfit }[] = [];
    const createdWardrobes = new Map<string, Wardrobe>();
    let nextLayers: (() => void) | undefined;
    let nextWeather: MapWeatherHandle | undefined;
    let nextMovement: MovementWorld | undefined;
    let nextCharacters = new Map<string, CharacterVisual>();
    try {
      guard();
      for (const actor of actors) {
        const memberId = actor.id === 'player' ? 'player' : actor.memberId;
        if (!memberId || !this.app.wardrobe) continue;
        const input = resolveMemberWardrobeInput(this.app, memberId);
        if (!input) continue;
        let wardrobe = createdWardrobes.get(memberId) ?? this.wardrobes.get(memberId);
        if (!wardrobe) {
          wardrobe = this.createMemberWardrobe();
          createdWardrobes.set(memberId, wardrobe);
        }
        const townPose = actor.townPose ?? map.townPose;
        const outfit = await wardrobe.prepare(input.base, input.equipment, input.classId, {
          signal,
          learnedSkills: input.learnedSkills,
          townPose,
        });
        guard();
        let resolvedActor = outfit.actor;
        if (actor.clip && !resolvedActor.clips[actor.clip] && this.app.wardrobe.storyPoses?.[actor.clip]) {
          const extra = await wardrobe.prepare(input.base, input.equipment, input.classId, {
            signal,
            townPose,
            storyClips: [actor.clip],
            clipNames: [actor.clip],
            supplementFor: outfit,
          });
          guard();
          resolvedActor = mergeAppearances(resolvedActor, extra.actor);
        }
        appearances.set(actor.id, resolvedActor);
        outfits.push({ actorId: actor.id, memberId, wardrobe, outfit });
      }
      nextLayers = drawStoryMap(this, map);
      nextWeather = createMapWeather(this, map, { enabled: displaySettings.weather });
      nextMovement = new MovementWorld(this, new NavigationWorld(map));
      nextCharacters = drawStoryCharacters(this, actors, appearances);
      const bound = new Set(stage.bindings.map(([, id]) => id));
      for (const actor of actors) {
        const visual = nextCharacters.get(actor.id)!;
        const controlled = bound.has(actor.id);
        nextMovement.register(visual, controlled, false, actor.id === 'player' || actor.memberId || actor.summonedBy ? 'party' : undefined);
        nextMovement.setGhost(visual, controlled);
        nextMovement.setEnabled(visual, actor.visible && !actor.unpositioned);
      }
      guard();
    } catch (error) {
      nextMovement?.destroy();
      for (const visual of nextCharacters.values()) if (visual.container.scene) visual.container.destroy();
      nextWeather?.destroy();
      nextLayers?.();
      for (const [id, wardrobe] of createdWardrobes) {
        wardrobe.destroy();
        if (this.wardrobes.get(id) === wardrobe) this.wardrobes.delete(id);
      }
      lease.release(); throw error;
    }
    this.releaseStage(true);
    this.lease = lease; this.map = map; this.clearMap = nextLayers; this.mapWeather = nextWeather;
    if (map.weather?.length) {
      this.unsubscribeWeather = displaySettings.subscribeWeather(enabled => this.mapWeather?.setEnabled(enabled));
    }
    this.movement = nextMovement;
    for (const [id, visual] of nextCharacters) this.characters.set(id, visual);
    this.player = this.characters.get('player');
    for (const [id, wardrobe] of createdWardrobes) this.wardrobes.set(id, wardrobe);
    for (const { actorId, memberId, wardrobe, outfit } of outfits) {
      wardrobe.activate(outfit);
      this.memberOutfits.set(memberId, outfit);
      this.actorMembers.set(actorId, memberId);
    }
    this.resizeView(); this.cameras.main.centerOn(stage.x, stage.y);
    this.setWorldCovered(true);
    this.app.audio?.enterMap(stage.map);
  }
  resizeView(): void {
    if (!this.map) return;
    const camera = this.cameras.main, zoom = worldZoom(this);
    camera.setZoom(zoom).setRoundPixels(true);
    const width = Math.max(this.map.width, this.scale.width / zoom), height = Math.max(this.map.height, this.scale.height / zoom);
    camera.setBounds((this.map.width - width) / 2, (this.map.height - height) / 2, width, height);
  }
  /** 无演员声明的物件动作按需准备贴图，租约跟随当前舞台释放。 */
  async prepareActorAssets(actorId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const revision = this.revision;
    const actors = [...new Set([actorId, this.app.session.storyWorld.actorAppearance(actorId)])]
      .map(id => this.app.world.actors[id]);
    if (actors.some(actor => !actor)) throw new Error('角色资源缺失：' + actorId);
    const needed = actors.flatMap(actor => characterAssets(actor, characterSceneClips(actor)));
    await this.prepareAssets(needed, signal, revision);
  }
  async prepareClipAssets(actor: ActorDefinition, clip: ClipName, signal: AbortSignal): Promise<void> {
    await this.prepareAssets(characterAssets(actor, [clip]), signal, this.revision);
  }
  async prepareActorClip(actorId: string, clip: ClipName, signal: AbortSignal): Promise<void> {
    const visual = this.characters.get(actorId);
    if (!visual) return;
    const memberId = this.actorMembers.get(actorId);
    if (memberId && !visual.actor.clips[clip] && this.app.wardrobe?.storyPoses?.[clip]) {
      const revision = this.revision;
      const input = resolveMemberWardrobeInput(this.app, memberId);
      const wardrobe = this.wardrobes.get(memberId);
      const mainOutfit = this.memberOutfits.get(memberId);
      if (input && wardrobe && mainOutfit) {
        await this.prepareAssets(
          this.app.wardrobe.textures.map(texture => ({ kind: 'image' as const, ...texture })),
          signal,
          revision,
        );
        const extra = await wardrobe.prepare(input.base, input.equipment, input.classId, {
          signal,
          storyClips: [clip],
          clipNames: [clip],
          supplementFor: mainOutfit,
        });
        if (signal.aborted || revision !== this.revision || !this.sys.isActive()) {
          signal.throwIfAborted();
          throw new DOMException('演出舞台已更新', 'AbortError');
        }
        if (this.characters.get(actorId) === visual && !visual.actor.clips[clip]) {
          visual.actor = mergeAppearances(visual.actor, extra.actor);
        }
        return;
      }
    }
    await this.prepareClipAssets(visual.actor, clip, signal);
  }
  async prepareEffectAssets(name: string, signal: AbortSignal): Promise<void> {
    const effect = this.app.world.storyEffects?.[name];
    if (!effect) throw new Error('剧情特效缺失：' + name);
    await this.prepareAssets(effectAssets({ [name]: effect }), signal, this.revision);
  }
  private async prepareAssets(needed: PendingAsset[], signal: AbortSignal, revision: number): Promise<void> {
    signal.throwIfAborted();
    needed = needed.filter(asset => !this.preparedAssetKeys.has(asset.key));
    if (!needed.length) return;
    const lease = await loadSceneAssets(this, needed, { lifetime: 'manual', signal });
    if (signal.aborted || revision !== this.revision || !this.sys.isActive()) {
      lease.release(); signal.throwIfAborted(); throw new DOMException('演出舞台已更新', 'AbortError');
    }
    this.actorLeases.add(lease);
    for (const asset of needed) this.preparedAssetKeys.add(asset.key);
  }
  /** 动作中新增对象只补对象，不重建地图、镜头或正在播放的动作。 */
  ensureActors(stage: StoryStageSnapshot): void {
    if (!this.movement || this.map?.id !== stage.map) throw new Error('演出对象与当前舞台地图不一致');
    const plan = planScene(stage.scene, stage.bindings); assertScenePlan(plan);
    const actors = plan.actors.map(entry => entry.actor);
    const bound = new Set(stage.bindings.map(([, id]) => id));
    const created = new Map<string, CharacterVisual>();
    try {
      for (const actor of actors) {
        const existing = this.characters.get(actor.id);
        const appearance = this.appearanceFor(actor, stage);
        const equipped = actor.id === 'player' || !!actor.memberId;
        if (existing && existing.entity.actor === actor.actor && (equipped || !appearance
          || existing.actor.id === appearance.id && JSON.stringify(existing.actor.clips) === JSON.stringify(appearance.clips))) continue;
        if (!appearance) throw new Error('角色资源缺失：' + actor.actor);
        const visual = drawStoryCharacters(this, [actor], new Map([[actor.id, appearance]])).get(actor.id)!;
        created.set(actor.id, visual);
        const controlled = bound.has(actor.id);
        this.movement.register(visual, controlled, false, equipped || actor.summonedBy ? 'party' : undefined);
        this.movement.setGhost(visual, controlled);
        this.movement.setEnabled(visual, actor.visible && !actor.unpositioned);
      }
    } catch (error) {
      for (const visual of created.values()) {
        this.movement.remove(visual);
        if (visual.container.scene) visual.container.destroy();
      }
      throw error;
    }
    const ids = new Set(actors.map(actor => actor.id));
    for (const [id, visual] of this.characters) if (!ids.has(id) || created.has(id)) {
      this.movement.remove(visual);
      if (visual.container.scene) visual.container.destroy();
      this.characters.delete(id);
    }
    for (const [id, visual] of created) this.characters.set(id, visual);
    this.player = this.characters.get('player');
    for (const actor of actors) {
      const visual = this.characters.get(actor.id)!;
      this.movement.register(visual, bound.has(actor.id), false, actor.id === 'player' || actor.memberId || actor.summonedBy ? 'party' : undefined);
      this.movement.setGhost(visual, bound.has(actor.id));
    }
  }
  /**
   * 只重合成一个演员的外观，保留地图、其他演员和正在播放的动作。
   * 城镇姿态这类只换站立/行走贴图的命令走这里，不重建整张舞台。
   */
  async refreshActorAppearance(actor: SceneActorState, stage: StoryStageSnapshot,
    playerAppearance: ActorDefinition | undefined, signal: AbortSignal): Promise<CharacterVisual | undefined> {
    const current = this.characters.get(actor.id), map = this.map, movement = this.movement;
    if (!current || !map || !movement || map.id !== stage.map) return undefined;
    const memberId = actor.id === 'player' ? 'player' : actor.memberId;
    if (!memberId) return undefined;
    const input = resolveMemberWardrobeInput(this.app, memberId, playerAppearance);
    if (!input) return undefined;
    let wardrobe = this.wardrobes.get(memberId);
    if (!wardrobe) {
      if (!this.app.wardrobe) return undefined;
      wardrobe = new Wardrobe(
        this,
        this.app.wardrobe,
        this.app.items,
        (ids, s) => this.app.content.wardrobePoses(ids, s),
        this.app.outfits,
      );
      this.wardrobes.set(memberId, wardrobe);
    }
    const townPose = actor.townPose ?? map.townPose;
    const outfit = await wardrobe.prepare(input.base, input.equipment, input.classId, {
      signal,
      learnedSkills: input.learnedSkills,
      townPose,
    });
    signal.throwIfAborted();
    let resolvedActor = outfit.actor;
    if (actor.clip && !resolvedActor.clips[actor.clip] && this.app.wardrobe?.storyPoses?.[actor.clip]) {
      const extra = await wardrobe.prepare(input.base, input.equipment, input.classId, {
        signal,
        townPose,
        storyClips: [actor.clip],
        clipNames: [actor.clip],
        supplementFor: outfit,
      });
      signal.throwIfAborted();
      resolvedActor = mergeAppearances(resolvedActor, extra.actor);
    }
    wardrobe.activate(outfit);
    this.memberOutfits?.set(memberId, outfit);
    this.actorMembers?.set(actor.id, memberId);
    const position = movement.position(current);
    const next = drawStoryCharacters(this, [{ ...actor, x: position.x, y: position.y }],
      new Map([[actor.id, resolvedActor]])).get(actor.id);
    if (!next) return undefined;
    movement.remove(current);
    if (current.container.scene) current.container.destroy();
    this.characters.set(actor.id, next);
    if (actor.id === 'player') this.player = next;
    const bound = stage.bindings.some(([, id]) => id === actor.id);
    movement.register(next, bound, false, 'party');
    movement.setGhost(next, bound);
    movement.setEnabled(next, actor.visible && !actor.unpositioned);
    return next;
  }
  /** 开场后才入队（或刚换装）的队员在舞台里仍是基础外观；下一次动作前补合成。 */
  hasPendingMemberAppearances(stage: StoryStageSnapshot): boolean {
    if (!this.movement || this.map?.id !== stage.map) return false;
    for (const actor of stage.scene.actors) {
      const memberId = actor.id === 'player' ? 'player' : actor.memberId;
      if (!memberId || this.actorMembers.has(actor.id) || !this.characters.has(actor.id)) continue;
      if (resolveMemberWardrobeInput(this.app, memberId)) return true;
    }
    return false;
  }
  async refreshPendingMemberAppearances(stage: StoryStageSnapshot, playerAppearance: ActorDefinition | undefined,
    signal: AbortSignal): Promise<Map<string, CharacterVisual>> {
    const refreshed = new Map<string, CharacterVisual>();
    if (!this.movement || this.map?.id !== stage.map) return refreshed;
    for (const actor of stage.scene.actors) {
      const memberId = actor.id === 'player' ? 'player' : actor.memberId;
      if (!memberId || this.actorMembers.has(actor.id) || !this.characters.has(actor.id)) continue;
      if (!resolveMemberWardrobeInput(this.app, memberId)) continue;
      const visual = await this.refreshActorAppearance(actor, stage, playerAppearance, signal);
      if (visual) refreshed.set(actor.id, visual);
      signal.throwIfAborted();
    }
    return refreshed;
  }
  releaseStage(preserveEarlyCurtain = false): void {
    // 最终释放时先恢复世界渲染，再到场景 stop 之间露出下面已经切换好的世界，避免黑帧。
    // 换幕重建（preserveEarlyCurtain）仍由旧舞台盖着，不能中途解除遮挡。
    if (!preserveEarlyCurtain) this.setWorldCovered(false);
    this.revision++;
    if (!preserveEarlyCurtain) this.clearEarlyCurtain();
    this.movement?.destroy(); this.movement = undefined;
    for (const character of this.characters.values()) if (character.container.scene) character.container.destroy();
    this.characters.clear();
    this.actorMembers.clear();
    this.player = undefined;
    if (!preserveEarlyCurtain) {
      for (const wardrobe of this.wardrobes.values()) wardrobe.destroy();
      this.wardrobes.clear();
      this.memberOutfits.clear();
    }
    this.unsubscribeWeather?.(); this.unsubscribeWeather = undefined;
    this.mapWeather?.destroy(); this.mapWeather = undefined;
    this.clearMap?.(); this.clearMap = undefined;
    this.lease?.release(); this.lease = undefined; this.map = undefined;
    for (const lease of this.actorLeases) lease.release();
    this.actorLeases.clear();
    this.preparedAssetKeys.clear();
  }
}
