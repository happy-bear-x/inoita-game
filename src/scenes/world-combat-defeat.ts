import type Phaser from 'phaser';
import { LOGIC_FRAME_MS } from '../domain/battle.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import { ENEMY_DEFEAT_SETTLE_FRAMES } from '../domain/combat-outcomes.ts';
import { reportDomainError } from '../domain/domain-diagnostics.ts';
import type { EnemySnapshot } from '../domain/enemy-stats.ts';
import type { ItemResult } from '../domain/items.ts';
import type { Point } from '../domain/navigation.ts';
import { choosePartyLanding } from '../domain/party-placement.ts';
import { reviveAtHealer } from '../domain/party-revival.ts';
import { setCharacterClip } from '../rendering/characters.ts';
import type { MapEnemy, WorldCombatDefeatOwner, WorldCombatHost } from './world-combat-types.ts';

function runDefeatCleanup(step: string, operation: () => void): void {
  try {
    operation();
  } catch (error) {
    reportDomainError(`defeat cleanup (${step})`, error);
  }
}

/** 敌人死亡单与队伍阵亡/全灭/复活拥有者：独占倒地名单、死亡补间、延迟收尾与全灭坐标。 */
export class WorldCombatDefeatCoordinator implements WorldCombatDefeatOwner {
  private readonly host: WorldCombatHost;
  readonly fallen = new Set<string>();
  readonly deathTweens = new Map<string, Phaser.Tweens.Tween>();
  private readonly partyDefeatWork = new Map<string, () => void>();
  private deathVisualsPaused?: boolean;
  private defeatedValue = false;
  private wipeoutPendingValue = false;
  private wipeoutPosition?: Point;

  constructor(host: WorldCombatHost) {
    this.host = host;
  }

  get defeated(): boolean { return this.defeatedValue; }
  get wipeoutPending(): boolean { return this.wipeoutPendingValue; }

  setDeathVisualsPaused(paused: boolean): void {
    if (paused === this.deathVisualsPaused) return;
    this.deathVisualsPaused = paused;
    for (const [id, tween] of this.deathTweens) {
      if (paused) tween.pause();
      else tween.resume();
      for (const sprite of this.host.visualOf(id)?.layers ?? []) {
        if (paused) sprite.anims.pause();
        else sprite.anims.resume();
      }
    }
  }

  flushPartyDefeatWork(): void {
    for (const finish of [...this.partyDefeatWork.values()]) finish();
  }

  clearPartyDefeatWork(): void {
    this.partyDefeatWork.clear();
  }

  resetForRestore(): void {
    this.partyDefeatWork.clear();
    for (const tween of this.deathTweens.values()) tween.stop();
    this.deathTweens.clear();
    this.fallen.clear();
    this.defeatedValue = false;
    this.wipeoutPendingValue = false;
    this.wipeoutPosition = undefined;
  }

  clearDefeatedFlag(): void {
    this.defeatedValue = false;
    this.wipeoutPendingValue = false;
    this.wipeoutPosition = undefined;
  }

