import { combatActor } from '../domain/combat-actor-lookup.ts';
import { prepareCombatRestore, type WorldCombatState } from '../domain/combat-snapshot.ts';
import { EnemyController } from '../domain/enemy-ai.ts';
import { FriendlySummonController } from '../domain/friendly-summon-ai.ts';
import type { PreparedSceneVisit, SceneActorState } from '../domain/scene-snapshot.ts';
import { applyStoryEnemyRemovals } from '../domain/world-enemies.ts';
import { characterAnimationState, setCharacterClip, type CharacterVisual } from '../rendering/characters.ts';
import { enemyCombatAssets } from '../rendering/combat-assets.ts';
import { effectAssets } from '../rendering/effects.ts';
import { loadSceneAssets } from '../rendering/scene-assets.ts';
import type { WorldCombatHost } from './world-combat-types.ts';

/** Coordinates story projection, save/checkpoint capture, and atomic combat state restoration. */
export class WorldCombatSnapshotCoordinator {
  private readonly host: WorldCombatHost;

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  adoptStoryPositions(actors: readonly SceneActorState[]): void {
    const host = this.host;
    const placements: { visual: CharacterVisual; position: { x: number; y: number }; enabled: boolean }[] = [];
    for (const actor of actors) {
      if (actor.removed || actor.unpositioned || actor.stageHidden) continue;
      const ally = actor.memberId && host.allies.find(entry => entry.id === actor.memberId);
      const enemy = actor.enemyKey && host.arena.find(entry => entry.key === actor.enemyKey);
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
    const state = this.host.roster.capturePreparedState();
    for (const enemy of state.roster.enemies) {
      const visual = this.host.visualOf(enemy.key);
      if (visual) Object.assign(enemy, this.host.movement.position(visual));
    }
    return state;
  }

  captureStoryActors(includeActorAppearance = true): SceneActorState[] {
    const host = this.host;
    const allies: SceneActorState[] = host.allies.map(ally => {
      const animation = characterAnimationState(ally.visual);
      return {
        id: `member:${ally.id}`,
        actor: ally.member.definition.actor,
        memberId: ally.id,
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
    const enemies: SceneActorState[] = host.arena.map(enemy => {
      const animation = characterAnimationState(enemy.visual);
      return {
        id: `enemy:${enemy.key}`,
        actor: enemy.definition.actor.id,
        enemyKey: enemy.key,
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
    for (const enemy of host.arena) {
      if (!enemy.definition.specialRank) continue;
      if (enemy.summonedBy && host.memberOf(enemy.summonedBy)) continue;
      if (!host.isActorAlive(enemy.key) || host.pendingDefeats.has(enemy.key) || !enemy.visual.container.active || !enemy.visual.container.visible) continue;
      markers.push({ id: enemy.key, ...host.movement.position(enemy.visual) });
    }
    return markers;
  }

  captureState(): WorldCombatState {
    const host = this.host;
    const roster = host.roster.captureState();
    for (const enemy of roster.enemies) {
      const visual = host.visualOf(enemy.key);
      if (visual) Object.assign(enemy, host.movement.position(visual));
    }
    return {
      roster,
      conditions: host.conditions.captureState(),
      threat: host.threat.captureState(),
      party: host.activeParty.flatMap(id => {
        const visual = host.visualOf(id);
        const controller = host.partyControllers.get(id);
        const ai = id === 'player' ? host.heroAi : combatActor(host.allies, id, actor => actor.id)?.ai;
        return visual && controller
          ? [
              {
                id,
                position: host.movement.position(visual),
                facing: id === 'player' ? host.scene.facing : combatActor(host.allies, id, actor => actor.id)!.facing,
                combat: controller.snapshot(),
                ai: ai?.captureState(),
              },
            ]
          : [];
      }),
      enemies: host.arena.map(enemy => ({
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
      summonGroups: host.summons.capture(),
      focusTargetId: host.focusTargetId,
    };
  }

  async restoreState(state: WorldCombatState, signal?: AbortSignal, breakableRolls?: readonly [string, string][]): Promise<void> {
    const host = this.host;
    signal?.throwIfAborted();
    host.restoring = true;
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
      host.restoredAssets?.release();
      host.restoredAssets = lease;
      await host.waitForPendingAllies(signal);
      if (host.closed || signal?.aborted) {
        signal?.throwIfAborted();
        return;
      }
      const party = host.app.session.party;
      if (
        party &&
        (host.partySyncPending ||
          party.activeRevision !== host.syncedPartyRevision ||
          host.allies.some(ally => ally.member !== party.get(ally.id)) ||
          party.activeIds.slice(1).some(id => !host.allies.some(ally => ally.id === id)))
      ) {
        await host.syncAllies();
        if (host.closed || signal?.aborted) {
          signal?.throwIfAborted();
          return;
        }
      }
      this.applyRestoredCombatState(state, breakableRolls);
    } finally {
      host.restoring = false;
    }
  }

  private applyRestoredCombatState(state: WorldCombatState, breakableRolls?: readonly [string, string][]): void {
    const host = this.host;
    const party = host.app.session.party;
    for (const key of host.pendingDefeats.keys()) host.outcomes.cancelDeath(key);
    host.runtime.reset();
    host.pendingDefeats.clear();
    host.partyDefeatWork.clear();
    host.settlement.clear();
    host.resetAwareness();
    host.combatEffects.clear();
    host.statusVisuals.clearBuffLoops();
    for (const id of host.activeParty) host.presenterFor(id)?.reset();
    for (const tween of host.deathTweens.values()) tween.stop();
    host.deathTweens.clear();
    host.fallen.clear();
    host.defeated = false;
    host.wipeoutPending = false;
    host.wipeoutPosition = undefined;
    host.partyActionsSuspended = false;
    host.regroupCooldowns.clear();
    host.forbiddenRegionsCache = undefined;
    host.clearEnemies(true, true);
    if (breakableRolls) {
      host.roster.adoptPreparedState({ roster: state.roster, breakableRolls: breakableRolls.map(([k, v]) => [k, v]) });
    } else {
      host.roster.restoreState(state.roster);
    }
    host.conditions.restoreState(state.conditions);
    if (party) {
      host.roster.setPartySize(party.activeSize, host.app.battleCatalog.enemies);
      const allSynced =
        !host.partySyncPending &&
        party.activeIds.slice(1).every(id => {
          const ally = host.allies.find(entry => entry.id === id);
          return !!ally && ally.member === party.get(id);
        });
      if (allSynced) {
        host.syncedPartyRevision = party.activeRevision;
        host.partySyncPending = false;
      } else {
        host.partySyncPending = true;
      }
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
      host.partyControllers.get(saved.id)?.restoreState(saved.combat);
      if (saved.ai) (saved.id === 'player' ? host.heroAi : combatActor(host.allies, saved.id, actor => actor.id)?.ai)?.restoreState(saved.ai);
      if (saved.id === 'player') host.scene.facing = saved.facing;
      else combatActor(host.allies, saved.id, actor => actor.id)!.facing = saved.facing;
      if (host.memberOf(saved.id)?.player.health) setCharacterClip(host.scene.phaserScene, visual, `idle-${saved.facing}`, true);
      else host.markAlreadyFallen(saved.id);
    }
    host.syncControlled();
    for (const placed of host.roster.enemies) host.spawnEnemy(placed);
    for (const saved of state.enemies) {
      const enemy = combatActor(host.arena, saved.id, actor => actor.key);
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
    host.summons.restore(state.summonGroups);
    host.reconcileZeroHealthEnemies('restored');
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
    host.storyAssets?.release();
    host.storyAssets = lease;
    if (options?.restoring) {
      await host.syncAllies();
      signal.throwIfAborted();
      return;
    }
    applyStoryEnemyRemovals(
      host.app.session,
      host.scene.map!.id,
      host.arena.map(enemy => ({ key: enemy.key, enemyId: enemy.definition.id })),
      key => {
        host.conditions.remove(key);
        host.removeEnemy(key);
      },
    );
    host.syncChestEnemies();
    await host.syncAllies();
    signal.throwIfAborted();
    for (const value of buffs) {
      const effect = host.app.battleCatalog.statusAttackBuffs?.[value.buff];
      if (!effect) throw new Error('剧情状态缺少定义：' + value.buff);
      for (const id of host.settlement.activePartySlots()) host.settlement.applyActorBuff(id, value.buff, value.strength, effect, id);
    }
    host.app.session.storyWorld.consumePartyBuffs(buffs.length);
    for (const id of [...host.fallen]) if (host.memberOf(id)?.player.health) host.reviveMember(id);
    const party = host.app.session.party;
    if (host.defeated && (party?.livingIds.length ?? host.hero.player.health) > 0) {
      host.defeated = false;
      host.wipeoutPending = false;
      host.wipeoutPosition = undefined;
      host.focusTargetId = undefined;
      if (party && !party.alive(party.controlledId)) party.switchControl(party.livingIds[0]);
      host.syncControlled();
    }
  }

  async normalizeForStory(signal: AbortSignal): Promise<void> {
    const host = this.host;
    signal.throwIfAborted();
    for (const finish of [...host.partyDefeatWork.values()]) finish();
    host.runtime.reset();
    host.suspendPartyActions();
    for (const enemy of host.arena) {
      enemy.controller?.combatController?.cancel(true, false);
      enemy.controller?.targetRemoved(host.controlledId);
      host.movement.stop(enemy.visual);
    }
    host.pendingDefeats.flush();
    if (host.pendingAllies.size) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          host.allyWaiters.delete(done);
          signal.removeEventListener('abort', abort);
        };
        const done = () => {
          if (host.pendingAllies.size && !host.closed) return;
          cleanup();
          if (host.closed) reject(new DOMException('正式战斗已关闭', 'AbortError'));
          else resolve();
        };
        const abort = () => {
          cleanup();
          reject(signal.reason ?? new DOMException('剧情已取消', 'AbortError'));
        };
        host.allyWaiters.add(done);
        signal.addEventListener('abort', abort, { once: true });
      });
      signal.throwIfAborted();
      if (host.allyLoadFailure) throw host.allyLoadFailure;
      host.partyActionsSuspended = false;
      host.suspendPartyActions();
    }
  }
}
