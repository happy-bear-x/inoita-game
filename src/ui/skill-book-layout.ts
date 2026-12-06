import { MENU_BODY_HEIGHT } from './menu-layout.ts';

const PRIMARY_Y = MENU_BODY_HEIGHT - 86;

export const SKILL_BOOK = {
  leftFrame: { x: 10, y: 0, width: 462, height: MENU_BODY_HEIGHT },
  rightFrame: { x: 496, y: 0, width: 395, height: MENU_BODY_HEIGHT },
  grid: { x: 51, y: Math.round((MENU_BODY_HEIGHT - (3 * 88 + 75)) / 2), size: 75, strideX: 96, strideY: 88, columns: 4, rows: 4 },
  slotFrame: { x: -9, y: -9, width: 93, height: 93 },
  selection: { x: -14, y: -14, width: 106, height: 102 },
  rank: { x: 57, y: 51, width: 24, height: 25 },
  rankDigit: { x: 63, y: 57, width: 10, height: 13 },
  empty: { x: 10 + 462 / 2, y: 24 + (MENU_BODY_HEIGHT - 48) / 2, size: 22 },
  title: { x: 520, y: 28, width: 347, size: 24 },
  level: { x: 520, y: 60, width: 347, size: 18 },
  status: { x: 520, y: 86, width: 347, size: 16 },
  message: { x: 520, y: 108, width: 347, size: 16 },
  scroll: { x: 520, y: 134, width: 347, height: PRIMARY_Y - 134 - 15 },
  primary: { x: 609, y: PRIMARY_Y, width: 168, height: 55 },
} as const;

export function skillBookCell(index: number): { x: number; y: number } {
  const grid = SKILL_BOOK.grid;
  return {
    x: grid.x + (index % grid.columns) * grid.strideX,
    y: grid.y + Math.floor(index / grid.columns) * grid.strideY,
  };
}
