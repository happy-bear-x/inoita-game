import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ContentLoader } from '../src/application/content-loader.ts';

const fixture = JSON.parse(readFileSync(new URL('../public/content/status-hud.json', import.meta.url), 'utf8'));
const wardrobeFile = new URL('../public/content/wardrobe.json', import.meta.url);

test('a stalled content request times out for all callers and can be retried', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.fetch;
  let calls = 0;
  let requestSignal: AbortSignal | undefined;
  globalThis.fetch = ((_url, options) => {
    calls++;
    requestSignal = options?.signal as AbortSignal;
    return calls === 1 ? new Promise<Response>(() => {}) : Promise.resolve({ ok: true, json: async () => fixture } as Response);
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    const first = loader.statusHud();
    const second = loader.statusHud();
    const failures = Promise.all([assert.rejects(first, /资源加载超时/), assert.rejects(second, /资源加载超时/)]);
    t.mock.timers.tick(15_000);
    await failures;
    assert.equal(requestSignal?.aborted, true);
    await loader.statusHud();
    assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test('concurrent callers fetch and parse one content file once, even if one caller cancels', async () => {
  const original = globalThis.fetch;
  let calls = 0, parses = 0;
  let finish!: (response: Response) => void;
  globalThis.fetch = (async () => {
    calls++;
    return new Promise<Response>(resolve => { finish = resolve; });
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    const cancelled = new AbortController();
    const first = loader.statusHud(cancelled.signal);
    const second = loader.statusHud();
    cancelled.abort();
    await assert.rejects(first, { name: 'AbortError' });
    finish({ ok: true, json: async () => { parses++; return fixture; } } as Response);
    const result = await second;
    assert.equal(calls, 1);
    assert.equal(parses, 1);
    assert.equal(await loader.statusHud(), result);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

const manifest = { schema: 1, contentVersion: '', required: {} };
const manifestResponse = () => ({ ok: true, json: async () => manifest } as Response);

test('trusted loader returns raw JSON without running the semantic parser', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => String(input) === 'content-manifest.json'
    ? manifestResponse() : { ok: true, json: async () => ({}) } as Response) as typeof fetch;
  try {
    const trusted = new ContentLoader();
    trusted.trusted = true;
    assert.deepEqual(await trusted.statusHud(), {});
    const checked = new ContentLoader();
    await assert.rejects(checked.statusHud());
  } finally { globalThis.fetch = original; }
});

test('trusted loader rejects a content version that differs from the page build', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => String(input) === 'content-manifest.json'
    ? { ok: true, json: async () => ({ ...manifest, contentVersion: 'other' }) } as Response
    : { ok: true, json: async () => ({}) } as Response) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    loader.contentVersion = 'page-build';
    await assert.rejects(loader.statusHud(), /内容版本与页面不一致/);
  } finally { globalThis.fetch = original; }
});

test('trusted loader rejects a file missing a required top-level key', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => String(input) === 'content-manifest.json'
    ? { ok: true, json: async () => ({ ...manifest, required: { 'content/status-hud.json': ['version'] } }) } as Response
    : { ok: true, json: async () => ({}) } as Response) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    await assert.rejects(loader.statusHud(), /缺少必需字段：content\/status-hud\.json version/);
  } finally { globalThis.fetch = original; }
});

test('trusted loader fails clearly when the production manifest is missing', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => String(input) === 'content-manifest.json'
    ? { ok: false } as Response : { ok: true, json: async () => ({}) } as Response) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    await assert.rejects(loader.statusHud(), /生产内容清单缺失/);
  } finally { globalThis.fetch = original; }
});

test('trusted wardrobe returns the core file and fetches only requested poses', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url === 'content-manifest.json') return manifestResponse();
    const body = url === 'content/wardrobe.json' ? { poses: {} } : { mirrorX: false, frameRate: 8, frames: [] };
    return { ok: true, json: async () => body } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    assert.deepEqual(await loader.wardrobe(), { poses: {} });
    await loader.wardrobePoses(['pose-a']);
    assert.deepEqual(calls, ['content/wardrobe.json', 'content-manifest.json', 'content/wardrobe/poses/pose-a.json']);
    await loader.wardrobePoses(['pose-a']);
    assert.deepEqual(calls, ['content/wardrobe.json', 'content-manifest.json', 'content/wardrobe/poses/pose-a.json', 'content/wardrobe/poses/pose-a.json']);
  } finally { globalThis.fetch = original; }
});

