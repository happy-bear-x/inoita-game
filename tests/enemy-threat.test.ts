import {CombatCooldownStore} from '../src/domain/combat-cooldowns.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EnemyController } from '../src/domain/enemy-ai.ts';
import type { EnemyPort } from '../src/domain/enemy-ai.ts';
import { CombatController } from '../src/domain/combat.ts';
import type { ActionPlayback, Combatant } from '../src/domain/combat.ts';
import { resolveBasicAttack } from '../src/domain/basic-attack.ts';
import { enemySkills, type BattleCatalog, type EnemyBehavior, type EnemyPlayableSkill, type ResolvedBasicAttack } from '../src/domain/battle.ts';
import type { Point } from '../src/domain/navigation.ts';

const clips={north:'attack-north',south:'attack-south',east:'attack-east',west:'attack-west'} as const;
const basic:ResolvedBasicAttack={profileId:'test',step:0,stepCount:1,frameDurationMs:60,cycleFrames:4,effectiveCycleFrames:4,
  damage:{effect:'physical',source:'bestNormalDamage',attributeWeights:{strength:0,dexterity:0,vitality:0,intelligence:0,mentality:0},ranks:[{fixedAddition:0,operation:{kind:'add',amount:0}}]},
  approachDistanceUnits:2,searchRadiusPx:100,strikeFrame:1,swingFrame:null,swings:[],impacts:[],projectile:null,
  clips,sequence:{north:[0,1,2,3],south:[0,1,2,3],east:[0,1,2,3],west:[0,1,2,3]}};
const skill:EnemyPlayableSkill={id:'spell',name:'spell',clips,manaCost:5,action:{requiresTarget:true,cooldownFrames:10,approachDistanceUnits:2,searchRadiusPx:100,transition:null,events:[]}};

test('immobile casting waits for its shared path budget and preserves an unfinished search',()=>{
  const run=setup([skill],'active',{canMove:false});
  run.scores.set('first',10);
  let grants=0;
  run.port.pathBudget={take:(_owner,limit)=>{assert.ok(limit<=128);grants++;return grants===1?0:1;}};
  run.ai.update(60);
  assert.equal(run.clears(),0);assert.equal(run.checks(),0,'没领到预算时不查询路径');
  for(let frame=0;frame<80;frame++)run.ai.update(60);
  assert.equal(run.clears(),0,'可达但需要多帧搜索的目标不会被误当成不可达');
  assert.equal(run.ai.snapshot().targetId,'first');
  assert.equal(run.spends(),0);assert.equal(run.plays.length,0);
});

test('immobile casting claims small budget slices and stops when it finds a reachable attack position',()=>{
  const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
  run.first.position.x=40;run.port.canStand=()=>true;
  const requests:number[]=[];
  run.port.pathBudget={take:(_owner,limit)=>{requests.push(limit);return limit;}};
  run.ai.update(60);
  assert.deepEqual(requests,[8],'近处找到攻击落点后不再领取剩余120个节点');
  assert.equal(run.clears(),0);assert.equal(run.ai.snapshot().targetId,'first');
  run.ai.update(60);assert.deepEqual(requests,[8],'可达缓存期间不领取新预算');
});

test('immobile casting keeps the per-decision expansion cap when every small slice is granted',()=>{
  const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
  run.first.position.x=400;run.port.canStand=point=>point.x<48;
  const requests:number[]=[];
  run.port.pathBudget={take:(_owner,limit)=>{requests.push(limit);return limit;}};
  run.ai.update(60);
  assert.ok(requests.length>1);assert.ok(requests.every(limit=>limit===8));
  assert.ok(requests.reduce((sum,limit)=>sum+limit,0)<=128);
});

test('immobile casting returns home only after an unreachable sliced search completes',()=>{
  const run=setup([skill],'active',{canMove:false});
  run.scores.set('first',10);
  run.port.navigationBounds=()=>({x:0,y:0,width:128,height:64});
  run.port.canStand=point=>point.x>=0&&point.y>=0&&point.x<48&&point.y<=64;
  let calls=0;run.port.pathBudget={take:()=>{calls++;return 1;}};
  run.ai.update(60);assert.equal(run.clears(),0);
  for(let frame=0;frame<100&&!run.clears();frame++)run.ai.update(60);
  assert.ok(calls>1);assert.equal(run.clears(),1);assert.equal(run.ai.snapshot().state,'returning');
});

