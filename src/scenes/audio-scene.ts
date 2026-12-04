import { SCENE_KEYS } from '../application/scene-keys.ts';
import Phaser from 'phaser';
import { AUDIO_CATALOG_VERSION, GameAudio, type AudioCatalog } from '../application/game-audio.ts';
import { AudioCatalogRecovery } from '../application/audio-catalog-recovery.ts';
import type { AudioSceneContext } from '../application/ports.ts';
import { versionedContent } from '../application/asset-version.ts';

const CATALOG_KEY = 'game-audio-catalog';

/** Always active so scene transitions do not interrupt audio loading or playback. */
export class AudioScene extends Phaser.Scene {
  private readonly app: AudioSceneContext;
  private recovery?: AudioCatalogRecovery;
  constructor(app: AudioSceneContext) { super(SCENE_KEYS.audio); this.app = app; }
  preload(): void { this.load.json(CATALOG_KEY, versionedContent('content/audio.json')); }
  create(): void {
    this.recovery = new AudioCatalogRecovery({
      cached: () => this.cache.json.get(CATALOG_KEY) as AudioCatalog | undefined,
      request: () => {
        this.cache.json.remove(CATALOG_KEY);
        this.load.json(CATALOG_KEY, versionedContent('content/audio.json'));
        this.load.start();
      },
      schedule: (delayMs, run) => {
        const timer = this.time.delayedCall(delayMs, run);
        return () => timer.remove(false);
      },
    }, catalog => this.installAudio(catalog), catalog => catalog.version === AUDIO_CATALOG_VERSION);
    this.load.on(Phaser.Loader.Events.COMPLETE, this.onCatalogLoadSettled, this);
    this.recovery.start();
  }
  shutdown(): void {
    this.load.off(Phaser.Loader.Events.COMPLETE, this.onCatalogLoadSettled, this);
    this.recovery?.dispose();
    this.recovery = undefined;
  }
  private onCatalogLoadSettled(): void { this.recovery?.loadSettled(); }
  private installAudio(catalog: AudioCatalog): void {
    this.app.audio = new GameAudio(this, catalog, () => this.app.suspended);
    window.dispatchEvent(new Event('game-audio-settings'));
    if (this.app.mode === 'game') {
      this.app.audio.enterStory();
      const world = this.scene.get(SCENE_KEYS.world) as { map?: { id: string } } | undefined;
      if (world?.map) this.app.audio.enterMap(world.map.id);
    } else this.app.audio.enterMenu();
    void this.app.audio.prepareUi();
  }
}
