import { MONEY, SLOT, SLOT_STRIDE } from './item-layout.ts';
import { TEXT_COLORS } from './text-style.ts';

export const DESCRIPTION_TEXT = TEXT_COLORS.white;

interface BagRect { x:number; y:number; width:number; height:number }

/** 与商店分类栏共用的侧边分类文字字号（57×57 格）。 */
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
  y: 0, width: 442, height: 431,
  inset: 10, background: 0x000000, backgroundAlpha: 1,
  title: { x: 20, y: 22, right: 82, size: 24 },
  scroll: { x: 20, y: 60, width: 358, height: 258 },
  close: { x: 381, y: -6, size: 67 },
  menu: { x: 15, y: 362, width: 377, height: 55, button: { width: 125, height: 55, stride: DESCRIPTION_MENU_BUTTON_STRIDE },
    offsets: { 1: DESCRIPTION_MENU_BUTTON_STRIDE, 2: 64, 3: 0 } as Record<number, number> },
};

/** 按被遮盖栏的宽度双向平移说明面板子件，保持右侧留边一致。 */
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

export function descriptionActionLayout(panelWidth:number, count:number): DescriptionActionLayout {
  const panel = descriptionPanel(panelWidth), menu = panel.menu;
  if (count <= 0) return { scrollHeight: panel.scroll.height, columns: 0, rows: 0, buttons: [] };
  if (count <= 3) return {
    scrollHeight: panel.scroll.height, columns: count, rows: 1,
    buttons: Array.from({ length: count }, (_, index) => ({
      x: menu.x + menu.offsets[count] + index * menu.button.stride, y: menu.y,
      width: menu.button.width, height: menu.button.height, fontSize: 18,
    })),
  };
  const columns = 2, gap = 8, rowGap = 7;
  const width = Math.floor((menu.width - gap * (columns - 1)) / columns);
  const rows = Math.ceil(count / columns), bottom = panel.height - 14;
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

export const BAG_OUTER_FRAME = { x:496, y:0, width:456, height:431 } as const;
export const BAG_RAIL = {
  x:869, y:24, width:57, height:383, dividerX:867, rowTop:40, rowStep:59, rowHeight:57
} as const;

export const BAG_DESCRIPTION_WIDTH = 371;

export function bagLayout():BagLayout {
  const bagFrame = { x:496, y:0, width:395, height:431 };
  return {
    leftFrame:{ x:85, y:0, width:409, height:431 },
    preview:{ x:85+129, y:110, width:157, height:157 },
    bagFrame,
    grid:{ x:bagFrame.x+34, y:bagFrame.y+27, width:323, height:323, stride:SLOT_STRIDE, columns:4 },
    slot:SLOT,
    sideButtons:{ x:BAG_RAIL.x, y:BAG_RAIL.rowTop, width:BAG_RAIL.width, height:BAG_RAIL.rowHeight,
      offsets:Array.from({length:6},(_,index)=>index*BAG_RAIL.rowStep) },
    organize:{ x:bagFrame.x+389+(57-84)/2, y:bagFrame.y+12-68, width:84, height:44 },
    money:{ x:bagFrame.x+MONEY.offset.x, y:bagFrame.y+MONEY.offset.y,
      plate:{ x:bagFrame.x+MONEY.plateOffset.x, y:bagFrame.y+MONEY.plateOffset.y, width:MONEY.plateOffset.width, height:34 },
      stride:MONEY.stride, coin:MONEY.coin, digit:MONEY.digit, color:MONEY.color },
    badge:{ x:67, y:47, color:TEXT_COLORS.white },
  };
}