test('an unreachable moving target cannot restart every slice of an immobile cast search',()=>{
  for(const movement of [.1,8]){
    const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
    run.port.navigationBounds=()=>({x:0,y:0,width:128,height:64});
    run.port.canStand=point=>point.x>=0&&point.y>=0&&point.x<48&&point.y<=64;
    let snapshots=0;
    run.port.navigationSnapshot=()=>{snapshots++;return {bounds:run.port.navigationBounds(),canStand:run.port.canStand};};
    run.port.pathBudget={take:()=>1};
    for(let frame=0;frame<100&&!run.clears();frame++){
      run.first.position.x=96+(frame%2)*movement;run.ai.update(60);
    }
    assert.equal(run.clears(),1);assert.equal(run.ai.snapshot().state,'returning');
    assert.equal(snapshots,1,'目标移动沿用同一份搜索前沿与地图快照');
  }
});

test('a moving target can become reachable from positions explored by earlier slices',()=>{
  const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
  run.port.navigationBounds=()=>({x:0,y:0,width:128,height:64});
  run.port.canStand=point=>point.x>=0&&point.y>=0&&point.x<48&&point.y<=64;
  let snapshots=0;
  run.port.navigationSnapshot=()=>{snapshots++;return {bounds:run.port.navigationBounds(),canStand:run.port.canStand};};
  let grants=0;run.port.pathBudget={take:()=>{grants++;return grants<=40?1:0;}};
  for(let frame=0;frame<40;frame++)run.ai.update(60);
  run.first.position={x:63,y:32};run.ai.update(60);
  assert.equal(run.clears(),0);assert.equal(run.ai.snapshot().targetId,'first');
  assert.equal(snapshots,1,'新的可攻击位置来自已探索区域，不丢弃前沿');
  run.first.position.x=64;run.port.pathBudget={take:()=>1};
  for(let frame=0;frame<100&&!run.clears();frame++)run.ai.update(60);
  assert.equal(run.clears(),1,'目标移出精确攻击范围后不会沿用旧的可达结论');
});

test('immobile cast searches release their frozen navigation on cancellation, restore and target loss',()=>{
  for(const reset of ['cancel','restore','disable','target-loss'] as const){
    const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
    let blocked=false,snapshots=0;
    run.port.navigationSnapshot=()=>{
      snapshots++;const capturedBlocked=blocked;
      return {bounds:run.port.navigationBounds(),canStand:point=>!capturedBlocked&&run.port.canStand(point)};
    };
    run.port.pathBudget={take:()=>1};run.ai.update(60);
    assert.equal(snapshots,1);assert.equal(run.clears(),0);
    const saved=run.ai.captureState();blocked=true;
    if(reset==='restore')run.ai.restoreState(saved);
    else if(reset==='target-loss')run.ai.targetRemoved('first');
    else run.ai[reset]();
    run.ai.update(60);
    assert.equal(snapshots,2,reset);assert.equal(run.clears(),1,reset);
  }
});

test('a reachable immobile cast refreshes its frozen navigation after the retry interval',()=>{
  const run=setup([skill],'active',{canMove:false});run.scores.set('first',10);
  let blocked=false,snapshots=0;
  run.port.navigationSnapshot=()=>{
    snapshots++;const capturedBlocked=blocked;
    return {bounds:run.port.navigationBounds(),canStand:point=>!capturedBlocked&&run.port.canStand(point)};
  };
  run.ai.update(60);assert.equal(run.clears(),0);assert.equal(snapshots,1);
  blocked=true;run.ai.update(120);assert.equal(snapshots,1);assert.equal(run.clears(),0);
  run.ai.update(60);assert.equal(snapshots,2);assert.equal(run.clears(),1);
});
function setup(skills:EnemyPlayableSkill[]=[],aggression:EnemyBehavior['aggression']='active',overrides:Partial<EnemyBehavior>={}){
  const actor:Combatant={id:'enemy',team:'enemy',position:{x:16,y:32},bounds:{x:-8,y:-8,width:16,height:16}};
  const first:Combatant={...actor,id:'first',team:'party',position:{x:96,y:32}};
  const second:Combatant={...actor,id:'second',team:'party',position:{x:40,y:32}};
  const selectedFrom:(string|undefined)[]=[];
  const actors=[actor,first,second],scores=new Map<string,number>(),plays:ActionPlayback[]=[],notices:string[]=[];
  let clears=0,selections=0,directMoves=0,spends=0,cancels=0,checks=0,affordable=true,taunter:string|undefined,finish=()=>{},waypoint:(()=>Point|undefined)|undefined;
  const port:EnemyPort={cooldowns:new CombatCooldownStore(()=>0).forActor(actor.id),actor:id=>actors.find(a=>a.id===id),candidates:()=>actors,facing:()=> 'east',home:()=>({x:16,y:32}),
    navigationBounds:()=>({x:0,y:0,width:512,height:128}),moveToward:()=>{directMoves++;},followPath:next=>{waypoint=next;},stop:()=>{waypoint=undefined;},
    canStand:point=>{checks++;return point.x>=0&&point.y>=0&&!(point.x>=48&&point.x<=56&&point.y<64);},relocate:position=>{actor.position=position;},
    play:(action,_frame,complete)=>{plays.push(action);finish=complete;return ()=>{cancels++;};},frame:()=>{},clearEffects:()=>{},
    canSpendMana:()=>affordable,spendMana:()=>{spends++;return affordable;},
    threat:{select:current=>{selections++;selectedFrom.push(current);if(taunter&&port.actor(taunter)&&!port.actor(taunter)!.states?.includes('stealthed'))return taunter;return [...scores].filter(([id])=>port.actor(id)&&!port.actor(id)!.states?.includes('stealthed')).sort((a,b)=>b[1]-a[1])[0]?.[0]??current;},
      notice:id=>{notices.push(id);scores.set(id,10);},has:id=>scores.has(id),clear:()=>{clears++;scores.clear();},tauntedBy:()=>taunter}};
  const behavior:EnemyBehavior={aggression,awarenessRangeUnits:12,canMove:true,canTurn:true,moveSpeedPxPerSecond:100,...overrides};
  const ai=new EnemyController(actor.id,behavior,basic,port,skills,()=>0);
  return {ai,actor,first,second,actors,scores,plays,notices,port,selectedFrom,finish:()=>finish(),waypoint:()=>waypoint?.(),
    clears:()=>clears,selections:()=>selections,directMoves:()=>directMoves,spends:()=>spends,cancels:()=>cancels,checks:()=>checks,
    affordable:(value:boolean)=>{affordable=value;},setTaunter:(value:string|undefined)=>{taunter=value;}};
}

