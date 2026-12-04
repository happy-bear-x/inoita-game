import type { AssetLease } from '../application/assets.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import { prepareCombatRestore, type WorldCombatState } from '../domain/combat-snapshot.ts';
import { EnemyController } from '../domain/enemy-ai.ts';
import { FriendlySummonController } from '../domain/friendly-summon-ai.ts';
import type { PreparedSceneVisit, SceneActorState } from '../domain/scene-snapshot.ts';
import { applyStoryEnemyRemovals } from '../domain/world-enemies.ts';
import type { Point } from '../domain/navigation.ts';
import { characterAnimationState, setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import { enemyCombatAssets } from '../rendering/combat-assets.ts';
import { effectAssets } from '../rendering/effects.ts';
import { loadSceneAssets } from '../rendering/scene-assets.ts';
import type { WorldCombatHost } from './world-combat-types.ts';

/** 剧情投影、存读档快照捕获与原子战斗恢复协调器：独占恢复态标记与读档/剧情资产租约。 */
export class WorldCombatSnapshotCoordinator {
  private readonly host: WorldCombatHost;
  private restoringValue = false;
  private restoredAssets?: AssetLease;
  private storyAssets?: AssetLease;

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  get restoring(): boolean { return this.restoringValue; }

  /** 快照边界读取敌人视觉的实时位置；视觉尚未建立时返回 undefined，由名册落位点兜底。 */
  private livePosition(key: string): Point | undefined {
    const visual = this.host.visualOf(key);
    return visual ? this.host.movement.position(visual) : undefined;
  }

  adoptStoryPositions(actors: readonly SceneActorState[]): void {
    const host = this.host;
    const placements: { visual: CharacterVisual; position: { x: number; y: number }; enabled: boolean }[] = [];
    for (const actor of actors) {
      if (actor.removed || actor.unpositioned || actor.stageHidden) continue;
      const memberId = actor.ref.source === 'party' ? actor.ref.memberId : undefined;
      const enemyKey = actor.ref.source === 'combat' ? actor.ref.enemyKey : undefined;
      const ally = memberId && host.party.allies.find(entry => entry.id === memberId);
      const enemy = enemyKey && host.enemies.arena.find(entry => entry.key === enemyKey);
      const visual = ally ? ally.visual : enemy ? enemy.visual : undefined;
      if (!visual) continue;
      if ((ally && !ally.member.alive) || (enemy && (!host.isActorAlive(enemy.key) || host.pendingDefeats.has(enemy.key)))) continue;
      if (ally) ally.facing = actor.facing;
      if (enemy) enemy.facing = actor.facing;
      setCharacterClip(host.scene.phaserScene, visual, `idle-${actor.facing}`);
      placements.push({ visual, position: { x: actor.x, y: actor.y }, enabled: actor.visible });
    }
    if (placements.length) host.movement.placeAll(placements, { evictOccupied: true, displaceable: [host.player] });
  }

  captureStoryVisit(): Pick<PreparedSceneVisit, 'roster' | 'breakableRolls'> {
    return this.host.roster.capturePreparedState(key => this.livePosition(key));
  }

  captureStoryActors(includeActorAppearance = true, mapId = this.host.app.session.storyWorld.currentLocation?.map ?? 'scene'): SceneActorState[] {
    const host = this.host;
    const allies: SceneActorState[] = host.party.allies.map(ally => {
      const animation = characterAnimationState(ally.visual);
      return {
        id: `member:${ally.id}`,
        ref: { source: 'party', memberId: ally.id },
        actor: ally.member.definition.actor,
        followsPlayer: true,
        ...host.movement.position(ally.visual),
        facing: ally.facing,
        visible: ally.member.alive,
        flip: ally.visual.entity.flip,
        ...(includeActorAppearance ? { appearance: structuredClone(ally.visual.actor) } : {}),
        clip: ally.visual.clipName ?? undefined,
        alpha: ally.visual.container.alpha,
        animationProgress: animation.progress,
        animationPlaying: animation.playing,
      };
    });
    const enemies: SceneActorState[] = host.enemies.arena.map(enemy => {
      const animation = characterAnimationState(enemy.visual);
      return {
        id: `enemy:${enemy.key}`,
        ref: { source: 'combat', map: mapId, enemyKey: enemy.key },
        actor: enemy.definition.actor.id,
        enemyId: enemy.definition.id,
        summonedBy: enemy.summonedBy,
        ...host.movement.position(enemy.visual),
        facing: enemy.facing,
        visible: host.isActorAlive(enemy.key) && !host.pendingDefeats.has(enemy.key),
        flip: enemy.visual.entity.flip,
        ...(includeActorAppearance ? { appearance: structuredClone(enemy.visual.actor) } : {}),
        clip: enemy.visual.clipName ?? undefined,
        alpha: enemy.visual.container.alpha,
        animationProgress: animation.progress,
        animationPlaying: animation.playing,
      };
    });
    return [...allies, ...enemies];
  }

  specialEnemyMarkers(): { id: string; x: number; y: number }[] {
    const host = this.host;
    const markers: { id: string; x: number; y: number }[] = [];
    for (const enemy of host.enemies.arena) {
      if (!enemy.definition.specialRank) continue;
      if (enemy.summonedBy && host.memberOf(enemy.summonedBy)) continue;
      if (!host.isActorAlive(enemy.key) || host.pendingDefeats.has(enemy.key) || !enemy.visual.container.active || !enemy.visual.container.visible) continue;
      markers.push({ id: enemy.key, ...host.movement.position(enemy.visual) });
    }
    return markers;
  }

  captureState(): WorldCombatState {
    const host = this.host;
    return {
      roster: host.roster.captureState(key => this.livePosition(key)),
      conditions: host.conditions.captureState(),
      threat: host.threat.captureState(),
      party: host.activeParty.flatMap(id => {
        const visual = host.visualOf(id);
        const controller = host.party.partyControllers.get(id);
        const ai = id === 'player' ? host.party.heroAi : combatActor(host.party.allies, id, actor => actor.id)?.ai;
        return visual && controller
          ? [
              {
                id,
                position: host.movement.position(visual),
                facing: id === 'player' ? host.scene.facing : combatActor(host.party.allies, id, actor => actor.id)!.facing,
                combat: controller.snapshot(),
                ai: ai?.captureState(),
              },
            ]
          : [];
      }),
      enemies: host.enemies.arena.map(enemy => ({
        id: enemy.key,
        facing: enemy.facing,
        ai:
          enemy.controller instanceof FriendlySummonController
            ? { kind: 'friendly-summon' as const, state: enemy.controller.captureState() }
            : enemy.controller
              ? { kind: 'enemy' as const, state: enemy.controller.captureState() }
              : undefined,
        summonRemainingMs: enemy.summonRemainingMs,
        summonTauntChance: enemy.summonTauntChance,
      })),
      summonGroups: host.enemies.summons.capture(),
      focusTargetId: host.focusTargetId,
    };
  }

  async restoreState(state: WorldCombatState, signal?: AbortSignal, breakableRolls?: readonly [string, string][]): Promise<void> {
    const host = this.host;
    signal?.throwIfAborted();
    this.restoringValue = true;
    try {
      state = prepareCombatRestore(state, host.app.battleCatalog, host.app.session.party?.activeIds ?? []);
      await host.skillAssets.prepareRestoredSkills(signal);
      const definitions = [...new Set(state.roster.enemies.map(enemy => enemy.enemyId))].map(
        id => host.app.battleCatalog.enemies.find(enemy => enemy.id === id)!,
      );
      const lease = await loadSceneAssets(
        host.scene.phaserScene,
        definitions.flatMap(definition => enemyCombatAssets(host.app.battleCatalog, definition)),
        {},
      );
      if (host.closed || signal?.aborted) {
        lease.release();
        signal?.throwIfAborted();
        return;
      }
      this.restoredAssets?.release();
      this.restoredAssets = lease;
      await host.party.waitForPendingAllies(signal);
      if (host.closed || signal?.aborted) {
        signal?.throwIfAborted();
        return;
      }
      const party = host.app.session.party;
      if (party && host.party.needsRestoreResync(party)) {
        await host.syncAllies();
        if (host.closed || signal?.aborted) {
          signal?.throwIfAborted();
          return;
        }
      }
      this.applyRestoredCombatState(state, breakableRolls);
    } finally {
      this.restoringValue = false;
    }
  }

  private applyRestoredCombatState(state: WorldCombatState, breakableRolls?: readonly [string, string][]): void {
    const host = this.host;
    const party = host.app.session.party;
    for (const key of host.pendingDefeats.keys()) host.outcomes.cancelDeath(key);
    host.runtime.reset();
    host.pendingDefeats.clear();
    host.settlement.clear();
    host.enemies.resetAwareness();
    host.combatEffects.clear();
    host.statusVisuals.clearBuffLoops();
    for (const id of host.activeParty) host.presenterFor(id)?.reset();
    host.defeats.resetForRestore();
    host.party.resetForRestore();
    host.enemies.clearEnemies(true, true);
    if (breakableRolls) {
      host.roster.adoptPreparedState({ roster: state.roster, breakableRolls: breakableRolls.map(([k, v]) => [k, v]) });
    } else {
      host.roster.restoreState(state.roster);
    }
    host.conditions.restoreState(state.conditions);
    if (party) {
      host.roster.setPartySize(party.activeSize, host.app.battleCatalog.enemies);
      host.party.reconcileRestoredSyncState(party);
    }
    host.stats.clearAiSkillCosts();
    host.focusTargetId = state.focusTargetId;
    for (const saved of state.party) {
      const visual = host.visualOf(saved.id);
      if (!visual) continue;
      const alive = !!host.memberOf(saved.id)?.player.health;
      visual.container.setAlpha(1).setVisible(alive);
      host.movement.setEnabled(visual, alive);
      host.relocateVisual(visual, saved.position);
      host.party.partyControllers.get(saved.id)?.restoreState(saved.combat);
      if (saved.ai) {
        (saved.id === 'player' ? host.party.heroAi : combatActor(host.party.allies, saved.id, actor => actor.id)?.ai)?.restoreState(saved.ai);
      }
      if (saved.id === 'player') host.scene.facing = saved.facing;
      else combatActor(host.party.allies, saved.id, actor => actor.id)!.facing = saved.facing;
      if (host.memberOf(saved.id)?.player.health) setCharacterClip(host.scene.phaserScene, visual, `idle-${saved.facing}`, true);
      else host.defeats.markAlreadyFallen(saved.id);
    }
    host.party.syncControlled();
    for (const placed of host.roster.enemies) host.enemies.spawnEnemy(placed);
    for (const saved of state.enemies) {
      const enemy = combatActor(host.enemies.arena, saved.id, actor => actor.key);
      if (!enemy) continue;
      enemy.facing = saved.facing;
      enemy.summonRemainingMs = saved.summonRemainingMs;
      enemy.summonTauntChance = saved.summonTauntChance;
      if (saved.ai?.kind === 'friendly-summon' && enemy.controller instanceof FriendlySummonController) {
        enemy.controller.restoreState(saved.ai.state);
      } else if (saved.ai?.kind === 'enemy' && enemy.controller instanceof EnemyController) {
        enemy.controller.restoreState(saved.ai.state);
      }
    }
    host.threat.restoreState(state.threat);
    host.enemies.summons.restore(state.summonGroups);
    host.defeats.reconcileZeroHealthEnemies('restored');
  }

  /** 应用剧情写下的敌人移除命令；只消费属于本图的记录，旧图命令留给旧图。 */
  applyStoryRemovals(): void {
    const host = this.host;
    applyStoryEnemyRemovals(
      host.app.session,
      host.scene.map!.id,
      host.enemies.arena.map(enemy => ({ key: enemy.key, enemyId: enemy.definition.id })),
      key => {
        host.conditions.remove(key);
        host.removeEnemy(key);
      },
    );
    host.syncChestEnemies();
  }

  async projectStoryEnemies(signal: AbortSignal, options?: { restoring?: boolean }): Promise<void> {
    const host = this.host;
    signal.throwIfAborted();
    const definitions = [...new Set(host.roster.spawns.map(spawn => spawn.enemyId))].map(id => {
      const definition = host.app.battleCatalog.enemies.find(enemy => enemy.id === id);
      if (!definition) throw new Error(`剧情敌人缺少定义：${id}`);
      return definition;
    });
    const buffs = options?.restoring ? [] : host.app.session.storyWorld.pendingPartyBuffs;
    const effects = Object.fromEntries(
      buffs.flatMap(value => {
        const effect = host.app.battleCatalog.statusAttackBuffs?.[value.buff]?.applicationEffect;
        return effect ? [[effect, host.app.battleCatalog.attackEffects[effect]]] : [];
      }),
    );
    const lease = await loadSceneAssets(
      host.scene.phaserScene,
      [...definitions.flatMap(definition => enemyCombatAssets(host.app.battleCatalog, definition)), ...effectAssets(effects)],
      {},
    );
    if (host.closed || signal.aborted) {
      lease.release();
      signal.throwIfAborted();
      return;
    }
    this.storyAssets?.release();
    this.storyAssets = lease;
    if (options?.restoring) {
      await host.syncAllies();
      signal.throwIfAborted();
      return;
    }
    this.applyStoryRemovals();
    await host.syncAllies();
    signal.throwIfAborted();
    for (const value of buffs) {
      const effect = host.app.battleCatalog.statusAttackBuffs?.[value.buff];
      if (!effect) throw new Error('剧情状态缺少定义：' + value.buff);
      for (const id of host.settlement.activePartySlots()) host.settlement.applyActorBuff(id, value.buff, value.strength, effect, id);
    }
    host.app.session.storyWorld.consumePartyBuffs(buffs.length);
    for (const id of [...host.defeats.fallen]) if (host.memberOf(id)?.player.health) host.defeats.reviveMember(id);
    const party = host.app.session.party;
    if (host.defeats.defeated && (party?.livingIds.length ?? host.hero.player.health) > 0) {
      host.defeats.clearDefeatedFlag();
      host.focusTargetId = undefined;
      if (party && !party.alive(party.controlledId)) party.switchControl(party.livingIds[0]);
      host.party.syncControlled();
    }
  }

  async normalizeForStory(signal: AbortSignal): Promise<void> {
    const host = this.host;
    signal.throwIfAborted();
    host.defeats.flushPartyDefeatWork();
    // 团灭收尾会取消正在准备的这次剧情；信号已中止时不能再结算余下击杀，
    // 否则新排出的战斗剧情会压在团灭界面后面。
    signal.throwIfAborted();
    host.runtime.reset();
    host.suspendPartyActions();
    for (const enemy of host.enemies.arena) {
      enemy.controller?.combatController?.cancel(true, false);
      enemy.controller?.targetRemoved(host.controlledId);
      host.movement.stop(enemy.visual);
    }
    host.pendingDefeats.flush();
    if (host.party.pendingAllies.size) {
      await host.party.awaitNormalizedAllies(signal);
      host.party.partyActionsSuspended = false;
      host.suspendPartyActions();
    }
  }

  dispose(): void {
    this.restoredAssets?.release();
    this.restoredAssets = undefined;
    this.storyAssets?.release();
    this.storyAssets = undefined;
  }
}
