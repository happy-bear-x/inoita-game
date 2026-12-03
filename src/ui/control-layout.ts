import { deviceStorage, readJsonStorage, writeJsonStorage, type StorageLike } from '../application/device-storage.ts';
import { GAME_WIDTH, GAME_HEIGHT, type ControlViewport } from './viewport.ts';
export type { ControlViewport, StorageLike };

export const CONTROL_IDS = ['move', 'attack', 'slot-0', 'slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5', 'swap'] as const;
export type ControlId = typeof CONTROL_IDS[number];
export interface ControlPoint { x: number; y: number }
interface ControlOverride extends ControlPoint { scale?: number }
export type ControlLayoutOverrides = Partial<Record<ControlId, ControlOverride>>;
export const CONTROL_LAYOUT_STORAGE_KEY = 'inotia-control-layout';
export const CONTROL_SCALE_MIN = 0.6;
const CONTROL_SCALE_MAX = 2;
const CONTROL_LAYOUT_STORAGE_FORMAT_VERSION = 2;
const POSITION_ONLY_STORAGE_VERSION = 1;

export const CONTROL_SIZES = {
  move: { width: 210, height: 210 },
  moveDpad: { width: 274, height: 274 },
  attack: { width: 159, height: 160 },
  swap: { width: 75, height: 75 },
  slot: { width: 94, height: 94 }
} as const;

const SHORTCUT_OFFSETS = [
  {x:-342,y:33},{x:-242,y:33},{x:-142,y:33},
  {x:-129,y:-57},{x:-61,y:-120},{x:33,y:-123}
] as const;
export const HUD_SIDE_BUTTON_SIZE = 56;
const SWAP_OFFSET = {x:42,y:-210} as const;
const ATTACK_ANCHOR_INSET = {x:104, y:80} as const;
const MOVE_MIN_CENTER_INSET = 129;
export const PENDING_OFFSET = {x:-382,y:-183} as const;

function validScale(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= CONTROL_SCALE_MIN && value <= CONTROL_SCALE_MAX;
}
function validPoint(value: unknown): value is ControlPoint {
  if (!value || typeof value !== 'object') return false;
  const point = value as ControlPoint;
  return Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}
function validOverride(value: unknown): value is ControlOverride {
  if (!validPoint(value)) return false;
  const scale = (value as ControlOverride).scale;
  return scale === undefined || validScale(scale);
}
function clone(positions: ControlLayoutOverrides): ControlLayoutOverrides {
  return Object.fromEntries(CONTROL_IDS.flatMap(id => {
    const override = positions[id];
    if (!override) return [];
    const copy: ControlOverride = {x: override.x, y: override.y};
    if (override.scale !== undefined) copy.scale = override.scale;
    return [[id, copy]];
  }));
}
export class ControlLayoutPreferences {
  private readonly storage: StorageLike | null;
  private positions: ControlLayoutOverrides = {};
  private readonly listeners = new Set<() => void>();
  constructor(storage?: StorageLike | null) {
    this.storage = storage === undefined ? deviceStorage() : storage;
    this.positions = readJsonStorage(this.storage, CONTROL_LAYOUT_STORAGE_KEY, saved => {
      if (!saved || typeof saved !== 'object') return {};
      const {version, positions} = saved as {version?: unknown; positions?: unknown};
      if ((version !== POSITION_ONLY_STORAGE_VERSION && version !== CONTROL_LAYOUT_STORAGE_FORMAT_VERSION) || !positions || typeof positions !== 'object' || Array.isArray(positions)) return {};
      const entries = Object.entries(positions);
      if (entries.some(([id, point]) => !CONTROL_IDS.includes(id as ControlId) || !validOverride(point))) return {};
      return clone(positions as ControlLayoutOverrides);
    }, {});
  }
  snapshot(): ControlLayoutOverrides { return clone(this.positions); }
  set(id: ControlId, normalizedPoint: ControlPoint, scale?: number): void {
    if (!CONTROL_IDS.includes(id) || !validPoint(normalizedPoint) || (scale !== undefined && !validScale(scale))) return;
    const nextScale = scale ?? this.positions[id]?.scale;
    this.positions[id] = nextScale === undefined ? {...normalizedPoint} : {...normalizedPoint, scale: nextScale};
    this.save();
  }
  reset(): void { this.positions = {}; this.save(); }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private save(): void {
    writeJsonStorage(this.storage, CONTROL_LAYOUT_STORAGE_KEY, {version: CONTROL_LAYOUT_STORAGE_FORMAT_VERSION, positions: this.positions});
    for (const listener of this.listeners) listener();
  }
}

