import type { PlacedRect } from './rect-distance.ts';
import { withinRectRange } from './rect-distance.ts';

export interface DisturbanceActor extends PlacedRect {
  id: string;
  sameCamp: boolean;
  ownSummon: boolean;
  effectiveDefense: number;
}

export function disturbanceCandidate(self: DisturbanceActor, actors: readonly DisturbanceActor[], rangeUnits = 64): string | undefined {
  let best: DisturbanceActor | undefined;
  for (const actor of actors) {
    if (actor.id === self.id || !actor.sameCamp) continue;
    if (!withinRectRange(self, actor, rangeUnits)) continue;
    if (actor.ownSummon) return actor.id;
    if (actor.effectiveDefense <= self.effectiveDefense) continue;
    if (!best || actor.effectiveDefense > best.effectiveDefense) best = actor;
  }
  return best?.id;
}
