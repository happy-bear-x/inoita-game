import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type Phaser from 'phaser';
import type { ActorDefinition } from '../src/domain/content.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import type { WardrobeCatalog } from '../src/domain/wardrobe.ts';
import { mergeAppearances, retainAppearance } from '../src/rendering/appearance-ownership.ts';
import { Wardrobe } from '../src/rendering/wardrobe.ts';
import { OutfitPool, OUTFIT_CACHE_LIMIT } from '../src/rendering/outfit-pool.ts';
import { retainLoadedSceneAssets } from '../src/rendering/scene-assets.ts';
import { acquireCompanionWardrobe, COMPANION_WARDROBE_LIMIT } from '../src/rendering/wardrobe-cache.ts';

test('lazy poses belong to one outfit pool and reload after its session is cleared', async t => {
  const run = setup(t);
  const pose = run.catalog.poses.idle!;
  run.catalog.poses = {};
  let loads = 0;
  const pool = new OutfitPool(run.scene, run.catalog, { items: {} } as ItemCatalog, async () => {
    loads++; return { idle: pose };
  });
  const prepare = async () => {
    const pending = pool.acquire(run.actor, {}, 'hero', undefined, new AbortController().signal);
    await new Promise(resolve => setImmediate(resolve));
    return pending;
  };
  const first = await prepare();
  assert.equal(loads, 1); assert.deepEqual(run.catalog.poses, {});
  first.release(); pool.clear();
  const second = await prepare();
  assert.equal(loads, 2); assert.deepEqual(run.catalog.poses, {});
  second.release(); pool.destroy(); run.wardrobe.destroy();
});

test('warming poses shares pending and completed loads with outfit preparation', async t => {
  const run = setup(t);
  const pose = run.catalog.poses.idle!;
  run.catalog.poses = {};
  let loads = 0;
  let finish!: (poses: typeof run.catalog.poses) => void;
  const pool = new OutfitPool(run.scene, run.catalog, { items: {} } as ItemCatalog, () => {
    loads++;
    return new Promise(resolve => { finish = resolve; });
  });
  const warm = pool.warmPoses(['idle']);
  const pending = pool.acquire(run.actor, {}, 'hero', undefined, new AbortController().signal);
  assert.equal(loads, 1);
  finish({ idle: pose });
  const [lease] = await Promise.all([pending, warm]);
  await pool.warmPoses(['idle']);
  assert.equal(loads, 1);
  lease.release(); pool.destroy(); run.wardrobe.destroy();
});

function setup(_t:test.TestContext,extraPoses=false,skillPose=false){
  const events=new EventEmitter(),renderer=new EventEmitter(),textures=new Set<string>();
  const ops=new Map<string,{stamps:number;clears:number;renders:number}>(),sizes=new Map<string,number>(),display:unknown[]=[];
  const records=new Map<string,{has:()=>boolean}>();
  const game={renderer,events,scene:{scenes:[{sys:{isVisible:()=>true,settings:{key:'test'}},children:{list:display}}]}};
  const scene={events,game,anims:{exists:()=>false},textures:{
    game,
    addDynamicTexture(key:string,width:number,height:number){
      textures.add(key);sizes.set(key,width*height*8);
      const op={stamps:0,clears:0,renders:0};ops.set(key,op);
      return {clear(){op.clears++;},stamp(){op.stamps++;},add(){},render(){op.renders++;}};
    },
    get:(key:string)=>{let record=records.get(key);if(!record){record={has:()=>true};records.set(key,record);}return record;},
    exists:(key:string)=>textures.has(key),remove:(key:string)=>textures.delete(key)
  }} as unknown as Phaser.Scene;
  const catalog:WardrobeCatalog={textures:[],sprites:{},defaults:{},variants:{},equipment:{},
    stances:{'unarmed:empty':extraPoses?{'idle-south':'idle','attack-north':'attack'}:{'idle-south':'idle'}},
    skills:skillPose?{hero:{'skill-firestorm-south':'firestorm'}}:{},skillStances:{},attacks:{},
    poses:{idle:{frames:[[]],frameRate:10,mirrorX:false},...(extraPoses?{attack:{frames:[[]],frameRate:10,mirrorX:false}}:{}),...(skillPose?{firestorm:{frames:[[]],frameRate:10,mirrorX:false}}:{})}};
  const wardrobe=new Wardrobe(scene,catalog,{items:{charm:{kind:'ring',equipment:{}}}} as unknown as ItemCatalog);
  const actor={id:'hero',clips:{}} as ActorDefinition;
  return {wardrobe,scene,catalog,actor,textures,events,renderer,ops,sizes,display,
    prepare:(options?:{clipNames?:Iterable<string>;learnedSkills?:ReadonlySet<string>})=>wardrobe.prepare(actor,{},'hero',options)};
}

