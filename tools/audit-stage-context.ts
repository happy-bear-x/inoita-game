#!/usr/bin/env node
/**
 * 舞台上下文审计：逐个剧本核对舞台地图是否与事件触发地一致，并给出候选落点。
 * 迁移期间用它把「当前地图占位」与「写错的地图」分开。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseCampaign, parseMap, parseWorld } from '../src/application/content-validation.ts';
import { NavigationWorld } from '../src/domain/navigation-world.ts';
import type { WorldMap } from '../src/domain/content.ts';
import { storyConditionReferences } from '../src/domain/story-condition.ts';
import type { StoryCondition } from '../src/domain/story-condition.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import type { StoryEvent, StoryPlace, StorySpot } from '../src/domain/story-graph.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'public', relative), 'utf8'));

const campaign = parseCampaign(read('content/campaign.json')) as Campaign;
const world = parseWorld(read('content/world.json'));
const maps = new Map<string, WorldMap>();
for (const reference of world.maps) maps.set(reference.id, parseMap(read(reference.file)));

const eventsByScript = new Map<string, StoryEvent[]>();
for (const event of campaign.events) {
  const list = eventsByScript.get(event.script) ?? [];
  list.push(event);
  eventsByScript.set(event.script, list);
}

const scriptsByChoice = new Map<string, string[]>();
for (const [scriptName, script] of Object.entries(campaign.scripts)) {
  for (const node of script.nodes) {
    if (node.exit.type === 'choice') {
      const list = scriptsByChoice.get(node.exit.choice) ?? [];
      if (!list.includes(scriptName)) list.push(scriptName);
      scriptsByChoice.set(node.exit.choice, list);
    }
  }
}

interface ContextSpot extends StorySpot { via: string }
interface ContextResult { spots: ContextSpot[]; notes: string[] }

function questIds(condition: StoryCondition | undefined): { id: string; status: string }[] {
  if (!condition) return [];
  if (condition.type === 'quest') return [{ id: condition.quest, status: condition.status }];
  if (condition.type === 'all' || condition.type === 'any') return condition.conditions.flatMap(questIds);
  if (condition.type === 'not') return questIds(condition.condition);
  return [];
}

function placeSpots(place: StoryPlace | undefined, via: string): ContextSpot[] {
  if (!place) return [];
  if (place.type === 'fixed') return [{ map: place.map, x: place.x, y: place.y, source: place.source, via }];
  if (place.type === 'alternatives') return place.spots.map(spot => ({ ...spot, via }));
  return [];
}

function entitiesOnMap(mapId: string): { actor: string; characterId?: string; x: number; y: number; id: string }[] {
  const map = maps.get(mapId);
  if (!map) return [];
  const base = map.entities.map(entity => ({ actor: entity.actor, characterId: entity.characterId, x: entity.x, y: entity.y, id: entity.id }));
  const placed = campaign.placements.filter(placement => placement.map === mapId)
    .map(placement => ({ actor: placement.actor, characterId: placement.characterId, x: placement.x, y: placement.y, id: `placement:${placement.actor}@${placement.map}` }));
  const entries = (campaign.mapEntryPlacements ?? []).filter(placement => placement.map === mapId)
    .map(placement => ({ actor: placement.actor, characterId: placement.characterId, x: placement.x, y: placement.y, id: `entry:${placement.actor}@${placement.map}` }));
  return [...base, ...placed, ...entries];
}

function findEntitySpot(actor: string | undefined, characterId: string | undefined, via: string): ContextSpot[] {
  if (!actor && !characterId) return [];
  const spots: ContextSpot[] = [];
  for (const map of maps.values()) {
    for (const entity of entitiesOnMap(map.id)) {
      if (actor && entity.actor !== actor) continue;
      if (characterId && entity.characterId !== characterId) continue;
      spots.push({ map: map.id, x: entity.x, y: entity.y, source: entity.id, via });
    }
  }
  return spots;
}

function eventSpots(event: StoryEvent, seen = new Set<string>()): ContextResult {
  const notes: string[] = [];
  if (seen.has(event.id)) return { spots: [], notes: ['事件引用成环'] };
  seen.add(event.id);
  const fixed = placeSpots(event.place, `event.place`);
  if (event.place?.type === 'fixed' || event.place?.type === 'alternatives') return { spots: fixed, notes };
  switch (event.source) {
    case 'region': {
      if (!event.map) return { spots: [], notes: ['region 缺少 map'] };
      const region = event.region;
      return { spots: [{ map: event.map, x: region ? region.x + region.width / 2 : 0, y: region ? region.y + region.height / 2 : 0, source: 'event-region', via: 'region' }], notes };
    }
    case 'map-entry':
      return event.map ? { spots: [{ map: event.map, x: 0, y: 0, source: 'map-entry', via: 'map-entry' }], notes } : { spots: [], notes: ['map-entry 缺少 map'] };
    case 'near': {
      const spots = findEntitySpot(event.near, event.nearCharacterId, 'near');
      if (!spots.length) notes.push('near 未找到实体');
      return { spots, notes };
    }
    case 'interaction': {
      const spots = findEntitySpot(event.key, undefined, 'interaction');
      if (!spots.length) notes.push('interaction 未找到实体');
      return { spots, notes };
    }
    case 'battle': {
      const enemy = event.key?.replace(/^(defeat:|health-below-30:)/, '');
      const spots: ContextSpot[] = [];
      for (const map of maps.values()) {
        for (const spawn of map.enemySpawns ?? []) {
          if (spawn.enemyId === enemy) spots.push({ map: map.id, x: spawn.x, y: spawn.y, source: spawn.id, via: 'battle' });
        }
      }
      for (const placement of campaign.enemyPlacements ?? []) {
        if (placement.enemyId === enemy) spots.push({ map: placement.map, x: placement.x, y: placement.y, source: placement.id, via: 'battle' });
      }
      if (!spots.length) notes.push('battle 未找到刷怪点');
      return { spots, notes };
    }
    case 'quest': {
      const spots: ContextSpot[] = [];
      for (const reference of questIds(event.condition)) {
        const quest = campaign.quests.find(candidate => candidate.id === reference.id);
        if (!quest) { notes.push(`quest 引用缺失 ${reference.id}`); continue; }
        const places = reference.status === 'completed' || reference.status === 'ready'
          ? [quest.places?.ready, quest.places?.active, quest.places?.available]
          : reference.status === 'active' || reference.status === 'accepted'
            ? [quest.places?.active, quest.places?.available, quest.places?.ready]
            : [quest.places?.available, quest.places?.active, quest.places?.ready];
        for (const place of places) {
          const found = placeSpots(place, `quest:${reference.id}:${reference.status}`);
          if (found.length) { spots.push(...found); break; }
        }
      }
      if (!spots.length) notes.push('quest 无可用地标');
      return { spots, notes };
    }
    case 'choice': {
      const spots: ContextSpot[] = [];
      for (const reference of storyConditionReferences(event.condition).choices) {
        for (const scriptName of scriptsByChoice.get(reference) ?? []) {
          for (const owner of eventsByScript.get(scriptName) ?? []) {
            if (owner.id === event.id) continue;
            const nested = eventSpots(owner, seen);
            spots.push(...nested.spots);
            notes.push(...nested.notes.map(note => `${owner.id}: ${note}`));
          }
        }
      }
      if (!spots.length) notes.push('choice 未找到出处事件');
      return { spots, notes };
    }
    case 'event': {
      const spots: ContextSpot[] = [];
      for (const reference of storyConditionReferences(event.condition).events) {
        const referenced = campaign.events.find(candidate => candidate.id === reference);
        if (!referenced) { notes.push(`event 引用缺失 ${reference}`); continue; }
        const nested = eventSpots(referenced, seen);
        spots.push(...nested.spots);
        notes.push(...nested.notes.map(note => `${referenced.id}: ${note}`));
      }
      return { spots, notes };
    }
    case 'start':
      return { spots: [{ map: campaign.start.map, x: campaign.start.x, y: campaign.start.y, source: 'start', via: 'start' }], notes };
    case 'inventory':
      return { spots: [], notes: ['inventory 无地图证据'] };
  }
}

function uniqueSpots(spots: ContextSpot[]): ContextSpot[] {
  const seen = new Set<string>();
  return spots.filter(spot => {
    const key = `${spot.map}|${spot.x}|${spot.y}|${spot.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function canStandOn(spot: { map: string; x: number; y: number }): { exists: boolean; inside: boolean; free: boolean } {
  const map = maps.get(spot.map);
  if (!map) return { exists: false, inside: false, free: false };
  const inside = spot.x >= 0 && spot.x < map.width && spot.y >= 0 && spot.y < map.height;
  const navigation = new NavigationWorld(map);
  return { exists: true, inside, free: inside && navigation.terrainFree(spot) };
}

interface StageRow {
  script: string;
  eventIds: string[];
  source: string;
  nodeId: string;
  map: string;
  x: number;
  y: number;
  retain: boolean;
  cast: { id: string; actor: string; x: number; y: number; visible: boolean; unpositioned?: boolean; worldEntityId?: string; characterId?: string }[];
  walks: { target: string; x: number; y: number }[];
  contexts: ContextSpot[];
  preferredMaps: string[];
  notes: string[];
  errors: string[];
}

function preferredEventMaps(owners: StoryEvent[]): string[] {
  const result: string[] = [];
  for (const owner of owners) {
    if (owner.place?.type === 'fixed') result.push(owner.place.map);
    if (owner.place?.type === 'alternatives') result.push(...owner.place.spots.map(spot => spot.map));
  }
  return [...new Set(result)];
}

interface MapScore { map: string; score: number; reasons: string[] }

function scoreCandidate(row: StageRow, map: WorldMap): MapScore {
  let score = 0;
  const reasons: string[] = [];
  const navigation = new NavigationWorld(map);
  const inside = (x: number, y: number) => x >= 0 && x < map.width && y >= 0 && y < map.height;
  if (!row.retain && !inside(row.x, row.y)) { score -= 10; reasons.push('主角越界-10'); }
  if (!row.retain && inside(row.x, row.y) && navigation.terrainFree(row)) { score += 4; reasons.push('主角可站+4'); }
  const visibleCast = row.cast.filter(member => member.visible && !member.unpositioned);
  for (const member of row.cast) {
    if (member.unpositioned) continue;
    if (!inside(member.x, member.y)) { score -= 6; reasons.push(`${member.id}越界-6`); }
  }
  for (const member of visibleCast) {
    if (inside(member.x, member.y) && navigation.terrainFree(member)) score += 1;
  }
  if (visibleCast.length) reasons.push(`可见演员 ${visibleCast.length} 名`);
  const castWorld = row.cast.filter(member => member.worldEntityId || member.characterId);
  for (const member of castWorld) {
    const entity = entitiesOnMap(map.id).find(candidate =>
      (member.worldEntityId ? candidate.id === member.worldEntityId : true)
      && (member.characterId ? candidate.characterId === member.characterId : true));
    if (!entity) continue;
    score += 8;
    reasons.push(`${member.id}实体+8`);
    if (Math.abs(entity.x - member.x) + Math.abs(entity.y - member.y) <= 48) {
      score += 4;
      reasons.push(`${member.id}实体就近+4`);
    }
  }
  const spots = row.contexts.filter(spot => spot.map === map.id);
  if (spots.length) {
    const reference = row.retain && row.walks.length ? row.walks[0] : { x: row.x, y: row.y };
    const nearest = Math.min(...spots.map(spot => Math.abs(spot.x - reference.x) + Math.abs(spot.y - reference.y)));
    if (nearest <= 96) { score += 6; reasons.push(`候选点${nearest}px+6`); }
    else if (nearest <= 192) { score += 3; reasons.push(`候选点${nearest}px+3`); }
  }
  if (row.preferredMaps.includes(map.id)) { score += 5; reasons.push('事件落点+5'); }
  if (map.id === row.map) { score += 2; reasons.push('当前地图+2'); }
  if (row.retain && !visibleCast.length && !row.preferredMaps.length && spots.length === 1) {
    score += 2; reasons.push('保留主角位唯一候选+2');
  }
  return { map: map.id, score, reasons };
}

function chooseMap(row: StageRow): { chosen: string; scores: MapScore[] } {
  const candidates = [...new Set(row.contexts.map(spot => spot.map))];
  const stageMap = maps.get(row.map);
  const scores = candidates.map(mapId => scoreCandidate(row, maps.get(mapId)!));
  if (!stageMap) return { chosen: row.map, scores };
  if (candidates.includes(row.map)) return { chosen: row.map, scores };
  const stageScore = scoreCandidate(row, stageMap);
  scores.push(stageScore);
  // 当前地图本身合法时不主动搬家；只有落点问题才依据候选图重选。
  const playerOut = row.x < 0 || row.x >= stageMap.width || row.y < 0 || row.y >= stageMap.height;
  const playerBroken = !row.retain && (playerOut || !new NavigationWorld(stageMap).terrainFree(row));
  const castBroken = row.cast.some(member => {
    if (member.unpositioned) return false;
    return member.x < 0 || member.x >= stageMap.width || member.y < 0 || member.y >= stageMap.height;
  });
  const retainEmptyMoved = row.retain && !row.cast.length && candidates.length === 1 && candidates[0] !== row.map;
  if (!playerBroken && !castBroken && !retainEmptyMoved) return { chosen: row.map, scores };
  const best = scores.filter(entry => entry.map !== row.map).sort((a, b) => b.score - a.score)[0];
  if (!best) return { chosen: row.map, scores };
  if (best.score <= stageScore.score) return { chosen: row.map, scores };
  return { chosen: best.map, scores };
}

const rows: StageRow[] = [];

for (const [scriptName, script] of Object.entries(campaign.scripts)) {
  const owners = eventsByScript.get(scriptName) ?? [];
  const contexts: ContextSpot[] = [];
  const notes: string[] = [];
  for (const owner of owners) {
    const result = eventSpots(owner);
    contexts.push(...result.spots);
    notes.push(...result.notes.map(note => `${owner.id}: ${note}`));
  }
  const uniqueContexts = uniqueSpots(contexts);
  for (const node of script.nodes) {
    const actions = [
      ...(node.stage ? [{ action: node.stage, presentation: [node.stage] }] : []),
      ...node.presentation.filter(action => action.type === 'stage').map(action => ({ action, presentation: node.presentation })),
    ];
    const seenStages = new Set<object>();
    for (const { action, presentation } of actions) {
      if (seenStages.has(action)) continue;
      seenStages.add(action);
      if (action.type !== 'stage') continue;
      const startIndex = presentation.indexOf(action);
      const walks = presentation.slice(startIndex + 1)
        .filter((candidate): candidate is Extract<typeof candidate, { type: 'walk' }> => candidate.type === 'walk');
      rows.push({
        script: scriptName, eventIds: owners.map(owner => owner.id), source: owners[0]?.source ?? 'none',
        nodeId: node.id, map: action.map, x: action.x, y: action.y, retain: action.retainPlayerPosition === true,
        cast: action.cast.map(member => ({
          id: member.id, actor: member.actor, x: member.x, y: member.y, visible: member.visible,
          unpositioned: member.unpositioned, worldEntityId: member.worldEntityId, characterId: member.characterId,
        })),
        walks: walks.map(walk => ({ target: walk.target, x: walk.x, y: walk.y })),
        contexts: uniqueContexts, preferredMaps: preferredEventMaps(owners), notes, errors: [],
      });
    }
  }
}

for (const row of rows) {
  const stageMap = maps.get(row.map);
  if (!stageMap) { row.errors.push(`地图缺失 ${row.map}`); continue; }
  const navigation = new NavigationWorld(stageMap);
  const playerValid = row.x >= 0 && row.x < stageMap.width && row.y >= 0 && row.y < stageMap.height && navigation.terrainFree(row);
  if (!playerValid) row.errors.push(`主角落点无效 ${row.map} (${row.x},${row.y})`);
  for (const member of row.cast) {
    if (member.unpositioned) continue;
    const inside = member.x >= 0 && member.x < stageMap.width && member.y >= 0 && member.y < stageMap.height;
    if (!inside) row.errors.push(`演员越界 ${member.id} ${row.map} (${member.x},${member.y})`);
    else if (member.visible && !navigation.terrainFree(member)) row.errors.push(`演员落点无效 ${member.id} ${row.map} (${member.x},${member.y})`);
  }
  const contextMaps = [...new Set(row.contexts.map(spot => spot.map))];
  if (contextMaps.length && !contextMaps.includes(row.map)) row.errors.push(`地图不在事件候选内：舞台 ${row.map} / 候选 ${contextMaps.join('、')}`);
  const contextValid = row.contexts.map(spot => {
    const stand = canStandOn(spot);
    return `${spot.map}(${Math.round(spot.x)},${Math.round(spot.y)})${stand.free ? '可站' : stand.inside ? '不可站' : '越界'}←${spot.via}`;
  });
  if (!contextValid.length) contextValid.push('无候选');
  if (row.errors.length) {
    const proposal = chooseMap(row);
    const scoreText = proposal.scores
      .sort((a, b) => b.score - a.score)
      .map(entry => `${entry.map}:${entry.score}(${entry.reasons.join('、')})`)
      .join('；');
    console.log([
      `${row.script}/${row.nodeId} [${row.source}] 事件 ${row.eventIds.join(',') || '-'}`,
      `舞台 ${row.map} (${row.x},${row.y})${row.retain ? ' retainPlayer' : ''}`,
      `候选 ${contextValid.join('；')}`,
      `错误 ${row.errors.join('；')}`,
      row.walks.length ? `走位 ${row.walks.map(walk => `${walk.target}→(${walk.x},${walk.y})`).join('，')}` : '',
      row.notes.length ? `备注 ${row.notes.join('；')}` : '',
      `建议 ${proposal.chosen}${proposal.chosen !== row.map ? '（改图）' : ''} 评分 ${scoreText}`,
    ].filter(Boolean).join('\n  '));
  }
}

const firstStageOfScript = new Set<string>();
for (const row of rows) {
  if (firstStageOfScript.has(row.script)) continue;
  firstStageOfScript.add(row.script);
  const contextMaps = [...new Set(row.contexts.map(spot => spot.map))];
  if (!contextMaps.length || contextMaps.includes(row.map)) continue;
  console.log(`候选不符 ${row.script}/${row.nodeId} [${row.source}] 舞台 ${row.map} (${row.x},${row.y}) 候选 ${contextMaps.join('、')}`);
}
console.log(`\n共 ${rows.length} 个舞台，输出 ${rows.filter(row => row.errors.length).length} 个有问题的舞台。`);
