export const MENU_CANVAS_WIDTH = 1024;
export const MENU_CANVAS_HEIGHT = 624;
export const MENU_BODY_WIDTH = 960;
export const MENU_BODY_HEIGHT = 491;
export const MENU_VIEWPORT_PADDING = { x: 8, y: 2 } as const;
export const CONTENT_ORIGIN = { x: 32, y: 108 } as const;

export const MENU_CHROME = {
  tabStartX: 35,
  tabStrideX: 149,
  tabY: 4,
  tabWidth: 102,
  tabHeight: 96,
  tabIconOffsetX: 15,
  tabIconSize: 72,
  tabLabelOffsetY: 74,
  tabLabelSize: 20,
  close: { x: 947, y: 4, size: 51 },
  subpageTitleY: 26,
  craftingTitleY: 14,
  noticeY: CONTENT_ORIGIN.y + MENU_BODY_HEIGHT + 1,
} as const;