test('concurrent outfit requests share their generated textures and release all of them',async t=>{
  const run=setup(t),first=run.prepare(),second=run.prepare();
  assert.equal(run.ops.size,1);
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a,b);assert.equal(run.textures.size,1);
  assert.equal(await run.prepare(),a);
  run.wardrobe.clear();assert.equal(run.textures.size,0);
});

test('restoring the WebGL context repaints cached outfit textures in place',async t=>{
  const run=setup(t),pending=run.prepare();
  const outfit=await pending;run.wardrobe.activate(outfit);
  for(const key of outfit.textures){const op=run.ops.get(key)!;assert.equal(op.clears,1);assert.equal(op.renders,1);}
  run.renderer.emit('restorewebgl');
  for(const key of outfit.textures){const op=run.ops.get(key)!;assert.equal(op.clears,2,'恢复后先清空旧的显存内容');assert.equal(op.renders,2,'恢复后重新画进原纹理键');}
  assert.deepEqual([...run.textures],[...outfit.textures]);
  run.wardrobe.destroy();
  run.renderer.emit('restorewebgl');
  assert.equal(run.ops.get(outfit.textures[0]!)!.renders,2,'销毁后不再响应恢复事件');
});

test('clearing pending work rejects its result without removing a replacement request',async t=>{
  const run=setup(t),old=run.prepare(),rejected=assert.rejects(old,{name:'AbortError'});
  run.wardrobe.clear();
  const replacement=run.prepare();
  await rejected;
  const shared=run.prepare();
  assert.equal(run.ops.size,2);
  assert.equal(await replacement,await shared);
  assert.equal(run.textures.size,1);
  run.wardrobe.clear();assert.equal(run.textures.size,0);
});

test('scene shutdown disposes a pending outfit and rejects further preparation',async t=>{
  const run=setup(t),pending=run.prepare(),rejected=assert.rejects(pending,{name:'AbortError'});
  run.events.emit('shutdown');await rejected;
  assert.equal(run.textures.size,0);
  await assert.rejects(run.prepare(),{name:'AbortError'});
  assert.equal(run.ops.size,1);
});

test('explicit outfit disposal cancels pending texture work and removes its scene listener',async t=>{
  const run=setup(t),pending=run.prepare(),rejected=assert.rejects(pending,{name:'AbortError'});
  assert.equal(run.events.listenerCount('shutdown'),1);
  run.wardrobe.destroy();await rejected;
  assert.equal(run.events.listenerCount('shutdown'),0);
  assert.equal(run.textures.size,0);
  run.wardrobe.destroy();await assert.rejects(run.prepare(),{name:'AbortError'});
});

test('preview preparation composes only the requested clip',async t=>{
  const run=setup(t,true),pending=run.prepare({clipNames:['idle-south']});
  assert.equal(run.ops.size,1,'单动作预览只生成一个纹理');
  const preview=await pending;
  run.wardrobe.activate(preview);
  assert.deepEqual(Object.keys(preview.actor.clips),['idle-south'],'预览外观只合成 idle-south');
  assert.equal(run.textures.size,1);
  const fullPending=run.prepare();
  const full=await fullPending;
  run.wardrobe.activate(full);
  assert.deepEqual(Object.keys(full.actor.clips).sort(),['attack-north','idle-south'],'缺省仍合成整套动作');
  assert.equal(run.textures.size,3);
  assert.notEqual(await run.prepare({clipNames:['idle-south']}),full,'单动作与整套外观分开缓存');
});

test('learned skills limit which skill poses an outfit composes',async t=>{
  const run=setup(t,true,true);
  const unlearned=await run.prepare({learnedSkills:new Set()});
  assert.deepEqual(Object.keys(unlearned.actor.clips).sort(),['attack-north','idle-south'],'未学技能时不合成技能姿态');
  const learned=await run.prepare({learnedSkills:new Set(['firestorm'])});
  assert.deepEqual(Object.keys(learned.actor.clips).sort(),['attack-north','idle-south','skill-firestorm-south'],'学会后才合成对应技能姿态');
  run.wardrobe.destroy();
});

