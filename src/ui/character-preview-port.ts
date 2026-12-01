import type { ActorDefinition } from '../domain/content.ts';
import type { UiSurface } from './dom/surface.ts';

export interface PreviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Port isolating menu/class UI pages from Phaser character preview rendering. */
export interface CharacterPreviewPort {
  available(actor: ActorDefinition): boolean;
  show(surface: UiSurface, actor: ActorDefinition, rect: PreviewRect): void;
  visible(value: boolean): void;
  layout(): void;
  detach(): void;
  destroy(): void;
}

export type CharacterPreviewFactory = (
  hole: (rect?: PreviewRect) => void,
  backgroundAlpha?: number | null,
) => CharacterPreviewPort;