test('uncontested A* approach routes around an obstacle, while mid-chase threat overtake switches at 300ms and hard taunt turns in 60ms',()=>{
  // 1) 无超车时保持完整绕障接近并挥刀，挥砍动画播放中不中途打断
  const run=setup();run.ai.update(60);
  assert.deepEqual(run.notices,['first','second'],'同一决策点里视距内每个合法候选各 notice 一次');
  assert.equal(run.ai.combatController!.snapshot().state,'approaching');assert.ok(run.waypoint());assert.equal(run.directMoves(),0);
  const walked:Point[]=[];
  for(let i=0;i<60&&!run.plays.length;i++){const point=run.waypoint();if(point){walked.push(point);run.actor.position={...point};}run.ai.update(60);}
  assert.ok(walked.some(point=>point.y>=64),'the retained approach still routes around an obstacle');
  assert.equal(run.plays[0].target?.id,'first');
  const selectionsWhileAttacking=run.selections();
  run.scores.set('second',100);run.ai.onThreatAdded();run.ai.update(60);
  assert.equal(run.selections(),selectionsWhileAttacking,'playing keeps the current swing target without glitching');
  run.finish();run.ai.update(60);assert.equal(run.ai.snapshot().targetId,'second');

  // 2) 风筝追赶途中常规仇恨超车：300ms 节流内不抖动，满 300ms 立刻放弃旧风筝目标转头打 second
  const kited=setup();kited.ai.update(60);
  assert.equal(kited.ai.snapshot().targetId,'first');
  const beforeRetarget=kited.selections();
  kited.scores.set('second',100);kited.ai.onThreatAdded();
  for(let step=0;step<4;step++){kited.first.position.x+=8;kited.ai.update(60);}
  assert.equal(kited.ai.snapshot().targetId,'first','300ms 节流窗口内不反复拆毁 A* 路径');
  assert.equal(kited.selections(),beforeRetarget);
  kited.first.position.x+=8;kited.ai.update(60);
  assert.equal(kited.ai.snapshot().targetId,'second','满 300ms 后即使原目标仍在风筝跑远，怪物也立即改追新仇恨目标');

  // 3) 风筝追赶途中硬嘲讽：无需等 300ms，下一帧（60ms）立刻回头；但若嘲讽者已潜行或退场则不击穿 300ms 节流
  const taunted=setup();taunted.ai.update(60);
  assert.equal(taunted.ai.snapshot().targetId,'first');
  taunted.second.states=['stealthed'];taunted.setTaunter('second');
  const beforeStealthTick=taunted.selections();
  taunted.ai.update(60);
  assert.equal(taunted.selections(),beforeStealthTick,'潜行嘲讽源不每帧击穿 300ms 追击节流');
  taunted.second.states=[];taunted.scores.set('second',100);taunted.ai.onThreatAdded();
  taunted.ai.update(60);
  assert.equal(taunted.ai.snapshot().targetId,'second','有效硬嘲讽在下一逻辑帧立即扭头');
});

