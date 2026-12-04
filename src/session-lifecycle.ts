import type { StoryApp } from './app.ts';
import { createScenePauseCoordinator } from './application/browser-lifecycle.ts';
import { detachGmSessionBridge } from './gm-session-bridge.ts';
import { SavedGameLoader } from './application/saved-game-loader.ts';
import { SCENE_KEYS } from './application/scene-keys.ts';
import type { StoryWorldViewSnapshot } from './application/world-snapshot.ts';
import { defaultPressureSettings } from './domain/pressure-enemies.ts';
import type { SaveGame, SaveSlotRef } from './domain/save-game.ts';
import type { Session } from './domain/session.ts';
import { newStorySession, visibleStoryClasses } from './domain/story-class.ts';
import { createPressureLifecycle } from './pressure-lifecycle.ts';
import {
  installSessionRuntime,
  prepareSavedCandidate,
  restoreSavedCheckpoint,
  resumeSavedSlot,
} from './session-handover.ts';
import {
  PRESSURE_MAP,
  PRESSURE_START,
  SCENE_SHUTDOWN_EVENT,
  type LifecycleWorldScene,
  type SessionInstallOptions,
  type SessionLifecycleHooks,
  type SessionRuntimeContext,
  type SessionSceneHandle,
} from './session-lifecycle-types.ts';

export { PRESSURE_MAP, PRESSURE_START };
export type { LifecycleWorldScene, SessionLifecycleHooks, SessionSceneHandle };

