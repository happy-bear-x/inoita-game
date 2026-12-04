import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { type AssetLease } from '../src/application/assets.ts';
import {
  createScenePauseCoordinator,
  editingText,
  installDisplayFramePacing,
  installPageSuspensionLifecycle,
} from '../src/application/browser-lifecycle.ts';
import { StoryContentBootstrap } from '../src/application/content-bootstrap.ts';
import {
  parseControlSkin,
  parseMenuPanels,
  parseShops,
  parseStatusHud,
  parseStoryInterface,
  parseWardrobe,
} from '../src/application/content-validation.ts';
import { StoryApp } from '../src/app.ts';
import { attachGmSessionBridge, detachGmSessionBridge } from '../src/gm-session-bridge.ts';
import type { StatusReportResult } from '../src/application/status-report.ts';
import { AutoSaver } from '../src/application/auto-save.ts';
import { RuntimeDiagnosticsController } from '../src/application/runtime-diagnostics.ts';
import { SessionAutoSaveController } from '../src/application/session-auto-save.ts';
import type { StoryWorldViewSnapshot } from '../src/application/world-snapshot.ts';
import type { GameUI } from '../src/ui/game-ui.ts';
import { parseCrafting } from '../src/domain/crafting.ts';
import { defaultPressureSettings } from '../src/domain/pressure-enemies.ts';
import type { SaveGame } from '../src/domain/save-game.ts';
import { SessionCheckpoint } from '../src/domain/session-checkpoint.ts';
import { newStorySession } from '../src/domain/story-class.ts';
import { StoryDirector } from '../src/domain/story-director.ts';

