import type { StoryApp } from './app.ts';
import { installStorySkipDiagnostics, startLoadResourceMeter } from './application/game-diagnostics.ts';
import { attachGmSessionBridge, detachGmSessionBridge } from './gm-session-bridge.ts';
import { prepareCheckpointGame, prepareSavedGame } from './application/saved-game.ts';
import { SaveMapLoadError } from './application/save-map-error.ts';
import { SCENE_KEYS } from './application/scene-keys.ts';
import type { StoryWorldViewSnapshot } from './application/world-snapshot.ts';
import { AUTO_SAVE_SLOT, type SaveGame, type SaveSlotRef } from './domain/save-game.ts';
import type { Session } from './domain/session.ts';
import { hasLivingParty } from './domain/session-checkpoint.ts';
import { StoryDirector } from './domain/story-director.ts';
import { nextStoryMap } from './domain/story-preparation.ts';
import { StoryExecutionBudgetError } from './domain/story-runtime.ts';
import {
  AUDIO_READY_DIAGNOSTIC_DELAY_MS,
  SCENE_SHUTDOWN_EVENT,
  type LifecycleWorldScene,
  type SessionInstallOptions,
  type SessionLifecycleHooks,
  type SessionRuntimeContext,
  type SessionSceneHandle,
} from './session-lifecycle-types.ts';

export async function prepareSavedCandidate(
  app: StoryApp,
  hooks: Pick<SessionLifecycleHooks, 'prepareStory'>,
  game: SaveGame<StoryWorldViewSnapshot>,
  request: AbortSignal,
  slot?: SaveSlotRef,
) {
  request.throwIfAborted();
  app.storyClasses = await app.content.storyClasses(request);
  request.throwIfAborted();
  await hooks.prepareStory(request);
  request.throwIfAborted();
  let candidate: ReturnType<typeof prepareSavedGame>;
  try {
    candidate = prepareSavedGame(game, app);
  } catch (error) {
    if (slot === undefined || request.aborted) throw error;
    globalThis.storyDiagnostics?.record('load-validation-failed', {
      slot,
      reason: error instanceof Error ? error.message : String(error),
    }, false);
    throw new Error('游戏存档出错。无法正常进行游戏。');
  }
  try {
    await app.content.map(candidate.map.file, request);
  } catch (error) {
    // 地图是网络请求：断网或线上替换构建目录时拉取失败，不能误报成存档损坏。
    if (request.aborted) throw error;
    globalThis.storyDiagnostics?.record('load-map-failed', {
      slot: slot ?? null,
      map: candidate.map.id,
      reason: error instanceof Error ? error.message : String(error),
    }, false);
    throw new SaveMapLoadError('读取存档需要的地图加载失败，请检查网络后重试。', error);
  }
  request.throwIfAborted();
  return candidate;
}