test('title and direct entry share town poses across session cleanup', async t => {
  const { allTownMovementPoseIds } = await import('../src/domain/wardrobe.ts');
  const wardrobe = JSON.parse(readFileSync(wardrobeFile, 'utf8'));
  const { poses, ...core } = wardrobe;
  const ids = allTownMovementPoseIds(wardrobe);
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    if (url === 'content/wardrobe.json') return Response.json({ ...core, poses: {} });
    const id = url.split('/').pop()!.replace(/\.json$/, '');
    requested.push(id);
    return Response.json(poses[id]);
  });
  const loader = new ContentLoader();
  loader.trusted = true;
  const catalog = await loader.wardrobe();
  await Promise.all([loader.prepareTownPoses(catalog), loader.prepareTownPoses(catalog)]);
  assert.equal(new Set(ids).size, 16);
  assert.deepEqual(requested.sort(), [...ids].sort());
  const before = await loader.wardrobePoses(ids);
  loader.clearSessionCaches();
  await loader.prepareTownPoses(catalog);
  const after = await loader.wardrobePoses(ids);
  for (const id of ids) assert.equal(after[id], before[id]);
  assert.equal(requested.length, ids.length);
});

test('map cache retains two recently read results without invalidating returned maps or in-flight downloads', async () => {
  const original = globalThis.fetch, calls = new Map<string, number>();
  let finish!: () => void;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    calls.set(url, (calls.get(url) ?? 0) + 1);
    const response = { ok: true, json: async () => ({ id: url }) } as Response;
    if (url === 'pending') return new Promise<Response>(resolve => { finish = () => resolve(response); });
    return response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader(); loader.trusted = true;
    const pending = loader.map('pending');
    const first = await loader.map('a'); await loader.map('b');
    assert.equal(await loader.map('a'), first);
    await loader.map('c');
    assert.equal(await loader.map('a'), first);
    await loader.map('b');
    assert.equal(calls.get('a'), 1); assert.equal(calls.get('b'), 2);
    assert.equal(first.id, 'a');
    const sharedPending = loader.map('pending'); finish();
    assert.equal(await pending, await sharedPending); assert.equal(calls.get('pending'), 1);
  } finally { globalThis.fetch = original; }
});

test('pose requests share in-flight data but release completed results to their callers', async () => {
  const original = globalThis.fetch;
  let calls = 0, finish!: () => void;
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input) === 'content-manifest.json') return manifestResponse();
    calls++;
    return new Promise<Response>(resolve => { finish = () => resolve({ ok: true, json: async () => ({ frames: [], frameRate: 8 }) } as Response); });
  }) as typeof fetch;
  try {
    const loader = new ContentLoader(); loader.trusted = true;
    const first = loader.wardrobePoses(['idle']), second = loader.wardrobePoses(['idle']);
    finish(); const [a, b] = await Promise.all([first, second]);
    assert.equal(a.idle, b.idle); assert.equal(calls, 1);
    const next = loader.wardrobePoses(['idle']); finish(); await next;
    assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test('validation releases full wardrobe poses and source-format callers can reload an individual pose', async () => {
  const original = globalThis.fetch;
  const source = readFileSync(wardrobeFile, 'utf8');
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++; return { ok: true, json: async () => JSON.parse(source) } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader(), wardrobe = await loader.wardrobe();
    const townId = wardrobe.stances['unarmed:empty']['walk-south']!;
    const townPose = wardrobe.poses[townId];
    const id = wardrobe.stances['unarmed:empty']['attack-south']!;
    const pose = wardrobe.poses[id];
    await loader.prepareTownPoses(wardrobe);
    loader.releaseValidationCaches(wardrobe);
    assert.deepEqual(wardrobe.poses, {});
    assert.equal((await loader.wardrobePoses([townId]))[townId], townPose);
    assert.equal(calls, 1);
    assert.deepEqual((await loader.wardrobePoses([id]))[id], pose);
    assert.equal(calls, 2);
    assert.deepEqual(wardrobe.poses, {});
  } finally { globalThis.fetch = original; }
});

test('failed content can be requested again', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1 ? { ok: false } as Response : { ok: true, json: async () => fixture } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    await assert.rejects(loader.statusHud(), /status-hud.json/);
    await loader.statusHud();
    assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test('session cleanup keeps core content tables cached', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    calls.push(url);
    return { ok: true, json: async () => ({}) } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    await loader.statusHud();
    loader.clearSessionCaches();
    await loader.statusHud();
    assert.deepEqual(calls, ['content/status-hud.json']);
  } finally { globalThis.fetch = original; }
});