test('once-only skill remains available when its approach is interrupted',()=>{
  const run=setup([{...skill,once:true}]);run.scores.set('first',10);
  run.ai.update(60);
  assert.equal(run.ai.combatController!.actionState(),'approaching');
  assert.deepEqual(run.ai.captureState().spentOnce,[]);
  run.ai.disable();run.actor.position={x:80,y:32};run.ai.update(60);
  assert.equal(run.plays[0]?.skill?.id,'spell');
  assert.deepEqual(run.ai.captureState().spentOnce,['spell']);
});

test('approach completion requires the saved ledger entry before spending mana or setting cooldown',()=>{
  const run=setup([skill]);run.scores.set('first',10);run.ai.update(60);
  run.scores.delete('first');run.scores.set('second',20);run.actor.position={x:80,y:32};run.ai.update(60);
  assert.equal(run.ai.combatController!.snapshot().state,'idle');assert.equal(run.plays.length,0);
  assert.equal(run.spends(),0);assert.deepEqual(run.ai.snapshot().cooldowns,{});assert.equal(run.clears(),0);
  run.ai.update(60);assert.equal(run.ai.snapshot().targetId,'second');
});

test('an immediate forced cast does not require a ledger entry or repeat selection eligibility',()=>{
  const run=setup();run.second.position.x=32;const controller=new CombatController(run.actor.id,basic,{...run.port,canFinishApproach:()=>false,canSelectSkill:()=>false});
  assert.equal(controller.requestTriggeredAction(skill,'second'),'started');assert.equal(run.plays.length,1);assert.equal(run.spends(),1);
});

test('hidden targets retain their ledger entries, fallen targets hand off to surviving teammates, and last inactive target clears owner',()=>{
  const run=setup();run.scores.set('first',10);run.scores.set('second',5);run.ai.update(60);
  // first 倒地退场但 second 仍存活在榜：不清空整张仇恨表，下一拍无缝交接给 second
  run.actors.splice(run.actors.indexOf(run.first),1);
  run.ai.targetRemoved('first','inactive');
  assert.equal(run.clears(),0,'仍有存活队友持有仇恨时不应清空仇恨返程');
  run.ai.update(60);
  assert.equal(run.ai.snapshot().targetId,'second');
  // 最后一个可见存活目标也倒地后才清空自身仇恨表
  run.actors.splice(run.actors.indexOf(run.second),1);
  run.ai.targetRemoved('second','inactive');
  assert.equal(run.clears(),1);
  assert.equal(run.scores.size,0);
});

test('an inactive reaction-selected current target hands off to remaining targetable entries and clears only when none remain',()=>{
  const run=setup();run.first.position.x=32;run.scores.set('first',20);run.scores.set('second',10);run.ai.update(60);
  run.ai.combatController!.setReactionTarget('second');
  run.actors.splice(run.actors.indexOf(run.second),1);
  run.ai.update(60);
  assert.equal(run.clears(),0,'first 仍存活可打时保留其仇恨');
  run.finish();
  run.ai.update(60);
  assert.equal(run.ai.snapshot().targetId,'first');
  run.actors.splice(run.actors.indexOf(run.first),1);
  run.ai.targetRemoved('first','inactive');
  assert.equal(run.clears(),1);
  assert.equal(run.scores.size,0);
});

test('contact uses existing threat and does not replace the target or invent a ledger entry',()=>{
  const run=setup([],'passive');run.ai.onContact({casterId:'first',targetId:'enemy'});run.ai.update(60);
  assert.equal(run.ai.snapshot().targetId,undefined);assert.equal(run.scores.size,0);
  run.scores.set('first',10);run.scores.set('second',20);run.ai.onContact({casterId:'first',targetId:'enemy'});
  assert.equal(run.ai.snapshot().targetId,undefined);run.ai.update(60);assert.equal(run.ai.snapshot().targetId,'second');
  run.ai.onContact({casterId:'first',targetId:'enemy'});assert.equal(run.ai.snapshot().targetId,'second');
});

test('tracked combat keeps a target outside sight and disable preserves its ledger',()=>{
  const run=setup();run.first.position.x=400;run.scores.set('first',10);run.ai.update(60);
  assert.equal(run.ai.snapshot().targetId,'first');assert.equal(run.ai.snapshot().state,'chasing');
  run.ai.disable();assert.equal(run.clears(),0);assert.equal(run.scores.get('first'),10);
  run.ai.update(60);assert.equal(run.ai.snapshot().targetId,'first');
});

