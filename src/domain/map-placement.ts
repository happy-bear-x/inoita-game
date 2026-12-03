import type { Campaign } from './campaign.ts';
import type { EntityPlacement, WorldMap } from './content.ts';

function replacesMapEntity(authored: EntityPlacement, entity: EntityPlacement): boolean {
  return authored.characterId && entity.characterId
    ? authored.characterId === entity.characterId
    : authored.actor === entity.actor;
}

export function authoredPlacements(map: WorldMap, campaign: Campaign): EntityPlacement[] {
  return campaign.placements.filter(entity => entity.map === map.id);
}

export function placementMayBeInactive(entity: EntityPlacement): boolean {
  const condition = (entity as EntityPlacement & {condition?: {type?: string}}).condition;
  return !!condition && condition.type !== 'always';
}

export function baseMapEntities(
  map: WorldMap,
  campaign: Campaign,
  active: (entity: EntityPlacement) => boolean = () => true
): EntityPlacement[] {
  const activeAuthored = authoredPlacements(map, campaign).filter(active);
  return map.entities
    .filter(entity => !activeAuthored.some(authored => replacesMapEntity(authored, entity)))
    .map(entity => ({ ...entity, authority: 'static' as const }));
}

export function mapPlacementCandidates(map: WorldMap, campaign: Campaign): EntityPlacement[] {
  return [...baseMapEntities(map, campaign), ...authoredPlacements(map, campaign)];
}

export function withoutReplacedStatic(
  base: readonly EntityPlacement[],
  map: WorldMap,
  campaign: Campaign,
  active: (entity: EntityPlacement) => boolean
): EntityPlacement[] {
  const staticIds = new Set((map.entities ?? []).map(entity => entity.id));
  const activeAuthored = authoredPlacements(map, campaign).filter(active);
  return base.filter(entity => !staticIds.has(entity.id)
    || !activeAuthored.some(authored => replacesMapEntity(authored, entity)));
}

export function resolveMapActors(input: {
  base: readonly EntityPlacement[];
  map: WorldMap;
  campaign: Campaign;
  active: (entity: EntityPlacement) => boolean;
}): EntityPlacement[] {
  return withoutReplacedStatic(input.base, input.map, input.campaign, input.active);
}
