import Phaser from 'phaser';
import { characterAssets, createCharacter } from '../../rendering/characters.ts';
import { loadSceneAssets } from '../../rendering/scene-assets.ts';
import type { ClassSelectionCanvasPort } from '../class-selection-page.ts';
import type { UiImage, UiNode } from '../dom/node.ts';
import type { UiSurface } from '../widgets.ts';
import { LiveCharacterPreview } from './live-character-preview.ts';

export function setClassSelectionBackdrop(scene: Phaser.Scene): void {
  scene.cameras.main.setBackgroundColor('#000000');
}

export function applyClassSelectionFilters(scene: Phaser.Scene, keys: Iterable<string>): void {
  for (const key of new Set(keys)) scene.textures.get(key).setFilter(Phaser.Textures.FilterMode.NEAREST);
}

export function createClassSelectionBackground(scene: Phaser.Scene, key: string): Phaser.GameObjects.Image {
  return scene.add.image(0, 0, key).setOrigin(0).setScrollFactor(0).setDepth(0);
}

export function addClassSelectionHighlight(
  view: UiSurface,
  file: string,
  x: number,
  y: number,
  width: number,
  height: number,
  parent?: UiNode,
): UiImage {
  return view.image(file, x, y, width, height, parent).setBlendMode(Phaser.BlendModes.ADD);
}

/** Phaser canvas adapter implementing ClassSelectionCanvasPort. */
export function createPhaserClassSelectionCanvas(scene: Phaser.Scene): ClassSelectionCanvasPort {
  return {
    setBackdrop: () => setClassSelectionBackdrop(scene),
    async loadAssets(backgroundFile, actors, signal) {
      const previewAssets = actors.flatMap(actor => characterAssets(actor));
      const lease = await loadSceneAssets(
        scene,
        [{ kind: 'image', key: `class-background:${backgroundFile}`, file: backgroundFile }, ...previewAssets],
        { progress: () => {}, signal },
      );
      if (signal.aborted) {
        lease.release();
        signal.throwIfAborted();
      }
      return {
        release: () => lease.release(),
        applyFilters: () => applyClassSelectionFilters(scene, previewAssets.map(asset => asset.key)),
      };
    },
    createBackground: key => createClassSelectionBackground(scene, key),
    addHighlight: (view, file, x, y, width, height, parent) => addClassSelectionHighlight(view, file, x, y, width, height, parent),
    createPreview: () => new LiveCharacterPreview(
      scene,
      () => {},
      actor => createCharacter(scene, actor, { id: 'class-preview', actor: actor.id, x: 0, y: 0 }),
      null,
    ),
  };
}
