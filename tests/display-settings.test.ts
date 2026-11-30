import assert from 'node:assert/strict';
import test from 'node:test';

const KEY='inotia4.display.v1';
const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
let serial=0;

function restoreStorage():void {
  if(original)Object.defineProperty(globalThis,'localStorage',original);
  else Reflect.deleteProperty(globalThis,'localStorage');
}
function installStorage(initial:Record<string,string>={},failWrite=false):Map<string,string> {
  const entries=new Map(Object.entries(initial));
  const storage={
    getItem:(key:string)=>entries.get(key)??null,
    setItem:(key:string,value:string)=>{if(failWrite)throw new Error('storage disabled');entries.set(key,value);},
    removeItem:(key:string)=>{entries.delete(key);},
  };
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
  return entries;
}
async function freshSettings(){
  const url=new URL('../src/application/display-settings.ts',import.meta.url);
  url.searchParams.set('case',String(++serial));
  return (await import(url.href)) as typeof import('../src/application/display-settings.ts');
}

test('display settings default both switches on and upgrade an old fps-only record',async t=>{
  t.after(restoreStorage);
  installStorage();
  let settings=(await freshSettings()).displaySettings;
  assert.equal(settings.fps,true);
  assert.equal(settings.criticalDecorations,true);
  assert.equal(settings.weather,true);
  assert.equal(settings.frameRateLimit,60);
  assert.equal(settings.renderScale,1);
  assert.equal(settings.textureBatching,'auto');

  installStorage({[KEY]:JSON.stringify({fps:false})});
  settings=(await freshSettings()).displaySettings;
  assert.equal(settings.fps,false);
  assert.equal(settings.criticalDecorations,true,'旧记录没有新字段时默认开启');
  assert.equal(settings.weather,true,'旧记录没有天气开关时默认开启');
  assert.equal(settings.frameRateLimit,60);
  assert.equal(settings.renderScale,1,'旧记录没有画面精度时默认 1×');
  assert.equal(settings.textureBatching,'auto','旧记录没有纹理批次时默认自动');
});

test('critical decorations persist without dropping the fps preference',async t=>{
  t.after(restoreStorage);
  const entries=installStorage();
  const {displaySettings}=await freshSettings();
  displaySettings.setCriticalDecorations(false);
  assert.equal(displaySettings.criticalDecorations,false);
  assert.deepEqual(JSON.parse(entries.get(KEY)!),{fps:true,criticalDecorations:false,weather:true,frameRateLimit:60,renderScale:1,textureBatching:'auto'});
  displaySettings.setFps(false);
  assert.deepEqual(JSON.parse(entries.get(KEY)!),{fps:false,criticalDecorations:false,weather:true,frameRateLimit:60,renderScale:1,textureBatching:'auto'});
});

test('weather preference persists, short-circuits same value, and notifies subscribers',async t=>{
  t.after(restoreStorage);
  const entries=installStorage();
  const {displaySettings}=await freshSettings();
  const changes:boolean[]=[];
  const unsubscribe=displaySettings.subscribeWeather(enabled=>changes.push(enabled));
  displaySettings.setWeather(true);
  assert.deepEqual(changes,[]);
  displaySettings.setWeather(false);
  displaySettings.setWeather(false);
  assert.deepEqual(changes,[false]);
  assert.equal(JSON.parse(entries.get(KEY)!).weather,false);
  assert.equal((await freshSettings()).displaySettings.weather,false);
  displaySettings.setWeather(true);
  assert.deepEqual(changes,[false,true]);
  unsubscribe();
  displaySettings.setWeather(false);
  assert.deepEqual(changes,[false,true],'退订只停通知，不影响写盘');
  assert.equal((await freshSettings()).displaySettings.weather,false);
});

test('frame rate preference persists, notifies immediately, and rejects invalid stored values',async t=>{
  t.after(restoreStorage);
  const entries=installStorage();
  let settings=(await freshSettings()).displaySettings;
  assert.equal(settings.frameRateLimit,60);
  const changes:number[]=[];
  const unsubscribe=settings.subscribeFrameRateLimit(limit=>changes.push(limit));
  settings.setFrameRateLimit(30);
  settings.setFrameRateLimit(30);
  assert.deepEqual(changes,[30]);
  assert.equal(JSON.parse(entries.get(KEY)!).frameRateLimit,30);
  assert.equal((await freshSettings()).displaySettings.frameRateLimit,30);
  settings.setFrameRateLimit(60);
  settings.setFrameRateLimit(60);
  assert.deepEqual(changes,[30,60]);
  assert.equal(JSON.parse(entries.get(KEY)!).frameRateLimit,60);
  unsubscribe(); settings.setFrameRateLimit(30);
  assert.deepEqual(changes,[30,60]);
  settings.setFrameRateLimit(60);
  settings=(await freshSettings()).displaySettings;
  assert.equal(settings.frameRateLimit,60);
  for(const invalid of [120,90,144]){
    entries.set(KEY,JSON.stringify({frameRateLimit:invalid}));
    settings=(await freshSettings()).displaySettings;
    assert.equal(settings.frameRateLimit,60,`${invalid} 回 60`);
  }
});

