import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Campaign } from '../src/domain/campaign.ts';
import { BattleCharacter, type CharacterStatsCatalog } from '../src/domain/character-stats.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import { groundLootFor } from '../src/domain/ground-loot.ts';
import { Session } from '../src/domain/session.ts';
import { resolveLootLanding } from '../src/scenes/world-loot.ts';

import { loadBattleCatalog } from './support/combat-test-harness.ts';
import type { CompanionCatalog } from '../src/domain/party.ts';
import { createTestWorldCombat } from './support/world-combat-fixture.ts';
import { buildTestWorldScene, loadWorldSceneClass } from './support/world-scene-fixture.ts';

const WorldScene=await loadWorldSceneClass();

const read=<T>(file:string):T=>JSON.parse(readFileSync(new URL(`../public/${file}`,import.meta.url),'utf8')) as T;
const world=read<{maps:{id:string;file:string}[]}>('content/world.json');
const campaign=read<Campaign>('content/campaign.json'),items=read<ItemCatalog>('content/items.json');
const stats=read<CharacterStatsCatalog>('content/character-stats.json');
const companions=read<CompanionCatalog>('content/companions.json');

function fixture(){
  const session=new Session(campaign,undefined,undefined,items,new BattleCharacter('dark-knight',stats,items));
  const mapId='shadow-camp',store=groundLootFor(session);
  store.add(mapId,10,10,[{kind:'money',amount:5},{kind:'item',item:'healing-potion-s',quantity:1}]);
  store.addFlying(mapId,{x:1,y:1},{x:5,y:5,direction:0},'mana-gem',1000);
  store.add('shadow-forest-east',10,10,[{kind:'money',amount:9}]);
  let mana=0,synced=0,messages=0,flushed=false;const sounds:string[]=[];
  const scene=buildTestWorldScene(WorldScene,{
    map:{id:mapId},
    app:{session,items,world,campaign,maxHealth:0,audio:{ui:(name:string)=>sounds.push(name)}},
    combat:{
      normalizeForStory:async()=>{if(!flushed){flushed=true;store.add(mapId,20,20,[{kind:'money',amount:7}]);}},
      collectMana:()=>{mana++;return true;},
    },
    sceneOverrides:{
      groundLootView:{sync:()=>{synced++;}},
      pickupMessages:{enqueue:()=>{messages++;}},
      resetInput(){},
    },
  });
  return {session,store,mapId,scene,mana:()=>mana,synced:()=>synced,messages:()=>messages,sounds:()=>sounds};
}

test('loot landing stays off map exits',()=>{
  const exits=[{x:32,y:32,width:64,height:64}];
  const navigation={
    terrainFree:()=>true,
    nearest:(_shape:unknown,_point:{x:number;y:number},_ignore:unknown,_placements:unknown,
      extra?: (point:{x:number;y:number})=>boolean)=>{
      return [{x:40,y:40},{x:100,y:100}].find(point=>!extra||extra(point))!;
    },
  };
  const landing=resolveLootLanding(navigation,exits,40,40);
  assert.deepEqual(landing,{x:100,y:100},'落点压住出口时换到最近的非出口可站点');
  assert.deepEqual(resolveLootLanding(navigation,exits,200,200),{x:200,y:200});
  const scene=buildTestWorldScene(WorldScene,{
    map:{id:'exit-map',exits},
    movement:{navigation},
  });
  assert.deepEqual(scene.lootLanding('exit-map',40,40),{x:100,y:100});
  assert.deepEqual(scene.lootLanding('exit-map',200,200),{x:200,y:200});
  assert.deepEqual(scene.lootLanding('other-map',40,40),{x:40,y:40},'非当前地图直接返回原坐标');
});

test('story normalization collects the current map before the performance takes control',async()=>{
  const run=fixture(),beforeItems=run.session.itemCount('healing-potion-s');
  await run.scene.normalizeForStory(new AbortController().signal);
  assert.equal(run.session.money,12,'本图货币与 flush 补入的掉落都已入账');
  assert.equal(run.session.itemCount('healing-potion-s'),beforeItems+1);
  assert.equal(run.mana(),1,'飞行中的魔法宝石也按战斗资源结算');
  assert.deepEqual(run.store.forMap(run.mapId),[]);
  assert.equal(run.store.forMap('shadow-forest-east').length,1,'其他地图的地面掉落保持原样');
  assert.equal(run.messages(),0,'自动拾取不刷逐件拾取飘字');
  assert.ok(run.synced()>=1,'地面图标同步移除');
});

test('walking over ordinary ground loot plays one pickup sound',()=>{
  const run=fixture(),money=run.session.money,potions=run.session.itemCount('healing-potion-s');
  run.scene.collectGroundLoot({x:10,y:10});
  assert.equal(run.session.money,money+5,'钱和普通物品都照常入账');
  assert.equal(run.session.itemCount('healing-potion-s'),potions+1);
  assert.deepEqual(run.sounds(),['loot'],'一次批量拾取只播一次音效，不区分物品类型');
});