test('a failed action clears owner threat and new threat interrupts return only at the next decision',()=>{
  const run=setup([skill]);run.actor.position={x:80,y:32};run.scores.set('first',10);run.affordable(false);run.ai.update(60);
  assert.equal(run.ai.snapshot().state,'returning');assert.equal(run.clears(),1);run.ai.update(60);const oldWaypoint=run.waypoint();
  run.affordable(true);run.scores.set('second',10);run.ai.onThreatAdded();
  assert.equal(run.ai.snapshot().state,'returning');assert.deepEqual(run.waypoint(),oldWaypoint);
  run.ai.update(60);assert.equal(run.ai.snapshot().targetId,'second');assert.notEqual(run.ai.snapshot().state,'returning');
});

test('an expired approach clears the old current target so the next decision cannot revive it',()=>{
  const run=setup([skill],'passive');run.scores.set('first',10);run.ai.update(60);
  run.scores.clear();run.actor.position={x:80,y:32};run.ai.update(60);
  assert.equal(run.ai.snapshot().targetId,undefined);assert.equal(run.ai.combatController!.snapshot().state,'idle');
  run.ai.update(120);assert.equal(run.plays.length,0);assert.equal(run.spends(),0);
});

test('an unengaged enemy still wanders, whereas losing all visible combat candidates clears threat on its next decision',()=>{
  const idle=setup([],'passive',{wander:{idleDurationMs:60}});idle.ai.update(60);
  assert.equal(idle.ai.snapshot().state,'wandering');assert.equal(idle.clears(),0);
  const run=setup();run.scores.set('first',10);run.ai.update(60);
  // 现在同一决策点会 notice 视距内所有候选；把两个候选都藏起来，才走「无可见目标就清账回家」。
  run.first.states=['stealthed'];run.second.states=['stealthed'];run.ai.targetRemoved('first');
  assert.equal(run.scores.size,2);assert.equal(run.clears(),0);
  run.ai.update(60);assert.equal(run.ai.snapshot().state,'returning');assert.equal(run.scores.size,0);assert.equal(run.clears(),1);
});

test('fixed and zero-speed enemies leave distant actions idle and reconsider targets without clearing threat',()=>{
  for(const overrides of [{canMove:false},{moveSpeedPxPerSecond:0}]){
    const run=setup([skill],'active',overrides);run.scores.set('first',10);run.ai.update(60);
    assert.equal(run.ai.combatController!.snapshot().state,'idle');assert.equal(run.ai.snapshot().state,'idle');
    assert.equal(run.ai.snapshot().targetId,'first');assert.equal(run.waypoint(),undefined);assert.equal(run.clears(),0);
    run.second.position.x=32;run.scores.set('second',100);run.ai.onThreatAdded();run.ai.update(60);
    assert.equal(run.plays[0].target?.id,'second');assert.equal(run.spends(),1);
  }
});

test('an unreachable tracked approach fails before resources are spent and clears owner threat',()=>{
  const run=setup([skill]);run.port.navigationBounds=()=>({x:0,y:0,width:24,height:48});
  run.scores.set('first',10);run.ai.update(60);
  assert.equal(run.ai.combatController!.snapshot().state,'idle');assert.equal(run.ai.snapshot().state,'returning');
  assert.equal(run.spends(),0);assert.equal(run.plays.length,0);assert.equal(run.clears(),1);assert.equal(run.scores.size,0);
});

test('fixed actors still fail and clear owner threat when the chosen action has no reachable position',()=>{
  const run=setup([skill],'active',{canMove:false});run.port.navigationBounds=()=>({x:0,y:0,width:24,height:48});
  run.scores.set('first',10);run.ai.update(60);
  assert.equal(run.ai.snapshot().state,'returning');assert.equal(run.clears(),1);assert.equal(run.scores.size,0);
  assert.equal(run.plays.length,0);assert.equal(run.spends(),0);assert.equal(run.waypoint(),undefined);
});

test('fixed actors take the last ready skill, so a self spell wins over a distant targeted one',()=>{
  const self:EnemyPlayableSkill={...skill,id:'self',action:{...skill.action,requiresTarget:false}};
  const run=setup([skill,self],'active',{canMove:false});run.scores.set('first',10);run.ai.update(60);
  assert.equal(run.plays.length,1,'自释放技能不做距离检查，遍历取最后一个时直接释放');
  assert.equal(run.plays[0].skill?.id,'self');
  assert.equal(run.clears(),0);
});

test('immobilization keeps a reachable action idle while ambush rejects the distant action and clears threat',()=>{
  const rooted=setup([skill]);rooted.actor.states=['immobilized'];rooted.scores.set('first',10);rooted.ai.update(60);
  assert.equal(rooted.ai.snapshot().state,'idle');assert.equal(rooted.clears(),0);assert.equal(rooted.scores.get('first'),10);
  const ambush=setup([skill]);ambush.actor.states=['ambush'];ambush.scores.set('first',10);ambush.ai.update(60);
  assert.equal(ambush.ai.snapshot().state,'returning');assert.equal(ambush.clears(),1);assert.equal(ambush.plays.length,0);
});

