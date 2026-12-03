import { LOGIC_FRAME_MS } from '../domain/battle.ts';

const INSTANT_MESSAGE_FRAMES = 30;
const INSTANT_MESSAGE_ALPHA_PER_FRAME = 25 / 100;
export const INSTANT_MESSAGE_MS = INSTANT_MESSAGE_FRAMES * LOGIC_FRAME_MS;
const INSTANT_MESSAGE_HEIGHT_RATIO = 3 / 10;

export function instantMessagePoint(screenWidth: number, screenHeight: number): { x: number; y: number } {
  return { x: Math.floor(screenWidth / 2), y: Math.floor(screenHeight * INSTANT_MESSAGE_HEIGHT_RATIO) };
}

export function instantMessageAlpha(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  return Math.min(1, Math.ceil(remainingMs / LOGIC_FRAME_MS) * INSTANT_MESSAGE_ALPHA_PER_FRAME);
}

export class InstantMessage {
  text = '';
  private remainingMs = 0;
  show(text: string): void { this.text = text; this.remainingMs = INSTANT_MESSAGE_MS; }
  clear(): void { this.text = ''; this.remainingMs = 0; }
  get alpha(): number { return this.text ? instantMessageAlpha(this.remainingMs) : 0; }
  tick(delta: number): void {
    if (!this.text) return;
    this.remainingMs -= delta;
    if (this.remainingMs <= 0) this.clear();
  }
}