test('story normalization is idempotent when the map is already empty',async()=>{
  const run=fixture();
  await run.scene.normalizeForStory(new AbortController().signal);
  const money=run.session.money,synced=run.synced();
  await run.scene.normalizeForStory(new AbortController().signal);
  assert.equal(run.session.money,money);
  assert.equal(run.synced(),synced,'没有可收的掉落时不再重建视图');
});

test('a mana gem stays on the ground instead of rejecting story preparation when nobody can collect it',async()=>{
  const run=fixture();
  (run.scene as unknown as {combat:{collectMana:()=>boolean}}).combat.collectMana=()=>false;
  await run.scene.normalizeForStory(new AbortController().signal);
  assert.deepEqual(run.store.forMap(run.mapId).map(drop=>drop.reward),[ {kind:'item',item:'mana-gem',quantity:1} ]);
  assert.equal(run.session.money,12,'其他掉落照常入账');
});

test('mana collection falls back to a living member and leaves the gem when the whole party is down',async()=>{
  const pickup=items.items['mana-gem'].pickup!;
  const battleCatalog=loadBattleCatalog();
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battleCatalog,stats,companions);
  session.bag.add('mercenary-emblem-black-knight');
  const ally=session.party!.recruit(session.bag.entries.find(entry=>entry.item==='mercenary-emblem-black-knight')!.id,()=>0).member;
  session.party!.deployFirstAvailable(ally.id);
  const testWorld=await createTestWorldCombat({hero,session,battleCatalog,items,characterStats:stats});
  await testWorld.combat.start();
  hero.setHealth(0);
  ally.setHealth(10);
  ally.setMana(0);
  assert.equal(testWorld.combat.collectMana(pickup),true);
  assert.equal(ally.player.mana,Math.floor(ally.player.maxMana*pickup.percentOfCollectorMaxMana/100));
  hero.setHealth(0);
  ally.setHealth(0);
  assert.equal(testWorld.combat.collectMana(pickup),false,'全灭时不抛异常，让掉落留在原地');
  testWorld.combat.destroy();
});

test('story normalization coalesces mana-gem recovery VFX and heal audio across multiple gems',async()=>{
  const pickup=items.items['mana-gem'].pickup!;
  const battleCatalog=loadBattleCatalog();
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battleCatalog,stats,companions);
  const sounds:string[]=[];
  const testWorld=await createTestWorldCombat({
    hero,session,battleCatalog,items,characterStats:stats,
    appOverrides:{audio:{ui:(name:string)=>{sounds.push(name);},prepareCombat(){}} as never},
  });
  await testWorld.combat.start();
  try{
    const mapId=testWorld.map.id,store=groundLootFor(session);
    hero.setMana(0);
    store.add(mapId,10,10,[{kind:'item',item:'mana-gem',quantity:1}]);
    store.addFlying(mapId,{x:1,y:1},{x:5,y:5,direction:0},'mana-gem',1000);
    const beforeEffects=testWorld.playerVisual.container.list.length;
    const scene=buildTestWorldScene(WorldScene,{
      map:{id:mapId},
      app:{session,items,world,campaign,maxHealth:0,audio:{ui:(name:string)=>sounds.push(name)}},
      combat:testWorld.combat,
      sceneOverrides:{groundLootView:{sync(){}},pickupMessages:{enqueue(){}},resetInput(){}},
    });
    await scene.normalizeForStory(new AbortController().signal);
    const perGem=Math.floor(hero.player.maxMana*pickup.percentOfCollectorMaxMana/100);
    assert.equal(hero.player.mana,Math.min(hero.player.maxMana,perGem*2),'两颗魔法宝石的蓝量都全额回复');
    assert.deepEqual(sounds,['heal'],'同批次多颗魔法宝石只播放 1 次 heal 音效');
    assert.equal(testWorld.playerVisual.container.list.length-beforeEffects,1,'同批次多颗魔法宝石只创建 1 层恢复光柱');
    assert.deepEqual(store.forMap(mapId),[]);
  }finally{
    testWorld.combat.destroy();
  }
});

