import assert from 'node:assert/strict';
import test from 'node:test';
import { AutoSaver } from '../src/application/auto-save.ts';
import { SAVE_FORMAT, type SaveGame } from '../src/domain/save-game.ts';

const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const save=(id:string)=>({ format:SAVE_FORMAT, summary:{ classId:'x', className:'x', portrait:'x', level:1, mapId:'m', mapName:'m' },
  session:{} as never, world:{ id } }) as SaveGame<{ id:string }>;

function harness(options:{enabled?:boolean;locked?:boolean;game?:SaveGame<{id:string}>|undefined;writeThrows?:boolean}={}) {
  const writes:SaveGame<{id:string}>[]=[];
  const state={enabled:options.enabled??true,locked:options.locked??false,
    game:'game' in options?options.game:save('auto'),writeThrows:options.writeThrows??false};
  const saver=new AutoSaver<{id:string}>({
    enabled:()=>state.enabled,
    locked:()=>state.locked,
    capture:()=>state.game,
    writeAsync:async game=>{ if(state.writeThrows)throw new Error('存储已满'); writes.push(game); },
  },{debounceMs:5,retryMs:5,minGapMs:0});
  return {saver,writes,state};
}

test('a stale async screenshot write is discarded when a newer save starts',async()=>{
  let current=save('before');
  let finishScreenshot!:()=>void;
  const screenshot=new Promise<void>(resolve=>{finishScreenshot=resolve;});
  const writes:string[]=[];
  let pending:Promise<void>|undefined;
  const saver=new AutoSaver({
    enabled:()=>true,
    capture:()=>current,
    writeAsync:(game,isLatest)=>pending=screenshot.then(()=>{if(isLatest())writes.push(game.world.id);}),
  },{minGapMs:0});
  saver.flush();
  current=save('after');
  saver.flush();
  finishScreenshot();
  await pending;
  assert.deepEqual(writes,['after']);
  saver.stop();
});

test('several triggers inside the debounce window collapse into one write',async t=>{
  const f=harness();t.after(()=>f.saver.stop());
  f.saver.request();f.saver.request();f.saver.request();
  await wait(20);
  assert.equal(f.writes.length,1,'三次触发只写一次');
  f.saver.request();
  await wait(20);
  assert.equal(f.writes.length,2,'窗口结束后的新触发再写一次');
});

test('nothing is written while auto saving is disabled',async t=>{
  const f=harness({enabled:false});t.after(()=>f.saver.stop());
  f.saver.request();
  await wait(20);
  assert.equal(f.writes.length,0);
  f.state.enabled=true;
  f.saver.request();
  await wait(20);
  assert.equal(f.writes.length,1);
});

test('a world that is not ready yet is retried until it can be captured',async t=>{
  const f=harness({game:undefined});t.after(()=>f.saver.stop());
  f.saver.request();
  await wait(16);
  assert.equal(f.writes.length,0,'换图途中不写坏档');
  f.state.game=save('auto');
  await wait(24);
  assert.equal(f.writes.length,1,'世界就绪后补写');
});

test('story presentation defers the write instead of saving mid-performance',async t=>{
  const f=harness({locked:true});t.after(()=>f.saver.stop());
  f.saver.request();
  await wait(20);
  assert.equal(f.writes.length,0);
  f.state.locked=false;
  await wait(24);
  assert.equal(f.writes.length,1);
});

test('a failing storage never throws and stops retrying in a loop',async t=>{
  const f=harness({writeThrows:true});t.after(()=>f.saver.stop());
  assert.doesNotThrow(()=>f.saver.request());
  await wait(20);
  assert.equal(f.writes.length,0);
});

test('stop cancels a pending write',async ()=>{
  const f=harness();
  f.saver.request();
  f.saver.stop();
  await wait(20);
  assert.equal(f.writes.length,0);
});

test('pause cancels a pending write without saving',async()=>{
  const f=harness();
  f.saver.request();
  f.saver.pause();
  await wait(20);
  assert.equal(f.writes.length,0,'页面挂起时不写自动存档');
  f.saver.stop();
});

test('resume restarts the timer from the moment the page returns',async t=>{
  const f=harness();t.after(()=>f.saver.stop());
  f.saver.start(10);
  await wait(30);
  assert.ok(f.writes.length>=1,'定时存档正常触发');
  f.saver.pause();
  const count=f.writes.length;
  await wait(20);
  assert.equal(f.writes.length,count,'暂停后不再写');
  f.saver.start(1000);
  await wait(25);
  assert.equal(f.writes.length,count,'回前台重新计时，不补跑挂起期间的定时');
});

test('the timer writes on its own schedule',async t=>{
  const f=harness();t.after(()=>f.saver.stop());
  f.saver.start(10);
  await wait(100);
  assert.ok(f.writes.length>=1,'定时存档至少写一次');
});

test('quest state changes are logged while only accept and completion trigger a write',async t=>{
  const f=harness();t.after(()=>f.saver.stop());
  const records:{kind:string;details:unknown}[]=[];
  const previous=globalThis.storyDiagnostics;
  globalThis.storyDiagnostics={record:(kind:string,details:unknown)=>{records.push({kind,details});},
    flush:async()=>{},setSnapshot(){},setMetrics(){},export:async()=>''};
  t.after(()=>{globalThis.storyDiagnostics=previous;});
  let status='locked',version=0;
  const listeners=new Set<()=>void>();
  const session={
    get quests(){return new Map([['q',{status}]])},
    get questBook(){return {version}},
    subscribe(listener:()=>void){listeners.add(listener);return()=>listeners.delete(listener);},
  };
  const off=f.saver.watchQuests(session as never);
  status='available';version=1;for(const listener of listeners)listener();
  await wait(20);
  assert.equal(f.writes.length,0,'任务变为可接取不触发存档');
  status='active';version=2;for(const listener of listeners)listener();
  await wait(20);
  assert.equal(f.writes.length,1,'接取任务写一次');
  status='active';version=3;for(const listener of listeners)listener();
  await wait(20);
  assert.equal(f.writes.length,1,'只有目标进度变化不写');
  status='ready';version=4;for(const listener of listeners)listener();
  await wait(20);
  assert.equal(f.writes.length,1,'任务变为可交付不触发存档');
  status='completed';version=5;for(const listener of listeners)listener();
  await wait(20);
  assert.equal(f.writes.length,2,'完成任务再写一次');
  assert.deepEqual(records.map(record=>record.details),
    [{quest:'q',status:'available'},{quest:'q',status:'active'},{quest:'q',status:'ready'},{quest:'q',status:'completed'}]);
  off();
});
