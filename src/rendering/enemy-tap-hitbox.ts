import Phaser from 'phaser';
import type { ActorDefinition } from '../domain/content.ts';
import { enemyTapRect } from './combat-status-visuals.ts';

/** Bind an interactive Phaser hit rectangle matching an enemy's idle frame envelope. */
export function bindEnemyTapHitbox(
  container: Phaser.GameObjects.Container,
  actor: ActorDefinition,
  canControl: () => boolean,
  onSelect: () => void,
): void {
  const rect = enemyTapRect(actor);
  container
    .setInteractive(new Phaser.Geom.Rectangle(rect.x, rect.y, rect.width, rect.height), Phaser.Geom.Rectangle.Contains)
    .setData('enemy', true);
  container.on('pointerdown', () => {
    if (canControl()) onSelect();
  });
}