test('companion wardrobe cache keeps a global LRU bound and protects in-use members',()=>{
  const cache=new Map<string,{id:string;destroy():void}>(),destroyed:string[]=[],protectedIds=new Set<string>();
  const acquire=(id:string)=>acquireCompanionWardrobe(cache,id,()=>({id,destroy(){destroyed.push(id);}}),
    {keep:value=>protectedIds.has(value)});
  for(let index=0;index<COMPANION_WARDROBE_LIMIT;index++)acquire(`member-${index}`);
  assert.equal(cache.size,COMPANION_WARDROBE_LIMIT);
  acquire('member-0');
  acquire('member-extra');
  assert.equal(cache.size,COMPANION_WARDROBE_LIMIT,'超过上限后仍保持上限');
  assert.equal(cache.has('member-0'),true,'刚用过的成员保留');
  assert.equal(cache.has('member-1'),false,'最久未使用的成员被淘汰');
  protectedIds.add('member-2');
  acquire('member-extra-2');
  assert.equal(cache.has('member-2'),true,'正在使用的成员不淘汰');
  assert.equal(cache.has('member-3'),false,'跳过受保护成员后淘汰下一个最久未使用的');
  assert.deepEqual(destroyed,['member-1','member-3']);
});

function sharedSetup(t: test.TestContext, skillPose = false) {
  const run = setup(t, false, skillPose); run.wardrobe.destroy();
  const items = { items: {} } as ItemCatalog;
  const pool = new OutfitPool(run.scene, run.catalog, items);
  const create = () => new Wardrobe({ ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene,
    run.catalog, items, undefined, pool);
  t.after(() => pool.destroy());
  return { ...run, pool, create, items };
}

test('shared restoration wait survives one requester leaving and ends with the last requester',async t=>{
  const f=sharedSetup(t),renderer=Object.assign(f.renderer,{contextLost:true}),first=f.create(),second=f.create();
  const a=first.prepare(f.actor,{},'hero'),b=second.prepare(f.actor,{},'hero');
  const rejected=assert.rejects(a,{name:'AbortError'});first.destroy();await rejected;
  assert.equal(f.ops.size,0);assert.equal(renderer.listenerCount('restorewebgl'),2);
  renderer.contextLost=false;renderer.emit('restorewebgl');
  const outfit=await b;assert.equal(outfit.textures.length,1);
  second.destroy();
});

test('repeated context interruption stops after two retries and leaves no partial textures',async t=>{
  const f=setup(t),create=f.scene.textures.addDynamicTexture.bind(f.scene.textures);
  t.mock.method(f.scene.textures,'addDynamicTexture',(...args:Parameters<typeof create>)=>{
    const texture=create(...args)!;const render=texture.render.bind(texture);
    texture.render=()=>{render();f.renderer.emit('restorewebgl');return texture;};
    return texture;
  });
  await assert.rejects(f.prepare(),/绘图服务反复中断/);
  assert.equal(f.ops.size,3);assert.equal(f.textures.size,0);
  f.wardrobe.destroy();
});

test('world and stage share an outfit across shutdown and returning to the map', async t => {
  const run = sharedSetup(t, true), world = run.create(), stage = run.create();
  const options = { learnedSkills: new Set<string>() };
  const first = world.prepare(run.actor, {}, 'hero', options); const outfit = await first; world.activate(outfit);
  const other = await stage.prepare(run.actor, {}, 'hero', options); stage.activate(other);
  assert.equal(other, outfit); assert.equal(run.ops.size, 1);
  assert.equal(outfit.actor.clips['skill-firestorm-south'], undefined);
  world.destroy(); assert.equal(run.textures.size, 1, '舞台仍持有纹理');
  stage.destroy();
  const next = run.create(), reused = await next.prepare(run.actor, {}, 'hero', options);
  assert.equal(reused, outfit); assert.equal(run.ops.size, 1, '回图不重新合成');
  next.destroy(); run.pool.destroy(); assert.equal(run.textures.size, 0);
});

test('cancelling one shared preparation leaves the other scene waiting for the same result', async t => {
  const run = sharedSetup(t), first = run.create(), second = run.create();
  const a = first.prepare(run.actor, {}, 'hero'), b = second.prepare(run.actor, {}, 'hero');
  const rejected = assert.rejects(a, { name: 'AbortError' }); first.destroy(); await rejected;
  assert.equal(run.ops.size, 1); const outfit = await b; assert.equal(run.textures.size, 1); second.activate(outfit);
  run.renderer.emit('restorewebgl');
  assert.equal(run.ops.get(outfit.textures[0])!.renders, 2, '共享外观只重绘一次');
  second.destroy();
});

test('changing the worn recipe creates a new outfit and returning to it reuses the old one', async t => {
  const run = sharedSetup(t), wardrobe = run.create();
  const a = wardrobe.prepare(run.actor, {}, 'hero'); const first = await a; wardrobe.activate(first);
  run.catalog.variants.other = [];
  run.catalog.equipment.coat = { main: { body: 'other' }, offHand: {} };
  run.items.items.coat = { kind: 'armor', equipment: {} } as ItemCatalog['items'][string];
  const b = wardrobe.prepare(run.actor, { body: 'coat' }, 'hero'); const second = await b; wardrobe.activate(second);
  assert.notEqual(first, second);
  assert.equal(await wardrobe.prepare(run.actor, {}, 'hero'), first);
  wardrobe.destroy();
});

test('shared outfit cache evicts the oldest idle result and protects the active outfit', async t => {
  const run = sharedSetup(t), active = run.create();
  const initial = active.prepare(run.actor, {}, 'hero'); const protectedOutfit = await initial; active.activate(protectedOutfit);
  const created: string[] = [];
  for (let i = 0; i < OUTFIT_CACHE_LIMIT + 2; i++) {
    const wardrobe = run.create(), pending = wardrobe.prepare({ ...run.actor, id: 'hero-' + i }, {}, 'hero');
    const outfit = await pending; created.push(outfit.textures[0]); wardrobe.destroy();
  }
  assert.equal(run.textures.size, OUTFIT_CACHE_LIMIT);
  assert.ok(run.textures.has(protectedOutfit.textures[0])); assert.ok(!run.textures.has(created[0]));
  active.destroy();
});

test('deferred texture release returns its byte budget and clear resets it', async t => {
  const run = sharedSetup(t);
  const diagnostics: { kind: string; details: Record<string, unknown> }[] = [];
  const previous = globalThis.storyDiagnostics;
  globalThis.storyDiagnostics = { record: (kind: string, details: unknown) => diagnostics.push({ kind, details: details as Record<string, unknown> }) } as never;
  t.after(() => { if (previous === undefined) delete globalThis.storyDiagnostics; else globalThis.storyDiagnostics = previous; });

  const first = run.create(), outfit = await first.prepare(run.actor, {}, 'hero');
  const deferred = outfit.textures[0]!;
  run.display.push({ type: 'Sprite', visible: true, frame: { texture: { key: deferred } } });
  first.destroy();
  for (let index = 0; index < OUTFIT_CACHE_LIMIT + 1; index++) {
    const wardrobe = run.create();
    await wardrobe.prepare({ ...run.actor, id: `cached-${index}` }, {}, 'hero');
    wardrobe.destroy();
  }
  assert.ok(run.textures.has(deferred), '画面仍引用时先保留退役纹理');
  run.display.length = 0;
  await new Promise(resolve => setTimeout(resolve, 510));
  run.events.emit('postrender');
  assert.equal(run.textures.has(deferred), false, '引用消失后执行延迟删除');
  assert.equal(run.textures.size, OUTFIT_CACHE_LIMIT, '缓存仍保持既有上限');

  // 分配失败诊断里的 allocatedBytes 是池当前账目，用它观察账目是否扣除。
  const composeFails = async (id: string) => {
    run.catalog.defaults.body = 'body'; run.catalog.variants.body = ['huge'];
    run.catalog.sprites.huge = { texture: 'source', x: 0, y: 0, width: 3000, height: 10, anchorX: 0, anchorY: 0 };
    run.catalog.poses.idle.frames = [[{ part: 'body', piece: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, angle: 0, alpha: 1 }]];
    const wardrobe = run.create();
    await assert.rejects(wardrobe.prepare({ ...run.actor, id }, {}, 'hero'), /人物外观绘制失败/);
    wardrobe.destroy();
    return diagnostics.filter(entry => entry.kind === 'outfit-texture-error').at(-1)!;
  };
  const heldWardrobe = run.create(), held = await heldWardrobe.prepare({ ...run.actor, id: 'held' }, {}, 'hero');
  run.display.push({ type: 'Sprite', visible: true, frame: { texture: { key: held.textures[0] } } });
  const afterDeferred = await composeFails('failing-after-release');
  const liveBytes = [...run.textures].reduce((sum, key) => sum + (run.sizes.get(key) ?? 0), 0);
  assert.equal(afterDeferred.details.allocatedBytes, liveBytes, '延迟释放的纹理已从字节账扣除');

  run.pool.clear();
  const afterClear = await composeFails('failing-after-clear');
  assert.equal(afterClear.details.allocatedBytes, 0, 'clear() 重置字节账');
  heldWardrobe.destroy();
});

test('session disposal waits for live users and prevents pending results from reviving the old pool', async t => {
  const run = sharedSetup(t), live = run.create(), pending = run.create();
  const loaded = live.prepare(run.actor, {}, 'hero'); const outfit = await loaded; live.activate(outfit);
  const loading = pending.prepare({ ...run.actor, id: 'other' }, {}, 'hero');
  const rejected = assert.rejects(loading, { name: 'AbortError' }); run.pool.destroy(); await rejected;
  assert.ok(run.textures.has(outfit.textures[0]), '场景释放之前保留正在显示的外观');
  live.destroy(); pending.destroy(); assert.equal(run.textures.size, 0);
  await assert.rejects(run.create().prepare(run.actor, {}, 'hero'), { name: 'AbortError' });
});

test('cached outfits keep their source parts alive until the session pool is cleared', async t => {
  const run = sharedSetup(t), source = { kind: 'image' as const, key: 'parts', file: 'parts.png' };
  run.catalog.textures.push(source); run.textures.add(source.key);
  const map = retainLoadedSceneAssets(run.scene, [source]);
  const wardrobe = run.create(), pending = wardrobe.prepare(run.actor, {}, 'hero'); await pending;
  map.release(); wardrobe.destroy(); assert.ok(run.textures.has(source.key), '缓存仍能从部件重绘');
  run.pool.destroy(); assert.equal(run.textures.size, 0);
});

test('skipping the sole outfit requester cancels composition and discards pending composition', async t => {
  const run = sharedSetup(t), wardrobe = run.create(), skip = new AbortController();
  const pending = wardrobe.prepare(run.actor, {}, 'hero', { signal: skip.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' }); skip.abort(); await rejected;
  assert.equal(run.textures.size, 0); const replacement = wardrobe.prepare(run.actor, {}, 'hero');
  assert.equal(run.ops.size, 2); await replacement;
  assert.equal(run.textures.size, 1); wardrobe.destroy();
});


test('nonvisual equipment reuses the current outfit without additional texture work', async t => {
  const f=setup(t);
  f.catalog.equipment.charm={main:{},offHand:{}};
  const first=await f.prepare();f.wardrobe.activate(first);
  const count=f.ops.size;
  const second=await f.wardrobe.prepare(f.actor,{ring:'charm'},'hero');
  assert.equal(second,first);assert.equal(f.ops.size,count);
  f.wardrobe.destroy();assert.equal(f.textures.size,0);
});

test('large poses flush at most 128 parts per render and remain redrawable', async t => {
  const f=setup(t);
  f.catalog.defaults.body='body';f.catalog.variants.body=['part'];
  f.catalog.sprites.part={texture:'source',x:0,y:0,width:8,height:8,anchorX:4,anchorY:4};
  f.catalog.poses.idle.frames=[Array.from({length:257},()=>({part:'body',piece:0,x:0,y:0,scaleX:1,scaleY:1,angle:0,alpha:1}))];
  const outfit=await f.prepare();
  const op=[...f.ops.values()][0];
  assert.equal(op.stamps,257);assert.equal(op.renders,3);
  outfit.redraw();assert.equal(op.stamps,514);
  f.wardrobe.destroy();
});

test('lost WebGL waits before allocating and resumes only after renderer restoration',async t=>{
  const f=setup(t),renderer=Object.assign(f.renderer,{contextLost:true});
  const pending=f.prepare();
  assert.equal(f.ops.size,0);
  renderer.emit('restorewebgl');
  await Promise.resolve();assert.equal(f.ops.size,0,'未恢复时的通知不能开始合成');
  renderer.contextLost=false;renderer.emit('restorewebgl');
  const outfit=await pending;
  assert.equal(outfit.textures.length,1);
  assert.equal(renderer.listenerCount('restorewebgl'),1,'只保留外观池本身的监听');
  f.wardrobe.destroy();assert.equal(renderer.listenerCount('restorewebgl'),0);
});

test('closing a scene cancels restoration waiting and late restoration creates nothing',async t=>{
  const f=setup(t),renderer=Object.assign(f.renderer,{contextLost:true});
  const pending=f.prepare(),rejected=assert.rejects(pending,{name:'AbortError'});
  f.events.emit('shutdown');await rejected;
  renderer.contextLost=false;renderer.emit('restorewebgl');
  await Promise.resolve();assert.equal(f.ops.size,0);assert.equal(renderer.listenerCount('restorewebgl'),0);
});

test('restoration timeout reports a recoverable error and removes waiting listeners',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=setup(t);Object.assign(f.renderer,{contextLost:true});
  const pending=f.prepare(),rejected=assert.rejects(pending,/绘图服务未能恢复/);
  t.mock.timers.tick(15000);await rejected;
  assert.equal(f.renderer.listenerCount('restorewebgl'),1);assert.equal(f.ops.size,0);
  f.wardrobe.destroy();
});

test('restoration during composition discards partial textures and redraws every requested clip',async t=>{
  const f=setup(t,true),create=f.scene.textures.addDynamicTexture.bind(f.scene.textures);
  let restored=false;
  t.mock.method(f.scene.textures,'addDynamicTexture',(...args:Parameters<typeof create>)=>{
    const texture=create(...args)!;const render=texture.render.bind(texture);
    texture.render=()=>{render();if(!restored){restored=true;f.renderer.emit('restorewebgl');}return texture;};
    return texture;
  });
  const outfit=await f.prepare();
  assert.equal(f.ops.size,3,'首个半成品丢弃，再完整生成两个动作');
  assert.equal(f.textures.size,2);
  assert.deepEqual([...f.textures],outfit.textures);
  assert.equal(f.textures.has([...f.ops.keys()][0]!),false);
  f.wardrobe.destroy();
});

test('failed texture allocation is diagnosed, cleaned and can be retried',async t=>{
  const f=setup(t),create=f.scene.textures.addDynamicTexture.bind(f.scene.textures),records:unknown[]=[];
  const previous=globalThis.storyDiagnostics;
  globalThis.storyDiagnostics={record:(kind:string,details:unknown)=>{records.push({kind,details});}} as unknown as typeof previous;
  t.after(()=>{globalThis.storyDiagnostics=previous;f.wardrobe.destroy();});
  let fail=true;
  t.mock.method(f.scene.textures,'addDynamicTexture',(...args:Parameters<typeof create>)=>{
    const texture=create(...args);if(fail){fail=false;throw new Error('Framebuffer status: Framebuffer Unsupported');}return texture;
  });
  await assert.rejects(f.prepare(),/人物外观绘制失败/);
  assert.equal(f.textures.size,0);
  assert.ok(records.some(value=>(value as {kind:string}).kind==='outfit-texture-error'));
  assert.equal((await f.prepare()).textures.length,1);
});

test('both device texture dimensions are checked before allocation',async t=>{
  const f=setup(t);
  Object.assign(f.renderer,{gl:{isContextLost:()=>false,MAX_TEXTURE_SIZE:1,MAX_RENDERBUFFER_SIZE:2,getParameter:(key:number)=>key===1?1024:256}});
  f.catalog.defaults.body='body';f.catalog.variants.body=['part'];
  f.catalog.sprites.part={texture:'source',x:0,y:0,width:8,height:300,anchorX:0,anchorY:0};
  f.catalog.poses.idle.frames=[[{part:'body',piece:0,x:0,y:0,scaleX:1,scaleY:1,angle:0,alpha:1}]];
  await assert.rejects(f.prepare(),/人物外观绘制失败/);
  assert.equal(f.ops.size,0,'高度超过绘图缓冲上限时不申请纹理');
  f.wardrobe.destroy();
});

test('byte budget evicts idle outfits before allocation and protects live outfits',async t=>{
  const f=sharedSetup(t);
  f.catalog.defaults.body='body';f.catalog.variants.body=['part'];
  f.catalog.sprites.part={texture:'source',x:0,y:0,width:1022,height:1022,anchorX:0,anchorY:0};
  f.catalog.poses.idle.frames=Array.from({length:3},()=>[{part:'body',piece:0,x:0,y:0,scaleX:1,scaleY:1,angle:0,alpha:1}]);
  const acquire=(id:string)=>f.pool.acquire({...f.actor,id},{},'hero',undefined,new AbortController().signal);
  const active=await acquire('active'),idle=await acquire('idle');idle.release();
  const next=await acquire('next');
  assert.ok(active.outfit.textures.every(key=>f.textures.has(key)));
  assert.ok(idle.outfit.textures.every(key=>!f.textures.has(key)),'不到8套也按实际尺寸回收闲置纹理');
  assert.ok(next.outfit.textures.every(key=>f.textures.has(key)));
  active.release();next.release();
});

test('town movement replaces only locomotion and keeps equipped parts and combat poses', async () => {
  const { readFile } = await import('node:fs/promises');
  const { costumeRecipe, townMovementPoses } = await import('../src/domain/wardrobe.ts');
  const catalog = JSON.parse(await readFile(new URL('../public/content/wardrobe.json', import.meta.url), 'utf8'));
  const items = JSON.parse(await readFile(new URL('../public/content/items.json', import.meta.url), 'utf8'));
  const town = townMovementPoses(catalog);
  assert.equal(Object.keys(town).length, 8);
  assert.equal(townMovementPoses(catalog, 'spear')['idle-south'], 'spear-town-idle-south');
  for (const [stance, poses] of Object.entries(catalog.stances) as [string,Record<string,string>][]) {
    const [main, off] = stance.split(':');
    const stanceTown = townMovementPoses(catalog, main);
    const equipment:Record<string,string> = {};
    for (const [slot, kind] of [['main-hand',main],['off-hand',off]]) {
      if (kind === 'unarmed' || kind === 'empty') continue;
      const id = Object.keys(items.items).find(id => items.items[id].kind === kind && catalog.equipment[id]);
      assert.ok(id, kind); equipment[slot] = id;
    }
    const field = costumeRecipe(catalog, items, equipment);
    const city = costumeRecipe(catalog, items, equipment, undefined, undefined, undefined, true);
    assert.deepEqual(city.variants, field.variants);
    for (const [name,id] of Object.entries(city.poses))
      assert.equal(id, name.startsWith('idle-') || name.startsWith('walk-') ? stanceTown[name as keyof typeof stanceTown] : poses[name]);
  }
});


test('visual appearance ownership survives pool disposal and stale actors cannot acquire again', async t => {
  const run=sharedSetup(t),wardrobe=run.create();
  const outfit=await wardrobe.prepare(run.actor,{},'hero');
  const first=retainAppearance(outfit.actor)!,second=retainAppearance(outfit.actor)!;
  assert.ok(first);assert.ok(second);
  wardrobe.destroy();run.pool.destroy();
  assert.ok(run.textures.has(outfit.textures[0]));
  assert.throws(()=>retainAppearance(outfit.actor),{name:'AbortError'});
  first.release();first.release();assert.ok(run.textures.has(outfit.textures[0]));
  second.release();assert.equal(run.textures.size,0);
  assert.equal(retainAppearance(run.actor),undefined);
});

test('wardrobe storyPoses cover all 11 paper-doll story actions without bloating default combat recipes', async () => {
  const { readFile } = await import('node:fs/promises');
  const { costumeRecipe, storyWardrobePoses } = await import('../src/domain/wardrobe.ts');
  const catalog = JSON.parse(await readFile(new URL('../public/content/wardrobe.json', import.meta.url), 'utf8')) as WardrobeCatalog;
  const items = JSON.parse(await readFile(new URL('../public/content/items.json', import.meta.url), 'utf8')) as ItemCatalog;
  const storyPoses = storyWardrobePoses(catalog);
  const expectedPoses = ['stand', 'fall-down', 'recovery', 'lie-down', 'lie-side', 'sway', 'cry', 'look-around', 'pick-up', 'give', 'skill-2'] as const;
  assert.equal(Object.keys(storyPoses).length, expectedPoses.length * 4);
  for (const pose of expectedPoses) {
    for (const facing of ['north', 'south', 'east', 'west'] as const) {
      const clip = `${pose}-${facing}` as const;
      const poseId = storyPoses[clip];
      assert.ok(poseId && catalog.poses[poseId], `缺少纸娃娃剧情姿态：${clip}`);
    }
  }
  // 原版动作行 131（skill-2）是方向类型 1：南 / 侧 / 北三视图，东向镜像侧视图。
  // 旧导出把它当成两视图，东/西/北都拿到了南或侧的错误帧，这里锁住正确的方向数据。
  const skillPose = (facing: 'north' | 'south' | 'east' | 'west') => catalog.poses[storyPoses[`skill-2-${facing}`]!]!;
  assert.deepEqual(skillPose('east').frames, skillPose('west').frames, '东向使用镜像的侧视图');
  assert.equal(skillPose('east').mirrorX, true);
  assert.equal(skillPose('west').mirrorX, false);
  assert.notDeepEqual(skillPose('north').frames, skillPose('south').frames, '北向是独立视图');
  assert.notDeepEqual(skillPose('west').frames, skillPose('south').frames, '侧视图不能退回南向');
  const hatId = Object.keys(items.items).find(id => items.items[id]?.equipment?.slot === 'head' && catalog.equipment[id])!;
  assert.ok(hatId);
  const combatRecipe = costumeRecipe(catalog, items, { head: hatId }, 'dark-knight');
  assert.equal(combatRecipe.poses['look-around-south'], undefined, '日常战斗外观默认不预合剧情姿态');
  const storyRecipe = costumeRecipe(catalog, items, { head: hatId }, 'dark-knight', undefined, undefined, false, ['look-around-south', 'lie-side-east']);
  assert.equal(storyRecipe.poses['look-around-south'], storyPoses['look-around-south']);
  assert.equal(storyRecipe.poses['lie-side-east'], storyPoses['lie-side-east']);
  assert.equal(storyRecipe.variants['head-front'], catalog.equipment[hatId]!.main['head-front']);
});

test('equipped outfits strip unequipped base story poses and compose single story clips on demand with WebGL recovery', async t => {
  const run = setup(t);
  run.wardrobe.destroy();
  const stampedFrames: string[] = [];
  t.mock.method(run.scene.textures, 'addDynamicTexture', (key: string) => {
    run.textures.add(key);
    const op = { stamps: 0, clears: 0, renders: 0 };
    run.ops.set(key, op);
    return {
      clear() { op.clears++; },
      stamp(_tex: string, frame: string) { op.stamps++; stampedFrames.push(frame); },
      add() {},
      render() { op.renders++; },
    };
  });
  run.catalog.defaults['head-front'] = 'bare-head';
  run.catalog.variants['bare-head'] = ['piece-bare'];
  run.catalog.variants['hat-style'] = ['piece-hat'];
  run.catalog.variants['other-hat'] = ['piece-hat-2'];
  run.catalog.sprites['piece-bare'] = { texture: 'source', x: 0, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 };
  run.catalog.sprites['piece-hat'] = { texture: 'source', x: 8, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 };
  run.catalog.sprites['piece-hat-2'] = { texture: 'source', x: 16, y: 0, width: 8, height: 8, anchorX: 4, anchorY: 4 };
  run.catalog.equipment.hat = { main: { 'head-front': 'hat-style' }, offHand: {} };
  run.catalog.equipment.hat2 = { main: { 'head-front': 'other-hat' }, offHand: {} };
  const items = {
    items: {
      hat: { kind: 'helmet', equipment: { slot: 'head' } },
      hat2: { kind: 'helmet', equipment: { slot: 'head' } },
    },
  } as unknown as ItemCatalog;
  run.catalog.poses.idle.frames = [[{ part: 'head-front', piece: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, angle: 0, alpha: 1 }]];
  run.catalog.poses.turn = { frames: [[{ part: 'head-front', piece: 0, x: 1, y: 0, scaleX: 1, scaleY: 1, angle: 0, alpha: 1 }]], frameRate: 16, mirrorX: false };
  run.catalog.storyPoses = { 'look-around-south': 'turn' };
  const pool = new OutfitPool(run.scene, run.catalog, items);
  t.after(() => pool.destroy());
  const wardrobe = new Wardrobe({ ...run.scene, events: new EventEmitter() } as unknown as Phaser.Scene, run.catalog, items, undefined, pool);

  const staticBareClip = {
    frameWidth: 8, frameHeight: 8, frames: 1, originX: 0, originY: 0, frameRate: 10, mirrorX: false,
    layers: [{ key: 'kiyan-bare-look-around', file: 'assets/characters/kiyan/look-around-east-normal.png', blend: 'normal' as const }],
  };
  const baseWithStatic = { ...run.actor, clips: { 'idle-south': staticBareClip, 'look-around-south': staticBareClip } };
  const mainOutfit = await wardrobe.prepare(baseWithStatic, { head: 'hat' }, 'hero');
  wardrobe.activate(mainOutfit);
  assert.equal(mainOutfit.actor.clips['idle-south']?.layers[0]?.file, '', '待机使用动态换装贴图');
  assert.equal(mainOutfit.actor.clips['look-around-south'], undefined, '剥离无装扮静态剧情姿态，严禁隐式回退到裸装原图');

  stampedFrames.length = 0;
  const supplement = await wardrobe.prepare(baseWithStatic, { head: 'hat' }, 'hero', {
    storyClips: ['look-around-south'],
    clipNames: ['look-around-south'],
    supplementFor: mainOutfit,
  });
  assert.deepEqual(Object.keys(supplement.actor.clips), ['look-around-south'], '按需补合只生成请求的单个动作');
  assert.deepEqual(stampedFrames, ['piece-hat'], '转头动作绘制当前佩戴的帽子切片');

  const merged = mergeAppearances(mainOutfit.actor, supplement.actor);
  assert.equal(merged.clips['look-around-south']?.layers[0]?.file, '');
  assert.equal(merged.clips['idle-south'], mainOutfit.actor.clips['idle-south']);
  const visualLease = retainAppearance(merged)!;
  assert.ok(visualLease);

  run.renderer.emit('restorewebgl');
  for (const key of [...mainOutfit.textures, ...supplement.textures]) {
    assert.equal(run.ops.get(key)!.renders, 2, 'WebGL 恢复时主外观与补合剧情动作原地重绘');
  }

  const nextMain = await wardrobe.prepare(baseWithStatic, { head: 'hat2' }, 'hero');
  wardrobe.activate(nextMain);
  assert.ok(run.textures.has(supplement.textures[0]!), '画面容器仍持有合并外观租约时不提前回收贴图');
  visualLease.release();
  wardrobe.destroy();
});
