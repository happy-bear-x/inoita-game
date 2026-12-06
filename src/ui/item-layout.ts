import { MENU_BODY_HEIGHT } from './menu-layout.ts';
import { TEXT_COLORS } from './text-style.ts';

export const SLOT = {size:74, icon:{x:5, y:5, size:64}, selection:{x:-5, y:-5, size:84}};

export const SLOT_STRIDE = 83;

export const MONEY = {
  stride:103, coin:{width:44, height:40}, digit:{x:44, y:6}, color:TEXT_COLORS.white,
  offset:{x:34, y:MENU_BODY_HEIGHT - 66}, plateOffset:{x:34, y:MENU_BODY_HEIGHT - 63, width:323},
};