test('render scale persists, notifies once, and falls back to 1x',async t=>{
  t.after(restoreStorage);
  const entries=installStorage();
  let settings=(await freshSettings()).displaySettings;
  assert.equal(settings.renderScale,1);
  const changes:number[]=[];
  const unsubscribe=settings.subscribeRenderScale(scale=>changes.push(scale));
  settings.setRenderScale(2);
  settings.setRenderScale(2);
  assert.deepEqual(changes,[2]);
  assert.equal(JSON.parse(entries.get(KEY)!).renderScale,2);
  settings.setRenderScale(3);
  assert.deepEqual(changes,[2,3]);
  unsubscribe();settings.setRenderScale(1);
  assert.deepEqual(changes,[2,3]);
  assert.equal((await freshSettings()).displaySettings.renderScale,1,'退订只停通知，不影响写盘');
  for(const invalid of [0,4,2.5,'3']){
    entries.set(KEY,JSON.stringify({renderScale:invalid}));
    settings=(await freshSettings()).displaySettings;
    assert.equal(settings.renderScale,1,`${invalid} 回 1`);
  }
});

test('texture batching persists, notifies once, and falls back to auto',async t=>{
  t.after(restoreStorage);
  const entries=installStorage();
  const {displaySettings,parallelTextureUnits}=await freshSettings();
  assert.equal(displaySettings.textureBatching,'auto');
  const changes:string[]=[];
  const unsubscribe=displaySettings.subscribeTextureBatching(mode=>changes.push(mode));
  displaySettings.setTextureBatching('single');
  displaySettings.setTextureBatching('single');
  assert.deepEqual(changes,['single']);
  assert.equal(JSON.parse(entries.get(KEY)!).textureBatching,'single');
  displaySettings.setTextureBatching('multi');
  assert.deepEqual(changes,['single','multi']);
  unsubscribe();displaySettings.setTextureBatching('auto');
  assert.deepEqual(changes,['single','multi']);
  assert.equal((await freshSettings()).displaySettings.textureBatching,'auto');
  entries.set(KEY,JSON.stringify({textureBatching:'weird'}));
  assert.equal((await freshSettings()).displaySettings.textureBatching,'auto');
  assert.equal(parallelTextureUnits('auto',true,16),1,'自动在安卓使用单纹理');
  assert.equal(parallelTextureUnits('auto',false,16),16,'自动在 iOS 和桌面使用多纹理');
  assert.equal(parallelTextureUnits('single',false,16),1);
  assert.equal(parallelTextureUnits('multi',true,16),16);
  assert.equal(parallelTextureUnits('multi',false,0),1);
});

test('broken storage falls back to defaults and write failures keep the in-memory switch',async t=>{
  t.after(restoreStorage);
  installStorage({[KEY]:'{not json'});
  let settings=(await freshSettings()).displaySettings;
  assert.equal(settings.fps,true);
  assert.equal(settings.criticalDecorations,true);

  installStorage({},true);
  settings=(await freshSettings()).displaySettings;
  assert.doesNotThrow(()=>settings.setCriticalDecorations(false));
  assert.equal(settings.criticalDecorations,false,'写盘失败时本次会话仍生效');
  const weatherChanges:boolean[]=[];
  settings.subscribeWeather(enabled=>weatherChanges.push(enabled));
  assert.doesNotThrow(()=>settings.setWeather(false));
  assert.equal(settings.weather,false,'写盘失败时天气开关在本次会话仍生效');
  assert.deepEqual(weatherChanges,[false],'写盘失败时仍通知天气订阅者');
  settings.setFrameRateLimit(30);
  assert.equal(settings.frameRateLimit,30);
  settings.setRenderScale(3);
  assert.equal(settings.renderScale,3,'写盘失败时画面精度仍生效');
});
