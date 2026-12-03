import { ATTACK_DISTANCE_BASE_UNITS, PIXELS_PER_DISTANCE_UNIT } from './basic-attack.ts';
import type { Combatant } from './combat.ts';
import type { CollisionBox } from './content.ts';

const BUCKET_SIZE_PX = 32;
const BUCKET_COORD_OFFSET = 1 << 15;
const BUCKET_COORD_SPAN = 1 << 16;

export interface CombatQueryCircle {
  x: number;
  y: number;
  radius: number;
}

export const CANDIDATE_QUERY_SAFETY_PX = 2;

const CANDIDATE_QUERY_TARGET_BODY_PX = 64;

export function bodyReachFromFoot(bounds: CollisionBox): number {
  return Math.hypot(
    Math.max(Math.abs(bounds.x), Math.abs(bounds.x + bounds.width)),
    Math.max(Math.abs(bounds.y), Math.abs(bounds.y + bounds.height)));
}

export function quantizedDistanceQueryRadius(distancePx: number, bodyReachPx = 0): number {
  return (distancePx + 1) * Math.SQRT2 + bodyReachPx + CANDIDATE_QUERY_SAFETY_PX;
}

export function awarenessRangeQueryRadius(rangeUnits: number, bodyReachPx = 0): number {
  return (rangeUnits + 1) * PIXELS_PER_DISTANCE_UNIT * Math.SQRT2 + bodyReachPx + CANDIDATE_QUERY_SAFETY_PX;
}

export function attackRangeQueryRadius(rangeUnits: number, actorBounds: CollisionBox): number {
  const rectGapPx = (Math.max(0, rangeUnits - ATTACK_DISTANCE_BASE_UNITS) + 1) * PIXELS_PER_DISTANCE_UNIT;
  return (rectGapPx + bodyReachFromFoot(actorBounds) + CANDIDATE_QUERY_TARGET_BODY_PX) * Math.SQRT2
    + CANDIDATE_QUERY_SAFETY_PX;
}

function bucketCell(value: number): number {
  const cell = Math.floor(value / BUCKET_SIZE_PX);
  return Math.max(-BUCKET_COORD_OFFSET, Math.min(BUCKET_COORD_OFFSET - 1, cell));
}

function bucketKey(cellX: number, cellY: number): number {
  return (cellX + BUCKET_COORD_OFFSET) * BUCKET_COORD_SPAN + (cellY + BUCKET_COORD_OFFSET);
}

export class CombatSpatialIndex {
  private readonly candidates: readonly Combatant[];
  private readonly buckets = new Map<number, number[]>();
  private readonly largeBodies: number[] = [];
  private readonly marks: Uint32Array;
  private stamp = 0;

  constructor(candidates: readonly Combatant[]) {
    this.candidates = candidates;
    this.marks = new Uint32Array(candidates.length);
    candidates.forEach((candidate, index) => {
      const key = bucketKey(bucketCell(candidate.position.x), bucketCell(candidate.position.y));
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(index);
      else this.buckets.set(key, [index]);
      if (bodyReachFromFoot(candidate.bounds) > CANDIDATE_QUERY_TARGET_BODY_PX) this.largeBodies.push(index);
    });
  }

  within(circles: readonly CombatQueryCircle[]): Combatant[] {
    if (!circles.length || !this.candidates.length) return [];
    const stamp = this.nextStamp();
    const matches: number[] = [];
    let validCircles = 0;
    for (const circle of circles) {
      if (!Number.isFinite(circle.x) || !Number.isFinite(circle.y)
        || Number.isNaN(circle.radius) || circle.radius < 0) continue;
      validCircles += 1;
      const minX = bucketCell(circle.x - circle.radius), maxX = bucketCell(circle.x + circle.radius);
      const minY = bucketCell(circle.y - circle.radius), maxY = bucketCell(circle.y + circle.radius);
      const radiusSquared = circle.radius * circle.radius;
      if ((maxX - minX + 1) * (maxY - minY + 1) > this.candidates.length) {
        for (let index = 0; index < this.candidates.length; index++)
          this.include(index, circle, radiusSquared, stamp, matches);
        continue;
      }
      for (let cellX = minX; cellX <= maxX; cellX++) {
        for (let cellY = minY; cellY <= maxY; cellY++) {
          const bucket = this.buckets.get(bucketKey(cellX, cellY));
          if (!bucket) continue;
          for (const index of bucket) this.include(index, circle, radiusSquared, stamp, matches);
        }
      }
    }
    if (!validCircles) return [];
    for (const index of this.largeBodies) {
      if (this.marks[index] === stamp) continue;
      this.marks[index] = stamp;
      matches.push(index);
    }
    matches.sort((a, b) => a - b);
    return matches.map(index => this.candidates[index]!);
  }

  private include(index: number, circle: CombatQueryCircle, radiusSquared: number,
    stamp: number, matches: number[]): void {
    if (this.marks[index] === stamp) return;
    const position = this.candidates[index]!.position;
    const dx = position.x - circle.x, dy = position.y - circle.y;
    if (dx * dx + dy * dy > radiusSquared) return;
    this.marks[index] = stamp;
    matches.push(index);
  }

  private nextStamp(): number {
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.marks.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }
}
