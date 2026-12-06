import { MONEY, SLOT, SLOT_STRIDE } from './item-layout.ts';
import { BAG_EQUIPMENT_OFFSET_Y, MENU_BODY_EXTRA_HEIGHT, MENU_BODY_HEIGHT } from './menu-layout.ts';
import { TEXT_COLORS } from './text-style.ts';

export const DESCRIPTION_TEXT = TEXT_COLORS.white;

interface BagRect { x:number; y:number; width:number; height:number }

export const SIDE_FILTER_TEXT_SIZE = 19;

const DESCRIPTION_MENU_BUTTON_STRIDE = 126;

interface BagLayout {
  leftFrame:BagRect;
  preview:BagRect;
  bagFrame:BagRect;
  grid:{x:number; y:number; width:number; height:number; stride:number; columns:number};
  slot:typeof SLOT;
  sideButtons:{x:number; y:number; width:number; height:number; offsets:number[]};
  organize:BagRect;
  money:{x:number; y:number; plate:BagRect; stride:number; coin:{width:number; height:number}; digit:{x:number; y:number}; color:string};
  badge:{x:number; y:number; color:string};
}

export const DESCRIPTION_PANEL = {
  y: 0, width: 442, height: MENU_BODY_HEIGHT,
  inset: 10, background: 0x000000, backgroundAlpha: 1,
  title: { x: 20, y: 22, right: 82, size: 24 },
  scroll: { x: 20, y: 60, width: 358, height: 258 + MENU_BODY_EXTRA_HEIGHT },
  close: { x: 381, y: -6, size: 67 },
  menu: { x: 15, y: MENU_BODY_HEIGHT - 69, width: 377, height: 55, button: { width: 125, height: 55, stride: DESCRIPTION_MENU_BUTTON_STRIDE },
    offsets: { 1: DESCRIPTION_MENU_BUTTON_STRIDE, 2: 64, 3: 0 } as Record<number, number> },
};

export function descriptionPanel(width:number) {
  const base = DESCRIPTION_PANEL, shrink = base.width - width;
  return {
    ...base, width,
    scroll: {...base.scroll, width: base.scroll.width - shrink},
    close: {...base.close, x: base.close.x - shrink},
    menu: {...base.menu, width: base.menu.width - shrink},
  };
}

interface DescriptionActionLayout {
  scrollHeight: number;
  columns: number;
  rows: number;
  buttons: { x:number; y:number; width:number; height:number; fontSize:number }[];
}

export function descriptionActionLayout(
  panelWidth: number,
  count: number,
  options?: { reserveBottom?: number },
): DescriptionActionLayout {
  const panel = descriptionPanel(panelWidth), menu = panel.menu;
  const reserveBottom = options?.reserveBottom ?? 0;
  if (count <= 0) {
    return {
      scrollHeight: panel.height - 14 - reserveBottom - panel.scroll.y,
      columns: 0,
      rows: 0,
      buttons: [],
    };
  }
  if (count <= 3) return {
    scrollHeight: menu.y - reserveBottom - panel.scroll.y - 10, columns: count, rows: 1,
    buttons: Array.from({ length: count }, (_, index) => ({
      x: menu.x + menu.offsets[count] + index * menu.button.stride, y: menu.y,
      width: menu.button.width, height: menu.button.height, fontSize: 18,
    })),
  };
  const columns = 2, gap = 8, rowGap = 7;
  const width = Math.floor((menu.width - gap * (columns - 1)) / columns);
  const rows = Math.ceil(count / columns), bottom = panel.height - 14 - reserveBottom;
  const rowHeight = Math.min(menu.button.height,
    Math.floor((bottom - panel.scroll.y - 20 - rowGap * (rows - 1)) / rows));
  const firstY = bottom - rows * rowHeight - rowGap * (rows - 1);
  return {
    scrollHeight: firstY - panel.scroll.y - 10, columns, rows,
    buttons: Array.from({ length: count }, (_, index) => ({
      x: menu.x + (index % columns) * (width + gap),
      y: firstY + Math.floor(index / columns) * (rowHeight + rowGap),
      width, height: rowHeight, fontSize: columns === 2 ? 18 : 14,
    })),
  };
}

const ACTION_LABEL_MARGIN = 41;

export function descriptionActionLabelSize(label:string, buttonWidth:number, maxSize:number):number {
  const length=Array.from(label).length;
  return length ? Math.max(1,Math.min(maxSize,Math.floor(Math.max(1,buttonWidth-ACTION_LABEL_MARGIN)/length))) : maxSize;
}

export const BAG_OUTER_FRAME = { x:496, y:0, width:456, height:MENU_BODY_HEIGHT } as const;
export const BAG_RAIL = {
  x:869, y:24, width:57, height:MENU_BODY_HEIGHT - 48, dividerX:867, rowTop:36, rowStep:69, rowHeight:67
} as const;

export const BAG_DESCRIPTION_WIDTH = 371;

export function bagLayout():BagLayout {
  const bagFrame = { x:496, y:0, width:395, height:MENU_BODY_HEIGHT };
  return {
    leftFrame:{ x:85, y:0, width:409, height:MENU_BODY_HEIGHT },
    preview:{ x:85+129, y:110 + BAG_EQUIPMENT_OFFSET_Y, width:157, height:157 },
    bagFrame,
    grid:{ x:bagFrame.x+34, y:bagFrame.y+27, width:323, height:323 + MENU_BODY_EXTRA_HEIGHT, stride:SLOT_STRIDE, columns:4 },
    slot:SLOT,
    sideButtons:{ x:BAG_RAIL.x, y:BAG_RAIL.rowTop, width:BAG_RAIL.width, height:BAG_RAIL.rowHeight,
      offsets:Array.from({length:6},(_,index)=>index*BAG_RAIL.rowStep) },
    organize:{ x:bagFrame.x+389+(57-84)/2, y:bagFrame.y-50, width:84, height:44 },
    money:{ x:bagFrame.x+MONEY.offset.x, y:bagFrame.y+MONEY.offset.y,
      plate:{ x:bagFrame.x+MONEY.plateOffset.x, y:bagFrame.y+MONEY.plateOffset.y, width:MONEY.plateOffset.width, height:34 },
      stride:MONEY.stride, coin:MONEY.coin, digit:MONEY.digit, color:MONEY.color },
    badge:{ x:67, y:47, color:TEXT_COLORS.white },
  };
}