  beginEnemyDefeat(
    targetEnemy: MapEnemy,
    cause: 'hit' | 'restored' | 'spawned',
    before?: Readonly<EnemySnapshot>,
    casterId?: string,
  ): boolean {
    const host = this.host;
    const key = targetEnemy.key;
    if (host.closed || host.pendingDefeats.has(key)) return false;
    const snapshot = before ?? host.roster.enemySnapshot(key, targetEnemy.definition, host.hero.level);
    if (!snapshot) {
      if (cause !== 'hit') host.removeEnemy(key);
      return false;
    }
    const session = host.app.session;
    const map = host.scene.map!.id;
    const spawn = host.roster.source(key);
    const deadUntil = cause === 'hit' ? undefined : session.enemyVitals(key).deadUntil;
    if (cause !== 'hit') {
      globalThis.storyDiagnostics?.record(
        'enemy-defeat-repaired',
        { enemy: targetEnemy.definition.id, key, map, cause, health: snapshot.health, deadUntil: deadUntil ?? null },
        false,
      );
    }
    if (deadUntil !== undefined) {
      host.removeEnemy(key);
      return false;
    }
    const { x, y } = targetEnemy.visual.container;
    const delayFrames = cause === 'hit' && targetEnemy.definition.defeatPresentation === 'vanish' ? ENEMY_DEFEAT_SETTLE_FRAMES : 0;
    const friendlySummon = !!targetEnemy.summonedBy && !!host.memberOf(targetEnemy.summonedBy);
    const earnsExperience =
      cause === 'hit'
        ? !!(host.memberOf(casterId ?? '') || host.enemies.arena.some(enemy => enemy.key === casterId && host.memberOf(enemy.summonedBy ?? '')))
        : !friendlySummon;
    let result: ReturnType<typeof session.settleEnemyDefeat>;
    if (
      !host.pendingDefeats.add(
        key,
        () => {
          result = session.settleEnemyDefeat({
            key,
            spawn,
            enemy: targetEnemy.definition,
            map,
            x,
            y,
            lootLevel: host.scene.map?.lootLevel,
            enemyLevel: snapshot.level,
            elite: snapshot.elite,
            earnsExperience,
            pressureMode: host.app.pressureMode,
            drops: host.drops,
            stats: host.app.characterStats,
            random: Math.random,
            landing: (lx, ly) => host.scene.lootLanding(map, lx, ly),
          });
        },
        render => {
          host.runtime.cancel(`defeat:${key}`);
          host.outcomes.cancelDeath(key);
          result?.notify();
          host.removeEnemy(key);
          if (!result) return;
          const { settlement, levelledIds } = result;
          if (settlement.isBreakable) host.syncChestEnemies();
          if (render && !host.closed) {
            host.scene.refreshGroundLoot();
            host.app.audio?.monsterDeath(targetEnemy.definition.id);
            for (const id of levelledIds) {
              const visual = host.visualOf(id);
              if (visual?.container.active) {
                host.outcomes.levelUp(visual);
                host.app.audio?.playerLevelUp();
              }
            }
          }
        },
        (error, render, phase) => {
          globalThis.storyDiagnostics?.record(
            phase === 'settle' ? 'enemy-defeat-settlement-error' : 'enemy-defeat-presentation-error',
            { enemy: targetEnemy.definition.id, key, map, render, message: error instanceof Error ? error.message : String(error) },
            false,
          );
          runDefeatCleanup('cancel-runtime', () => host.runtime.cancel(`defeat:${key}`));
          runDefeatCleanup('cancel-death', () => host.outcomes.cancelDeath(key));
          runDefeatCleanup('notify-result', () => result?.notify());
          // Restore spawn vitals when settlement rolled back so quest drops remain obtainable.
          if (phase === 'settle' && spawn) {
            runDefeatCleanup('restore-spawn-vitals', () => {
              session.setEnemyVitals(spawn.id, Math.max(1, snapshot.health), snapshot.mana);
            });
          }
          runDefeatCleanup('remove-enemy', () => host.removeEnemy(key));
        },
      )
    ) {
      return false;
    }
    return this.retireDefeatedEnemyVisual(targetEnemy, cause, map, delayFrames);
  }

  private retireDefeatedEnemyVisual(
    targetEnemy: MapEnemy,
    cause: 'hit' | 'restored' | 'spawned',
    map: string,
    delayFrames: number,
  ): boolean {
    const host = this.host;
    const key = targetEnemy.key;
    host.invalidateCombatantsCache();
    let scheduled = false;
    try {
      host.enemies.summonAwareness?.forget(key);
      host.threat.removeActor(key);
      for (const enemy of host.enemies.arena) enemy.controller?.targetRemoved(key);
      targetEnemy.controller?.dispose();
      targetEnemy.presenter.clear();
      host.conditions.remove(key);
      host.movement.stop(targetEnemy.visual);
      host.movement.setEnabled(targetEnemy.visual, false);
      targetEnemy.visual.container.disableInteractive();
      for (const controller of host.party.partyControllers.values()) controller.targetRemoved(key);
      if (host.focusTargetId === key) host.focusTargetId = undefined;
      host.scene.refreshCombatTarget();
      if (delayFrames > 0) {
        host.outcomes.vanish(key, targetEnemy.visual, () => {});
        host.runtime.schedule(`defeat:${key}`, delayFrames, () => host.pendingDefeats.complete(key));
        scheduled = true;
      }
    } catch (error) {
      globalThis.storyDiagnostics?.record(
        'enemy-defeat-presentation-error',
        { enemy: targetEnemy.definition.id, key, map, message: error instanceof Error ? error.message : String(error) },
        false,
      );
    }
    if (!scheduled) host.pendingDefeats.complete(key, cause === 'hit');
    return true;
  }

