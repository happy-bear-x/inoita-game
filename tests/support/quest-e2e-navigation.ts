import assert from 'node:assert/strict';
import type { ActorDefinition, EntityPlacement, WorldMap } from '../../src/domain/content.ts';
import { withinInteractionRange } from '../../src/domain/interaction.ts';
import { authoredPlacements } from '../../src/domain/map-placement.ts';
import { overlapsFootRect, type GameRectangle, type Point } from '../../src/domain/navigation.ts';
import { mirroredCollision, NavigationWorld } from '../../src/domain/navigation-world.ts';
import type { Session } from '../../src/domain/session.ts';
import type { StoryEvent } from '../../src/domain/story-graph.ts';
import { storyExitId } from '../../src/domain/story-world.ts';
import type { ContentSourceIndexes, QuestHarnessContent } from './quest-e2e-indexes.ts';

export type ObstacleTarget =
  | { kind: 'region'; region: GameRectangle }
  | { kind: 'entity'; entity: EntityPlacement };

export function createQuestNavigation(
  content: QuestHarnessContent,
  sources: ContentSourceIndexes,
  session: Session,
  kiyanActor: ActorDefinition,
  navOptions?: { enforceOneShotRegionGates?: boolean },
) {
  const enforceOneShotRegionGates = navOptions?.enforceOneShotRegionGates ?? false;
  const currentMapObj = (): WorldMap => {
    const mapId = session.storyWorld.currentLocation?.map ?? content.campaign.start.map;
    const found = content.maps.get(mapId);
    assert.ok(found, `地图不存在：${mapId}`);
    return found;
  };

  let visCacheVer = '';
  const visCacheByMap = new Map<string, EntityPlacement[]>();

  const visibleEntities = (mapId?: string): EntityPlacement[] => {
    const map = mapId ? content.maps.get(mapId)! : currentMapObj();
    const ver = `${session.storyWorld.revision}\0${session.questBook.version}\0${session.hero?.level ?? 1}`;
    if (ver !== visCacheVer) {
      visCacheVer = ver;
      visCacheByMap.clear();
    }
    const hit = visCacheByMap.get(map.id);
    if (hit) return hit;
    const authored = sources.placementsByMap.get(map.id) ?? authoredPlacements(map, content.campaign);
    const activeAuthored = authored.filter(entity => session.visible(entity));
    const base = map.entities.filter(
      entity =>
        !activeAuthored.some(a => (a.characterId && entity.characterId ? a.characterId === entity.characterId : a.actor === entity.actor)),
    );
    const projected = session.storyWorld
      .projectEntities(map.id, [...base, ...authored], authored)
      .filter(
        entity =>
          session.visible(entity) &&
          session.storyWorld.actorVisible(map.id, entity.actor, entity.characterId),
      );
    visCacheByMap.set(map.id, projected);
    return projected;
  };

  const isExitOpen = (mapId: string, ex: WorldMap['exits'][number]): boolean => {
    const eid = storyExitId(mapId, ex);
    const ruleCond = sources.exitRuleByKey.get(`${mapId}\0${eid}`);
    const ruleOk = !ruleCond || session.evaluateCondition(ruleCond);
    return ruleOk && session.storyWorld.exitEnabled(mapId, ex);
  };

  const computeMapCellsFromStarts = (
    mapId: string,
    starts: readonly Point[],
    ignoreEntityIds?: ReadonlySet<string>,
  ): { cells: Point[]; entities: EntityPlacement[] } => {
    const map = content.maps.get(mapId);
    assert.ok(map, `导航校验目标地图不存在：${mapId}`);
    const entities = visibleEntities(mapId);
    const obstacleParts: string[] = [];
    const obstacleEntities: { entity: EntityPlacement; col: NonNullable<ReturnType<typeof mirroredCollision>> }[] = [];
    for (const entity of entities) {
      if (ignoreEntityIds?.has(entity.id)) continue;
      const col = mirroredCollision(content.world.actors[entity.actor]?.collision, entity.flip);
      if (!col) continue;
      obstacleEntities.push({ entity, col });
      obstacleParts.push(`${entity.actor}@${entity.x},${entity.y},${entity.flip ? 1 : 0}`);
    }
    obstacleParts.sort();
    const obstacleSig = obstacleParts.join('|');

    const completedSet = enforceOneShotRegionGates ? new Set(session.runtimeState.completedEvents) : undefined;
    const activeGuards: { region: GameRectangle; pushbackTarget?: Point }[] = [];
    const oneShotGates: GameRectangle[] = [];
    const regionParts: string[] = [];
    for (const entry of sources.regionEventsByMap.get(mapId) ?? []) {
      const ev = entry.event;
      if (!ev.region) continue;
      if (entry.isPushbackGuard) {
        if (!ev.condition || session.evaluateCondition(ev.condition)) {
          activeGuards.push({ region: ev.region, pushbackTarget: entry.pushbackTarget });
          regionParts.push(`G:${ev.id}`);
        }
      } else if (enforceOneShotRegionGates && !ev.repeat && !completedSet!.has(ev.id)) {
        if (!ev.condition || session.evaluateCondition(ev.condition)) {
          oneShotGates.push(ev.region);
          regionParts.push(`R:${ev.id}`);
        }
      }
    }
    const regionSig = regionParts.join(',');

    const selfExits = map.exits.filter(ex => ex.destination === mapId && isExitOpen(mapId, ex));
    const selfSig = selfExits.map(ex => `${ex.x},${ex.y},${ex.width},${ex.height}->${ex.spawn.x},${ex.spawn.y}`).join(';');
    const startsSig = starts.map(s => `${Math.round(s.x)},${Math.round(s.y)}`).join(';');
    const cacheKey = `${mapId}\0${obstacleSig}\0${regionSig}\0${selfSig}\0${startsSig}`;
    const cached = sources.bfsCache.get(cacheKey);
    if (cached) return { cells: cached, entities };

    const nav = new NavigationWorld(map);
    for (const { entity, col } of obstacleEntities) {
      nav.register({
        shape: () => ({ collision: col }),
        position: () => entity,
        enabled: () => true,
        faction: () => 'neutral',
      });
    }

    const findGuardAt = (pt: Point) => activeGuards.find(g => overlapsFootRect(pt, g.region));
    const isStoppedByOneShotGate = (pt: Point): boolean =>
      oneShotGates.length > 0 && oneShotGates.some(rect => overlapsFootRect(pt, rect));

    const visited = new Set<number>();
    const queue: number[] = [];
    const cells: Point[] = [];
    const seedPoint = (sp: Point) => {
      let targetSp = sp;
      const initialGuard = findGuardAt(targetSp);
      if (initialGuard) {
        if (initialGuard.pushbackTarget && !findGuardAt(initialGuard.pushbackTarget)) {
          targetSp = initialGuard.pushbackTarget;
        } else {
          let bestOut: Point | undefined;
          let bestDist = Infinity;
          for (let cy = 0; cy < map.rows; cy++) {
            for (let cx = 0; cx < map.columns; cx++) {
              const cand = { x: cx * map.tileSize + map.tileSize / 2, y: cy * map.tileSize + map.tileSize / 2 };
              if (findGuardAt(cand) || !nav.canPlace(kiyanActor, cand)) continue;
              const d = Math.hypot(cand.x - sp.x, cand.y - sp.y);
              if (d < bestDist) {
                bestDist = d;
                bestOut = cand;
              }
            }
          }
          if (!bestOut) return;
          targetSp = bestOut;
        }
      }
      const p = nav.nearestBody(kiyanActor, targetSp) ?? nav.nearest(kiyanActor, targetSp);
      if (!p) return;
      const cx = Math.floor(p.x / map.tileSize);
      const cy = Math.floor(p.y / map.tileSize);
      if (cx < 0 || cy < 0 || cx >= map.columns || cy >= map.rows) return;
      const cellCenter = { x: cx * map.tileSize + map.tileSize / 2, y: cy * map.tileSize + map.tileSize / 2 };
      if (findGuardAt(cellCenter)) return;
      const idx = cy * map.columns + cx;
      if (visited.has(idx)) return;
      visited.add(idx);
      cells.push(cellCenter);
      if (!isStoppedByOneShotGate(cellCenter)) queue.push(idx);
    };

    for (const sp of starts) seedPoint(sp);
    const triggeredSelfExits = new Set<number>();
    let head = 0;
    while (head < queue.length) {
      while (head < queue.length) {
        const cell = queue[head++]!;
        const cx = cell % map.columns;
        const cy = Math.floor(cell / map.columns);
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= map.columns || ny >= map.rows) continue;
          const nidx = ny * map.columns + nx;
          if (visited.has(nidx)) continue;
          const pt = { x: nx * map.tileSize + map.tileSize / 2, y: ny * map.tileSize + map.tileSize / 2 };
          if (findGuardAt(pt)) continue;
          if (!nav.canPlace(kiyanActor, pt)) continue;
          visited.add(nidx);
          cells.push(pt);
          if (!isStoppedByOneShotGate(pt)) queue.push(nidx);
        }
      }
      for (let i = 0; i < selfExits.length; i++) {
        if (triggeredSelfExits.has(i)) continue;
        const ex = selfExits[i]!;
        if (cells.some(pt => overlapsFootRect(pt, ex))) {
          triggeredSelfExits.add(i);
          seedPoint(ex.spawn);
        }
      }
    }

    if (sources.bfsCache.size >= 65536) sources.bfsCache.clear();
    sources.bfsCache.set(cacheKey, cells);
    return { cells, entities };
  };

  let reachCacheKey = '';
  let reachCacheMaps: ReadonlySet<string> = new Set();
  let reachCacheEntrances: ReadonlyMap<string, Point[]> = new Map();

  const pushUniquePoint = (list: Point[], pt: Point): boolean => {
    if (list.some(existing => existing.x === pt.x && existing.y === pt.y)) return false;
    list.push({ x: pt.x, y: pt.y });
    return true;
  };

  const initialSeedsForOriginMap = (startMap: string, completedEvents: ReadonlySet<string>): Point[] => {
    const seeds: Point[] = [];
    const loc = session.storyWorld.currentLocation;
    if (loc?.map === startMap) {
      pushUniquePoint(seeds, { x: loc.x, y: loc.y });
      return seeds;
    }
    if (startMap === content.campaign.start.map) {
      pushUniquePoint(seeds, { x: content.campaign.start.x, y: content.campaign.start.y });
    }
    for (const landing of sources.storyEntryLandingsByMap.get(startMap) ?? []) {
      if (completedEvents.has(landing.eventId)) {
        pushUniquePoint(seeds, landing.point);
      }
    }
    for (const inc of sources.upstreamIncomingExits.get(startMap) ?? []) {
      if (isExitOpen(inc.fromMap, inc.exit)) {
        pushUniquePoint(seeds, inc.point);
      }
    }
    if (seeds.length === 0) {
      for (const pt of sources.mapEntrances.get(startMap) ?? []) {
        pushUniquePoint(seeds, pt);
      }
    }
    return seeds;
  };

  const computeReachableGraph = (originMapId?: string) => {
    const startMap = originMapId ?? session.storyWorld.currentLocation?.map ?? content.campaign.start.map;
    const loc = session.storyWorld.currentLocation;
    const locKey = loc?.map === startMap ? `${Math.round(loc.x)},${Math.round(loc.y)}` : '';
    const key = `${startMap}\0${locKey}\0${session.storyWorld.revision}\0${session.questBook.version}\0${session.runtimeState.sequence}`;
    if (key === reachCacheKey) {
      return { maps: reachCacheMaps, entrancesByMap: reachCacheEntrances };
    }

    const completedEvents = new Set(session.runtimeState.completedEvents);
    const entrancesByMap = new Map<string, Point[]>();
    entrancesByMap.set(startMap, initialSeedsForOriginMap(startMap, completedEvents));
    const queue = [startMap];
    const inQueue = new Set<string>([startMap]);

    for (let i = 0; i < queue.length; i++) {
      const mid = queue[i]!;
      inQueue.delete(mid);
      const mapObj = content.maps.get(mid);
      if (!mapObj) continue;
      const mapStarts = entrancesByMap.get(mid)!;
      const { cells } = computeMapCellsFromStarts(mid, mapStarts);
      for (const ex of mapObj.exits) {
        if (ex.destination === mid || !content.maps.has(ex.destination)) continue;
        if (!isExitOpen(mid, ex)) continue;
        if (!cells.some(pt => overlapsFootRect(pt, ex))) continue;
        let destStarts = entrancesByMap.get(ex.destination);
        if (!destStarts) {
          destStarts = [];
          entrancesByMap.set(ex.destination, destStarts);
        }
        if (pushUniquePoint(destStarts, ex.spawn) && !inQueue.has(ex.destination)) {
          inQueue.add(ex.destination);
          queue.push(ex.destination);
        }
      }
    }

    const reached = new Set<string>(entrancesByMap.keys());
    reachCacheKey = key;
    reachCacheMaps = reached;
    reachCacheEntrances = entrancesByMap;
    return { maps: reached, entrancesByMap };
  };

  const reachableMapsFrom = (originMapId?: string): ReadonlySet<string> => computeReachableGraph(originMapId).maps;

  const reachableEntrancesFor = (targetMapId: string, originMapId?: string): readonly Point[] =>
    computeReachableGraph(originMapId).entrancesByMap.get(targetMapId) ?? [];

  const pickBestReachableEntrance = (
    targetMapId: string,
    originMapId?: string,
    targetHint?: Point,
  ): Point | undefined => {
    const ents = reachableEntrancesFor(targetMapId, originMapId);
    if (ents.length <= 1) return ents[0];
    const mapObj = content.maps.get(targetMapId);
    if (!mapObj) return ents[0];
    let best = ents[0]!;
    let bestScore = -Infinity;
    for (const ent of ents) {
      const { cells } = computeMapCellsFromStarts(targetMapId, [ent]);
      let score = cells.length;
      const hasReturnExit = mapObj.exits.some(
        ex => ex.destination !== targetMapId && isExitOpen(targetMapId, ex) && cells.some(pt => overlapsFootRect(pt, ex)),
      );
      if (hasReturnExit) score += 10_000;
      if (targetHint) {
        let minDist = Infinity;
        for (const pt of cells) {
          const d = Math.hypot(pt.x - targetHint.x, pt.y - targetHint.y);
          if (d < minDist) minDist = d;
        }
        if (minDist <= 48) score += 1_000_000 - minDist;
      }
      if (score > bestScore) {
        bestScore = score;
        best = ent;
      }
    }
    return best;
  };

  const reachableCellsWithDynamicObstacles = (
    mapId: string,
    options?: { extraStarts?: readonly Point[]; ignoreEntityIds?: ReadonlySet<string> },
  ): { cells: Point[]; entities: EntityPlacement[] } => {
    const graphEntrances = reachableEntrancesFor(mapId);
    const completedEvents = new Set(session.runtimeState.completedEvents);
    const baseStarts: Point[] =
      graphEntrances.length > 0 ? [...graphEntrances] : initialSeedsForOriginMap(mapId, completedEvents);
    for (const extra of options?.extraStarts ?? []) {
      pushUniquePoint(baseStarts, extra);
    }
    return computeMapCellsFromStarts(mapId, baseStarts, options?.ignoreEntityIds);
  };

  const isEnemySpawnReachable = (mapId: string, enemyActorId: string | undefined, spawnPos: Point): boolean => {
    const map = content.maps.get(mapId);
    if (!map) return false;
    const nav = new NavigationWorld(map);
    const actorDef = (enemyActorId ? content.world.actors[enemyActorId] : undefined) ?? kiyanActor;
    const snapped = nav.nearestBody(actorDef, spawnPos) ?? nav.nearest(actorDef, spawnPos) ?? spawnPos;
    const { cells } = reachableCellsWithDynamicObstacles(mapId);
    return cells.some(pt => Math.hypot(pt.x - snapped.x, pt.y - snapped.y) <= 48);
  };

  const assertRegionReachable = (mapId: string, region: GameRectangle, label: string): Point => {
    const { cells, entities } = reachableCellsWithDynamicObstacles(mapId);
    const hit = cells.find(pt => overlapsFootRect(pt, region));
    if (!hit) {
      const blockers = entities
        .filter(e => Math.hypot(e.x - (region.x + region.width / 2), e.y - (region.y + region.height / 2)) < 96)
        .map(e => `${e.actor}(${e.characterId ?? e.id})@${e.x},${e.y}`);
      assert.fail(
        `区域触发框不可达或被动态路障堵死 [${label}] map=${mapId} region=${JSON.stringify(region)} 附近在场实体=[${blockers.join(', ')}]`,
      );
    }
    return hit;
  };

  const assertEntityApproachable = (mapId: string, entity: EntityPlacement, label: string): Point => {
    const actor = content.world.actors[entity.actor];
    assert.ok(actor, `角色定义缺失：${entity.actor}`);
    const isShop = content.shopActors?.has(entity.actor) ?? false;
    const { cells, entities } = reachableCellsWithDynamicObstacles(mapId);
    const hit = cells.find(pt => withinInteractionRange(pt, entity, actor, !!entity.flip, isShop));
    if (!hit) {
      const blockers = entities
        .filter(e => e.id !== entity.id && Math.hypot(e.x - entity.x, e.y - entity.y) < 64)
        .map(e => `${e.actor}(${e.characterId ?? e.id})@${e.x},${e.y}`);
      assert.fail(
        `在场目标不可接近或被路障隔绝 [${label}] map=${mapId} target=${entity.actor}(${entity.characterId ?? entity.id})@${entity.x},${entity.y} 附近实体=[${blockers.join(', ')}]`,
      );
    }
    return hit;
  };

  const findBlockingUnlockEvents = (
    mapId: string,
    target: ObstacleTarget,
    isCandidateEvent: (ev: StoryEvent) => boolean,
  ): StoryEvent[] => {
    const map = content.maps.get(mapId);
    if (!map) return [];
    const entities = visibleEntities(mapId);
    const entitiesByEvent = new Map<
      StoryEvent,
      { ids: Set<string>; items: { entity: EntityPlacement; col: NonNullable<ReturnType<typeof mirroredCollision>> }[] }
    >();
    const allRemovableIds = new Set<string>();

    for (const entity of entities) {
      if (target.kind === 'entity' && entity.id === target.entity.id) continue;
      const col = mirroredCollision(content.world.actors[entity.actor]?.collision, entity.flip);
      if (!col) continue;
      const evs = (sources.eventsHidingActorOnMap.get(`${mapId}\0${entity.characterId ?? entity.actor}`) ?? [])
        .filter((ev, idx, arr) => arr.indexOf(ev) === idx && isCandidateEvent(ev));
      if (!evs.length) continue;
      allRemovableIds.add(entity.id);
      for (const ev of evs) {
        let bucket = entitiesByEvent.get(ev);
        if (!bucket) {
          bucket = { ids: new Set(), items: [] };
          entitiesByEvent.set(ev, bucket);
        }
        if (!bucket.ids.has(entity.id)) {
          bucket.ids.add(entity.id);
          bucket.items.push({ entity, col });
        }
      }
    }
    if (allRemovableIds.size === 0) return [];

    const targetReached = (cells: readonly Point[]): boolean => {
      if (target.kind === 'region') {
        return cells.some(pt => overlapsFootRect(pt, target.region));
      }
      const actor = content.world.actors[target.entity.actor];
      if (!actor) return false;
      const isShop = content.shopActors?.has(target.entity.actor) ?? false;
      return cells.some(pt => withinInteractionRange(pt, target.entity, actor, !!target.entity.flip, isShop));
    };

    const allCleared = reachableCellsWithDynamicObstacles(mapId, { ignoreEntityIds: allRemovableIds }).cells;
    if (!targetReached(allCleared)) return [];

    const baseCells = reachableCellsWithDynamicObstacles(mapId).cells;
    const cellKey = (pt: Point) => Math.floor(pt.y / map.tileSize) * map.columns + Math.floor(pt.x / map.tileSize);
    const baseKeySet = new Set(baseCells.map(cellKey));
    const kiyanCol = kiyanActor.collision;
    const playerPad = Math.max(kiyanCol?.width ?? 16, kiyanCol?.height ?? 16) + map.tileSize;

    const directUnblockers: StoryEvent[] = [];
    const frontierNecessary: StoryEvent[] = [];
    const innerNecessary: StoryEvent[] = [];

    for (const [ev, bucket] of entitiesByEvent) {
      const afterOnlyThis = reachableCellsWithDynamicObstacles(mapId, { ignoreEntityIds: bucket.ids }).cells;
      if (targetReached(afterOnlyThis)) {
        directUnblockers.push(ev);
        continue;
      }
      const withoutThis = new Set<string>();
      for (const id of allRemovableIds) {
        if (!bucket.ids.has(id)) withoutThis.add(id);
      }
      const needed = !targetReached(reachableCellsWithDynamicObstacles(mapId, { ignoreEntityIds: withoutThis }).cells);
      if (!needed) continue;

      const opensNewArea = afterOnlyThis.some(pt => {
        if (baseKeySet.has(cellKey(pt))) return false;
        return bucket.items.every(({ entity, col }) => {
          const left = entity.x + col.x - playerPad;
          const right = entity.x + col.x + col.width + playerPad;
          const top = entity.y + col.y - playerPad;
          const bottom = entity.y + col.y + col.height + playerPad;
          return pt.x < left || pt.x > right || pt.y < top || pt.y > bottom;
        });
      });
      if (opensNewArea) frontierNecessary.push(ev);
      else innerNecessary.push(ev);
    }

    return [...directUnblockers, ...frontierNecessary, ...innerNecessary];
  };

  const canStaticallyWalkBetween = (fromMapId: string, toMapId: string): boolean => {
    if (fromMapId === toMapId) return true;
    return sources.staticReachableByMap.get(fromMapId)?.has(toMapId) ?? false;
  };

  const hasFormalStoryBridgeToIsland = (targetMapId: string): boolean => {
    if (sources.storyBridgeMaps.has(targetMapId)) return true;
    for (const bridgeMap of sources.storyBridgeMaps) {
      if (sources.staticReachableByMap.get(bridgeMap)?.has(targetMapId)) return true;
    }
    return false;
  };

  return {
    currentMapObj,
    visibleEntities,
    reachableMapsFrom,
    reachableEntrancesFor,
    pickBestReachableEntrance,
    isEnemySpawnReachable,
    canStaticallyWalkBetween,
    hasFormalStoryBridgeToIsland,
    reachableCellsWithDynamicObstacles,
    assertRegionReachable,
    assertEntityApproachable,
    findBlockingUnlockEvents,
  };
}