test('walking over multiple mana gems in one step coalesces recovery VFX and heal audio',async()=>{
  const pickup=items.items['mana-gem'].pickup!;
  const battleCatalog=loadBattleCatalog();
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battleCatalog,stats,companions);
  const sounds:string[]=[];
  const testWorld=await createTestWorldCombat({
    hero,session,battleCatalog,items,characterStats:stats,
    appOverrides:{audio:{ui:(name:string)=>{sounds.push(name);},prepareCombat(){}} as never},
  });
  await testWorld.combat.start();
  try{
    const mapId=testWorld.map.id,store=groundLootFor(session);
    hero.setMana(0);
    store.add(mapId,10,10,[
      {kind:'item',item:'mana-gem',quantity:1},
      {kind:'item',item:'mana-gem',quantity:1},
    ]);
    const beforeEffects=testWorld.playerVisual.container.list.length;
    const scene=buildTestWorldScene(WorldScene,{
      map:{id:mapId},
      app:{session,items,world,campaign,maxHealth:0,audio:{ui:(name:string)=>sounds.push(name)}},
      combat:testWorld.combat,
      sceneOverrides:{groundLootView:{sync(){}},pickupMessages:{enqueue(){}},resetInput(){}},
    });
    scene.collectGroundLoot({x:10,y:10});
    const perGem=Math.floor(hero.player.maxMana*pickup.percentOfCollectorMaxMana/100);
    assert.equal(hero.player.mana,Math.min(hero.player.maxMana,perGem*2));
    assert.deepEqual(sounds,['heal','loot'],'步行同帧拾取多颗魔法宝石只播 1 次 heal 和 1 次 loot 音效');
    assert.equal(testWorld.playerVisual.container.list.length-beforeEffects,1,'步行同帧拾取多颗魔法宝石只创建 1 层恢复光柱');
  }finally{
    testWorld.combat.destroy();
  }
});

test('story normalization records pickup diagnostics with auto flag and skips empty maps',async()=>{
  const records:{kind:string;details:Record<string,unknown>}[]=[];
  const previous=globalThis.storyDiagnostics;
  globalThis.storyDiagnostics={
    record:(kind:string,details:Record<string,unknown>)=>{records.push({kind,details});},
  } as typeof globalThis.storyDiagnostics;
  try{
    const run=fixture();
    await run.scene.normalizeForStory(new AbortController().signal);
    assert.equal(records.length,1,'有掉落时写入 1 条 pickup 诊断');
    assert.equal(records[0]!.kind,'pickup');
    assert.equal(records[0]!.details.map,run.mapId);
    assert.equal(records[0]!.details.count,4);
    assert.equal(records[0]!.details.auto,true);
    await run.scene.normalizeForStory(new AbortController().signal);
    assert.equal(records.length,1,'空图再次调用不重复写入诊断');
  }finally{
    globalThis.storyDiagnostics=previous;
  }
});

test('collectMapGroundLoot rolls back coins, bag, ground drops, mana, and quest item generators when a reward throws mid-batch',async()=>{
  const battleCatalog=loadBattleCatalog();
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battleCatalog,stats,companions);
  const testWorld=await createTestWorldCombat({hero,session,battleCatalog,items,characterStats:stats});
  await testWorld.combat.start();
  const records:unknown[]=[];
  const previousDiagnostics=globalThis.storyDiagnostics;
  globalThis.storyDiagnostics={record:(kind:string,details:Record<string,unknown>)=>{records.push({kind,details});}} as typeof globalThis.storyDiagnostics;
  try{
    const mapId=testWorld.map.id,store=groundLootFor(session);
    session.questItemGenerators.enter(mapId,1,[{id:'gen-1',quest:'quest-1',item:'healing-potion-s',x:12,y:12,respawnFrames:300}],store);
    session.questItemGenerators.advance(1,()=>true,store);
    hero.setMana(0);
    store.add(mapId,10,10,[
      {kind:'money',amount:50},
      {kind:'item',item:'healing-potion-s',quantity:1},
      {kind:'item',item:'mana-gem',quantity:1},
      {kind:'item',item:'nonexistent-item',quantity:1},
    ]);
    const beforeMoney=session.money;
    const beforePotions=session.itemCount('healing-potion-s');
    const beforeDrops=store.forMap(mapId);
    const beforeGenerators=session.questItemGenerators.captureState();
    let synced=0;
    const scene=buildTestWorldScene(WorldScene,{
      map:{id:mapId},
      app:{session,items,world,campaign,maxHealth:0},
      combat:testWorld.combat,
      sceneOverrides:{groundLootView:{sync:()=>{synced++;}},pickupMessages:{enqueue(){}},resetInput(){}},
    });
    assert.throws(()=>scene.collectMapGroundLoot(),/物品定义不存在/);
    assert.equal(session.money,beforeMoney,'金币回滚');
    assert.equal(session.itemCount('healing-potion-s'),beforePotions,'背包回滚');
    assert.equal(hero.player.mana,0,'蓝量回滚');
    assert.deepEqual(store.forMap(mapId),beforeDrops,'地面掉落全部保留');
    assert.deepEqual(session.questItemGenerators.captureState(),beforeGenerators,'任务生成点绑定状态回滚');
    assert.equal(synced,0,'失败后不刷新地面视图');
    assert.equal(records.length,0,'失败后不写入 pickup 诊断');
  }finally{
    globalThis.storyDiagnostics=previousDiagnostics;
    testWorld.combat.destroy();
  }
});