test('a reaction changes the current target used by the next decision without replacing the running action target',()=>{
  const run=setup();run.first.position.x=32;run.scores.set('first',20);run.scores.set('second',10);run.ai.update(60);
  assert.equal(run.plays[0].target?.id,'first');const selections=run.selections();
  run.ai.combatController!.setReactionTarget('second');run.ai.update(60);
  assert.equal(run.plays[0].target?.id,'first');assert.equal(run.selections(),selections);
  run.finish();run.ai.update(60);assert.equal(run.selectedFrom.at(-1),'second');
});

const catalog:BattleCatalog=JSON.parse(fs.readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8'));

test('targeted skills below minimum reach (2 units) are skipped in threat mode until a range bonus makes them reachable',()=>{
  for(const scenario of [
    {enemyId:'enemy-berkel-dispatch-soldier-2',hpRatio:0.49,expectedWithBonus:'monster-power-strike'},
    {enemyId:'enemy-black-wolf-1',hpRatio:0.69,expectedWithBonus:'monster-beast-strike'},
    {enemyId:'enemy-black-wolf-1',hpRatio:0.29,expectedWithBonus:'monster-venom-bite'},
  ] as const){
    const def=catalog.enemies.find(enemy=>enemy.id===scenario.enemyId)!;
    assert.ok(def);
    const actor:Combatant={id:def.id,team:'enemy',position:{x:16,y:32},bounds:def.actor.collision!};
    const player:Combatant={id:'player',team:'party',position:{x:80,y:32},bounds:{x:-8,y:-8,width:16,height:16}};
    const plays:ActionPlayback[]=[],scores=new Map<string,number>([['player',10]]);
    let clears=0,bonus=0,wall=false,moveTarget:Point|undefined,follow:(()=>Point|undefined)|undefined,finish=()=>{};
    const port:EnemyPort={
      cooldowns:new CombatCooldownStore(()=>0).forActor(actor.id),
      actor:id=>id===actor.id?actor:id===player.id?player:undefined,
      candidates:()=>[actor,player],facing:()=>'east',home:()=>({x:16,y:32}),
      navigationBounds:()=>({x:0,y:0,width:256,height:128}),
      canStand:point=>point.x>=0&&point.y>=0&&point.x<=256&&point.y<=128&&!(wall&&point.x>=44&&point.x<=52&&point.y<64)&&(Math.abs(point.x-player.position.x)>=16||Math.abs(point.y-player.position.y)>=16),
      moveToward:point=>{follow=undefined;moveTarget={...point};},
      followPath:next=>{follow=next;moveTarget=next();},
      stop:()=>{follow=undefined;moveTarget=undefined;},
      relocate:point=>{actor.position={...point};},
      play:(action,_frame,complete)=>{plays.push(action);finish=complete;return ()=>{};},
      frame:()=>{},clearEffects:()=>{},
      health:()=>({current:Math.round(def.maxHealth*scenario.hpRatio),maximum:def.maxHealth}),
      rangeBonusUnits:()=>bonus,
      threat:{select:()=>scores.has('player')?'player':undefined,notice:id=>{scores.set(id,10);},has:id=>scores.has(id),clear:()=>{clears++;scores.clear();}},
    };
    const ai=new EnemyController(actor.id,def.behavior,resolveBasicAttack(catalog,def),port,enemySkills(def),()=>0);
    const step=(ticks:number)=>{
      for(let i=0;i<ticks;i++){
        if(follow)moveTarget=follow();
        if(moveTarget){
          const dx=moveTarget.x-actor.position.x,dy=moveTarget.y-actor.position.y,dist=Math.hypot(dx,dy);
          const stride=Math.min(dist,def.behavior.moveSpeedPxPerSecond*0.06);
          if(dist>0)actor.position={x:actor.position.x+dx/dist*stride,y:actor.position.y+dy/dist*stride};
        }
        ai.update(60);
      }
    };
    step(25);
    assert.equal(clears,0,`${scenario.enemyId}@${scenario.hpRatio} 不应清空仇恨`);
    assert.ok(plays.length>0,`${scenario.enemyId}@${scenario.hpRatio} 应回落到普攻并出手`);
    assert.equal(plays[0].skill,undefined,'无射程增益时应跳过有效距离为 1 的目标技能');
    finish();
    // 放回墙后迫使 A* 实际用 effectiveRange（approachDistanceUnits + rangeBonus = 2）求解终点。
    actor.position={x:16,y:32};wall=true;bonus=1;
    step(60);
    assert.equal(clears,0,'有射程增益绕墙走 A* 时不应清仇恨');
    assert.equal(plays.at(-1)?.skill?.id,scenario.expectedWithBonus,'射程增益使有效距离达到 2 后应经 A* 追近并正常释放该技能');
  }
});

test('basic attack rhythm lock after stun preserves threat and resumes attacking without returning home',()=>{
  const slowBasic:ResolvedBasicAttack={...basic,cycleFrames:15,effectiveCycleFrames:15,
    sequence:{north:Array(15).fill(0),south:Array(15).fill(0),east:Array(15).fill(0),west:Array(15).fill(0)}};
  const makeRun=()=>{
    const run=setup();
    let frame=0;
    const ai=new EnemyController(run.actor.id,{aggression:'active',awarenessRangeUnits:12,canMove:true,canTurn:true,moveSpeedPxPerSecond:100},slowBasic,run.port,[],()=>0);
    ai.combatController!.useClock(()=>frame);
    const tick=()=>{frame++;ai.step();};
    return {...run,ai,tick,frame:()=>frame};
  };
  // 子场景 1：目标留在攻击范围内，Boss 被 7 帧眩晕打断后仍在普攻节奏锁期间醒来。
  const stationary=makeRun();
  stationary.first.position={x:32,y:32};stationary.scores.set('first',10);
  stationary.tick();
  assert.equal(stationary.plays.length,1);
  stationary.tick();stationary.tick();
  stationary.actor.states=['stun'];
  for(let i=0;i<7;i++)stationary.tick();
  stationary.actor.states=[];
  stationary.tick();
  assert.equal(stationary.clears(),0,'节奏锁期间醒来不应清空仇恨');
  assert.equal(stationary.ai.snapshot().state,'idle','范围内等待节奏锁到期不应进入 returning');
  assert.equal(stationary.ai.snapshot().targetId,'first');
  while(stationary.frame()<16)stationary.tick();
  assert.equal(stationary.plays.length,2,'节奏锁到期后应立即继续普攻');
  assert.equal(stationary.clears(),0);

  // 子场景 2：眩晕期间目标拉开距离，醒来时仍在节奏锁中应保持仇恨并继续追击。
  const kited=makeRun();
  kited.first.position={x:32,y:32};kited.scores.set('first',10);
  kited.tick();assert.equal(kited.plays.length,1);
  kited.tick();kited.tick();
  kited.actor.states=['stun'];
  for(let i=0;i<7;i++)kited.tick();
  kited.actor.states=[];kited.first.position={x:80,y:32};
  kited.tick();
  assert.equal(kited.clears(),0,'目标移远且仍在节奏锁中不应清仇恨');
  assert.equal(kited.ai.snapshot().state,'chasing');
  for(let i=0;i<30&&kited.plays.length<2;i++){
    const next=kited.waypoint();
    if(next)kited.actor.position={...next};
    else kited.actor.position={x:Math.min(kited.first.position.x-16,kited.actor.position.x+6),y:kited.actor.position.y};
    kited.tick();
  }
  assert.equal(kited.plays.length,2,'追回距离且解锁后应正常出刀');
  assert.equal(kited.clears(),0);

  // 子场景 3：ambush 状态下目标在射程外，即使处于节奏锁仍保持既有回退语义。
  const ambush=makeRun();
  ambush.first.position={x:32,y:32};ambush.scores.set('first',10);
  ambush.tick();assert.equal(ambush.plays.length,1);
  ambush.actor.states=['stun'];ambush.tick();
  ambush.actor.states=['ambush'];ambush.first.position={x:96,y:32};
  ambush.tick();
  assert.equal(ambush.ai.snapshot().state,'returning');
  assert.equal(ambush.clears(),1);
});

test('completing a short A* path within the repath interval replans immediately instead of clearing threat',()=>{
  const run=setup();
  run.actor.position={x:56,y:64};
  run.first.position={x:80,y:40};
  run.scores.set('first',10);
  // 墙在 x=48..56, y<64：从 (56,64) 到 (80,40) 只需 2 步短路径 [(64,64),(64,56)]，可在 180ms 内走完。
  run.ai.update(60);
  const firstPlan=run.ai.captureState();
  assert.equal(run.ai.snapshot().state,'chasing');
  assert.ok(firstPlan.path.length>0&&firstPlan.path.length<=2,`应为 1～2 步短路径，实际 ${firstPlan.path.length}`);
  assert.equal(run.clears(),0);
  // 在 initialNextPathAt(240ms) 到期前走完这条短路径，同时玩家拉开保持在攻击距离外。
  for(let step=0;step<firstPlan.path.length;step++){
    const next=run.waypoint();
    assert.ok(next,`第 ${step+1} 步应有路径点`);
    run.actor.position={...next};
    if(step===firstPlan.path.length-1)run.first.position={x:112,y:40};
    run.ai.update(60);
    assert.ok(run.ai.captureState().clock<firstPlan.nextPathAt,'必须仍在 180ms 节流窗口内');
    assert.equal(run.clears(),0,'短路径在 180ms 内走完后应立刻续搜，不能误判不可达回家');
    assert.notEqual(run.ai.snapshot().state,'returning');
  }
  for(let i=0;i<30&&run.plays.length===0;i++){
    const next=run.waypoint();
    if(next)run.actor.position={...next};
    else run.actor.position={x:Math.min(run.first.position.x-16,run.actor.position.x+8),y:run.first.position.y};
    run.ai.update(60);
  }
  assert.equal(run.plays.length,1,'续搜后应正常追上并出刀');
  assert.equal(run.clears(),0);
});

test('a fractional position within 0.5px (including sub-millipixel) of a truncation boundary finishes its final waypoint and attacks',()=>{
  const range4Basic:ResolvedBasicAttack={...basic,approachDistanceUnits:4};
  for(const startX of [15.6,15.9995]){
    const run=setup();
    run.actor.position={x:startX,y:32};
    run.first.position={x:55,y:32};
    // 阻挡 x=28..36 让直线检查走 A*，(16,32) 可站且跨过 Math.trunc 边界进入 attackDistance=4。
    run.port.canStand=point=>point.x>=0&&point.y>=0&&!(point.x>=28&&point.x<=36);
    const ai=new EnemyController(run.actor.id,{aggression:'active',awarenessRangeUnits:12,canMove:true,canTurn:true,moveSpeedPxPerSecond:100},range4Basic,run.port,[],()=>0);
    run.scores.set('first',10);
    ai.update(60);
    assert.equal(run.clears(),0,`startX=${startX}: 跨截断边界的最终路径点不应被提前丢弃导致清仇恨`);
    assert.deepEqual(run.waypoint(),{x:16,y:32},`startX=${startX}: 应保留边界路径点`);
    // 途中 reaction 切目标也不应导致正在逼近的边界路径点被按新目标误裁掉。
    run.second.position={x:120,y:96};
    ai.combatController!.setReactionTarget('second');
    ai.update(60);
    assert.equal(run.clears(),0,`startX=${startX}: reaction 切目标后原逼近路径点仍应保留`);
    assert.deepEqual(run.waypoint(),{x:16,y:32});
    run.actor.position={...run.waypoint()!};
    ai.update(60);
    assert.equal(run.plays.length,1);
    assert.equal(run.clears(),0);
  }
});

test('arriving home clears stale unreachable backoff so immediate basic-locked re-engagement still chases',()=>{
  const slowBasic:ResolvedBasicAttack={...basic,cycleFrames:15,effectiveCycleFrames:15,
    sequence:{north:Array(15).fill(0),south:Array(15).fill(0),east:Array(15).fill(0),west:Array(15).fill(0)}};
  const run=setup();
  let frame=0,homeBlocked=false;
  const baseCanStand=run.port.canStand;
  run.port.canStand=point=>!homeBlocked&&baseCanStand(point);
  const ai=new EnemyController(run.actor.id,{aggression:'active',awarenessRangeUnits:12,canMove:true,canTurn:true,moveSpeedPxPerSecond:100},slowBasic,run.port,[],()=>0);
  ai.combatController!.useClock(()=>frame);
  const tick=()=>{frame++;ai.step();};
  // 发起 15 帧普攻后进入 returning；返家途中遇到一次 unreachable 写入 600ms failedPathUntil。
  run.actor.position={x:24,y:32};run.first.position={x:40,y:32};run.scores.set('first',10);
  tick();assert.equal(run.plays.length,1);
  run.actor.states=['stun'];tick();
  run.actor.states=['ambush'];run.first.position={x:96,y:32};tick();
  assert.equal(ai.snapshot().state,'returning');
  homeBlocked=true;tick();
  assert.ok((ai.captureState().failedPathUntil??0)>ai.captureState().clock,'返家不可达会写入退避截止时间');
  // 抵达出生点后恢复空闲并立刻重新接战（此时仍在 15 帧普攻节奏锁中，且距离上次退避不到 600ms）。
  homeBlocked=false;run.actor.states=[];run.actor.position={x:16,y:32};
  tick();
  assert.equal(ai.snapshot().state,'idle');
  assert.equal(ai.captureState().failedPathUntil,0,'到家后应清零旧的不可达退避');
  const clearsBefore=run.clears();
  run.scores.set('first',10);run.first.position={x:96,y:32};
  tick();
  assert.equal(run.clears(),clearsBefore,'到家后在节奏锁内重接战不应因残留退避被立刻清仇恨');
  assert.equal(ai.snapshot().state,'chasing');
});