  reconcileZeroHealthEnemies(cause: 'restored' | 'spawned', keys?: readonly string[]): void {
    for (const key of keys ?? this.host.roster.enemies.map(enemy => enemy.key)) {
      const placed = this.host.roster.enemy(key);
      if (placed?.health !== 0) continue;
      const enemy = combatActor(this.host.enemies.arena, key, actor => actor.key);
      if (enemy) this.beginEnemyDefeat(enemy, cause);
    }
  }

  markAlreadyFallen(id: string): void {
    const visual = this.host.visualOf(id);
    if (!visual) return;
    this.fallen.add(id);
    this.host.movement.setEnabled(visual, false);
    visual.container.setVisible(false);
  }

  memberDefeated(id: string): void {
    const host = this.host;
    if (host.closed || this.fallen.has(id)) return;
    const visual = host.visualOf(id);
    if (!visual) return;
    this.fallen.add(id);
    if (!host.activeParty.some(member => host.memberOf(member)?.player.health)) {
      this.wipeoutPosition = host.movement.position(visual);
    }
    host.party.partyControllers.get(id)?.cancel(true);
    host.conditions.remove(id);
    host.memberOf(id)?.clearCombatResourceLimits();
    if (id === 'player') host.party.heroAi?.disable();
    else combatActor(host.party.allies, id, actor => actor.id)?.ai.disable();
    for (const controller of host.party.partyControllers.values()) controller.targetRemoved(id);
    for (const enemy of [...host.enemies.arena]) {
      enemy.controller?.targetRemoved(id, 'inactive');
      if (enemy.summonedBy === id) host.removeEnemy(enemy.key);
    }
    host.movement.stop(visual);
    host.movement.setEnabled(visual, false);
    const finish = () => {
      this.partyDefeatWork.delete(id);
      host.runtime.cancel(`party-defeat:${id}`);
      this.deathTweens.get(id)?.stop();
      this.deathTweens.delete(id);
      if (host.closed || host.memberOf(id)?.player.health) return;
      visual.container.setVisible(false);
      if (host.app.session.party?.onDefeat(id) ?? !host.hero.player.health) {
        this.wipeoutPendingValue = true;
        this.playerDefeated();
      } else {
        host.party.syncControlled();
      }
    };
    const facing = id === 'player' ? host.scene.facing : combatActor(host.party.allies, id, actor => actor.id)!.facing;
    const deathClip = `die-${facing}` as const;
    const clip = id === 'player' ? undefined : visual.actor.clips[deathClip];
    if (clip) setCharacterClip(host.scene.phaserScene, visual, deathClip, true);
    else for (const sprite of visual.layers) sprite.anims.stop();
    const deathTween = host.scene.tweens.add({
      targets: visual.container,
      alpha: 0,
      delay: clip ? (clip.frames * 1000) / clip.frameRate : 0,
      duration: 10 * LOGIC_FRAME_MS,
    });
    this.deathTweens.set(id, deathTween);
    if (this.deathVisualsPaused) {
      deathTween.pause();
      for (const sprite of visual.layers) sprite.anims.pause();
    }
    this.partyDefeatWork.set(id, finish);
    host.runtime.schedule(`party-defeat:${id}`, 10 + (clip ? Math.ceil((clip.frames * 1000) / clip.frameRate / LOGIC_FRAME_MS) : 0), finish);
  }

  isPartyWiped(): boolean {
    const party = this.host.app.session.party;
    return party ? party.livingIds.length === 0 : this.host.hero.player.health <= 0;
  }

  playerDefeated(): void {
    const host = this.host;
    if (this.defeatedValue || host.closed) return;
    if (host.app.pressureMode) {
      host.enemies.reviveFallenForPressure();
      return;
    }
    this.defeatedValue = true;
    this.wipeoutPendingValue = false;
    for (const [id, tween] of this.deathTweens) {
      tween.stop();
      host.visualOf(id)?.container.setVisible(false);
      this.partyDefeatWork.delete(id);
      host.runtime.cancel(`party-defeat:${id}`);
    }
    this.deathTweens.clear();
    host.outcomes.setPaused(true);
    host.runtime.setPaused('control', true);
    for (const controller of host.party.partyControllers.values()) controller.cancel(true);
    host.enemies.stopEnemies();
    host.movement.stop(host.controlledVisual);
    host.scene.handleCombatDefeat();
  }

