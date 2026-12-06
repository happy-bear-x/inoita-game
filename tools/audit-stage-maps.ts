#!/usr/bin/env node
/**
 * 舞台地图审计：逐个剧本核对舞台是否写死具体地图，并收集全部静态走位错误。
 * 迁移期间用它拿到全量清单，不再靠 validate:content 每次只报第一条。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import type { WorldMap } from '../src/domain/content.ts';
import type { StoryNode } from '../src/domain/story-graph.ts';
import type { StoryStage } from '../src/domain/story-performance.ts';
import { parseCampaign, parseMap, parseWorld } from '../src/application/content-validation.ts';
import { validateStoryPerformance } from '../src/application/story-performance-validation.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'public', relative), 'utf8'));

const campaign = parseCampaign(read('content/campaign.json'));
const world = parseWorld(read('content/world.json'));
const maps = new Map<string, WorldMap>();
for (const reference of world.maps) {
  const map = parseMap(read(reference.file));
  maps.set(map.id, map);
}

const errors: Error[] = [];
validateStoryPerformance(world, campaign, maps, undefined, error => errors.push(error));

type NodeAction = StoryNode['presentation'][number];
const NON_VISUAL_ACTIONS = new Set<NodeAction['type']>(['sound', 'music', 'stop-audio', 'quest-popup']);
const hasVisibleAction = (action: NodeAction): boolean =>
  action.type === 'parallel' ? action.actions.some(hasVisibleAction) : !NON_VISUAL_ACTIONS.has(action.type);

const eventScripts = new Set(campaign.events.map(event => event.script));
let stages = 0, missingMap = 0;
const stagelessEvents: string[] = [];
for (const [scriptName, script] of Object.entries(campaign.scripts)) {
  let hasStage = false, hasVisiblePresentation = false;
  for (const node of script.nodes) {
    const actions: StoryStage[] = [
      ...(node.stage ? [node.stage] : []),
      ...node.presentation.filter((action): action is StoryStage => action.type === 'stage'),
    ];
    for (const action of actions) {
      stages++;
      hasStage = true;
      if (!action.map) missingMap++;
    }
    if (node.presentation.some(hasVisibleAction)) hasVisiblePresentation = true;
  }
  if (eventScripts.has(scriptName) && hasVisiblePresentation && !hasStage) stagelessEvents.push(scriptName);
}

const raw = fs.readFileSync(path.join(ROOT, 'public', 'content', 'campaign.json'), 'utf8');
const dynamicMarkers = (raw.match(/"mapFromWorld"/g) ?? []).length;
console.log(`舞台动作 ${stages} 个，缺地图 ${missingMap} 个，无舞台事件脚本 ${stagelessEvents.length} 个，残留 mapFromWorld ${dynamicMarkers} 处`);
if (!errors.length && !missingMap && !dynamicMarkers && !stagelessEvents.length) {
  console.log('舞台地图审计通过');
  process.exitCode = 0;
} else {
  for (const name of stagelessEvents) console.error(`- 事件脚本缺少具体舞台地图：${name}`);
  for (const error of errors) console.error(`- ${error.message}`);
  process.exitCode = 1;
}
