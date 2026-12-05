import type { ActorDefinition, AnimationClip, EffectClip, EffectLayer } from '../domain/content.ts';
import { DIRECT_BLENDS, EFFECT_OPERATIONS } from '../domain/effect-colors.ts';

export const EQUIPMENT_GRADE_COUNT = 15;
export const CONCEALED_PRICE_LEVEL_COUNT = 128;
export const SHOP_WEIGHT_TOTAL = 10_000;
export const MAX_DICE_FACE = 99;
export const CHANGELOG_FORMAT_VERSION = 2;

export type Check = (value: unknown, path: string) => void;

export function requireValue(condition: unknown, path: string, message: string): asserts condition {
  if (!condition) throw new Error(`内容无效 ${path}: ${message}`);
}

export const text: Check = (v, p) => requireValue(typeof v === 'string', p, '需要文字');
export const nonEmptyText: Check = (v, p) => {
  text(v, p);
  requireValue((v as string).length > 0, p, '不能为空');
};
export const number: Check = (v, p) => requireValue(typeof v === 'number' && Number.isFinite(v), p, '需要有限数字');
export const signedInteger: Check = (v, p) => {
  number(v, p);
  requireValue(Number.isInteger(v), p, '需要整数');
};
export const positive: Check = (v, p) => {
  number(v, p);
  requireValue((v as number) > 0, p, '必须大于零');
};
export const integer: Check = (v, p) => {
  number(v, p);
  requireValue(Number.isInteger(v) && (v as number) >= 0, p, '需要非负整数');
};
export const count: Check = (v, p) => {
  integer(v, p);
  requireValue((v as number) > 0, p, '必须是正整数');
};
export const diceFace: Check = (v, p) => {
  count(v, p);
  requireValue((v as number) <= MAX_DICE_FACE, p, `骰面不能超过 ${MAX_DICE_FACE}`);
};
export const offsetInteger: Check = (v, p) => {
  number(v, p);
  requireValue(Number.isInteger(v), p, '需要整数');
};
export const nonnegative: Check = (v, p) => {
  number(v, p);
  requireValue((v as number) >= 0, p, '需要非负数');
};
export const boolean: Check = (v, p) => requireValue(typeof v === 'boolean', p, '需要布尔值');
export const optional = (check: Check): Check => (v, p) => {
  if (v !== undefined) check(v, p);
};
export const nullable = (check: Check): Check => (v, p) => {
  if (v !== null) check(v, p);
};
export const oneOf = (...values: string[]): Check => (v, p) =>
  requireValue(typeof v === 'string' && values.includes(v), p, `需要 ${values.join('/')}`);

export const variant = (key: string, variants: Record<string, Check>): Check => (v, p) => {
  requireValue(v && typeof v === 'object' && !Array.isArray(v), p, '需要对象');
  const kind = (v as Record<string, unknown>)[key];
  requireValue(typeof kind === 'string' && Object.hasOwn(variants, kind), p, `未知 ${key}: ${String(kind)}`);
  variants[kind](v, p);
};

export const array = (check: Check): Check => (v, p) => {
  requireValue(Array.isArray(v), p, '需要数组');
  v.forEach((item, i) => check(item, `${p}[${i}]`));
};

export const record = (check: Check): Check => (v, p) => {
  requireValue(v && typeof v === 'object' && !Array.isArray(v), p, '需要对象');
  for (const [key, item] of Object.entries(v)) check(item, `${p}.${key}`);
};

export const object = (fields: Record<string, Check>): Check => (v, p) => {
  requireValue(v && typeof v === 'object' && !Array.isArray(v), p, '需要对象');
  const data = v as Record<string, unknown>;
  for (const key of Object.keys(data)) requireValue(key in fields, `${p}.${key}`, '未定义字段');
  for (const [key, check] of Object.entries(fields)) check(data[key], `${p}.${key}`);
};

// Bind schema field keys to Required<T> so missing interface properties fail typecheck immediately.
export const shape = <T>(fields: { [K in keyof Required<T>]: Check }): Check => object(fields);

export const file: Check = (v, p) => {
  text(v, p);
  requireValue(/^(assets|content)\/[a-zA-Z0-9_./-]+$/.test(v as string) && !(v as string).split('/').includes('..'), p, '需要游戏内部资源路径');
};

export const strings = array(text);
export const facing = oneOf('north', 'south', 'east', 'west');
export const exitFacing = oneOf('north', 'south', 'east', 'west', 'any');

export const descriptionParts = array(object({
  text,
  color: optional((v, p) => {
    text(v, p);
    requireValue(/^#[0-9a-f]{6}$/i.test(v as string), p, '需要 RGB 颜色');
  }),
}));

export const effectLayer = shape<EffectLayer>({
  key: text,
  file,
  operations: array(oneOf(...EFFECT_OPERATIONS)),
  blend: oneOf(...DIRECT_BLENDS, 'backdrop'),
});

export const effectClip = shape<EffectClip>({
  version: integer,
  frameWidth: positive,
  frameHeight: positive,
  frames: positive,
  originX: number,
  originY: number,
  frameRate: positive,
  mirrorX: boolean,
  layers: array(effectLayer),
});

export const box = { x: number, y: number, width: positive, height: positive };

export const clip = shape<AnimationClip>({
  frameWidth: positive,
  frameHeight: positive,
  frames: positive,
  originX: number,
  originY: number,
  frameRate: positive,
  mirrorX: boolean,
  layers: array(object({ key: text, file, blend: oneOf('normal', 'screen', 'add', 'multiply', 'color-dodge') })),
});

export const actor = shape<ActorDefinition>({
  chest: optional(oneOf('ordinary', 'improved')),
  service: optional(oneOf('soul-healer', 'fusion-machine', 'legendary-sword', 'innkeeper')),
  id: text,
  name: text,
  description: text,
  clips: record(clip),
  portrait: nullable(text),
  collision: optional(object(box)),
  lineOfAttackBarrier: optional(boolean),
  sharedFacingArt: optional(boolean),
  effectAnchor: optional(object({ x: number, y: number })),
  headAnchor: optional(object({ x: number, y: number })),
});

export function unique(ids: string[], path: string): void {
  requireValue(new Set(ids).size === ids.length, path, '标识重复');
}