function readContent(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../public/content/${name}.json`, import.meta.url), 'utf8'));
}

function withDiagnostics<T>(
  record: (kind: string, details: unknown, withState?: boolean) => void,
  fn: () => Promise<T> | T,
): Promise<T> {
  const previous = globalThis.storyDiagnostics;
  globalThis.storyDiagnostics = {
    record,
    flush: async () => {},
    setSnapshot() {},
    setMetrics() {},
    export: async () => '',
  };
  return Promise.resolve().then(fn).finally(() => {
    globalThis.storyDiagnostics = previous;
  });
}

test('SessionAutoSaveController discards stale async screenshot writes and allows background sync flush', async () => {
  const { headlessContent } = await import('./helpers/story-playthrough.ts');
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!,
    items, stats, battle, companions);

  const writes: Array<SaveGame<StoryWorldViewSnapshot>> = [];
  let resolveScreenshot: ((value: string | undefined) => void) | undefined;
  let onCaptureStarted: (() => void) | undefined;
  let nowValue = 1000;
  let storyJumpActive = false;
  let latestThumbnail: string | undefined = 'data:image/jpeg;base64,PREVIOUS';
  let resetCalls = 0;

  const menuPanels = parseMenuPanels(readContent('menu-panels'));
  const app = {
    mode: 'game' as const,
    suspended: false,
    locked: false,
    pressureMode: false,
    get storyJumpActive() { return storyJumpActive; },
    session,
    world,
    storyClasses,
    menuPanels,
    saves: {
      write(_slot: 'auto' | number, game: SaveGame<StoryWorldViewSnapshot>) {
        writes.push(game);
      },
    },
    captureSaveWorld: () => ({
      ok: true as const,
      map: { id: campaign.start.map, name: '城镇' },
      world: { location: { map: campaign.start.map, x: 10, y: 20, facing: 'south' as const }, generatedEntities: [] },
    }),
  };

  const controller = new SessionAutoSaveController({
    app,
    thumbnails: {
      latest: () => latestThumbnail,
      capture: () => new Promise(resolve => {
        resolveScreenshot = resolve;
        onCaptureStarted?.();
      }),
      reset: () => { resetCalls += 1; },
    },
    now: () => nowValue,
  });

  controller.start(session);
  controller.flushForBackground();
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.summary.screenshot, 'data:image/jpeg;base64,PREVIOUS');

  nowValue = 4000;
  const firstCaptureStarted = new Promise<void>(resolve => { onCaptureStarted = resolve; });
  controller.request();
  const staleFlush = controller.current!.flush();
  await firstCaptureStarted;
  controller.stop();
  assert.equal(resetCalls, 2);
  resolveScreenshot!('data:image/jpeg;base64,LATE');
  await staleFlush;
  assert.equal(writes.length, 1);

  controller.start(session);
  nowValue = 7000;
  const secondCaptureStarted = new Promise<void>(resolve => { onCaptureStarted = resolve; });
  controller.request();
  const pendingFlush = controller.current!.flush();
  await secondCaptureStarted;
  storyJumpActive = true;
  resolveScreenshot!('data:image/jpeg;base64,JUMPING');
  await pendingFlush;
  assert.equal(writes.length, 1);

  storyJumpActive = false;
  nowValue = 10_000;
  latestThumbnail = undefined;
  const thirdCaptureStarted = new Promise<void>(resolve => { onCaptureStarted = resolve; });
  controller.request();
  const validFlush = controller.current!.flush();
  await thirdCaptureStarted;
  resolveScreenshot!('data:image/jpeg;base64,FRESH');
  await validFlush;
  assert.equal(writes.length, 2);
  assert.equal(writes[1]!.summary.screenshot, 'data:image/jpeg;base64,FRESH');

  controller.stop();
});

test('SessionAutoSaveController forbids auto-save during combat (including mid-screenshot and background flush) without affecting SessionCheckpoint', async () => {
  const { headlessContent } = await import('./helpers/story-playthrough.ts');
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!,
    items, stats, battle, companions);

  const writes: Array<SaveGame<StoryWorldViewSnapshot>> = [];
  let inCombat = true;
  let captureCalls = 0;
  let resolveScreenshot: ((value: string | undefined) => void) | undefined;
  let onCaptureStarted: (() => void) | undefined;
  let nowValue = 1000;

  const checkpoint = new SessionCheckpoint<StoryWorldViewSnapshot>();
  const worldSnapshot: StoryWorldViewSnapshot = {
    location: { map: campaign.start.map, x: 12, y: 24, facing: 'south' },
    generatedEntities: [],
  };
  const menuPanels = parseMenuPanels(readContent('menu-panels'));
  const app = {
    mode: 'game' as const,
    suspended: false,
    locked: false,
    pressureMode: false,
    storyJumpActive: false,
    session,
    world,
    storyClasses,
    menuPanels,
    saves: {
      write(_slot: 'auto' | number, game: SaveGame<StoryWorldViewSnapshot>) {
        writes.push(game);
      },
    },
    captureSaveWorld: () => {
      captureCalls += 1;
      return { ok: true as const, map: { id: campaign.start.map, name: '城镇' }, world: worldSnapshot };
    },
  };

  const controller = new SessionAutoSaveController({
    app,
    inCombat: () => inCombat,
    thumbnails: {
      latest: () => 'data:image/jpeg;base64,PREV',
      capture: () => new Promise(resolve => {
        resolveScreenshot = resolve;
        onCaptureStarted?.();
      }),
      reset: () => {},
    },
    now: () => nowValue,
  });

  controller.start(session);
  controller.current!.flush();
  controller.flushForBackground();
  assert.equal(writes.length, 0);
  assert.equal(captureCalls, 0);
  assert.equal(checkpoint.capture(session, { mapId: campaign.start.map, mapName: '城镇', savedAt: 1000 }, worldSnapshot), true);
  assert.equal(checkpoint.available, true);

  inCombat = false;
  nowValue = 5000;
  const started = new Promise<void>(resolve => { onCaptureStarted = resolve; });
  controller.current!.flush();
  await started;
  inCombat = true;
  resolveScreenshot!('data:image/jpeg;base64,MID_FIGHT');
  await Promise.resolve();
  assert.equal(writes.length, 0, '截图返回时已进战斗，不得把存档写入自动槽');

  inCombat = false;
  nowValue = 9000;
  const postFightStarted = new Promise<void>(resolve => { onCaptureStarted = resolve; });
  controller.current!.flush();
  await postFightStarted;
  resolveScreenshot!('data:image/jpeg;base64,POST_FIGHT');
  await Promise.resolve();
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.summary.screenshot, 'data:image/jpeg;base64,POST_FIGHT');

  controller.stop();
});

test('StoryContentBootstrap isolates shared content loading from entry aborts and cleans up common leases', async () => {
  const { headlessContent } = await import('./helpers/story-playthrough.ts');
  let worldFetchSignal: AbortSignal | undefined;
  let releasedCommon = 0;
  const leases: AssetLease[] = [{ release() { releasedCommon += 1; } }];
  let worldCalls = 0;

  const storyInterface = parseStoryInterface(readContent('story-interface'));
  const menuPanels = parseMenuPanels(readContent('menu-panels'));
  const wardrobe = parseWardrobe(readContent('wardrobe'));
  const statusHud = parseStatusHud(readContent('status-hud'));
  const controlSkin = parseControlSkin(readContent('control-skin'));
  const shops = parseShops(readContent('shops'));
  const crafting = parseCrafting(readContent('crafting'));
  const app = {
    content: {
      trusted: true,
      world: async (signal?: AbortSignal) => {
        worldCalls += 1;
        worldFetchSignal = signal;
        return headlessContent.world;
      },
      campaign: async () => headlessContent.campaign,
      storyInterface: async () => storyInterface,
      battle: async () => headlessContent.battle,
      menuPanels: async () => menuPanels,
      items: async () => headlessContent.items,
      wardrobe: async () => wardrobe,
      statusHud: async () => statusHud,
      controlSkin: async () => controlSkin,
      characterStats: async () => headlessContent.stats,
      shops: async () => shops,
      companions: async () => headlessContent.companions,
      crafting: async () => crafting,
      prepareTownPoses: async () => {},
      shopEquipment: async () => shops.equipment,
      releaseValidationCaches() {},
    } as never,
    commonAssetLeases: leases,
    releaseCommonAssets() {
      for (const lease of leases.splice(0)) lease.release();
    },
  };

  const batchSignals: AbortSignal[] = [];
  let releaseExtraLate = 0;
  let notifySecondBatch!: () => void;
  const secondBatchStarted = new Promise<void>(resolve => { notifySecondBatch = resolve; });
  let notifySecondSettled!: () => void;
  const secondBatchSettled = new Promise<void>(resolve => { notifySecondSettled = resolve; });
  const bootstrap = new StoryContentBootstrap({
    app,
    gmOn: () => false,
    canLoadCommon: () => true,
    loadCommonBatch: async (_batch, signal) => {
      batchSignals.push(signal);
      if (batchSignals.length === 1) {
        return { release() {} };
      }
      notifySecondBatch();
      return await new Promise<AssetLease>(resolve => {
        signal.addEventListener('abort', () => resolve({
          release() {
            releaseExtraLate += 1;
            notifySecondSettled();
          },
        }), { once: true });
      });
    },
  });

  const callerAbort = new AbortController();
  callerAbort.abort();
  await bootstrap.prepareStory(callerAbort.signal);
  assert.equal(worldFetchSignal?.aborted, false);
  assert.equal(worldCalls, 1);

  bootstrap.prefetchCommon();
  await secondBatchStarted;
  assert.equal(app.commonAssetLeases.length, 2);
  bootstrap.cancelCommonPreload();
  await secondBatchSettled;
  assert.equal(releaseExtraLate, 1);

  bootstrap.dispose();
  assert.equal(bootstrap.contentSignal.aborted, true);
  assert.equal(releasedCommon, 1);
});

test('StoryContentBootstrap waits for the page to become visible before starting common preload batches', async () => {
  const prevDoc = globalThis.document;
  const docListeners = new Set<() => void>();
  let visibilityState: 'visible' | 'hidden' = 'hidden';
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibilityState; },
      addEventListener: (event: string, fn: () => void) => { if (event === 'visibilitychange') docListeners.add(fn); },
      removeEventListener: (event: string, fn: () => void) => { if (event === 'visibilitychange') docListeners.delete(fn); },
    },
  });
  const emitVisibility = () => { for (const fn of [...docListeners]) fn(); };
  try {
    const { headlessContent } = await import('./helpers/story-playthrough.ts');
    const storyInterface = parseStoryInterface(readContent('story-interface'));
    const wardrobe = parseWardrobe(readContent('wardrobe'));
    const statusHud = parseStatusHud(readContent('status-hud'));
    const controlSkin = parseControlSkin(readContent('control-skin'));
    const app = {
      content: { trusted: true } as never,
      world: headlessContent.world,
      campaign: headlessContent.campaign,
      storyInterface,
      battleCatalog: headlessContent.battle,
      items: headlessContent.items,
      wardrobe,
      statusHud,
      controlSkin,
      companions: headlessContent.companions,
      commonAssetLeases: [] as AssetLease[],
      releaseCommonAssets() {},
    };
    let startedBatches = 0;
    let notifyFirst!: () => void;
    const firstStarted = new Promise<void>(resolve => { notifyFirst = resolve; });
    const bootstrap = new StoryContentBootstrap({
      app,
      gmOn: () => false,
      canLoadCommon: () => true,
      loadCommonBatch: async () => {
        startedBatches += 1;
        if (startedBatches === 1) notifyFirst();
        return { release() {} };
      },
    });
    bootstrap.prefetchCommon();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(startedBatches, 0, '页面隐藏时不应发起新的公共贴图预载批次');
    assert.equal(docListeners.size, 1);

    bootstrap.cancelCommonPreload();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(docListeners.size, 0);

    bootstrap.prefetchCommon();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(startedBatches, 0);
    visibilityState = 'visible';
    emitVisibility();
    await firstStarted;
    assert.ok(startedBatches >= 1);
    bootstrap.dispose();
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: Document }).document;
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
  }
});

test('RuntimeDiagnosticsController suppresses idle low-fps alerts and respects the 5-minute cooldown', async () => {
  let nowValue = 10_000;
  const recorded: Array<{ kind: string; details: Record<string, unknown> }> = [];
  const diagnostics = new RuntimeDiagnosticsController({
    app: {
      mode: 'game',
      ready: true,
      locked: false,
      lockOwners: [],
      suspended: false,
      defeatOpen: false,
      dialogueOpen: false,
      choiceOpen: false,
      questPopupOpen: false,
      controlLayoutEditing: false,
      keyBindingEditing: false,
      pressureSettings: defaultPressureSettings(),
      trustedContent: true,
      menuOpen: false,
    },
    game: () => undefined,
    worldScene: () => ({ map: { id: 'town' }, diagnosticSnapshot: () => ({ ok: true }) }),
    gmOn: () => false,
    editingText: () => false,
    now: () => nowValue,
  });

  await withDiagnostics((kind, details) => {
    recorded.push({ kind, details: details as Record<string, unknown> });
  }, () => {
    let t = 0;
    for (let i = 0; i < 40; i += 1) {
      t += 60;
      diagnostics.frame(t);
    }
    diagnostics.frame(t + 3000);
    t += 3000;
    for (let i = 0; i < 35; i += 1) {
      t += 20;
      diagnostics.frame(t);
    }
    diagnostics.tick();
    assert.equal(recorded.some(entry => entry.kind === 'performance-low-fps'), false);

    t += 3000;
    diagnostics.frame(t);
    for (let i = 0; i < 36; i += 1) {
      t += 45;
      diagnostics.frame(t);
    }
    nowValue = 20_000;
    diagnostics.tick();
    assert.equal(recorded.filter(entry => entry.kind === 'performance-low-fps').length, 1);

    for (let i = 0; i < 36; i += 1) {
      t += 45;
      diagnostics.frame(t);
    }
    nowValue = 120_000;
    diagnostics.tick();
    assert.equal(recorded.filter(entry => entry.kind === 'performance-low-fps').length, 1);

    for (let i = 0; i < 36; i += 1) {
      t += 45;
      diagnostics.frame(t);
    }
    nowValue = 360_000;
    diagnostics.tick();
    assert.equal(recorded.filter(entry => entry.kind === 'performance-low-fps').length, 2);
  });

  const { displaySettings } = await import('../src/application/display-settings.ts');
  const prevWeather = displaySettings.weather;
  try {
    displaySettings.setWeather(true);
    assert.equal((diagnostics.metrics().settings as { weather: boolean }).weather, true);
    displaySettings.setWeather(false);
    assert.equal((diagnostics.metrics().settings as { weather: boolean }).weather, false);
  } finally {
    displaySettings.setWeather(prevWeather);
  }
});

test('attachGmSessionBridge and detachGmSessionBridge manage globalThis.gm, reportStatus, and world port bindings', async () => {
  const { headlessContent } = await import('./helpers/story-playthrough.ts');
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!,
    items, stats, battle, companions);
  const director = new StoryDirector(campaign, session, {
    dialogue: async () => {},
    choice: async (_p, opts) => opts[0]!,
    questPopup: async () => {},
    closeDialogue() {},
    skipDialogue() {},
  }, () => {});
  const controller = new AbortController();
  let noclipState = false;
  const app = {
    session,
    director,
    checkpoint: new SessionCheckpoint<StoryWorldViewSnapshot>(),
    storyUI: { close() {}, diagnosticState: () => ({ open: false }) },
    gm: undefined as ReturnType<typeof attachGmSessionBridge>,
    reportStatus: undefined as (() => Promise<StatusReportResult>) | undefined,
    gmNoclip: false,
    gmSpeedMultiplier: 1,
    storyJumpActive: false,
  };

  const previousFetch = globalThis.fetch;
  const payloads: { entries: { id: string; kind: string; digest: Record<string, unknown> }[] }[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    payloads.push(JSON.parse(String(init?.body ?? '{}')) as { entries: { id: string; kind: string; digest: Record<string, unknown> }[] });
    return { ok: true } as Response;
  }) as typeof fetch;

  try {
    assert.equal(attachGmSessionBridge({
      app,
      session,
      campaign,
      director,
      signal: controller.signal,
      gmOn: () => false,
      worldScene: () => undefined,
      runtimeDiagnostics: () => ({ mode: 'game' }),
    }), undefined);
    assert.equal(app.gm, undefined);
    assert.equal(globalThis.gm, undefined);
    assert.equal(typeof app.reportStatus, 'function');

    const playerResult = await app.reportStatus!();
    assert.deepEqual(playerResult, { ok: true });
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0]!.entries[0]!.kind, 'player-state');
    assert.match(payloads[0]!.entries[0]!.id, /^player:/);
    assert.equal('gm' in payloads[0]!.entries[0]!.digest, false);
    assert.deepEqual(payloads[0]!.entries[0]!.digest.runtime, { mode: 'game' });

    const gm = attachGmSessionBridge({
      app,
      session,
      campaign,
      director,
      signal: controller.signal,
      gmOn: () => true,
      worldScene: () => ({
        map: { id: campaign.start.map },
        worldReady: () => true,
        captureStoryWorld: () => ({ location: { map: campaign.start.map, x: 0, y: 0, facing: 'south' }, generatedEntities: [] }),
        projectStoryWorld: async () => {},
        restoreStoryWorld: async () => {},
        checkpointStoryWorld() {},
        rescuePlayer: () => ({ ok: true, moved: false }),
        setNoclip: enabled => { noclipState = enabled; return { ok: true }; },
        setSpeedMultiplier: () => ({ ok: true }),
        setInvincible: () => ({ ok: true }),
        setInfiniteMana: () => ({ ok: true }),
        setOneHitKill: () => ({ ok: true }),
        reviveMember: () => ({ ok: true }),
      }),
      runtimeDiagnostics: () => ({ mode: 'game', custom: true }),
    });
    assert.ok(gm);
    assert.equal(globalThis.gm, gm);
    assert.equal(gm.setNoclip(true).ok, true);
    assert.equal(noclipState, true);
    assert.equal(app.gmNoclip, true);
    assert.deepEqual(gm.digest().runtime, { mode: 'game', custom: true });

    const gmResult = await app.reportStatus!();
    assert.deepEqual(gmResult, { ok: true });
    assert.equal(payloads.length, 2);
    assert.equal(payloads[1]!.entries[0]!.kind, 'gm-state');
    assert.match(payloads[1]!.entries[0]!.id, /^gm:/);
    assert.ok('gm' in payloads[1]!.entries[0]!.digest);
    assert.equal(gm.actions().at(-1)?.call, 'report');

    detachGmSessionBridge(app);
    assert.equal(app.gm, undefined);
    assert.equal(app.reportStatus, undefined);
    assert.equal(globalThis.gm, undefined);

    const storyApp = new StoryApp({} as GameUI);
    storyApp.reportStatus = async () => ({ ok: true });
    storyApp.gmNoclip = true;
    storyApp.gmSpeedMultiplier = 2;
    storyApp.clearSessionBindings();
    assert.equal(storyApp.reportStatus, undefined);
    assert.equal(storyApp.gmNoclip, false);
    assert.equal(storyApp.gmSpeedMultiplier, 1);
  } finally {
    globalThis.fetch = previousFetch;
    detachGmSessionBridge(app);
    director.dispose();
  }
});

test('RuntimeDiagnosticsController snapshot and metrics aggregate renderer, texture bytes, and audio safely', async () => {
  const { headlessContent } = await import('./helpers/story-playthrough.ts');
  const { campaign, world, items, battle, stats, storyClasses, companions } = headlessContent;
  const session = newStorySession(campaign, world.actors[campaign.start.actor], storyClasses.classes[0]!,
    items, stats, battle, companions);

  const glCalls: string[] = [];
  const diagnostics = new RuntimeDiagnosticsController({
    app: {
      mode: 'game',
      ready: true,
      locked: true,
      lockOwners: ['game'],
      suspended: false,
      defeatOpen: false,
      dialogueOpen: false,
      choiceOpen: false,
      questPopupOpen: false,
      controlLayoutEditing: false,
      keyBindingEditing: false,
      pressureMode: true,
      pressureSettings: defaultPressureSettings(),
      trustedContent: false,
      menuOpen: false,
      session,
      audio: {
        captureStoryAudio: () => ({ music: 'town' }),
        settings: { music: 1, effects: 1 },
      },
    },
    game: () => ({
      renderer: {
        gl: {
          VERSION: 1,
          VENDOR: 2,
          RENDERER: 3,
          MAX_TEXTURE_SIZE: 4,
          getExtension: (name: string) => { glCalls.push(name); return null; },
          getParameter: (param: number) => `val:${param}`,
        } as unknown as WebGLRenderingContext,
      },
      textures: {
        getTextureKeys: () => ['a', 'b'],
        get: (key: string) => ({ source: { width: key === 'a' ? 10 : 20, height: 10 } }),
      },
      sound: {
        locked: false,
        mute: false,
        context: { state: 'running' },
        getAll: () => [{ key: 'bgm', isPlaying: true, isPaused: false }],
      },
    }),
    worldScene: () => ({ map: { id: 'town' }, diagnosticSnapshot: () => ({ ready: true }) }),
    gmOn: () => true,
    editingText: () => false,
    now: () => 5000,
  });

  const metrics = diagnostics.metrics();
  assert.deepEqual(glCalls, ['WEBGL_debug_renderer_info']);
  assert.deepEqual(metrics.textures, { count: 2, estimatedBytes: (10 * 10 + 20 * 10) * 4 });
  assert.equal((metrics.renderer as { unmaskedRenderer: unknown }).unmaskedRenderer, null);
  assert.equal((diagnostics.compact().lockOwners as readonly string[])[0], 'game');

  const snapshot = diagnostics.snapshot();
  assert.equal(snapshot.gm, true);
  assert.deepEqual((snapshot.audio as { playing: string[] }).playing, ['bgm']);
  assert.deepEqual(snapshot.pressureSettings, defaultPressureSettings());
});

test('browser-lifecycle handles missing DOM constructors and cancels background/orientation work on dispose', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  let rafId = 1;
  const cancelledRafs: number[] = [];
  const sceneEvents: string[] = [];
  const audioEvents: string[] = [];
  let flushCount = 0;
  let suspendedState = false;
  let hidden = false;
  let innerWidth = 1000;
  let innerHeight = 600;
  let lockOwners: string[] = [];

  class FakeTarget {
    private readonly map: Map<string, Set<() => void>>;
    constructor(map: Map<string, Set<() => void>>) { this.map = map; }
    addEventListener(type: string, cb: () => void) {
      let set = this.map.get(type);
      if (!set) { set = new Set(); this.map.set(type, set); }
      set.add(cb);
    }
    removeEventListener(type: string, cb: () => void) {
      this.map.get(type)?.delete(cb);
    }
    emit(type: string) {
      for (const cb of [...(this.map.get(type) ?? [])]) cb();
    }
  }
  const fakeDoc = new FakeTarget(docListeners);
  const fakeWin = new FakeTarget(winListeners);

  try {
    Object.defineProperties(fakeDoc, {
      hidden: { get: () => hidden, configurable: true },
      visibilityState: { get: () => (hidden ? 'hidden' : 'visible'), configurable: true },
      activeElement: { value: {}, configurable: true },
    });
    Object.defineProperties(fakeWin, {
      innerWidth: { get: () => innerWidth, configurable: true },
      innerHeight: { get: () => innerHeight, configurable: true },
      setTimeout: { value: globalThis.setTimeout, configurable: true },
      clearTimeout: { value: globalThis.clearTimeout, configurable: true },
      matchMedia: { value: () => ({ addEventListener() {}, removeEventListener() {} }), configurable: true },
    });
    Object.assign(globalThis, {
      document: fakeDoc,
      window: fakeWin,
      requestAnimationFrame: () => ++rafId,
      cancelAnimationFrame: (id: number) => { cancelledRafs.push(id); },
    });

    assert.equal(editingText(), false);

    const fpsLimits: number[] = [];
    const pacing = installDisplayFramePacing({
      setFpsLimit: limit => fpsLimits.push(limit),
      applyRenderScale() {},
    });
    (globalThis as { __inoitaDisplayHz?: number }).__inoitaDisplayHz = 120;
    fakeWin.emit('inoita-display-rate');
    assert.ok(fpsLimits.length >= 1);
    pacing.dispose();

    let scenePaused = false;
    let resumeFromBgCount = 0;
    const suspension = installPageSuspensionLifecycle({
      isAlreadySuspended: () => suspendedState,
      flushForBackground: () => { flushCount += 1; },
      onResumeFromBackground: () => { resumeFromBgCount += 1; },
      setUiSuspended: val => { suspendedState = val; },
      hasLockOwner: owner => lockOwners.includes(owner),
      currentScene: () => ({
        isActive: () => !scenePaused,
        isPaused: () => scenePaused,
        pause() { scenePaused = true; sceneEvents.push('pause'); },
        resume() { scenePaused = false; sceneEvents.push('resume'); },
      }),
      storyStageScene: () => undefined,
      pauseAllSound: () => audioEvents.push('pause'),
      resumeAllSound: () => audioEvents.push('resume'),
      unlockSound() {},
      resetInput() {},
    });

    sceneEvents.length = 0;
    hidden = true;
    fakeDoc.emit('visibilitychange');
    assert.equal(flushCount, 1);
    assert.deepEqual(sceneEvents, ['pause']);

    fakeWin.emit('resize');
    fakeWin.emit('pagehide');
    assert.equal(flushCount, 1);
    assert.deepEqual(sceneEvents, ['pause']);

    lockOwners = ['pressure-debug'];
    hidden = false;
    fakeDoc.emit('visibilitychange');
    assert.equal(resumeFromBgCount, 1, '后台恢复前台应触发 onResumeFromBackground 刷新存档');
    assert.deepEqual(sceneEvents, ['pause']);

    // 未挂起时直接收到 pagehide（关闭标签页/跳转）必须先补冲刷待写存档。
    fakeWin.emit('pagehide');
    assert.equal(flushCount, 2, 'pagehide 未挂起时应触发 flushForBackground');

    fakeWin.emit('orientationchange');
    suspension.dispose();
    assert.equal(cancelledRafs.at(-1), rafId);
  } finally {
    delete (globalThis as { __inoitaDisplayHz?: number }).__inoitaDisplayHz;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      requestAnimationFrame: prevRaf,
      cancelAnimationFrame: prevCancelRaf,
    });
  }
});

test('createScenePauseCoordinator deduplicates same-frame and already-paused calls while preserving same-frame recovery', () => {
  const coordinator = createScenePauseCoordinator();
  const listeners = new Map<string, Set<() => void>>();
  let status: 'pending' | 'running' | 'paused' = 'pending';
  const ops: string[] = [];
  const fakeScene = {
    sys: {
      isActive: () => status === 'running',
      isPaused: () => status === 'paused',
    },
    events: {
      on(event: string, fn: () => void) {
        let bucket = listeners.get(event);
        if (!bucket) { bucket = new Set(); listeners.set(event, bucket); }
        bucket.add(fn);
      },
      off(event: string, fn: () => void) { listeners.get(event)?.delete(fn); },
      once(event: string, fn: () => void) {
        const wrapped = () => { listeners.get(event)?.delete(wrapped); fn(); };
        this.on(event, wrapped);
      },
    },
    scene: {
      pause() { ops.push('pause'); },
      resume() { ops.push('resume'); },
    },
  };
  const commit = (next: 'running' | 'paused', event: 'pause' | 'resume') => {
    status = next;
    for (const fn of [...(listeners.get(event) ?? [])]) fn();
  };

  const portA = coordinator.port(fakeScene)!;
  assert.equal(coordinator.port(fakeScene), portA, '同一场景复用同一个缓存端口实例，不在每次视口同步时新建对象');
  assert.equal(portA.isActive(), false);
  assert.equal(portA.isPaused(), false);
  coordinator.setPaused(fakeScene, true);
  assert.deepEqual(ops, []);

  status = 'running';
  assert.equal(portA.isActive(), true);
  portA.pause();
  assert.equal(portA.isActive(), false);
  assert.equal(portA.isPaused(), true);
  portA.pause();
  assert.deepEqual(ops, ['pause']);
  portA.resume();
  assert.equal(portA.isActive(), true);
  assert.equal(portA.isPaused(), false);
  portA.resume();
  assert.deepEqual(ops, ['pause', 'resume']);

  const opsB: string[] = [];
  const fakeSceneB = {
    sys: { isActive: () => true, isPaused: () => false },
    scene: { pause() { opsB.push('pause'); }, resume() { opsB.push('resume'); } },
  };
  commit('running', 'resume');
  portA.pause();
  assert.equal(portA.isPaused(), true);
  const portB = coordinator.port(fakeSceneB)!;
  assert.equal(portB.isActive(), true);
  assert.equal(portB.isPaused(), false, '新场景不应误继承旧场景的已排队暂停状态');
  assert.deepEqual(opsB, []);
  portA.resume();

  commit('paused', 'pause');
  commit('running', 'resume');
  ops.length = 0;
  coordinator.setPaused(fakeScene, true);
  commit('paused', 'pause');
  coordinator.setPaused(fakeScene, true);
  assert.deepEqual(ops, ['pause']);

  coordinator.setPaused(fakeScene, false);
  commit('running', 'resume');
  coordinator.setPaused(fakeScene, false);
  assert.deepEqual(ops, ['pause', 'resume']);

  for (const fn of [...(listeners.get('destroy') ?? [])]) fn();
  for (const event of ['pause', 'resume', 'shutdown', 'sleep', 'wake', 'destroy']) {
    assert.equal(listeners.get(event)?.size ?? 0, 0, `销毁后应清掉 ${event} 监听`);
  }
});

test('AutoSaver.flushForBackground preserves queued debounce/retry timers when skipped by lock or unready world', async t => {
  let locked = true;
  let readyGame: SaveGame<{ id: string }> | undefined = {
    format: 1,
    summary: { classId: 'x', className: 'x', portrait: 'x', level: 1, mapId: 'm', mapName: 'm' },
    session: {} as never,
    world: { id: 'auto' },
  };
  const writes: string[] = [];
  const saver = new AutoSaver<{ id: string }>({
    enabled: () => true,
    locked: () => locked,
    capture: () => readyGame,
    write: game => { writes.push(game.world.id); },
  }, { debounceMs: 10, retryMs: 10, minGapMs: 0 });
  t.after(() => saver.stop());

  saver.request();
  saver.flushForBackground();
  assert.deepEqual(writes, []);
  locked = false;
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.deepEqual(writes, ['auto'], '解锁后应补写先前排队的自动存档');

  readyGame = undefined;
  saver.request();
  saver.flushForBackground();
  assert.equal(writes.length, 1);
  readyGame = {
    format: 1,
    summary: { classId: 'x', className: 'x', portrait: 'x', level: 1, mapId: 'm', mapName: 'm' },
    session: {} as never,
    world: { id: 'auto-2' },
  };
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.deepEqual(writes, ['auto', 'auto-2'], '世界就绪后应补写先前排队的自动存档');
});
