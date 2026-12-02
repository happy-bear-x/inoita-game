import { LOGIC_FRAME_MS } from '../domain/battle.ts';
import { combatActor } from '../domain/combat-actor-lookup.ts';
import type { WorldCombatHost } from './world-combat-types.ts';

export function reportWorldCombatTick(host: WorldCombatHost): void {
  if (host.closed) return;
  const counters = host.diagnosticCounters;
  const enemies = host.enemies.arena.filter(enemy => !host.pendingDefeats.has(enemy.key)).length;
  if (!enemies && !counters.hits && !counters.damageDealt && !counters.damageTaken) return;
  const tick = {
    map: host.scene.map?.id,
    controlled: host.controlledId,
    target: host.targetId ?? null,
    action: host.attackState,
    skill: host.combat?.activeAction()?.skill?.id ?? null,
    enemies,
    aliveParty: host.activeParty.filter(id => (host.memberOf(id)?.player.health ?? 0) > 0).length,
    hits: counters.hits,
    damageDealt: counters.damageDealt,
    damageTaken: counters.damageTaken,
  };
  counters.hits = 0;
  counters.damageDealt = 0;
  counters.damageTaken = 0;
  globalThis.storyDiagnostics?.record('combat-tick', tick, false);
}

export function buildWorldCombatDiagnostics(host: WorldCombatHost) {
  if (host.closed) return { closed: true };
  const now = (host.app.session.combatTick ?? 0) * LOGIC_FRAME_MS;
  const conditions = host.conditions.captureState();
  const own = <T>(pairs: [string, T[]][], id: string): T[] => pairs.find(([actor]) => actor === id)?.[1] ?? [];
  const summarizePath = (path: readonly { x: number; y: number }[]) =>
    path.length ? { length: path.length, first: path[0], last: path.at(-1) } : { length: 0 };
  const aiOf = (id: string) => (id === 'player' ? host.party.heroAi : combatActor(host.party.allies, id, actor => actor.id)?.ai);
  const member = (id: string) => {
    const visual = host.visualOf(id);
    const memberState = host.memberOf(id);
    const aiState = aiOf(id)?.captureState();
    return {
      id,
      alive: (memberState?.player.health ?? 0) > 0,
      health: memberState?.player.health ?? null,
      mana: memberState?.player.mana ?? null,
      position: visual ? host.movement.position(visual) : null,
      facing: id === 'player' ? host.scene.facing : (combatActor(host.party.allies, id, actor => actor.id)?.facing ?? null),
      visible: visual?.container.visible ?? false,
      controller: host.party.partyControllers.get(id)?.snapshot() ?? null,
      ai: aiState ? { ...aiState, path: summarizePath(aiState.path) } : null,
      move: visual ? (host.movement.state(visual) ?? null) : null,
      conditions: {
        buffs: own(conditions.buffs, id).map(buff => ({ id: buff.id, remainingMs: buff.remainingMs })),
        states: own(conditions.states, id).map(state => ({ id: state.id, remainingMs: state.remainingMs })),
        temporary: own(conditions.temporary, id).map(([key, value]) => ({ key, value })),
      },
      fallen: host.defeats.fallen.has(id),
      pendingLoad: host.party.pendingAllies.has(id),
    };
  };
  return {
    controlled: host.controlledId,
    attack: host.attackState,
    skill: host.combat?.activeAction()?.skill?.id ?? null,
    target: host.targetId ?? null,
    focusTarget: host.focusTargetId ?? null,
    inCombat: !!host.focusTargetId || host.enemies.awareness.inCombat(now),
    cannotMove: host.playerCannotMove(),
    cannotAct: host.playerCannotAct(),
    defeated: host.defeats.defeated,
    actionsSuspended: host.party.partyActionsSuspended,
    runtime: {
      paused: host.runtime.paused,
      pauseOwners: host.runtime.pauseOwners,
      idle: host.runtime.idle,
      pending: host.runtime.pendingCount,
    },
    awareness: {
      quietForMs: host.enemies.awareness.quietFor(now),
      ...host.enemies.awareness.tactics(host.controlledId, host.activeParty, host.focusTargetId),
    },
    party: host.activeParty.map(member),
    enemies: host.enemies.arena.map(enemy => ({
      id: enemy.key,
      enemy: enemy.definition.id,
      rosterEnemy: host.roster.enemy(enemy.key)?.enemyId ?? null,
      state: enemy.controller?.actionState() ?? null,
      position: host.movement.position(enemy.visual),
      health: host.roster.enemySnapshot(enemy.key, enemy.definition, host.hero.level)?.health ?? null,
      pendingDefeat: host.pendingDefeats.has(enemy.key),
      summonedBy: enemy.summonedBy ?? null,
      visible: enemy.visual.container.visible,
    })),
    relocationFailures: [...host.party.relocationFailures],
    followerCatchUps: host.party.followerCatchUps,
    partyFollow: host.activeParty.map(id => ({
      id,
      ...(id === 'player' ? host.party.heroAi : combatActor(host.party.allies, id, a => a.id)?.ai)?.follower?.diagnostics,
    })),
  };
}
