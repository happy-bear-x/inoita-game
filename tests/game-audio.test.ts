import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import type Phaser from 'phaser';
import { GameAudio, resetAudioContext, resumeAudioContext, type AudioCatalog } from '../src/application/game-audio.ts';
import { AudioCatalogRecovery } from '../src/application/audio-catalog-recovery.ts';

const catalog = JSON.parse(readFileSync(new URL('../public/content/audio.json', import.meta.url), 'utf8')) as AudioCatalog;

test('音频恢复只在可见、未锁、未运行时尝试，并吞掉 iOS 的 resume 拒绝', async () => {
  const context = (state: string, resume: () => Promise<void>) => ({ state, resume });
  let resumed = 0;
  resumeAudioContext(context('suspended', async () => { resumed += 1; }), { visible: () => true, locked: () => false });
  assert.equal(resumed, 1);
  resumeAudioContext(context('suspended', async () => { resumed += 1; }), { visible: () => false, locked: () => false });
  resumeAudioContext(context('suspended', async () => { resumed += 1; }), { visible: () => true, locked: () => true });
  assert.equal(resumed, 1, '自动事件在锁定状态下不尝试');
  resumeAudioContext(context('suspended', async () => { resumed += 1; }), { visible: () => true, locked: () => true, gesture: true });
  assert.equal(resumed, 2, '手势不受 locked 快照阻挡');
  resumeAudioContext(context('running', async () => { resumed += 1; }), { visible: () => true, locked: () => false });
  assert.equal(resumed, 2, '已运行时不再 resume');
  let failure: unknown;
  resumeAudioContext(context('suspended', () => Promise.reject(new Error('denied'))),
    { visible: () => true, locked: () => false, onFailure: error => { failure = error; } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(String(failure), /denied/);
  let syncFailure: unknown;
  resumeAudioContext(context('suspended', () => { throw new Error('sync-denied'); }),
    { visible: () => true, locked: () => false, onFailure: error => { syncFailure = error; } });
  assert.match(String(syncFailure), /sync-denied/);
});

test('iOS 回前台先挂起再恢复，并接住两个拒绝', async () => {
  const steps: string[] = [];
  resetAudioContext({
    suspend: async () => { steps.push('suspend'); },
    resume: async () => { steps.push('resume'); },
  }, { visible: () => true });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(steps, ['suspend', 'resume'], '先挂起再恢复，让 iOS 重新启动音频设备');

  const hidden: string[] = [];
  resetAudioContext({
    suspend: async () => { hidden.push('suspend'); },
    resume: async () => { hidden.push('resume'); },
  }, { visible: () => false });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(hidden, [], '不可见时不动音频上下文');

  let failures = 0;
  resetAudioContext({
    suspend: () => Promise.reject(new Error('suspend-denied')),
    resume: () => Promise.reject(new Error('resume-denied')),
  }, { visible: () => true, onFailure: () => { failures += 1; } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(failures, 1, '挂起被拒后仍尝试恢复，失败只报一次');
});

test('音效只准备当前武器、已学技能、地图敌人和动作声音', async () => {
  const f = harness();
  const ready = f.audio.prepareCombat(['guardian-of-darkness'], ['A_Skill_Attack01'], {
    weaponKinds: ['bow'], enemyIds: ['enemy-scorpion-1'],
  });
  await f.drain(); await ready;
  const bow = catalog.combat.weapons.bow;
  const expected = [catalog.skills['guardian-of-darkness'], 'A_Skill_Attack01',
    bow.critical, bow.blocked, bow.miss, ...bow.normal.map(cue => cue.sound),
    ...Object.values(catalog.enemies['enemy-scorpion-1'])].filter(Boolean).map(name => `se:${name}`);
  assert.deepEqual(f.cachedKeys(), new Set(expected));
  assert.equal(f.cachedKeys().has(`se:${catalog.skills.firestorm}`), false);
});

test('旧音效播放和暂停期间保留，最后一次播放完成才释放', async () => {
  const f = harness();
  const name = catalog.skills['guardian-of-darkness'];
  const key = `se:${name}`;
  const ready = f.audio.prepareCombat(['guardian-of-darkness']);
  await f.drain(); await ready;
  f.audio.effect(name); f.audio.effect(name);
  const active = f.sounds.filter(sound => sound.key === key);
  active[0].isPlaying = false;
  await f.audio.prepareCombat([]);
  assert.ok(f.cachedKeys().has(key), '暂停的声音也持有缓存');
  active[1].complete();
  assert.ok(f.cachedKeys().has(key));
  active[0].complete();
  assert.equal(f.cachedKeys().has(key), false);
  assert.ok(active.every(sound => sound.destroyed));
});

test('未被计划持有的临时声音播完释放，基础反馈继续常驻', async () => {
  const f = harness();
  const ready = f.audio.prepareUi(); await f.drain(); await ready;
  f.audio.effect(catalog.skills.firestorm); await f.drain();
  f.audio.ui('select');
  for (const sound of f.sounds) sound.complete();
  assert.equal(f.cachedKeys().has(`se:${catalog.skills.firestorm}`), false);
  assert.ok(f.cachedKeys().has(`se:${catalog.ui.select}`));
  assert.ok(f.cachedKeys().has(`se:${catalog.combat.shieldBlock}`));
});

test('替换计划与回标题后，迟到批次释放且不继续加载旧清单', async () => {
  const f = harness();
  const ready = f.audio.prepareCombat(Object.keys(catalog.skills));
  await setImmediate();
  const started = f.requested().length;
  assert.ok(started > 0 && started <= 6);
  f.audio.enterMenu();
  await f.drain(); await ready;
  assert.equal(f.requested().filter(key => key.startsWith('se:')).length, started);
  assert.deepEqual([...f.cachedKeys()].filter(key => key.startsWith('se:')), []);
});

test('剧情准备可取消，过期取消不能清掉新的共享声音', async () => {
  const f = harness();
  const name = catalog.skills.firestorm, key = `se:${name}`;
  const controller = new AbortController();
  const old = f.audio.prepareStoryEffects([name], controller.signal);
  const rejected = assert.rejects(old, { name: 'AbortError' });
  await setImmediate();
  const current = f.audio.prepareStoryEffects([name]);
  controller.abort();
  await f.drain(); await current; await rejected;
  assert.ok(f.cachedKeys().has(key));
  await f.audio.prepareStoryEffects([]);
  assert.equal(f.cachedKeys().has(key), false);
});

test('回标题清除上一局的音乐历史，同时保留标题曲', async () => {
  const f = harness();
  const tracks = Object.keys(catalog.music).filter(name => name !== catalog.menuMusic).slice(0, 2);
  f.audio.setStoryMusic(tracks[0]); await f.drain();
  f.audio.setStoryMusic(tracks[1]); await f.drain();
  assert.ok(tracks.every(name => f.cachedKeys().has(`bgm:${name}`)));
  f.audio.enterMenu(); await f.drain();
  assert.deepEqual([...f.cachedKeys()].filter(key => key.startsWith('bgm:')), [`bgm:${catalog.menuMusic}`]);
});

function harness(options: { suspended?: () => boolean } = {}) {
  const cache = new Set<string>();
  const queued: string[] = [];
  const requested: string[] = [];
  const batches: number[] = [];
  const played: string[] = [];
  const sounds: (EventEmitter & { key: string; isPlaying: boolean; destroyed: boolean; destroyCalls: number; volume: number; setVolume(value: number): void; destroy(): void; complete(): void })[] = [];
  const failed = new Set<string>();
  let sinceStart = 0;
  const loader = Object.assign(new EventEmitter(), {
    audio(key: string) { requested.push(key); queued.push(key); sinceStart++; },
    start() { batches.push(sinceStart); sinceStart = 0; },
  });
  const scene = {
    load: loader,
    cache: { audio: { exists: (key: string) => cache.has(key), remove: (key: string) => cache.delete(key) } },
    sound: {
      removeAll() {
        for (const sound of sounds) { sound.isPlaying = false; sound.destroy(); }
        sounds.length = 0;
      },
      getAll(key: string) { return sounds.filter(sound => sound.key === key); },
      add(key: string, config: { loop?: boolean } = {}) {
        assert.ok(cache.has(key));
        const events = new EventEmitter();
        const sound = Object.assign(events, {
          key, isPlaying: false, destroyed: false, destroyCalls: 0, volume: 1,
          play() { this.isPlaying = true; if (!config.loop) played.push(key); return true; },
          pause() { this.isPlaying = false; },
          stop() { this.isPlaying = false; events.emit('stop'); },
          complete() { this.isPlaying = false; events.emit('complete'); },
          setVolume(value: number) { this.volume = value; },
          // 和 Phaser 一样：destroy 先同步发 stop，随后才标记 pendingRemove。
          // 在 stop 回调里再次 destroy 会重入，正是 muteNode 报空的场景。
          destroy() {
            if (this.destroyed) return;
            this.destroyCalls++; this.isPlaying = false;
            events.emit('stop');
            this.destroyed = true;
            events.emit('destroy');
          },
        });
        sounds.push(sound);
        return sound;
      },
      play(key: string) {
        assert.ok(cache.has(key), `音效未加载就播放：${key}`);
        played.push(key);
      },
    },
  };
  const completeSync = () => {
    for (const key of queued.splice(0)) if (!failed.has(key)) cache.add(key);
    loader.emit('complete');
  };
  const finish = async () => {
    completeSync();
    await setImmediate();
  };
  return {
    audio: new GameAudio(scene as unknown as Phaser.Scene, catalog, options.suspended ?? (() => false)),
    loader,
    sounds,
    batches,
    played,
    cachedKeys: () => new Set(cache),
    addCached: (key: string) => { cache.add(key); },
    fail: (key: string) => { failed.add(key); },
    allow: (key: string) => { failed.delete(key); },
    queuedKeys: () => [...queued],
    playing: () => sounds.filter(sound => sound.isPlaying).map(sound => sound.key),
    requested: () => [...requested],
    completeSync,
    async finishLoading() {
      await setImmediate();
      await finish();
    },
    async drain() {
      await setImmediate();
      for (let guard = 0; queued.length && guard < 200; guard++) await finish();
    },
  };
}

test('stopStoryAudio destroys every live sound and cancels late playback',async()=>{
  const f=harness();f.audio.enterMenu();await f.drain();
  const live=[...f.sounds];assert(live.length);
  f.audio.effect(catalog.ui.questStart);
  const beforeStop=[...f.sounds];
  f.audio.stopStoryAudio();await f.drain();
  assert.deepEqual(f.playing(),[]);
  assert.equal(f.sounds.length,0,'声音对象被销毁并从管理器移除');
  assert.ok(beforeStop.every(sound=>sound.destroyed));
  assert.ok(beforeStop.every(sound=>sound.destroyCalls===1),'stop 回调不再重入 destroy');
  assert.deepEqual(f.played,[]);
  assert.deepEqual(f.audio.captureStoryAudio(),{music:null,ambience:null});
});

test('story audio restores actual loop choices and abandons late cinematic music loads', async () => {
  const f = harness();
  const [mapId, map] = Object.entries(catalog.maps).find(([, entry]) => entry.music)!;
  f.audio.enterMap(mapId); await f.drain();
  const saved = f.audio.captureStoryAudio();
  assert.deepEqual(saved, { music: map.music, ambience: map.ambience });
  f.audio.enterMap('shadow-camp'); await f.drain();
  assert.equal(f.audio.captureStoryAudio().music, saved.music);
  const other = Object.keys(catalog.music).find(id => id !== saved.music)!;
  f.audio.setStoryMusic(other);
  f.audio.restoreStoryAudio(saved);
  await f.drain();
  assert.deepEqual(f.playing().filter(key => key.startsWith('bgm:')), [`bgm:${saved.music}`]);
  assert.deepEqual(f.audio.captureStoryAudio(), saved);
  assert.throws(() => f.audio.restoreStoryAudio({ music: null, ambience: 'unknown' }), /环境音不存在/);
  assert.deepEqual(f.audio.captureStoryAudio(), saved, 'invalid restore does not partially stop the live music');
  saved.music = null;
  assert.equal(f.audio.captureStoryAudio().music, map.music, 'snapshots cannot mutate live loop state');
  f.audio.setStoryMusic(null); assert.deepEqual(f.playing().filter(key => key.startsWith('bgm:')), []);
});

test('story entry stops menu music; maps retain only story music and returning to menu restores its theme', async () => {
  const f = harness();
  f.audio.enterMenu(); await f.finishLoading();
  const theme = f.sounds[0];
  assert.deepEqual(f.playing(), [`bgm:${catalog.menuMusic}`]);
  f.audio.enterMenu(); await f.finishLoading();
  assert.equal(f.sounds.length, 1);

  f.audio.enterStory();
  assert.equal(theme.destroyed, true);
  assert.deepEqual(f.playing(), []);
  f.audio.enterMap('shadow-camp'); await f.finishLoading();
  assert.deepEqual(f.playing(), [`se:${catalog.maps['shadow-camp'].ambience}`]);

  const [mapId, map] = Object.entries(catalog.maps).find(([, entry]) => entry.music)!;
  f.audio.enterMap(mapId); await f.finishLoading();
  assert.ok(f.playing().includes(`bgm:${map.music}`));
  f.audio.enterMap('shadow-camp'); await f.finishLoading();
  assert.ok(f.playing().includes(`bgm:${map.music}`));

  f.audio.enterMenu(); await f.finishLoading();
  assert.deepEqual(f.playing(), [`bgm:${catalog.menuMusic}`]);
});

test('环境音编号 255 表示不更换，进入没有环境音配置的地图不会停掉当前循环', async () => {
  const f = harness();
  const ambience = catalog.maps['shadow-camp'].ambience;
  assert.ok(ambience);
  const keepsAmbience = Object.entries(catalog.maps).find(([, entry]) => !entry.ambience);
  assert.ok(keepsAmbience);
  f.audio.enterMap('shadow-camp'); await f.drain();
  assert.deepEqual(f.playing(), [`se:${ambience}`]);

  f.audio.enterMap(keepsAmbience[0]); await f.drain();
  assert.deepEqual(f.playing().filter(key => key.startsWith('se:')), [`se:${ambience}`]);
  assert.equal(f.audio.captureStoryAudio().ambience, ambience);
});

test('a menu track that finishes loading after story entry cannot start during the opening', async () => {
  const f = harness();
  f.audio.enterMenu();
  await setImmediate();
  f.audio.enterStory();
  f.audio.enterMap('shadow-camp');
  await f.finishLoading();
  await f.finishLoading();
  assert.deepEqual(f.playing(), [`se:${catalog.maps['shadow-camp'].ambience}`]);
  assert.ok(f.sounds.every(sound => !sound.key.startsWith('bgm:')));

  f.audio.enterMenu(); await f.finishLoading();
  assert.deepEqual(f.playing(), [`bgm:${catalog.menuMusic}`]);
});

test('a track abandoned before it finishes loading is removed from the cache', async () => {
  const f = harness();
  f.audio.enterMenu();
  await setImmediate();
  f.audio.enterStory();
  await f.finishLoading();
  assert.deepEqual(f.playing(), []);
  assert.ok(!f.cachedKeys().has(`bgm:${catalog.menuMusic}`), '被放弃的 BGM 不留在解码缓存里');
});

test('a track that finishes loading after music is muted is removed from the cache', async () => {
  const f = harness();
  f.audio.enterMenu();
  await setImmediate();
  f.audio.setVolume('music', 0);
  await f.finishLoading();
  assert.deepEqual(f.playing(), []);
  assert.deepEqual([...f.cachedKeys()].filter(key => key.startsWith('bgm:')), []);
});

test('a track still loading when story audio stops is removed from the cache', async () => {
  const f = harness();
  f.audio.enterMenu();
  await setImmediate();
  f.audio.stopStoryAudio();
  await f.drain();
  assert.deepEqual(f.playing(), []);
  assert.ok(!f.cachedKeys().has(`bgm:${catalog.menuMusic}`), '停止音频时未完成的加载不留在缓存里');
});

test('a track replaced before it finishes loading is removed from the cache', async () => {
  const f = harness();
  const [mapId, map] = Object.entries(catalog.maps).find(([, entry]) => entry.music)!;
  const other = Object.keys(catalog.music).find(id => id !== map.music)!;
  f.audio.enterMap(mapId);
  await setImmediate();
  f.audio.setStoryMusic(other);
  await f.drain();
  assert.ok(!f.cachedKeys().has(`bgm:${map.music}`), '被换下的 BGM 不留在解码缓存里');
  assert.ok(f.cachedKeys().has(`bgm:${other}`));
  assert.deepEqual(f.playing().filter(key => key.startsWith('bgm:')), [`bgm:${other}`]);
});

test('returning to a track while its replacement loads keeps the shared cache key', async () => {
  const f = harness();
  const tracks = [...new Set(Object.values(catalog.maps).map(entry => entry.music).filter((id): id is string => !!id))];
  const maps = tracks.slice(0, 2).map(id => Object.entries(catalog.maps).find(([, entry]) => entry.music === id)!);
  assert.equal(maps.length, 2, '目录里至少要有两张不同 BGM 的地图');
  const [mapA, mapB] = maps.map(([mapId, entry]) => [mapId, entry] as const);
  const keyA = `bgm:${mapA[1].music}`, keyB = `bgm:${mapB[1].music}`;
  f.audio.enterMap(mapA[0]); await f.drain();
  assert.ok(f.playing().includes(keyA));
  f.audio.enterMap(mapB[0]);
  f.audio.enterMap(mapA[0]);
  await f.drain();
  assert.ok(f.playing().includes(keyA), '回到前一首后仍在播放');
  assert.ok(f.cachedKeys().has(keyA), '仍在使用的缓存键不删');
  assert.ok(!f.cachedKeys().has(keyB), '被放弃的下一首不留在缓存里');
});

const effectName = 'UI_Menu_select';

test('第一次触发的音效在加载完成后补播，而不是被丢掉', async () => {
  const f = harness();
  f.audio.effect(effectName);
  assert.deepEqual(f.played, [], '加载完成前不播放');
  await f.drain();
  assert.deepEqual(f.played, [`se:${effectName}`]);
});

test('同一次加载期间重复触发只补播一次', async () => {
  const f = harness();
  f.audio.effect(effectName); f.audio.effect(effectName); f.audio.effect(effectName);
  await f.drain();
  assert.deepEqual(f.played, [`se:${effectName}`]);
  assert.deepEqual(f.batches, [1], '同名音效只排一次加载');
});

test('已加载的音效立即播放，且不再重新加载', async () => {
  const f = harness();
  f.audio.effect(effectName); await f.drain();
  const batches = f.batches.length;
  f.audio.effect(effectName);
  assert.deepEqual(f.played, [`se:${effectName}`, `se:${effectName}`], '缓存命中当帧播放');
  assert.equal(f.batches.length, batches, '缓存命中不重新加载');
});

test('换图或进入剧情后，此前的冷音效不再补播', async () => {
  const mapChange = harness();
  mapChange.audio.effect(effectName);
  mapChange.audio.enterMap('shadow-camp');
  await mapChange.drain();
  assert.deepEqual(mapChange.played, []);

  const storyEntry = harness();
  storyEntry.audio.effect(effectName);
  storyEntry.audio.enterStory();
  await storyEntry.drain();
  assert.deepEqual(storyEntry.played, []);
});

test('加载完成时音效开关已关或已挂起，都不补播', async () => {
  const muted = harness();
  muted.audio.effect(effectName);
  muted.audio.setVolume('effects', 0);
  await muted.drain();
  assert.deepEqual(muted.played, []);

  const suspended = harness({ suspended: () => true });
  suspended.audio.effect(effectName);
  await suspended.drain();
  assert.deepEqual(suspended.played, []);
});

test('预加载按批排队，冷音效最多只等一批', async () => {
  const f = harness();
  const pending = f.audio.prepareCombat(Object.keys(catalog.skills), Object.values(catalog.skills));
  await f.drain();
  await pending;
  assert.ok(f.batches.length > 1, '预加载分了批');
  assert.ok(f.batches.every(count => count > 0 && count <= 6), `每批不超过 6 个：${f.batches.join(',')}`);
  assert.deepEqual(f.played, [], '预加载不发声');
});

test('战斗音效预加载覆盖运行时能触发的每一条音效', async () => {
  const battle = JSON.parse(readFileSync(new URL('../public/content/battle.json', import.meta.url), 'utf8'));
  const sounds = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'sound' && typeof item === 'string') sounds.add(item);
      else walk(item);
    }
  };
  walk(battle);
  assert.ok(sounds.has('A_Skill_Attack01'));

  const f = harness();
  const pending = f.audio.prepareCombat(Object.keys(catalog.skills), sounds, {
    weaponKinds: Object.keys(catalog.combat.weapons), enemyIds: Object.keys(catalog.enemies),
  });
  await f.drain();
  await pending;
  const cached = f.cachedKeys();
  assert.deepEqual([...sounds].filter(name => catalog.effects[name] && !cached.has(`se:${name}`)), []);

  const weaponSounds = Object.values(catalog.combat.weapons)
    .flatMap(entry => [entry.critical, entry.blocked, ...entry.normal.map(cue => cue.sound), ...(entry.miss ? [entry.miss] : [])]);
  assert.deepEqual(weaponSounds.filter(name => name && !cached.has(`se:${name}`)), []);
});

test('keeps the previous BGM decoded so walking back does not reload it', async () => {
  const f=harness();
  const entries=Object.entries(catalog.maps).filter(([,entry])=>entry.music);
  const first=entries[0],second=entries.find(([,entry])=>entry.music!==first[1].music)!;
  assert.ok(second,'目录里至少要有两张不同 BGM 的地图');
  const firstKey=`bgm:${first[1].music}`;
  f.audio.enterMap(first[0]);await f.drain();
  assert.ok(f.cachedKeys().has(firstKey));
  f.audio.enterMap(second[0]);await f.drain();
  assert.ok(f.cachedKeys().has(firstKey),'上一首 BGM 仍保留在缓存里');
  const requests=f.requested().filter(key=>key===firstKey).length;
  f.audio.enterMap(first[0]);await f.drain();
  assert.equal(f.requested().filter(key=>key===firstKey).length,requests,'回到上一张图不再重新加载');
  assert.ok(f.playing().includes(firstKey));
});

test('retains only one previous BGM and releases retained music when disabled', async () => {
  const f=harness();
  const tracks=[...new Set(Object.values(catalog.maps).map(entry=>entry.music).filter((id):id is string=>!!id))];
  const maps=tracks.slice(0,3).map(id=>Object.entries(catalog.maps).find(([,entry])=>entry.music===id)!);
  assert.equal(maps.length,3,'目录里至少要有三首地图 BGM');
  for(const [mapId] of maps){f.audio.enterMap(mapId);await f.drain();}
  assert.ok(f.cachedKeys().has(`bgm:${maps[1][1].music}`),'上一首保留');
  assert.ok(!f.cachedKeys().has(`bgm:${maps[0][1].music}`),'更早的释放');
  f.audio.setVolume('music',0);
  assert.ok(![...f.cachedKeys()].some(key=>key.startsWith('bgm:')),'音乐音量为 0 后释放所有 BGM 缓存');
});

test('volume changes update the live loop without restarting it', async () => {
  const f=harness();
  f.audio.enterMenu();await f.drain();
  const music=f.sounds.find(sound=>sound.key===`bgm:${catalog.menuMusic}`)!;
  f.audio.setVolume('music',0.5);
  assert.equal(music.volume,0.325);
  assert.equal(f.sounds.length,1,'只改音量，不重建循环');
  assert.ok(f.playing().includes(music.key));
});

test('zero effects volume suppresses sound effects', async () => {
  const f=harness();
  f.audio.setVolume('effects',0);
  f.audio.effect(catalog.ui.questStart);
  await f.drain();
  assert.deepEqual(f.played,[]);
});

test('replacing combat audio mid-batch does not evict decoded keys early or log false load failures', async () => {
  const f = harness();
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  try {
    const first = f.audio.prepareCombat(['guardian-of-darkness'], [], {
      weaponKinds: ['sword'],
      enemyIds: ['enemy-scorpion-1'],
    });
    await setImmediate();
    const inFlight = f.queuedKeys();
    assert.ok(inFlight.length >= 2, '首批战斗音效必须已在 Loader 中');
    const decodedEarly = inFlight[0]!;
    f.addCached(decodedEarly);

    const second = f.audio.prepareCombat([]);
    assert.ok(f.cachedKeys().has(decodedEarly), '批次 complete 前不应把刚解码的缓存提前删掉');

    await f.drain();
    await Promise.all([first, second]);
    assert.deepEqual(warnings, [], '正常解码的在途音效不应误报音频资源加载失败');
    assert.equal(f.cachedKeys().has(decodedEarly), false, '批次结束后不再需要的旧缓存仍应及时释放');

    const third = f.audio.prepareCombat(['guardian-of-darkness'], [], {
      weaponKinds: ['sword'],
      enemyIds: ['enemy-scorpion-1'],
    });
    await f.drain();
    await third;
    assert.ok(f.cachedKeys().has(decodedEarly), '未触发误冷却，重新请求可立即加载');
  } finally {
    console.warn = originalWarn;
  }
});

test('abandoned batch eviction clears pending synchronously and coalesces loader kick microtasks', async () => {
  const f = harness();
  let updateCalls = 0;
  Object.assign(f.loader, {
    isLoading: () => f.queuedKeys().length > 0,
    update: () => { updateCalls += 1; },
  });

  const skillId = 'guardian-of-darkness';
  const soundName = catalog.skills[skillId]!;
  const key = `se:${soundName}`;

  const first = f.audio.prepareCombat([skillId]);
  await setImmediate();
  assert.ok(f.queuedKeys().includes(key));

  // Phaser 单文件完成会连续同步发 progress 与 filecomplete，微任务推进应合并为 1 次。
  f.loader.emit('progress', 0.5);
  f.loader.emit('filecomplete', key);
  await Promise.resolve();
  assert.equal(updateCalls, 1, '同一轮同步加载事件只排一次 update 微任务');

  const second = f.audio.prepareCombat([]);
  f.completeSync();
  assert.equal(f.cachedKeys().has(key), false, '被放弃的键在 complete 当下已释放');

  f.audio.effect(soundName);
  await f.drain();
  await Promise.all([first, second]);
  assert.deepEqual(f.played, [key], '重新排队加载并成功补播，不会因空缓存抛错');
});

test('断网下载失败的曲目在网络恢复后可从同曲目地图或音量变化重新拉取', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const [mapId, map] = Object.entries(catalog.maps).find(([, entry]) => entry.music)!;
  const key = `bgm:${map.music}`;

  const byMap = harness();
  byMap.fail(key);
  byMap.audio.enterMap(mapId);
  await byMap.drain();
  assert.deepEqual(byMap.playing().filter(name => name.startsWith('bgm:')), [], '下载失败时不能假装在播放');
  byMap.allow(key);
  t.mock.timers.tick(6000);
  byMap.audio.enterMap(mapId);
  await byMap.drain();
  assert.ok(byMap.playing().includes(key), '网络恢复后重进同曲目地图要重新拉取');

  const byVolume = harness();
  byVolume.fail(key);
  byVolume.audio.enterMap(mapId);
  await byVolume.drain();
  assert.deepEqual(byVolume.playing().filter(name => name.startsWith('bgm:')), []);
  byVolume.allow(key);
  t.mock.timers.tick(6000);
  byVolume.audio.setVolume('music', 0.5);
  await byVolume.drain();
  assert.ok(byVolume.playing().includes(key), '非零区间调音量要重新拉取失败过的曲目');
});

test('音频目录首次加载失败不抛错，网络恢复后重试并安装 GameAudio', () => {
  let cached: AudioCatalog | undefined;
  let requests = 0;
  let scheduled: (() => void) | undefined;
  const installed: AudioCatalog[] = [];
  const recovery = new AudioCatalogRecovery({
    cached: () => cached,
    request: () => { requests += 1; },
    schedule: (_delayMs, run) => { scheduled = run; return () => { scheduled = undefined; }; },
  }, value => installed.push(value), value => value.version === catalog.version);

  recovery.start();
  assert.equal(requests, 1);
  assert.deepEqual(installed, [], '首次加载失败后保持静音而不是抛错卡死');

  cached = { ...catalog, version: (catalog.version + 1) as AudioCatalog['version'] };
  recovery.loadSettled();
  assert.deepEqual(installed, [], '版本不符的目录不能安装');
  assert.ok(scheduled, '加载失败后必须安排重试');

  scheduled!();
  assert.equal(requests, 2, '重试会再次请求音频目录');

  cached = catalog;
  recovery.loadSettled();
  assert.deepEqual(installed, [catalog], '目录恢复后安装 GameAudio');
  recovery.loadSettled();
  assert.deepEqual(installed, [catalog], '安装后不再重复安装');
});