export interface ControlPlacement extends ControlPoint {
  scale: number;
  userScale: number;
  width: number; height: number;
}

function safeArea(viewport: ControlViewport) {
  const {width, height, insets} = viewport;
  return {left: insets.left, top: insets.top,
    width: Math.max(1, width - insets.left - insets.right), height: Math.max(1, height - insets.top - insets.bottom)};
}
function constrain(value: number, start: number, length: number, size: number): number {
  const half = Math.min(length, size) / 2;
  return Math.max(start + half, Math.min(start + length - half, value));
}
function fitPoint(viewport: ControlViewport, point: ControlPoint, size: {width: number; height: number}): ControlPoint {
  const safe = safeArea(viewport);
  return {x: constrain(point.x, safe.left, safe.width, size.width), y: constrain(point.y, safe.top, safe.height, size.height)};
}

export function resolveControlLayout(viewport: ControlViewport, overrides: ControlLayoutOverrides = {},
  moveSize: {width: number; height: number} = CONTROL_SIZES.move): Record<ControlId, ControlPlacement> {
  const safe = safeArea(viewport);
  const actionScale = Math.min(safe.width / GAME_WIDTH, safe.height / GAME_HEIGHT);
  const moveScale = Math.min(viewport.width / GAME_WIDTH, viewport.height / GAME_HEIGHT);
  const attack = {x: viewport.width - viewport.insets.right - ATTACK_ANCHOR_INSET.x * actionScale,
    y: viewport.height - viewport.insets.bottom - ATTACK_ANCHOR_INSET.y * actionScale};
  const placement = (id: ControlId, point: ControlPoint, scale: number, width: number, height: number): ControlPlacement => {
    const custom = overrides[id];
    const userScale = custom?.scale ?? 1;
    const size = {width: width * scale * userScale, height: height * scale * userScale};
    const position = custom ? fitPoint(viewport, {x: safe.left + custom.x * safe.width, y: safe.top + custom.y * safe.height}, size) : point;
    return {...position, scale, userScale, ...size};
  };
  const moveOffset = Math.max(MOVE_MIN_CENTER_INSET, moveSize.width / 2) * moveScale;
  const result = {
    move: placement('move', {x: safe.left + moveOffset, y: viewport.height - viewport.insets.bottom - moveOffset}, moveScale, moveSize.width, moveSize.height),
    attack: placement('attack', attack, actionScale, CONTROL_SIZES.attack.width, CONTROL_SIZES.attack.height),
    swap: placement('swap', {x: attack.x + SWAP_OFFSET.x * actionScale, y: attack.y + SWAP_OFFSET.y * actionScale}, actionScale, CONTROL_SIZES.swap.width, CONTROL_SIZES.swap.height)
  } as Record<ControlId, ControlPlacement>;
  SHORTCUT_OFFSETS.forEach((offset, index) => {
    const id = `slot-${index}` as ControlId;
    result[id] = placement(id, {x: attack.x + offset.x * actionScale, y: attack.y + offset.y * actionScale}, actionScale, CONTROL_SIZES.slot.width, CONTROL_SIZES.slot.height);
  });
  return result;
}

export function maxControlScale(viewport: ControlViewport, id: ControlId,
  overrides: ControlLayoutOverrides = {}, moveSize: {width: number; height: number} = CONTROL_SIZES.move): number {
  const safe = safeArea(viewport), placement = resolveControlLayout(viewport, overrides, moveSize)[id];
  const baseWidth = placement.width / placement.userScale, baseHeight = placement.height / placement.userScale;
  const halfWidth = Math.min(placement.x - safe.left, safe.left + safe.width - placement.x);
  const halfHeight = Math.min(placement.y - safe.top, safe.top + safe.height - placement.y);
  return Math.max(CONTROL_SCALE_MIN, Math.min(CONTROL_SCALE_MAX,
    Math.max(1, halfWidth) / (baseWidth / 2), Math.max(1, halfHeight) / (baseHeight / 2)));
}

export function normalizeControlPosition(viewport: ControlViewport, id: ControlId, point: ControlPoint,
  overrides: ControlLayoutOverrides = {}, moveSize: { width: number; height: number } = CONTROL_SIZES.move,
  placement?: ControlPlacement): ControlPoint {
  const safe = safeArea(viewport);
  const current = placement ?? resolveControlLayout(viewport, overrides, moveSize)[id];
  const position = fitPoint(viewport, point, current);
  return {x: (position.x - safe.left) / safe.width, y: (position.y - safe.top) / safe.height};
}