export function installSessionRuntime(
  ctx: SessionRuntimeContext,
  session: Session,
  options?: string | SessionInstallOptions,
): void {
  const { app, hooks } = ctx;
  const ui = app.ui;
  const resolved = typeof options === 'string' ? { keepMapFile: options } : (options ?? {});
  hooks.stopAutoSave();
  detachGmSessionBridge(app);
  app.resetGmSessionOverrides();
  app.director?.dispose();
  if (!resolved.preserveAssetCaches) {
    app.releaseResidentCombat();
    app.clearMapHistory();
  }
  app.clearStoryPrefetch();
  app.content.clearSessionCaches(resolved.keepMapFile);
  app.outfits?.destroy();
  app.outfits = hooks.createOutfits?.();
  const campaign = app.campaign;
  const presentation = app.storyInterface;
  app.session = session;
  globalThis.storyDiagnostics?.record('session-install', {
    slot: app.saveSlot ?? null,
    map: session.storyWorld.currentLocation?.map ?? null,
    pressure: app.pressureMode,
    party: session.party?.activeIds ?? null,
    classId: session.hero?.classId ?? null,
    level: session.hero?.level ?? null,
  }, false);
  const signal = ctx.lifetime.current.signal;
  app.storySignal = signal;
  const worldScene = (): LifecycleWorldScene | undefined =>
    app.session === session && !signal.aborted ? ctx.rawWorldScene() : undefined;
  const requireWorldScene = (): LifecycleWorldScene => {
    const scene = worldScene();
    if (!scene) throw new Error('请等待地图加载');
    return scene;
  };
  if (!resolved.preserveCheckpoint) app.checkpoint.clear();
  app.summonLampMerchant = (entry, entrySignal) => requireWorldScene().summonLampMerchant(entry, entrySignal);
  app.changeEquipment = async (entry, slot, entrySignal, memberId) =>
    requireWorldScene().changeEquipment(entry, slot, entrySignal, memberId);
  app.equipmentAppearance = memberId => worldScene()?.equipmentAppearance(memberId);
  app.previewAppearance = memberId => worldScene()?.previewAppearance(memberId);
  app.useRecoveryItem = (entry, memberId) => requireWorldScene().useRecoveryItem(entry, memberId);
  app.preparePartyMember = async (id, entrySignal, opts) => {
    const scene = worldScene();
    if (scene) await scene.preparePartyMember(id, entrySignal, opts);
  };
  app.releasePartyPreview = () => worldScene()?.releasePartyPreview();
  app.combatAttribute = (id, attribute, base, passives) =>
    worldScene()?.combatAttribute(id, attribute, base, passives) ?? base;
  app.combatStealthed = id => worldScene()?.combatStealthed(id) ?? false;
  app.revivePartyMember = (id, item) => requireWorldScene().revivePartyMember(id, item);
  ui.playerActor = campaign.start.actor;
  ui.lock(false, 'game');
  app.storyUI.bind(session, app.world, presentation);
  ui.questItemName = id => app.items.items[id]?.name ?? id;
  const storyPresentation = hooks.createStoryPresentation?.(() => app.session === session && !signal.aborted);
  const director = new StoryDirector(campaign, session, ui, locked => {
    if (app.director !== director || signal.aborted) return;
    ui.lock(locked, 'game');
    if (!locked) app.storyAssetPreparation.clear();
    if (locked) worldScene()?.setPlayerIdleClip?.();
  }, storyPresentation, {
    normalize: async stepSignal => {
      const scene = worldScene();
      await scene?.waitWorldReady(stepSignal);
      stepSignal.throwIfAborted();
      await scene?.normalizeForStory(stepSignal);
    },
    capture: () => worldScene()?.captureStoryWorld(),
    restore: async (snapshot, stepSignal) => { await worldScene()?.restoreStoryWorld(snapshot, stepSignal); },
    project: async (stage, stepSignal) => { await worldScene()?.projectStoryWorld(stage, stepSignal); },
    checkpoint: () => worldScene()?.checkpointStoryWorld(),
    settle: () => worldScene()?.settleStoryPlayback(),
    prepare: (_commands, stepSignal, stage, script, cursor) => {
      const scene = worldScene();
      stepSignal.throwIfAborted();
      if (scene?.map) {
        const target = cursor ? nextStoryMap(campaign, cursor, scene.map.id)
          : stage && !stage.mapFromWorld ? stage.map : undefined;
        void scene.prefetchStoryEntry(target ?? scene.map.id, script, stepSignal);
      }
    },
    prefetch: async (scripts, stepSignal) => { await worldScene()?.ensureStoryAssets(scripts, stepSignal); },
  });
  app.director = director;
  if (globalThis.storyDiagnostics) {
    installStorySkipDiagnostics(
      director,
      (kind, details) => globalThis.storyDiagnostics?.record(kind, details, false),
    );
  }
  director.onEventCompleted = () => { if (worldScene()) hooks.autoSaver()?.request(); };
  director.onError = (error, retry) => {
    if (app.director !== director || signal.aborted || app.mode !== 'game') return;
    console.error(error);
    const message = error instanceof Error ? error.message : String(error);
    const snapshot = worldScene()?.diagnosticSnapshot();
    globalThis.storyDiagnostics?.record('story-error', {
      message,
      stack: error instanceof Error ? error.stack : undefined,
      map: snapshot?.map,
      player: snapshot?.player,
      storyExecution: error instanceof StoryExecutionBudgetError ? error.details : undefined,
    });
    ui.error(message, () => {
      if (signal.aborted || app.session !== session) return;
      ui.loaded();
      void (async () => {
        try {
          await worldScene()?.recoverWorld();
          await retry();
        } catch (next) {
          director.onError?.(next, retry);
        }
      })();
    });
  };
  attachGmSessionBridge({
    app,
    session,
    campaign,
    director,
    signal,
    gmOn: hooks.gmOn,
    worldScene,
    runtimeDiagnostics: hooks.runtimeDiagnostics,
  });
  app.audio?.enterStory();
  hooks.startAutoSave(session);
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted
    || (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError');
}

async function stopActiveSceneForHandover(
  ctx: SessionRuntimeContext,
  sourceScene: SessionSceneHandle,
  releaseResidentCombat: boolean,
): Promise<void> {
  ctx.hooks.cancelCommonPreload();
  ctx.stopCurrentWork();
  ctx.stopStoryStage();
  const stopped = new Promise<void>(resolve => sourceScene.events.once(SCENE_SHUTDOWN_EVENT, () => resolve()));
  ctx.app.game!.scene.stop(sourceScene.sys.settings?.key ?? SCENE_KEYS.world);
  await stopped;
  if (releaseResidentCombat) ctx.app.releaseResidentCombat();
}

function launchHandoverWorldScene(
  ctx: SessionRuntimeContext,
  candidate: ReturnType<typeof prepareSavedGame>,
  request: AbortController,
  options: {
    loadingText: string;
    sceneSource: 'load' | 'checkpoint';
    installOptions: string | SessionInstallOptions;
    extraStartData?: Record<string, unknown>;
    onReady: (location: StoryWorldViewSnapshot['location'], world: StoryWorldViewSnapshot) => void;
  },
): void {
  const { app, hooks } = ctx;
  const { session, world } = candidate;
  const location = world.location;
  app.mode = 'game';
  app.ui.setMode('game');
  app.ui.loading(options.loadingText);
  ctx.installSession(session, options.installOptions);
  hooks.recordSceneChange(SCENE_KEYS.world, { map: location.map, source: options.sceneSource });
  app.game!.scene.start(SCENE_KEYS.world, {
    map: location.map,
    x: location.x,
    y: location.y,
    facing: location.facing,
    initialEntry: true,
    suppressEntry: true,
    resumeStory: true,
    ...options.extraStartData,
    signal: request.signal,
    checkpoint: world.world,
    generatedEntities: world.generatedEntities,
    preparedScene: world.scene,
    triggerContacts: world.triggerContacts,
    onReady: () => {
      if (request.signal.aborted) return;
      options.onReady(location, world);
    },
  });
}

export async function resumeSavedSlot(
  ctx: SessionRuntimeContext,
  slot: SaveSlotRef,
  signal?: AbortSignal,
): Promise<void> {
  const { app, hooks, savedGameLoader } = ctx;
  if (app.pressureMode) return;
  const game = app.game;
  const sourceMode = app.mode;
  const sourceScene = ctx.currentScene();
  const sourceSession = app.session;
  const sourceLifetime = ctx.lifetime.current;
  if (
    !game
    || (sourceMode !== 'menu' && sourceMode !== 'game')
    || app.suspended
    || !app.ui.ready
    || savedGameLoader.busy
    || !sourceScene?.sys.isActive()
    || (sourceMode === 'game' && ctx.rawWorldScene()?.loadingWorld)
  ) {
    return;
  }
  const isCurrent = () =>
    ctx.lifetime.current === sourceLifetime
    && app.mode === sourceMode
    && ctx.currentScene() === sourceScene
    && app.session === sourceSession
    && (sourceScene.sys.isActive() || sourceScene.sys.isPaused());
  const loadStarted = performance.now();
  const stopResourceMeter = startLoadResourceMeter();
  globalThis.storyDiagnostics?.record('load-start', { slot, from: sourceMode }, false);
  try {
    await savedGameLoader.load(slot, {
      isCurrent,
      prepare: async (selectedSlot, request) => {
        await app.saves.refresh?.();
        request.throwIfAborted();
        if (!isCurrent()) throw new DOMException('读档入口已关闭', 'AbortError');
        const reading = app.saves.inspect(selectedSlot);
        if (reading.kind !== 'ok') {
          throw new Error(reading.kind === 'empty' ? '没有可以载入的存档。' : '游戏存档出错。无法正常进行游戏。');
        }
        app.ui.loading('正在读取存档…');
        const candidate = await prepareSavedCandidate(app, hooks, reading.game, request, selectedSlot);
        app.ui.loading('正在准备游戏菜单…', 0.15);
        await hooks.prepareMenuCore(request, value => app.ui.loading('正在准备游戏菜单…', 0.15 + 0.35 * value));
        hooks.refreshMenuWhenReady(request);
        request.throwIfAborted();
        return candidate;
      },
      stopCurrent: () => stopActiveSceneForHandover(ctx, sourceScene, true),
      install: (candidate, request) => {
        ctx.lifetime.current = request;
        request.signal.addEventListener('abort', () => stopResourceMeter(), { once: true });
        app.saveSlot = slot === AUTO_SAVE_SLOT ? undefined : slot;
        launchHandoverWorldScene(ctx, candidate, request, {
          loadingText: '正在读取存档…',
          sceneSource: 'load',
          installOptions: candidate.map.file,
          onReady: (location, world) => {
            globalThis.storyDiagnostics?.record('load-ready', {
              slot,
              map: location.map,
              readyMs: Math.round((performance.now() - loadStarted) * 10) / 10,
              ...stopResourceMeter(),
            }, false);
            hooks.remeasureRefreshAfterStart?.();
            if (world.audio) app.audio?.restoreStoryAudio(world.audio);
            globalThis.setTimeout(() => {
              if (!request.signal.aborted) globalThis.storyDiagnostics?.record('load-audio-ready', { map: location.map });
            }, AUDIO_READY_DIAGNOSTIC_DELAY_MS);
          },
        });
      },
    }, signal);
    globalThis.storyDiagnostics?.record('load', {
      slot,
      elapsedMs: Math.round((performance.now() - loadStarted) * 10) / 10,
    }, false);
  } catch (error) {
    stopResourceMeter();
    if (isAbortError(error, signal)) {
      globalThis.storyDiagnostics?.record('load-cancel', { slot }, false);
    } else {
      globalThis.storyDiagnostics?.record('load-error', {
        slot,
        elapsedMs: Math.round((performance.now() - loadStarted) * 10) / 10,
        error,
      });
    }
    if (isCurrent()) app.ui.loaded();
    throw error;
  }
}

export async function restoreSavedCheckpoint(
  ctx: SessionRuntimeContext,
  signal?: AbortSignal,
): Promise<void> {
  const { app, hooks, savedGameLoader } = ctx;
  if (app.pressureMode) throw new Error('挑战模式没有检查点');
  const game = app.game;
  const sourceScene = ctx.currentScene();
  const sourceSession = app.session;
  const sourceLifetime = ctx.lifetime.current;
  if (
    !game
    || app.mode !== 'game'
    || app.suspended
    || !app.ui.ready
    || !sourceScene
    || (!sourceScene.sys.isActive() && !sourceScene.sys.isPaused())
    || ctx.rawWorldScene()?.loadingWorld
  ) {
    throw new Error('当前无法返回检查点');
  }
  const sourceClassId = sourceSession?.hero?.classId ?? sourceSession?.character?.classId;
  const isCurrent = () =>
    ctx.lifetime.current === sourceLifetime
    && app.mode === 'game'
    && ctx.currentScene() === sourceScene
    && app.session === sourceSession
    && (sourceScene.sys.isActive() || sourceScene.sys.isPaused());
  const started = performance.now();
  let stopping = false;
  globalThis.storyDiagnostics?.record('checkpoint-restore-start', {
    map: app.checkpoint.summary?.mapId ?? null,
  }, false);
  try {
    await savedGameLoader.run({
      isCurrent,
      prepare: async request => {
        const snapshot = app.checkpoint.peek();
        if (!snapshot) throw new Error('没有可恢复的检查点');
        if (!hasLivingParty(snapshot.session)) throw new Error('检查点里没有可战斗的队员');
        request.throwIfAborted();
        if (!app.storyClasses) app.storyClasses = await app.content.storyClasses(request);
        request.throwIfAborted();
        await hooks.prepareStory(request);
        request.throwIfAborted();
        const candidate = prepareCheckpointGame(snapshot, app, sourceSession);
        await app.content.map(candidate.map.file, request);
        request.throwIfAborted();
        await hooks.prepareMenuCore(request);
        request.throwIfAborted();
        return candidate;
      },
      stopCurrent: () => {
        stopping = true;
        return stopActiveSceneForHandover(ctx, sourceScene, false);
      },
      install: (candidate, request) => {
        ctx.lifetime.current = request;
        const nextClassId = candidate.session.hero?.classId ?? candidate.session.character?.classId;
        launchHandoverWorldScene(ctx, candidate, request, {
          loadingText: '正在返回检查点…',
          sceneSource: 'checkpoint',
          installOptions: {
            keepMapFile: candidate.map.file,
            preserveCheckpoint: true,
            preserveAssetCaches: !!sourceClassId && sourceClassId === nextClassId,
          },
          extraStartData: { fromCheckpoint: true },
          onReady: (location, world) => {
            globalThis.storyDiagnostics?.record('checkpoint-restore-ready', {
              map: location.map,
              readyMs: Math.round((performance.now() - started) * 10) / 10,
            }, false);
            hooks.remeasureRefreshAfterStart?.();
            if (world.audio) app.audio?.restoreStoryAudio(world.audio);
          },
        });
      },
    }, signal, '正在返回检查点，请稍候。', '检查点恢复入口已关闭');
  } catch (error) {
    if (isAbortError(error, signal)) {
      globalThis.storyDiagnostics?.record('checkpoint-restore-cancel', {}, false);
    } else {
      globalThis.storyDiagnostics?.record('checkpoint-restore-error', {
        elapsedMs: Math.round((performance.now() - started) * 10) / 10,
        error,
      });
      if (stopping && app.mode === 'game') {
        const message = error instanceof Error ? error.message : '返回检查点失败，请返回主菜单重试。';
        app.ui.error(message, () => { void ctx.returnToMenu({ force: true }); }, '返回主菜单');
      }
    }
    throw error;
  }
}
