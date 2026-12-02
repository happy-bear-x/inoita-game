import {captureSessionSave} from '../src/application/saved-game.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import type { StoryUIContext } from '../src/application/ports.ts';
import type { Session } from '../src/domain/session.ts';
import type { WorldIndex } from '../src/domain/content.ts';
import type { SavePageHost } from '../src/ui/save-page.ts';
import { AUTO_SAVE_SLOT } from '../src/domain/save-game.ts';

// 存档页依赖 UiSurface 的类型与绘制边界；这里只短路 Phaser 运行时。
const hook = registerHooks({ resolve(specifier, context, next) {
  return specifier === 'phaser' ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(`
    export default {
      WEBGL: 2, BlendModes: { NORMAL: 0, ADD: 1 },
      Scene: class {}, Geom: { Rectangle: class {}, Circle: class {} },
      Math: { Clamp: (value, min, max) => Math.max(min, Math.min(max, value)) }
    };
  `)}` } : next(specifier, context);
} });
const { SavePage } = await import('../src/ui/save-page.ts');
hook.deregister();

function fixture() {
  let renders = 0, confirmations = 0, syncs = 0, notice = '';
  const written: string[] = [];
  const writtenRecords: { slot: number; record: { summary: { screenshot?: string } } }[] = [];
  const savedRefs: number[] = [];
  const audioCalls: string[] = [];
  const instantMessages: string[] = [];
  const app = {
    saves: {
      peek: () => ({ kind: 'empty' as const }),
      write: (slot: number, record: { summary: { screenshot?: string } }) => {
        written.push(`write:${slot}`);
        writtenRecords.push({ slot, record });
      },
      erase: (slot: number) => written.push(`erase:${slot}`),
      rename: (slot: number, name: string) => written.push(`rename:${slot}:${name}`)
    },
    saveSlot: undefined as number | undefined,
    storyClasses: { classes: [{ id: 'dark-knight', name: '暗骑士' }] },
    menuPanels: { character: { portraits: { kiyan: { image: 'kiyan.png' } } }, assets: {} },
    captureSaveWorld: () => ({ ok: true as const, map: { id: 'map', name: '地图' }, world: { location: {} } }),
    audio: { ui(name: string) { audioCalls.push(name); } }
  } as unknown as StoryUIContext;
  const session = {
    character: { classId: 'dark-knight' }, player: { level: 5 },
    campaign: { start: { actor: 'kiyan' } },
    capturePersistentState: () => ({})
  } as unknown as Session;
  const world = { actors: { kiyan: { portrait: 'kiyan' } } } as unknown as WorldIndex;
  const host: SavePageHost = {
    app,
    session: () => session,
    world: () => world,
    contentAssets: () => ({ 'save-slot': 'slot.png', 'save-empty': 'empty.png' }),
    updateConfirmation:()=>{confirmations += 1;},
    render: () => { renders += 1; },
    sync: () => { syncs += 1; },
    busy: () => false,
    setItemNotice: message => { notice = message; },
    showInstant: message => { instantMessages.push(message); },
    afterManualSave: ref => { savedRefs.push(ref); },
    modal: () => { throw new Error('测试不画弹层'); },
    modalWriter: () => ({ add: () => {} }),
    beginModal: () => {},
    scroll: () => { throw new Error('测试不画滚动区'); },
    finishScroll: () => {}
  };
  return { page: new SavePage(host), session, world, app, written, writtenRecords, savedRefs, audioCalls, instantMessages,
    renders: () => renders, confirmations:()=>confirmations, syncs: () => syncs, notice: () => notice };
}

interface SavePageInternals {
  saveConfirm?: number;
  saveToSlot(ref: number): void;
  deleteSlot(ref: number): void;
  loadConfirm?: number;
  deleteConfirm?: number;
  renameSlot(ref:number):void;
  saving: boolean;
  requestLoad(ref: number): void;
  requestDelete(ref: number): void;
}

test('存档页的 Escape 只关最上层确认，并逐层退回', () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  internals.deleteConfirm = 2;
  internals.loadConfirm = 1;
  internals.saveConfirm = 3;
  assert.equal(f.page.modalOpen, true);
  const event = { key: 'Escape', preventDefault() {} } as KeyboardEvent;

  assert.equal(f.page.handleEscape(event), true);
  assert.equal(internals.deleteConfirm, undefined);
  assert.equal(internals.loadConfirm, 1, '删除确认关掉后读档确认还在');
  assert.equal(f.confirmations(), 1);

  assert.equal(f.page.handleEscape(event), true);
  assert.equal(internals.loadConfirm, undefined);
  assert.equal(internals.saveConfirm, 3, '读档确认关掉后覆盖确认还在');
  assert.equal(f.confirmations(), 2);

  assert.equal(f.page.handleEscape(event), true);
  assert.equal(internals.saveConfirm, undefined);
  assert.equal(f.confirmations(), 3);

  assert.equal(f.page.handleEscape(event), false, '没有确认时把 Escape 还给菜单');
  assert.equal(f.confirmations(), 3);
});

test('改名输入和确认框共同决定页面是否让出输入', () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  assert.equal(f.page.blocksPage, false);
  const captured=captureSessionSave(f.session,f.world,f.app);
  assert.ok(captured.ok);
  f.app.saves.peek=()=>({kind:'ok',summary:captured.record.summary});
  f.app.promptText=()=>new Promise(()=>{});
  internals.renameSlot(1);
  assert.equal(f.page.renaming, true);
  assert.equal(f.page.blocksPage, true);
  assert.equal(f.page.modalOpen, false, '改名输入不是弹层');

  f.page.closeInput();
  assert.equal(f.page.renaming, false);
  assert.equal(f.page.blocksPage, false);

  internals.saveConfirm = 2;
  assert.equal(f.page.blocksPage, true);
  assert.equal(f.page.modalOpen, true);
  f.page.cancelPending();
  assert.equal(f.page.blocksPage, false);
  assert.equal(f.page.modalOpen, false);
});

test('保存截图等待期间存档页不接受删除或读取确认', () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  (f.app.saves as unknown as { peek: () => { kind: string } }).peek = () => ({ kind: 'ok' });
  internals.requestDelete(1);
  assert.equal(internals.deleteConfirm, 1, '普通状态下可以打开删除确认');
  f.page.cancelPending();

  internals.saving = true;
  assert.equal(f.page.blocksPage, true, '保存等待期间页面让出输入');
  internals.requestDelete(1);
  internals.requestLoad(1);
  assert.equal(internals.deleteConfirm, undefined, '保存等待期间不打开删除确认');
  assert.equal(internals.loadConfirm, undefined, '保存等待期间不打开读取确认');

  internals.saving = false;
  assert.equal(f.page.blocksPage, false);
});

test('存档快照与摘要仍由同一入口生成', () => {
  const f = fixture();
  const captured = captureSessionSave(f.session,f.world,f.app);
  assert.equal(captured.ok, true);
  if (!captured.ok) return;
  assert.equal(captured.record.summary.className, '暗骑士');
  assert.equal(captured.record.summary.portrait, 'kiyan.png');
  assert.equal(captured.record.summary.mapName, '地图');
  assert.equal(captured.record.summary.level, 5);
  assert.deepEqual(captured.record.world, { location: {} });
});

test('手动存档成功后通知宿主，自动槽和写入失败都不通知',()=>{
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  internals.saveToSlot(2);
  assert.deepEqual(f.written, ['write:2']);
  assert.deepEqual(f.savedRefs, [2]);
  assert.equal(f.notice(), '保存成功');
  assert.deepEqual(f.audioCalls, [], '保存落盘回调不重复播放按钮点击音');

  internals.deleteSlot(2);
  assert.deepEqual(f.written, ['write:2', 'erase:2']);
  assert.deepEqual(f.audioCalls, [], '删除落盘回调不重复播放按钮点击音');

  internals.saveToSlot(AUTO_SAVE_SLOT as unknown as number);
  assert.deepEqual(f.savedRefs, [2], '自动槽没有保存动作');

  (f.app.saves as unknown as { write: () => void }).write = () => { throw new Error('存储已满'); };
  internals.saveToSlot(3);
  assert.deepEqual(f.savedRefs, [2], '写失败不触发跳转前的存档交接');
  assert.equal(f.notice(), '保存失败');
});

test('存档页独立取消读档，旧结果不会覆盖新请求',async()=>{
  const f=fixture(),requests:{signal:AbortSignal;reject:(reason:unknown)=>void;resolve:()=>void}[]=[];
  f.app.resumeSlot=(_ref,signal)=>new Promise<void>((resolve,reject)=>requests.push({signal:signal!,resolve,reject}));
  const load=(f.page as unknown as {loadFromSlot(ref:number):Promise<void>}).loadFromSlot.bind(f.page);
  const first=load(1);await load(2);
  assert.equal(requests.length,1);assert.equal(f.page.isBusy,true);
  f.page.cancelPending();assert.equal(requests[0].signal.aborted,true);assert.equal(f.page.isBusy,false);
  const second=load(2);requests[0].reject(new Error('旧读档失败'));await first;
  assert.equal(f.notice(),'');assert.equal(f.page.isBusy,true);
  requests[1].resolve();await second;assert.equal(f.page.isBusy,false);
  f.page.destroy();f.page.destroy();
});

test('等待截图期间关闭页面会立即用最近缩略图落盘，且迟到的截图不会重复写入', async () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  let resolveThumb!: (value: string | undefined) => void;
  f.app.captureSaveThumbnail = () => new Promise(resolve => { resolveThumb = resolve; });
  f.app.latestSaveThumbnail = () => 'data:image/jpeg;base64,fallback';
  const diagEvents: { type: string; details?: Record<string, unknown> }[] = [];
  const prevDiag = globalThis.storyDiagnostics;
  globalThis.storyDiagnostics = {
    record(type: string, details?: Record<string, unknown>) { diagEvents.push({ type, details }); },
  } as typeof globalThis.storyDiagnostics;
  try {
    internals.saveToSlot(2);
    assert.equal(f.page.isSaving, true);
    assert.equal(f.page.isBusy, true);
    assert.deepEqual(f.written, []);

    // 模拟关菜单/切页：已确认的手动存档不能丢，立即用最近缩略图落盘。
    f.page.cancelPending();
    assert.deepEqual(f.written, ['write:2']);
    assert.equal(f.writtenRecords[0]?.record.summary.screenshot, 'data:image/jpeg;base64,fallback');
    assert.equal(f.app.saveSlot, 2);
    assert.deepEqual(f.savedRefs, [2]);
    assert.deepEqual(f.instantMessages, ['保存成功']);
    assert.equal(f.page.isSaving, false);
    assert.equal(diagEvents.some(e => e.type === 'save' && e.details?.mode === 'manual' && e.details?.detached === true), true);

    // 迟到的截图返回后不再二次写档。
    resolveThumb('data:image/jpeg;base64,late');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(f.written, ['write:2']);
  } finally {
    globalThis.storyDiagnostics = prevDiag;
  }
});

test('切后台 flushPendingSave 立即提交待写手动存档，且菜单打开时落盘完成仍走页内提示', async () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  let resolveThumb!: (value: string | undefined) => void;
  let resolveFlush!: () => void;
  f.app.captureSaveThumbnail = () => new Promise(resolve => { resolveThumb = resolve; });
  f.app.latestSaveThumbnail = () => 'data:image/jpeg;base64,cached';
  (f.app.saves as unknown as { flush: () => Promise<void> }).flush = () => new Promise<void>(resolve => { resolveFlush = resolve; });

  internals.saveToSlot(1);
  assert.equal(f.page.isSaving, true);
  assert.deepEqual(f.written, []);

  // 页面仍在打开状态时切后台冲刷：同步进入 writes + flush。
  f.page.flushPendingSave();
  assert.deepEqual(f.written, ['write:1']);
  assert.equal(f.writtenRecords[0]?.record.summary.screenshot, 'data:image/jpeg;base64,cached');
  assert.equal(f.page.isSaving, true, '等待 IndexedDB flush 期间仍处于保存态');

  resolveThumb('data:image/jpeg;base64,late');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(f.written, ['write:1'], '迟到截图不重复写入');

  resolveFlush();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.page.isSaving, false);
  assert.equal(f.notice(), '保存成功');
  assert.deepEqual(f.instantMessages, [], '菜单仍打开时走页内提示，不重复弹浮动提示');
  assert.equal(f.app.saveSlot, 1);
  assert.deepEqual(f.savedRefs, [1]);
});

test('菜单关闭后落盘成功与失败均通过 showInstant 如实反馈并记录诊断', async () => {
  const f = fixture();
  const internals = f.page as unknown as SavePageInternals;
  let resolveFlush!: () => void;
  let rejectFlush!: (reason: unknown) => void;
  let nextMode: 'ok' | 'fail' = 'ok';
  (f.app.saves as unknown as { flush: () => Promise<void> }).flush = () => new Promise<void>((resolve, reject) => {
    if (nextMode === 'ok') resolveFlush = resolve;
    else rejectFlush = reject;
  });

  const diagEvents: { type: string; details?: Record<string, unknown> }[] = [];
  const prevDiag = globalThis.storyDiagnostics;
  globalThis.storyDiagnostics = {
    record(type: string, details?: Record<string, unknown>) { diagEvents.push({ type, details }); },
  } as typeof globalThis.storyDiagnostics;
  try {
    // 1. 落盘中关菜单，随后 flush 成功：更新 saveSlot、触发检查点交接并弹 showInstant('保存成功')。
    nextMode = 'ok';
    internals.saveToSlot(4);
    f.page.cancelPending();
    resolveFlush();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(f.app.saveSlot, 4);
    assert.deepEqual(f.savedRefs, [4]);
    assert.deepEqual(f.instantMessages, ['保存成功']);

    // 2. 落盘中关菜单，随后 flush 失败：绝不静默，弹 showInstant('保存失败') 并记录 save-error。
    nextMode = 'fail';
    internals.saveToSlot(5);
    f.page.cancelPending();
    rejectFlush(new Error('IndexedDB lost'));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(f.app.saveSlot, 4, '失败不覆盖旧槽位');
    assert.deepEqual(f.savedRefs, [4], '失败不触发 afterManualSave');
    assert.deepEqual(f.instantMessages, ['保存成功', '保存失败']);
    assert.equal(diagEvents.some(e => e.type === 'save-error' && e.details?.mode === 'manual' && e.details?.phase === 'flush'), true);
  } finally {
    globalThis.storyDiagnostics = prevDiag;
  }
});
