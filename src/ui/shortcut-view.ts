import type { ShortcutEntry } from '../domain/shortcut-bar.ts';
import type { Cooldown } from '../domain/combat.ts';

export interface ShortcutSlot {
  entry: ShortcutEntry | null;
  icon?: string;
  quantity: number;
  enabled: boolean;
  cooldown?: Cooldown;
}
export const SLOT_ICON_SIZE = 75;
export const ITEM_ICON_SIZE = 64;

export interface ActionControlsHandlers {
  attack(): void;
  skill(key: string): void;
  item?(itemId: string): void;
  swap(): void;
}
