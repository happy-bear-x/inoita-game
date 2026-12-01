import { SCENE_KEYS } from './application/scene-keys.ts';
import {
  defaultPressureSettings,
  normalizePressureEnemyHealth,
  normalizePressureMaxEnemies,
  type PressureSettings,
} from './domain/pressure-enemies.ts';
import { newStorySession, type StoryClass } from './domain/story-class.ts';
import {
  PRESSURE_MAP,
  PRESSURE_START,
  SCENE_SHUTDOWN_EVENT,
  type SessionRuntimeContext,
  type SessionSceneHandle,
} from './session-lifecycle-types.ts';

function launchPressureArena(
  ctx: SessionRuntimeContext,
  selected: StoryClass,
  source: 'pressure' | 'pressure-class',
  startScene: Pick<SessionSceneHandle['scene'], 'start'>,
): void {
  const { app, hooks } = ctx;
  app.saveSlot = undefined;
  ctx.installSession(newStorySession(
    app.campaign,
    app.world.actors[app.campaign.start.actor],
    selected,
    app.items,
    app.characterStats,
    app.battleCatalog,
    app.companions,
  ));
  hooks.recordSceneChange(SCENE_KEYS.world, { map: PRESSURE_MAP, source });
  startScene.start(SCENE_KEYS.world, {
    map: PRESSURE_MAP,
    x: PRESSURE_START.x,
    y: PRESSURE_START.y,
    facing: 'south',
    initialEntry: true,
    suppressEntry: true,
    onReady: () => {
      app.storyUI?.prewarmBag();
      void ctx.rawWorldScene()?.startPressureSpawner?.();
    },
  });
}

export function createPressureLifecycle(ctx: SessionRuntimeContext) {
  const { app, hooks, savedGameLoader } = ctx;

  async function startPressureTest(): Promise<void> {
    if (
      app.pressureMode
      || app.mode !== 'menu'
      || app.suspended
      || !app.ui.ready
      || !app.game?.scene.isActive(SCENE_KEYS.menu)
      || savedGameLoader.busy
    ) {
      return;
    }
    const signal = ctx.beginEntry();
    app.pressureMode = true;
    app.pressureSettings = defaultPressureSettings();
    app.ui.loading('正在准备压测…');
    const fail = (error: unknown): void => {
      // 取消或失败必须重置 pressureMode，否则自动存档和入口都会被锁住。
      app.pressureMode = false;
      if (signal.aborted) return;
      console.error(error);
      globalThis.storyDiagnostics?.record('content-load-error', { stage: 'pressure-start', error });
      app.mode = 'menu';
      app.ui.error(error instanceof Error ? error.message : String(error), () => { void startPressureTest(); });
    };
    try {
      app.storyClasses = await app.content.storyClasses(signal);
      signal.throwIfAborted();
      await hooks.prepareStory(signal);
      signal.throwIfAborted();
      await hooks.prepareMenuCore(signal);
      signal.throwIfAborted();
    } catch (error) {
      fail(error);
      return;
    }
    const selected = app.storyClasses.classes.find(entry => entry.id === app.storyClasses.defaultClass);
    if (!selected) {
      fail(new Error('压测缺少默认职业'));
      return;
    }
    hooks.cancelCommonPreload();
    app.mode = 'game';
    app.ui.setMode('game');
    app.ui.loading('正在进入压测战场…');
    const menu = app.game!.scene.getScene(SCENE_KEYS.menu);
    launchPressureArena(ctx, selected, 'pressure', menu.scene);
  }

  async function changePressureClass(classId: string): Promise<void> {
    const selected = app.storyClasses.classes.find(entry => entry.id === classId);
    const scene = ctx.rawWorldScene();
    const game = app.game;
    if (!app.pressureMode || !selected || !scene || !game || scene.loadingWorld) return;
    const oldSession = app.session;
    app.ui.loading('正在进入压测战场…');
    ctx.stopCurrentWork();
    ctx.beginEntry();
    const stopped = scene.events
      ? new Promise<void>(resolve => scene.events!.once(SCENE_SHUTDOWN_EVENT, () => resolve()))
      : Promise.resolve();
    game.scene.stop(SCENE_KEYS.world);
    await stopped;
    app.releaseSession(oldSession);
    if (!app.pressureMode) return;
    launchPressureArena(ctx, selected, 'pressure-class', game.scene);
  }

  function updatePressureSettings(patch: Partial<PressureSettings>): void {
    if (!app.pressureMode) return;
    const next: PressureSettings = { ...app.pressureSettings };
    const applyHealth = Object.prototype.hasOwnProperty.call(patch, 'enemyMaxHealth');
    if (patch.maxEnemies !== undefined) next.maxEnemies = normalizePressureMaxEnemies(patch.maxEnemies);
    if (applyHealth) next.enemyMaxHealth = normalizePressureEnemyHealth(patch.enemyMaxHealth);
    app.pressureSettings = next;
    ctx.rawWorldScene()?.applyPressureSettings?.({ applyHealth });
  }

  function pausePressure(paused: boolean): void {
    const scene = ctx.rawWorldScene();
    if (!scene?.scene) return;
    if (paused) ctx.applyScenePaused(scene, true);
    else if (!app.suspended) ctx.applyScenePaused(scene, false);
  }

  return {
    startPressureTest,
    changePressureClass,
    updatePressureSettings,
    pausePressure,
  };
}