/** 本局的装配、入口切换、压测重启、读档交接和退出顺序共用同一入口。 */
export function createSessionLifecycle(app: StoryApp, hooks: SessionLifecycleHooks) {
  const ui = app.ui;
  const fallbackPause = hooks.setScenePaused ? undefined : createScenePauseCoordinator();
  const savedGameLoader = new SavedGameLoader();

  const applyScenePaused = (scene: LifecycleWorldScene, paused: boolean): void => {
    if (hooks.setScenePaused) hooks.setScenePaused(scene, paused);
    else fallbackPause!.setPaused(scene, paused);
  };

  const beginEntry = (): AbortSignal => {
    hooks.lifetime.current.abort();
    hooks.lifetime.current = new AbortController();
    return hooks.lifetime.current.signal;
  };

  const stopStoryStage = (): void => {
    const stage = app.game?.scene.getScene(SCENE_KEYS.storyStage);
    if (stage && (stage.sys.isActive() || stage.sys.isPaused() || stage.sys.isSleeping())) {
      app.game!.scene.stop(SCENE_KEYS.storyStage);
    }
  };

  const stopCurrentWork = (): void => {
    hooks.worldScene()?.discardWorldWork();
    hooks.stopAutoSave();
    detachGmSessionBridge(app);
    hooks.lifetime.current.abort();
    app.director?.dispose();
    ui.lock(false, 'game');
    app.clearMapPrefetch();
    app.clearStoryPrefetch();
    ui.resetInput();
  };

  const returnToMenu = (options?: { force?: boolean }): void => {
    const force = options?.force === true;
    if (!force && !ui.canReturn) return;
    if (!force && app.mode === 'game' && hooks.worldScene()?.loadingWorld && !ui.failed) return;
    app.pressureMode = false;
    app.pressureSettings = defaultPressureSettings();
    const returnPage = app.mode === 'class-select' ? 'slots' : 'home';
    const departedSession = app.session;
    savedGameLoader.cancel();
    stopCurrentWork();
    hooks.lifetime.current = new AbortController();
    hooks.clearMenuPreparations();
    detachGmSessionBridge(app);
    const scene = hooks.currentScene();
    const releaseSessionAssets = () => { app.releaseSession(departedSession); };
    stopStoryStage();
    if (scene?.sys.isActive() || scene?.sys.isPaused()) {
      scene.events.once(SCENE_SHUTDOWN_EVENT, releaseSessionAssets);
      scene.scene.start(SCENE_KEYS.menu, { page: returnPage });
    } else {
      releaseSessionAssets();
      // 职业选择场景从未启动时菜单场景仍是活跃态，但标题页已被 setMode 清空，必须重启才能重新调用 menuLoaded。
      if (typeof app.game?.scene?.start === 'function' && (!app.game.scene.isActive(SCENE_KEYS.menu) || app.mode === 'class-select')) {
        app.game.scene.start(SCENE_KEYS.menu, { page: returnPage });
      }
    }
    app.mode = 'menu';
    ui.lock(false, 'game');
    ui.setMode('menu');
    hooks.recordSceneChange(SCENE_KEYS.menu, { source: 'return' });
    app.audio?.enterMenu();
  };

  const installSession = (session: Session, options?: string | SessionInstallOptions): void => {
    installSessionRuntime(ctx, session, options);
  };

  const ctx: SessionRuntimeContext = {
    app,
    hooks,
    savedGameLoader,
    lifetime: hooks.lifetime,
    rawWorldScene: hooks.worldScene,
    currentScene: hooks.currentScene,
    beginEntry,
    stopStoryStage,
    stopCurrentWork,
    installSession,
    returnToMenu,
    applyScenePaused,
  };

  const pressure = createPressureLifecycle(ctx);

  async function enterGame(slot?: number): Promise<void> {
    if (app.mode !== 'menu' || app.suspended || !ui.ready || savedGameLoader.busy || !app.game?.scene.isActive(SCENE_KEYS.menu)) return;
    app.saveSlot = slot;
    const signal = beginEntry();
    app.mode = 'class-select';
    ui.setMode('class-select');
    ui.loading('正在加载资源…');
    hooks.recordSceneChange(SCENE_KEYS.classSelect, { source: 'menu' });
    try {
      app.storyClasses = await app.content.storyClasses(signal);
      signal.throwIfAborted();
      const menu = app.game!.scene.getScene(SCENE_KEYS.menu);
      menu.scene.start(SCENE_KEYS.classSelect);
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      globalThis.storyDiagnostics?.record('content-load-error', { stage: 'story-classes', error });
      ui.error(error instanceof Error ? error.message : String(error), () => {
        app.mode = 'menu';
        ui.loaded(); // 错误弹窗清掉了 ui.ready，重试前先恢复，否则 enterGame 首行守卫会吞掉这次重试。
        void enterGame(slot);
      });
    }
  }

  async function finishStoryStart(classId: string): Promise<void> {
    if (app.mode !== 'class-select' || !app.game?.scene.isActive(SCENE_KEYS.classSelect)) return;
    const signal = hooks.lifetime.current.signal;
    hooks.recordStartPhase?.('class-start', { classId, gm: hooks.gmOn(), trusted: app.content.trusted });
    ui.loading('正在开始游戏…');
    try {
      await hooks.prepareStory(signal);
      signal.throwIfAborted();
      hooks.recordStartPhase?.('story-ready');
      ui.loading('正在准备游戏菜单…', 0.15);
      await hooks.prepareMenuCore(signal, value => ui.loading('正在准备游戏菜单…', 0.15 + 0.35 * value));
      hooks.refreshMenuWhenReady(signal);
      signal.throwIfAborted();
      hooks.recordStartPhase?.('menu-ready');
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      globalThis.storyDiagnostics?.record('content-load-error', { stage: 'story-start', error });
      ui.error(error instanceof Error ? error.message : String(error), () => { void finishStoryStart(classId); });
      return;
    }
    const selected = app.storyClasses.classes.find(entry => entry.id === classId);
    if (!selected) return;
    const selection = hooks.currentScene()!;
    hooks.cancelCommonPreload();
    app.mode = 'game';
    ui.setMode('game');
    ui.loading('正在开始游戏…');
    const campaign = app.campaign;
    hooks.recordStartPhase?.('session-install-start');
    installSession(newStorySession(
      campaign,
      app.world.actors[campaign.start.actor],
      selected,
      app.items,
      app.characterStats,
      app.battleCatalog,
      app.companions,
    ));
    hooks.recordStartPhase?.('session-installed');
    hooks.recordSceneChange(SCENE_KEYS.world, { map: app.campaign.start.map, source: 'new-game' });
    selection.scene.start(SCENE_KEYS.world, {
      ...app.campaign.start,
      initialEntry: true,
      onReady: () => {
        app.storyUI?.prewarmBag();
        hooks.remeasureRefreshAfterStart?.();
      },
    });
    hooks.recordStartPhase?.('world-scene-start');
  }

  function startStory(classId: string): void {
    if (
      app.mode !== 'class-select'
      || !ui.ready
      || app.suspended
      || !app.game?.scene.isActive(SCENE_KEYS.classSelect)
    ) {
      return;
    }
    const selected = visibleStoryClasses(app.storyClasses, hooks.gmOn()).find(entry => entry.id === classId);
    if (!selected) return;
    void finishStoryStart(classId);
  }

  return {
    install: installSession,
    load: (slot: SaveSlotRef, signal?: AbortSignal) => resumeSavedSlot(ctx, slot, signal),
    restoreCheckpoint: (signal?: AbortSignal) => restoreSavedCheckpoint(ctx, signal),
    prepareCandidate: (game: SaveGame<StoryWorldViewSnapshot>, request: AbortSignal, slot?: SaveSlotRef) =>
      prepareSavedCandidate(app, hooks, game, request, slot),
    beginEntry,
    enterGame,
    startStory,
    startPressureTest: pressure.startPressureTest,
    changePressureClass: pressure.changePressureClass,
    updatePressureSettings: pressure.updatePressureSettings,
    pausePressure: pressure.pausePressure,
    exit: returnToMenu,
    stopCurrentWork,
    get busy() {
      return savedGameLoader.busy;
    },
  };
}
