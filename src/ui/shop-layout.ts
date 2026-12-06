import { bagLayout } from './bag-layout.ts';
import { MONEY, SLOT, SLOT_STRIDE } from './item-layout.ts';
import { MENU_BODY_HEIGHT } from './menu-layout.ts';
import { TEXT_COLORS } from './text-style.ts';

export const SHOP_DESCRIPTION_PRICE_RESERVE = 44;

interface ShopRect { x: number; y: number; width: number; height: number }
export interface ShopLayout {
  leftFrame: ShopRect;
  bagFrame: ShopRect;
  title: { x: number; y: number; width: number; height: number };
  titleName: { x: number; y: number };
  categoryColumn: { cap: { x: number; y: number; bottom: number; width: number; height: number }; divider: ShopRect };
  shelf: { x: number; y: number };
  sideButtons: { x: number; y: number; width: number; height: number; offsets: number[] };
  category: { scroll: ShopRect; button: { width: number; height: number; stride: number }; plate: ShopRect; name: { x: number; y: number } };
  bag: { x: number; y: number; width: number; height: number; stride: number; columns: number };
  slot: { size: number; stride: number; icon: { x: number; y: number; size: number }; selection: { x: number; y: number; size: number } };
  badge: { x: number; y: number; color: string };
  money: { x: number; y: number; plate: ShopRect; stride: number; coin: { width: number; height: number }; digit: { x: number; y: number }; color: string };
}

const TRADE_INSET = 35;
const QUANTITY_PLATE_WIDTH = 323;
const MESSAGE_PLATE_WIDTH = 377;
export const POPUP_FRAME = {
  corner: { size: 81, outer: 46, inner: 35 },
  horizontal: { height: 81, top: -46, bottom: 45, inset: 35 },
  vertical: { width: 81, left: -46, right: 45, top: 35 },
  inset: TRADE_INSET,
};

export const tradeLayout = {
  quantity: {
    width: 450, height: 350,
    plate: { x: TRADE_INSET, y: TRADE_INSET, width: 450 - TRADE_INSET * 2, height: 350 - TRADE_INSET * 2 },
    field: { x: 140, y: 50, width: 260, height: 58 },
    step: { width: 51, height: 58, right: 209 },
    icon: { x: 54, y: 47, size: 64 },
    count: { x: 191, y: 50, width: 158, height: 58, color: TEXT_COLORS.primary },
    textPlate: { x: 63, y: 168, width: QUANTITY_PLATE_WIDTH },
    money: { x: 63, y: 165 },
    button: { width: 125, height: 55, y: 275, left: 45, right: 280 }
  },
};

/** 丢弃确认框的数量行：减号、加号、全选三个按钮在底板内各占一段，互不重叠。 */
export function quantityRowLayout(plate: { x: number; width: number }, y: number, height = 48) {
  return {
    minus: { x: plate.x, y, width: 80, height },
    plus: { x: plate.x + 180, y, width: 80, height },
    all: { x: plate.x + 270, y, width: plate.width - 270, height },
  };
}

export function tradeMessageLayout(lines: number, hasMoney: boolean, contentHeight?: number) {
  const width = 450, step = 34, gap = 12, plateHeight = 34, buttonHeight = 55;
  const textBlock = contentHeight ?? Math.max(1, lines) * step;
  const block = textBlock + (hasMoney ? gap + plateHeight : 0);
  const height = Math.max(235, block) + 115;
  const textY = Math.round(TRADE_INSET + Math.max(0, 235 - TRADE_INSET - block) / 2);
  const plateY = textY + textBlock + (hasMoney ? gap : 0);
  return {
    width, height,
    plate: { x: TRADE_INSET, y: TRADE_INSET, width: width - TRADE_INSET * 2, height: height - TRADE_INSET * 2 },
    text: { x: width / 2, y: textY, step },
    textPlate: { x: Math.round((width - MESSAGE_PLATE_WIDTH) / 2), y: plateY, width: MESSAGE_PLATE_WIDTH },
    money: { x: Math.round((width - MESSAGE_PLATE_WIDTH) / 2), y: plateY + 3 },
    button: { width: 125, height: buttonHeight, y: 275, left: 45, right: 280 },
  };
}

