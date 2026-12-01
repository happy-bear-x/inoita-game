/** Shared chrome assets reused across title forms, prompts, and menus. */
export const COMMON_BUTTON = {
  image: 'assets/ui/common/button.png',
  pressed: 'assets/ui/common/button-pressed.png',
  cap: 80,
} as const;

export const COMMON_BUTTON_IMAGES = [COMMON_BUTTON.image, COMMON_BUTTON.pressed];

export const PROMPT_IMAGES = [
  ...['corner-nw', 'corner-ne', 'corner-sw', 'corner-se', 'edge-horizontal', 'edge-vertical']
    .map(name => `assets/ui/menus/${name}.png`),
  ...COMMON_BUTTON_IMAGES,
];