  reviveMember(id: string, origin = this.host.movement.position(this.host.controlledVisual)): void {
    const host = this.host;
    const visual = host.visualOf(id);
    const member = host.memberOf(id);
    if (!member?.player.health) return;
    host.app.session.reviveCombatActor(id);
    host.runtime.cancel(`party-defeat:${id}`);
    this.partyDefeatWork.delete(id);
    if (!visual) return;
    this.deathTweens.get(id)?.stop();
    this.deathTweens.delete(id);
    this.fallen.delete(id);
    host.settlement.forgetDealtDamage(id);
    host.threat.removeActor(id);
    host.conditions.remove(id);
    member.clearCombatResourceLimits();
    host.party.partyControllers.get(id)?.reset();
    if (id === 'player') host.party.heroAi?.reset();
    else combatActor(host.party.allies, id, actor => actor.id)?.ai.reset();
    const actor = host.movement.actor(visual);
    const isControlled = id === host.controlledId;
    if (isControlled && host.canPlaceBodyAt(visual, origin)) {
      host.relocateVisual(visual, origin);
    } else {
      const avoid = [
        ...(isControlled ? [] : [origin]),
        ...host.party.allies
          .filter(other => other.id !== id && other.member.player.health > 0 && !this.fallen.has(other.id))
          .map(other => host.movement.position(other.visual)),
      ];
      if (id !== 'player' && host.scene.player && host.hero.player.health > 0 && !this.fallen.has('player')) {
        avoid.push(host.movement.position(host.player));
      }
      const regions = isControlled ? [] : host.party.forbiddenRegionsForFollower(origin);
      const allowed = regions.length ? (point: Point) => !host.party.isBlockedByStoryRegion(point, regions) : undefined;
      const stepAllowed = allowed
        ? (point: Point) => host.movement.navigation.terrainFree(point) && allowed(point)
        : undefined;
      const landing =
        choosePartyLanding(host.movement.navigation, actor.shape(), origin, actor, avoid, { allowed }) ??
        (allowed
          ? host.movement.navigation.nearestReachableBody(actor.shape(), origin, undefined, actor, [], stepAllowed, allowed)
          : host.movement.navigation.nearestBody(actor.shape(), origin, actor) ??
            host.movement.navigation.nearest(actor.shape(), origin, actor));
      if (landing) host.relocateVisual(visual, landing);
      else if (host.canPlaceBodyAt(visual, origin) && (!allowed || allowed(origin))) host.relocateVisual(visual, origin);
    }
    host.movement.setEnabled(visual, true);
    visual.container.setAlpha(1).setVisible(true);
    setCharacterClip(host.scene.phaserScene, visual, 'idle-south', true);
    host.outcomes.recover(visual);
  }

  revive(id: string, item: string): ItemResult {
    const host = this.host;
    if (host.closed) throw new Error('当前无法复活');
    const party = host.app.session.party;
    if (!party) throw new Error('队伍不可用');
    const dead = party.activeIds.filter(member => !party.alive(member));
    const origin = this.wipeoutPosition ?? host.movement.position(host.controlledVisual);
    const result = party.revive(id, item);
    if (!party.alive(party.controlledId)) party.switchControl(party.livingIds[0]);
    for (const member of dead) if (party.alive(member)) this.reviveMember(member, origin);
    this.clearDefeatState();
    host.party.syncControlled();
    host.app.audio?.ui('heal');
    return result;
  }

  reviveForDebug(id: string): void {
    const host = this.host;
    const party = host.app.session.party;
    if (!party) return;
    const origin = this.wipeoutPosition ?? host.movement.position(host.controlledVisual);
    this.reviveMember(id, origin);
    this.clearDefeatState();
    if (!party.alive(party.controlledId)) party.switchControl(party.livingIds[0]);
    host.party.syncControlled();
    host.app.audio?.ui('heal');
  }

  reviveAtHealer(): void {
    const host = this.host;
    const origin = host.movement.position(host.controlledVisual);
    const result = reviveAtHealer(host.app.session);
    for (const id of result.memberIds) this.reviveMember(id, origin);
    host.party.syncControlled();
    host.app.audio?.ui('heal');
  }

  private clearDefeatState(): void {
    this.clearDefeatedFlag();
    this.host.focusTargetId = undefined;
  }

  dispose(): void {
    this.partyDefeatWork.clear();
    for (const tween of this.deathTweens.values()) tween.stop();
    this.deathTweens.clear();
    this.fallen.clear();
  }
}