test('session cleanup drops map and pose content so the next request reloads them', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    calls.push(url);
    return { ok: true, json: async () => ({}) } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    await loader.map('content/maps/town.json');
    await loader.wardrobePoses(['pose-a']);
    loader.clearSessionCaches();
    await loader.map('content/maps/town.json');
    await loader.wardrobePoses(['pose-a']);
    assert.deepEqual(calls, [
      'content/maps/town.json', 'content/wardrobe/poses/pose-a.json',
      'content/maps/town.json', 'content/wardrobe/poses/pose-a.json',
    ]);
  } finally { globalThis.fetch = original; }
});

test('session cleanup preserves the validated destination map while clearing other maps', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    calls.push(url);
    return { ok: true, json: async () => ({}) } as Response;
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    const target = await loader.map('content/maps/town.json');
    await loader.map('content/maps/other.json');
    loader.clearSessionCaches('content/maps/town.json');
    assert.equal(await loader.map('content/maps/town.json'), target);
    await loader.map('content/maps/other.json');
    assert.deepEqual(calls, ['content/maps/town.json', 'content/maps/other.json', 'content/maps/other.json']);
  } finally { globalThis.fetch = original; }
});

test('session cleanup keeps an in-flight map request and resolves its waiter', async () => {
  const original = globalThis.fetch;
  let mapCalls = 0;
  let finish!: () => void;
  const value = { id: 'town' };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'content-manifest.json') return manifestResponse();
    mapCalls++;
    return new Promise<Response>(resolve => {
      finish = () => resolve({ ok: true, json: async () => value } as Response);
    });
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    loader.trusted = true;
    const pending = loader.map('content/maps/town.json');
    loader.clearSessionCaches();
    finish();
    assert.equal(await pending, value);
    assert.equal(await loader.map('content/maps/town.json'), value);
    assert.equal(mapCalls, 1, '完成后仍留在缓存里，下一次调用不再请求');
  } finally { globalThis.fetch = original; }
});

test('content timeout pauses while the page is hidden and resumes with a recovery window when visible', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const prevDoc = globalThis.document;
  const originalFetch = globalThis.fetch;
  const listeners = new Set<() => void>();
  let visibilityState: 'visible' | 'hidden' = 'visible';
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibilityState; },
      addEventListener: (event: string, fn: () => void) => { if (event === 'visibilitychange') listeners.add(fn); },
      removeEventListener: (event: string, fn: () => void) => { if (event === 'visibilitychange') listeners.delete(fn); },
    },
  });
  const emitVisibility = () => { for (const fn of [...listeners]) fn(); };
  let aborted = false;
  globalThis.fetch = ((_url, options) => {
    (options?.signal as AbortSignal | undefined)?.addEventListener('abort', () => { aborted = true; });
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    const loader = new ContentLoader();
    const pending = loader.statusHud();
    const rejected = assert.rejects(pending, /资源加载超时：content\/status-hud\.json/);
    // 前台走过 12 秒后切后台，再停留 60 秒不应超时。
    t.mock.timers.tick(12_000);
    visibilityState = 'hidden';
    emitVisibility();
    t.mock.timers.tick(60_000);
    assert.equal(aborted, false, '页面隐藏期间不应继续倒计时中止请求');

    // 切回前台时至少保留 5 秒恢复窗口（原剩余仅 3 秒，应补足到 5 秒）。
    visibilityState = 'visible';
    emitVisibility();
    // 恢复窗口内走过 2 秒后再次切后台，剩余时长应从补足后的 5 秒扣减为 3 秒而非清零。
    t.mock.timers.tick(2_000);
    visibilityState = 'hidden';
    emitVisibility();
    t.mock.timers.tick(10_000);
    assert.equal(aborted, false);
    visibilityState = 'visible';
    emitVisibility();
    t.mock.timers.tick(4_900);
    assert.equal(aborted, false, '切回前台后应保留至少 5 秒恢复窗口');
    t.mock.timers.tick(200);
    await rejected;
    assert.equal(aborted, true);
    assert.equal(listeners.size, 0, '超时结束后应移除 visibilitychange 监听');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevDoc === undefined) delete (globalThis as { document?: Document }).document;
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDoc });
  }
});