export function tradeMessageScrollLayout(contentHeight: number, hasMoney: boolean) {
  const width = 450, height = 350, buttonHeight = 55;
  const bodyTop = TRADE_INSET, bodyBottom = hasMoney ? 197 : 235, plateY = hasMoney ? 201 : bodyBottom;
  return {
    width, height, contentHeight,
    plate: { x: TRADE_INSET, y: TRADE_INSET, width: width - TRADE_INSET * 2, height: height - TRADE_INSET * 2 },
    body: { x: 20, y: bodyTop, width: 410, height: Math.max(1, bodyBottom - bodyTop) },
    text: { x: width / 2, y: bodyTop, step: 34 },
    textPlate: { x: Math.round((width - MESSAGE_PLATE_WIDTH) / 2), y: plateY, width: MESSAGE_PLATE_WIDTH },
    money: { x: Math.round((width - MESSAGE_PLATE_WIDTH) / 2), y: plateY + 3 },
    button: { width: 125, height: buttonHeight, y: 275, left: 45, right: 280 },
  };
}

export function shopLayout(classified: boolean): ShopLayout {
  const leftFrame = classified ? { x: 18, y: 0, width: 462, height: MENU_BODY_HEIGHT } : { x: 85, y: 0, width: 395, height: MENU_BODY_HEIGHT };
  const bagFrame = { x: 484, y: 0, width: 395, height: MENU_BODY_HEIGHT };
  const bag = bagLayout();
  const titleX = classified ? leftFrame.x + 131 : leftFrame.x + Math.trunc((leftFrame.width - 288) / 2);
  const title = { x: titleX, y: leftFrame.y - 35, width: 288, height: 82 };
  return {
    leftFrame, bagFrame, title,
    titleName: { x: titleX + 144, y: title.y + title.height / 2 },
    categoryColumn: {
      cap: { x: leftFrame.x, y: leftFrame.y, bottom: leftFrame.y + MENU_BODY_HEIGHT - 24, width: 103, height: 24 },
      divider: { x: leftFrame.x + 93, y: leftFrame.y + 10, width: 14, height: MENU_BODY_HEIGHT - 20 },
    },
    shelf: classified ? { x: leftFrame.x + 117, y: leftFrame.y + 86 } : { x: leftFrame.x + 36, y: leftFrame.y + 80 },
    sideButtons: { ...bag.sideButtons, x: bag.sideButtons.x + bagFrame.x - bag.bagFrame.x },
    category: {
      scroll: { x: leftFrame.x + 10, y: leftFrame.y + 10, width: 88, height: MENU_BODY_HEIGHT - 19 },
      button: { width: 88, height: 69, stride: 69 },
      plate: { x: leftFrame.x + 117, y: leftFrame.y + 41, width: 323, height: 34 },
      name: { x: leftFrame.x + 278, y: leftFrame.y + 58 },
    },
    bag: { x: bagFrame.x + 34, y: bagFrame.y + 27, width: 323, height: bag.grid.height, stride: SLOT_STRIDE, columns: 4 },
    slot: { ...SLOT, stride: SLOT_STRIDE },
    badge: { x: 67, y: 47, color: TEXT_COLORS.white },
    money: {
      x: bagFrame.x + MONEY.offset.x, y: bagFrame.y + MONEY.offset.y,
      plate: { x: bagFrame.x + MONEY.plateOffset.x, y: bagFrame.y + MONEY.plateOffset.y, width: MONEY.plateOffset.width, height: 34 },
      stride: MONEY.stride, coin: MONEY.coin, digit: MONEY.digit, color: MONEY.color,
    },
  };
}

export const cleanupLayout = {
  back: { x: 85, y: -102, width: 112, height: 44 }, sell: { x: 710, y: -102, width: 169, height: 44 },
  summary: { x: 306, y: -80, width: 210 },
  level: { x: 416, y: -102, width: 284, height: 44 },
  minus: { x: 544, y: -102, width: 52, height: 44 }, plus: { x: 648, y: -102, width: 52, height: 44 },
  levelValue: { x: 622, y: -80 },
  qualities: { x: 484, y: -48, width: 73, height: 40, gap: 7 },
};
