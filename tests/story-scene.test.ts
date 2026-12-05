import assert from 'node:assert/strict';
import test from 'node:test';
import type {ActorDefinition} from '../src/domain/content.ts';
import {actorWorldPlacement,type SceneActorState,type SceneSnapshot} from '../src/domain/scene-snapshot.ts';
import type {PerformanceAction,StoryCastMember,StoryStage} from '../src/domain/story-performance.ts';
import {applyStorySceneAction,boundSceneActor,findSceneActor,hidePendingEntrances,hideUnboundStageActors,resolveStoryScene,syncStoryScene} from '../src/domain/story-scene.ts';
import {validateStoryStageSnapshot} from '../src/domain/story-performance.ts';
import {stageSnapshot} from './helpers/story-stage.ts';

type ActorFixture = Partial<SceneActorState> & { worldEntityId?: string; memberId?: string; enemyKey?: string; map?: string };
const actor=(id:string,extra:ActorFixture={}):SceneActorState=>{
  const {worldEntityId,memberId,enemyKey,map='camp',...rest}=extra;
  const placement=memberId&&worldEntityId?{map,entityId:worldEntityId}:undefined;
  const ref=memberId?{source:'party' as const,memberId}
    :enemyKey?{source:'combat' as const,map,enemyKey}
      :worldEntityId?{source:'world' as const,map,entityId:worldEntityId}
        :{source:'story' as const,runId:'scene',instanceId:id};
  const authority=rest.authority??((ref.source==='world'||placement)?'static' as const:undefined);
  return {id,ref,...(placement?{placement}:{}),...(authority?{authority}:{}),actor:id,x:10,y:20,facing:'south',visible:true,...rest};
};
const member=(id:string,extra:Partial<StoryCastMember>={}):StoryCastMember=>({id,actor:id,x:0,y:0,facing:'south',visible:false,binding:'world',...extra});
const stage=(cast:StoryCastMember[]=[]):StoryStage=>({type:'stage',map:'camp',x:1,y:2,facing:'east',playerVisible:true,retainPlayerPosition:true,cast});
const source=(actors:SceneActorState[]=[]):SceneSnapshot=>({map:'camp',actors:[actor('player'),...actors]});

test('show keeps an already visible player in place',()=>{
  const snapshot=resolveStoryScene(stage(),source());
  const shown=applyStorySceneAction(snapshot,{type:'show',target:'player'});
  const player=boundSceneActor(shown,'player')!;
  assert.deepEqual([player.visible,player.x,player.y],[true,10,20]);
});

test('scene takeover preserves every non-script object and binds aliases to the existing instance',()=>{
  const original=source([
    actor('entity:gate',{actor:'gate',worldEntityId:'gate',characterId:'gate-character'}),
    actor('entity:opened-chest',{actor:'chest',worldEntityId:'opened-chest',visible:false}),
    actor('entity:spring',{actor:'spring',worldEntityId:'spring'}),
    actor('member:ally',{actor:'ally',memberId:'ally'}),
    actor('enemy:one',{actor:'wolf',enemyId:'wolf',enemyKey:'one'}),
    actor('enemy:two',{actor:'wolf',enemyId:'wolf',enemyKey:'two'}),
    actor('enemy:summon',{actor:'wolf',enemyId:'wolf',enemyKey:'summon',summonedBy:'ally'})
  ]);
  const before=structuredClone(original);
  const snapshot=resolveStoryScene(stage([member('script-gate',{actor:'gate',characterId:'gate-character'})]),original);
  assert.deepEqual(snapshot.scene,original);
  assert.equal(boundSceneActor(snapshot,'script-gate')?.id,'entity:gate');
  assert.equal(snapshot.cast[0]?.visible,true,'a declared hidden lookup must preserve actual existing visibility');
  assert.deepEqual([snapshot.x,snapshot.y,snapshot.facing],[10,20,'south']);
  applyStorySceneAction(snapshot,{type:'leave',target:'script-gate'});
  assert.deepEqual(original,before,'render actions must not mutate the source or previous stable node');
});

test('missing lookup stays offstage through face/walk/show until an explicit appearance, including ensure',()=>{
  let snapshot=resolveStoryScene(stage([member('missing',{characterId:'missing-character'})]),source());
  const missing=()=>boundSceneActor(snapshot,'missing')!;
  assert.equal(missing().unpositioned,true);
  for(const action of [
    {type:'walk',target:'missing',x:100,y:200,speedPxPerSecond:10},
    {type:'walk',target:'missing',x:100,y:200,speedPxPerSecond:10,ensure:true},
    {type:'face',target:'missing',facing:'north',ensure:true},
    {type:'show',target:'missing'}
  ] as PerformanceAction[]){snapshot=applyStorySceneAction(snapshot,action);assert.equal(missing().visible,false);}
  assert.deepEqual([missing().x,missing().y],[2048,2048]);
  snapshot=applyStorySceneAction(snapshot,{type:'appear',target:'missing',x:100,y:200,facing:'west'});
  assert.deepEqual([missing().x,missing().y,missing().visible,missing().unpositioned],[100,200,true,false]);
});

test('reuse preserves canonical instance and real outfit while explicit create keeps repeated actors distinct',()=>{
  const appearance={id:'soldier',clips:{},name:'soldier',description:'',portrait:null} satisfies ActorDefinition;
  let snapshot=resolveStoryScene(stage([member('soldier',{characterId:'soldier-character'})]),source([
    actor('entity:original',{actor:'soldier',characterId:'soldier-character',worldEntityId:'original',appearance})
  ]));
  snapshot=applyStorySceneAction(snapshot,{type:'world-object',target:'soldier',mode:'reuse',command:{kind:'place',entity:{
    id:'registered',actor:'soldier',characterId:'soldier-character',authority:'story',map:'camp',x:30,y:40}}});
  assert.equal(boundSceneActor(snapshot,'soldier')?.id,'entity:original');
  assert.equal(actorWorldPlacement(boundSceneActor(snapshot,'soldier')!)?.entityId,'registered');
  assert.deepEqual(boundSceneActor(snapshot,'soldier')?.appearance,appearance);
  snapshot=applyStorySceneAction(snapshot,{type:'appear',target:'soldier',mode:'create',x:50,y:60,facing:'north'});
  const first=boundSceneActor(snapshot,'soldier')!;
  snapshot=applyStorySceneAction(snapshot,{type:'appear',target:'soldier',mode:'create',x:70,y:80,facing:'east'});
  assert.notEqual(boundSceneActor(snapshot,'soldier')!.id,first.id);
  assert.equal(snapshot.scene.actors.filter(actor=>actor.characterId==='soldier-character'&&actor.visible).length,3);
  assert.equal(actorWorldPlacement(boundSceneActor(snapshot,'soldier')!),undefined);
});

test('delayed object placement and sequential removals update the roster at the action boundary',()=>{
  let snapshot=resolveStoryScene(stage([member('fire',{actor:'campfire',characterId:'fire-character'})]),source());
  assert.equal(boundSceneActor(snapshot,'fire')?.visible,false);
  snapshot=applyStorySceneAction(snapshot,{type:'wait',durationMs:100});
  assert.equal(boundSceneActor(snapshot,'fire')?.visible,false);
  for(const id of ['fire-one','fire-two'])snapshot=applyStorySceneAction(snapshot,{type:'world-object',target:'fire',mode:'create',
    command:{kind:'place',entity:{id,map:'camp',actor:'campfire',characterId:'fire-character',x:30,y:40}}});
  const remove:PerformanceAction={type:'world-object',command:{kind:'remove-character',characterId:'fire-character',map:'camp',all:false}};
  snapshot=applyStorySceneAction(snapshot,remove);
  assert.equal(snapshot.scene.actors.filter(actor=>actor.characterId==='fire-character'&&actor.visible).length,1);
  snapshot=applyStorySceneAction(snapshot,remove);
  assert.equal(snapshot.scene.actors.filter(actor=>actor.characterId==='fire-character'&&actor.visible).length,0);
  assert.equal(snapshot.scene.actors.filter(actor=>actor.removed).length,2);
  assert.equal(findSceneActor(snapshot.scene,member('lookup',{characterId:'fire-character'}))?.unpositioned,true);
});

test('snapshot synchronization follows aliases, final walking direction and parallel actions',()=>{
  let snapshot=resolveStoryScene(stage([member('npc',{actor:'npc',characterId:'npc-character'})]),source([
    actor('entity:npc',{actor:'npc',characterId:'npc-character',worldEntityId:'npc',x:10,y:20})
  ]));
  snapshot=applyStorySceneAction(snapshot,{type:'parallel',actions:[
    {type:'walk',target:'npc',x:30,y:20,speedPxPerSecond:10},
    {type:'walk',target:'player',x:10,y:40,speedPxPerSecond:10}
  ]});
  assert.deepEqual([snapshot.cast[0]!.x,snapshot.cast[0]!.y,snapshot.cast[0]!.facing],[30,20,'east']);
  assert.deepEqual([snapshot.x,snapshot.y,snapshot.facing],[10,40,'south']);
  snapshot.scene.actors.find(actor=>actor.id==='entity:npc')!.x=99;
  syncStoryScene(snapshot);assert.equal(snapshot.cast[0]!.x,99);
  assert.throws(()=>applyStorySceneAction(snapshot,{type:'show',target:'undeclared'}),/没有声明对象/);
});

test('a temporary performer sharing an appearance cannot take over an explicitly bound world entity',()=>{
  const snapshot=resolveStoryScene(stage([
    member('named-performer',{actor:'guard',worldEntityId:'persistent-guard',binding:undefined,x:60,y:70,visible:true}),
    member('temporary-double',{actor:'guard',binding:undefined,x:80,y:90,visible:true})
  ]),source([actor('entity:persistent-guard',{actor:'guard',worldEntityId:'persistent-guard'})]));
  const persistent=boundSceneActor(snapshot,'named-performer')!,temporary=boundSceneActor(snapshot,'temporary-double')!;
  assert.notEqual(persistent.id,temporary.id);
  assert.deepEqual([persistent.x,persistent.y],[60,70]);
  assert.deepEqual([temporary.x,temporary.y],[80,90]);
  assert.equal(actorWorldPlacement(temporary),undefined);
});

test('unbound combat actors stay in the world instead of appearing in the story stage',()=>{
  const enemy=actor('enemy:shin',{actor:'enemy-shin-1',enemyId:'enemy-shin-1',enemyKey:'encounter',x:139,y:152,visible:true});
  const snapshot=resolveStoryScene(stage([member('shinty',{actor:'shinty',characterId:'npc-56',binding:undefined,x:168,y:168,visible:true})]),source([enemy]));
  hideUnboundStageActors(snapshot);
  assert.equal(snapshot.scene.actors.find(candidate=>candidate.ref.source==='combat'&&candidate.ref.enemyKey==='encounter')!.visible,false);
  assert.equal(boundSceneActor(snapshot,'shinty')!.visible,true);
});
test('a combat actor explicitly named by the current cast stays visible',()=>{
  const enemy=actor('enemy:shin',{actor:'enemy-shin-1',enemyId:'enemy-shin-1',enemyKey:'encounter',x:139,y:152,visible:true});
  const snapshot=resolveStoryScene(stage([member('shin',{actor:'enemy-shin-1',enemyId:'enemy-shin-1',binding:undefined,x:139,y:152,visible:true})]),source([enemy]));
  hideUnboundStageActors(snapshot);
  assert.equal(boundSceneActor(snapshot,'shin')!.visible,true);
});
test('a friendly summon never appears on the story stage',()=>{
  const summon=actor('enemy:summon',{actor:'hell-soldier',enemyId:'enemy-hell-s-pawn-1',enemyKey:'summon',summonedBy:'player',x:20,y:20,visible:true});
  const snapshot=resolveStoryScene(stage(),source([summon]));
  hideUnboundStageActors(snapshot);
  assert.equal(snapshot.scene.actors.find(candidate=>candidate.ref.source==='combat'&&candidate.ref.enemyKey==='summon')!.visible,false);
});

test('an unbound mercenary stays in the world while a cast companion appears',()=>{
  const mercenary=actor('member:ally',{actor:'ally',memberId:'ally',followsPlayer:true,visible:true});
  const unidentified=actor('member:lost',{actor:'ally',followsPlayer:true,visible:true});
  const castCompanion=actor('member:story-friend',{actor:'story-friend',memberId:'story-friend',followsPlayer:true,visible:true});
  const snapshot=resolveStoryScene(stage([
    member('story-friend',{actor:'story-friend',memberId:'story-friend',x:30,y:20,visible:true})
  ]),source([mercenary,unidentified,castCompanion]));
  hideUnboundStageActors(snapshot);
  const unbound=snapshot.scene.actors.find(candidate=>candidate.id==='member:ally')!;
  assert.equal(unbound.visible,false);
  assert.equal(unbound.stageHidden,true);
  const lost=snapshot.scene.actors.find(candidate=>candidate.id==='member:lost')!;
  assert.equal(lost.visible,false,'缺少 memberId 的队伍前缀演员同样不能进舞台');
  assert.equal(lost.stageHidden,true);
  const cast=boundSceneActor(snapshot,'story-friend')!;
  assert.equal(cast.visible,true);
  assert.equal(cast.stageHidden,false);
});

test('a companion not named by this stage stays in the world even if it joined through the story',()=>{
  const storyPartner=actor('member:story-friend',{actor:'story-friend',memberId:'story-friend',followsPlayer:true,visible:true});
  const snapshot=resolveStoryScene(stage(),source([storyPartner]));
  hideUnboundStageActors(snapshot);
  const hidden=snapshot.scene.actors.find(candidate=>candidate.id==='member:story-friend')!;
  assert.equal(hidden.visible,false);
  assert.equal(hidden.stageHidden,true);
});

test('stage-hidden allies are not restored when the player is shown again',()=>{
  const mercenary=actor('member:ally',{actor:'ally',memberId:'ally',followsPlayer:true,visible:true});
  const castCompanion=actor('member:story-friend',{actor:'story-friend',memberId:'story-friend',followsPlayer:true,visible:true});
  let snapshot=resolveStoryScene({...stage([
    member('story-friend',{actor:'story-friend',memberId:'story-friend',x:30,y:20,visible:true})
  ]),playerVisible:false},source([mercenary,castCompanion]));
  hideUnboundStageActors(snapshot);
  const hidden=()=>snapshot.scene.actors.find(candidate=>candidate.id==='member:ally')!;
  assert.equal(hidden().visible,false);
  assert.equal(hidden().followVisibility,undefined,'隐藏时清掉跟随暂存，防止之后被恢复');
  assert.equal(boundSceneActor(snapshot,'story-friend')!.visible,true);
  snapshot=applyStorySceneAction(snapshot,{type:'show',target:'player'});
  assert.equal(hidden().visible,false,'本幕没点名的佣兵不能因主角显示而回到舞台');
  assert.equal(hidden().stageHidden,true);
  assert.equal(boundSceneActor(snapshot,'story-friend')!.visible,true);
});

test('appearance instance IDs survive action replay and keep distinct created identities',()=>{
  let snapshot=resolveStoryScene(stage([member('goblin',{actor:'goblin',characterId:'goblin-character'})]),source());
  const first:PerformanceAction={type:'appear',target:'goblin',mode:'create',worldEntityId:'spawn-one',x:30,y:40,facing:'east'};
  snapshot=applyStorySceneAction(snapshot,first);
  const id=boundSceneActor(snapshot,'goblin')!.id;
  snapshot=applyStorySceneAction(snapshot,first);
  assert.equal(boundSceneActor(snapshot,'goblin')!.id,id);
  assert.equal(snapshot.scene.actors.filter(actor=>actorWorldPlacement(actor)?.entityId==='spawn-one').length,1);
  snapshot=applyStorySceneAction(snapshot,{...first,worldEntityId:'spawn-two',x:50});
  assert.equal(snapshot.scene.actors.filter(actor=>actor.visible&&actor.characterId==='goblin-character').length,2);
  assert.equal(actorWorldPlacement(boundSceneActor(snapshot,'goblin')!)?.entityId,'spawn-two');
});

test('pose reduction preserves a held last frame and resumes idle for a non-held pose',()=>{
  let snapshot=resolveStoryScene(stage(),source());
  snapshot=applyStorySceneAction(snapshot,{type:'pose',target:'player',pose:'attack',durationMs:100,hold:true});
  let player=boundSceneActor(snapshot,'player')!;
  assert.deepEqual([player.clip,player.animationProgress,player.animationPlaying],['attack-south',1,false]);
  const faced=applyStorySceneAction(snapshot,{type:'face',target:'player',facing:'east'});
  const turned=boundSceneActor(faced,'player')!;
  assert.deepEqual([turned.clip,turned.animationProgress,turned.animationPlaying],['attack-east',1,false]);
  snapshot=applyStorySceneAction(snapshot,{type:'pose',target:'player',pose:'attack',durationMs:100});
  player=boundSceneActor(snapshot,'player')!;
  assert.deepEqual([player.clip,player.animationProgress,player.animationPlaying],['idle-south',0,true]);
});

test('resetting a cast actor to its declared idle clears the previous held pose',()=>{
  const held=actor('entity:guard',{actor:'guard',characterId:'npc-guard',clip:'lie-down-south',
    animationProgress:1,animationPlaying:false,storyPoseHold:true});
  const snapshot=resolveStoryScene(stage([member('guard',{actor:'guard',characterId:'npc-guard',
    binding:undefined,x:5,y:6,visible:true})]),source([held]));
  const guard=boundSceneActor(snapshot,'guard')!;
  assert.deepEqual([guard.clip,guard.animationProgress,guard.animationPlaying,guard.storyPoseHold],
    ['idle-south',0,true,undefined],'重设演员时必须清掉旧的保持姿态，否则待机会被冻结在末帧');
});

test('a companion without a party instance binds the world entity of the same character',()=>{
  const snapshot=resolveStoryScene(stage([member('story-olaf',{actor:'story-olaf',characterId:'npc-249',
    memberId:'story-mercenary-olaf',x:456,y:136})]),source([
    actor('entity:story-character-npc-249',{actor:'story-olaf',characterId:'npc-249',
      worldEntityId:'story-character-npc-249',x:456,y:168})
  ]));
  assert.equal(boundSceneActor(snapshot,'story-olaf')?.id,'entity:story-character-npc-249');
  const appeared=applyStorySceneAction(snapshot,{type:'appear',target:'story-olaf',x:456,y:136,facing:'south',
    worldEntityId:'story-character-npc-249'});
  assert.equal(appeared.scene.actors.filter(actor=>actorWorldPlacement(actor)?.entityId==='story-character-npc-249'&&actor.visible).length,1);
});

test('an ambiguous character number fails instead of taking the first matching actor',()=>{
  const snapshot=source([
    actor('entity:left',{actor:'guard',characterId:'guard-character',worldEntityId:'left',x:20,y:20}),
    actor('entity:right',{actor:'guard',characterId:'guard-character',worldEntityId:'right',x:200,y:200}),
  ]);
  assert.throws(()=>resolveStoryScene(stage([
    member('guard',{characterId:'guard-character',x:2048,y:2048}),
  ]),snapshot),/剧情演员来源不唯一.*guard-character.*left.*right/);
});

test('a positioned declaration picks the uniquely nearest candidate',()=>{
  const snapshot=resolveStoryScene(stage([
    member('guard',{characterId:'guard-character',binding:undefined,x:22,y:20,visible:true}),
  ]),source([
    actor('entity:left',{actor:'guard',characterId:'guard-character',worldEntityId:'left',x:20,y:20}),
    actor('entity:right',{actor:'guard',characterId:'guard-character',worldEntityId:'right',x:200,y:200}),
  ]));
  assert.equal(boundSceneActor(snapshot,'guard')?.id,'entity:left');
});

test('two aliases cannot resolve to one actor and silently draw one of them twice',()=>{
  assert.throws(()=>resolveStoryScene(stage([
    member('first',{characterId:'guard-character'}),
    member('second',{characterId:'guard-character'}),
  ]),source([
    actor('entity:guard',{actor:'guard',characterId:'guard-character',worldEntityId:'guard'}),
  ])),/剧情演员重复绑定/);
});

test('a party member named together with its map copy leaves only the party instance visible',()=>{
  const snapshot=resolveStoryScene(stage([
    member('story-olaf',{actor:'olaf',memberId:'story-mercenary-olaf',characterId:'npc-249',x:40,y:50,visible:true}),
  ]),source([
    actor('member:story-mercenary-olaf',{actor:'olaf',memberId:'story-mercenary-olaf',x:40,y:50}),
    actor('entity:story-character-npc-249',{actor:'olaf',characterId:'npc-249',worldEntityId:'story-character-npc-249',x:40,y:50}),
  ]));
  const party=snapshot.scene.actors.find(candidate=>candidate.ref.source==='party'&&candidate.ref.memberId==='story-mercenary-olaf')!;
  const worldCopy=snapshot.scene.actors.find(candidate=>actorWorldPlacement(candidate)?.entityId==='story-character-npc-249')!;
  assert.equal(party.visible,true);
  assert.equal(worldCopy.visible,false);
  assert.equal(worldCopy.stageHidden,true);
});

test('a companion alias before joining does not hide the map NPC',()=>{
  const snapshot=resolveStoryScene(stage([
    member('story-olaf',{actor:'olaf',memberId:'story-mercenary-olaf',characterId:'npc-249',x:40,y:50,visible:true}),
  ]),source([
    actor('entity:story-character-npc-249',{actor:'olaf',characterId:'npc-249',worldEntityId:'story-character-npc-249',x:40,y:50}),
  ]));
  const worldCopy=snapshot.scene.actors.find(candidate=>actorWorldPlacement(candidate)?.entityId==='story-character-npc-249')!;
  assert.equal(worldCopy.visible,true,'尚未入队时地图上的 NPC 仍应显示');
  assert.notEqual(worldCopy.stageHidden,true);
});

test('an unpositioned hidden template does not steal one of several matching map actors',()=>{
  const snapshot=resolveStoryScene(stage([
    member('template',{actor:'boulder',characterId:'boulder-character',unpositioned:true,visible:false,x:2048,y:2048}),
  ]),source([
    actor('entity:first',{actor:'boulder',characterId:'boulder-character',worldEntityId:'first'}),
    actor('entity:second',{actor:'boulder',characterId:'boulder-character',worldEntityId:'second'}),
  ]));
  const template=boundSceneActor(snapshot,'template')!;
  assert.equal(template.unpositioned,true);
  assert.notEqual(template.id,'entity:first');
  assert.notEqual(template.id,'entity:second');
});

test('an unpositioned hidden enemy template binds a placeholder instead of a live map enemy',()=>{
  const snapshot=resolveStoryScene(stage([
    member('turtle-template',{actor:'turtle',enemyId:'enemy-turtle-1',unpositioned:true,visible:false,x:2048,y:2048}),
  ]),source([
    actor('enemy:turtle-a',{actor:'turtle',enemyId:'enemy-turtle-1',enemyKey:'turtle-a',x:100,y:120}),
    actor('enemy:turtle-b',{actor:'turtle',enemyId:'enemy-turtle-1',enemyKey:'turtle-b',x:300,y:200}),
  ]));
  const template=boundSceneActor(snapshot,'turtle-template')!;
  assert.equal(template.unpositioned,true);
  assert.equal(template.visible,false);
  assert.notEqual(template.id,'enemy:turtle-a');
  assert.notEqual(template.id,'enemy:turtle-b');
  const hidden=hideUnboundStageActors(snapshot);
  for(const id of ['enemy:turtle-a','enemy:turtle-b']){
    const enemy=hidden.scene.actors.find(candidate=>candidate.id===id)!;
    assert.equal(enemy.visible,false,`${id} 不能被舞台显示`);
    assert.equal(enemy.stageHidden,true,`${id} 应被标记为舞台临时隐藏`);
  }
});

test('a registered location wins over the older static copy of the same character',()=>{
  const snapshot=resolveStoryScene(stage([
    member('boulder',{actor:'boulder',characterId:'npc-100',x:520,y:88}),
  ]),source([
    actor('entity:boulder2-static',{actor:'boulder',characterId:'npc-100',worldEntityId:'boulder2-static',authority:'static',x:504,y:72}),
    actor('entity:quest-npc-located-npc-100',{actor:'boulder',characterId:'npc-100',worldEntityId:'quest-npc-located-npc-100',authority:'registered',x:520,y:88}),
  ]));
  const registered=snapshot.scene.actors.find(candidate=>actorWorldPlacement(candidate)?.entityId==='quest-npc-located-npc-100')!;
  const stale=snapshot.scene.actors.find(candidate=>actorWorldPlacement(candidate)?.entityId==='boulder2-static')!;
  assert.equal(boundSceneActor(snapshot,'boulder')?.id,registered.id);
  assert.equal(registered.visible,true);
  assert.equal(stale.visible,false);
  assert.equal(stale.stageHidden,true);
});

test('pending entrances hide an existing world actor until its scripted appearance', () => {
  const declaration=stage([member('boss',{actor:'boss',characterId:'boss-character',x:40,y:50,visible:false})]);
  const snapshot=resolveStoryScene(declaration,source([
    actor('entity:boss',{actor:'boss',characterId:'boss-character',worldEntityId:'boss',x:300,y:200}),
  ]));
  assert.equal(boundSceneActor(snapshot,'boss')!.visible,true,'没有出场规则时仍按地图接管显示');
  const hidden=hidePendingEntrances(snapshot,declaration,['boss']);
  const boss=boundSceneActor(hidden,'boss')!;
  assert.deepEqual([boss.visible,boss.stageHidden,boss.x,boss.y],[false,true,300,200]);
  assert.equal(hidden.cast.find(candidate=>candidate.id==='boss')!.visible,false);
  const shown=applyStorySceneAction(hidden,{type:'appear',target:'boss',x:40,y:50,facing:'south'});
  const appeared=boundSceneActor(shown,'boss')!;
  assert.deepEqual([appeared.visible,appeared.stageHidden,appeared.x,appeared.y],[true,undefined,40,50]);
});

test('pending entrances leave non-entrance actors, declared-visible actors and the player alone', () => {
  const declaration=stage([
    member('background',{actor:'background',characterId:'background-character'}),
    member('visible',{actor:'visible',characterId:'visible-character',x:60,y:70,visible:true}),
  ]);
  const snapshot=resolveStoryScene(declaration,source([
    actor('entity:background',{actor:'background',characterId:'background-character',worldEntityId:'background',x:10,y:20}),
    actor('entity:visible',{actor:'visible',characterId:'visible-character',worldEntityId:'visible',x:30,y:40}),
  ]));
  const unchanged=hidePendingEntrances(snapshot,declaration,['visible','player']);
  assert.equal(boundSceneActor(unchanged,'background')!.visible,true,'没有本幕出场动作的背景角色保持接管');
  assert.equal(boundSceneActor(unchanged,'visible')!.visible,true,'演员表声明可见的人本幕就该在台上');
  assert.equal(unchanged.scene.actors.find(candidate=>candidate.id==='entity:background')!.stageHidden,undefined);
  assert.equal(unchanged.scene.actors.find(candidate=>candidate.id==='player')!.visible,true);
});

test('show clears a pending entrance; world-object placement stays a pure object move', () => {
  const declaration=stage([member('boss',{actor:'boss',characterId:'boss-character',x:40,y:50,visible:false})]);
  const snapshot=resolveStoryScene(declaration,source([
    actor('entity:boss',{actor:'boss',characterId:'boss-character',worldEntityId:'boss',x:300,y:200}),
  ]));
  const hidden=hidePendingEntrances(snapshot,declaration,['boss']);
  const shown=applyStorySceneAction(hidden,{type:'show',target:'boss'});
  const afterShow=boundSceneActor(shown,'boss')!;
  assert.deepEqual([afterShow.visible,afterShow.stageHidden],[true,undefined]);
  const placed=applyStorySceneAction(hidden,{type:'world-object',target:'boss',mode:'reuse',command:{kind:'place',entity:{
    id:'boss-registered',map:'camp',actor:'boss',characterId:'boss-character',authority:'registered',x:60,y:70}}});
  const afterPlace=boundSceneActor(placed,'boss')!;
  assert.equal(afterPlace.visible,true);
  assert.equal(afterPlace.stageHidden,true,'world-object 只放置物件，不算角色出场');
});

test('pending entrance hiding runs after the unbound-actor pass', () => {
  const enemy=actor('enemy:boss',{actor:'boss',enemyId:'boss-enemy',enemyKey:'boss',x:300,y:200});
  const declaration=stage([member('boss',{actor:'boss',enemyId:'boss-enemy',x:40,y:50,visible:false})]);
  const snapshot=resolveStoryScene(declaration,source([enemy]));
  hideUnboundStageActors(snapshot);
  assert.equal(boundSceneActor(snapshot,'boss')!.stageHidden,false,'点名绑定的敌人不会被 unbound 规则隐藏');
  const hidden=hidePendingEntrances(snapshot,declaration,['boss']);
  const boss=boundSceneActor(hidden,'boss')!;
  assert.deepEqual([boss.visible,boss.stageHidden],[false,true]);
});

test('a party member already hidden by the declaration is not marked stage-hidden', () => {
  const declaration=stage([member('ally',{actor:'ally',memberId:'ally',x:40,y:50,visible:false})]);
  const snapshot=resolveStoryScene(declaration,source([
    actor('member:ally',{actor:'ally',memberId:'ally',x:300,y:200}),
  ]));
  assert.equal(boundSceneActor(snapshot,'ally')!.visible,false,'队员初始显隐按声明');
  assert.equal(boundSceneActor(snapshot,'ally')!.stageHidden,undefined);
  const result=hidePendingEntrances(snapshot,declaration,['ally']);
  assert.equal(boundSceneActor(result,'ally')!.stageHidden,undefined,'已经按声明隐藏的队员不需要再打临时标记');
});

test('a create-mode appearance reusing its world entity clears the pending entrance', () => {
  const declaration=stage([member('boss',{actor:'boss',characterId:'boss-character',worldEntityId:'boss',x:40,y:50,visible:false})]);
  const snapshot=resolveStoryScene(declaration,source([
    actor('entity:boss',{actor:'boss',characterId:'boss-character',worldEntityId:'boss',x:300,y:200}),
  ]));
  const hidden=hidePendingEntrances(snapshot,declaration,['boss']);
  const before=boundSceneActor(hidden,'boss')!;
  const shown=applyStorySceneAction(hidden,{type:'appear',target:'boss',mode:'create',worldEntityId:'boss',x:40,y:50,facing:'south'});
  const after=boundSceneActor(shown,'boss')!;
  assert.equal(after.id,before.id,'带 worldEntityId 的 create 复用地图实例');
  assert.deepEqual([after.visible,after.stageHidden,after.x,after.y],[true,undefined,40,50]);
});

test('town pose overrides only the hero and survives same-map scene changes', () => {
  const snapshot = resolveStoryScene(stage(), source([
    actor('member:ally', { memberId: 'ally' }),
  ]));
  const hero = boundSceneActor(snapshot, 'player')!;
  hero.clip = 'attack-south'; hero.animationProgress = 0.5;
  const changed = applyStorySceneAction(snapshot, { type: 'town-pose', enabled: true });
  assert.equal(boundSceneActor(changed, 'player')!.townPose, true);
  assert.equal(changed.scene.actors.find(actor => actor.id === 'member:ally')!.townPose, undefined);
  assert.equal(boundSceneActor(snapshot, 'player')!.townPose, undefined);
  assert.equal(boundSceneActor(changed, 'player')!.clip, 'attack-south');
  assert.equal(boundSceneActor(changed, 'player')!.animationProgress, 0.5);
  const next = resolveStoryScene(stage(), changed.scene);
  assert.equal(boundSceneActor(next, 'player')!.townPose, true);
  const armed = applyStorySceneAction(next, { type: 'town-pose', enabled: false });
  assert.equal(boundSceneActor(armed, 'player')!.townPose, false);
  const reloaded = resolveStoryScene({ ...stage(), resetActors: true }, armed.scene);
  assert.equal(boundSceneActor(reloaded, 'player')!.townPose, undefined);
});

test('a declared character identity survives binding to a party instance without one', () => {
  const snapshot = resolveStoryScene(stage([
    member('olaf', { actor: 'story-olaf-d48a31ff', memberId: 'story-mercenary-olaf', characterId: 'npc-249', x: 32, y: 48, visible: true }),
  ]), source([
    actor('member:story-mercenary-olaf', { actor: 'mercenary-olaf', memberId: 'story-mercenary-olaf', x: 32, y: 48 }),
    actor('entity:story-character-npc-249', { actor: 'story-olaf-d48a31ff', characterId: 'npc-249', worldEntityId: 'story-character-npc-249', x: 32, y: 48 }),
  ]));
  assert.equal(boundSceneActor(snapshot, 'olaf')?.id, 'member:story-mercenary-olaf');
  assert.equal(snapshot.cast[0]?.memberId, 'story-mercenary-olaf');
  assert.equal(snapshot.cast[0]?.characterId, 'npc-249', '队伍实例没有人物编号时保留声明的人物身份');
  validateStoryStageSnapshot(snapshot);
});

test('an actor with its own character id keeps it over the stage declaration', () => {
  const snapshot = resolveStoryScene(stage([
    member('olaf', { actor: 'olaf', memberId: 'story-mercenary-olaf', characterId: 'npc-249', x: 1, y: 2, visible: true }),
  ]), source([
    actor('member:story-mercenary-olaf', { actor: 'mercenary-olaf', memberId: 'story-mercenary-olaf', characterId: 'npc-other', x: 1, y: 2 }),
  ]));
  assert.equal(snapshot.cast[0]?.characterId, 'npc-other');
});

test('an unnamed actor cannot borrow a declared identity unless it is the same party member', () => {
  const snapshot = stageSnapshot(stage([
    member('olaf', { actor: 'olaf', memberId: 'story-mercenary-olaf', characterId: 'npc-249', x: 1, y: 2, visible: true }),
  ]));
  const bound = snapshot.scene.actors.find(candidate => candidate.id === 'cast:olaf')!;
  bound.id = 'member:story-mercenary-olaf'; bound.ref = { source: 'party', memberId: 'story-mercenary-olaf' }; delete bound.characterId;
  snapshot.bindings = snapshot.bindings.map(([alias, id]) =>
    [alias, id === 'cast:olaf' ? 'member:story-mercenary-olaf' : id] as [string, string]);
  validateStoryStageSnapshot(snapshot);
  const other = structuredClone(snapshot);
  other.scene.actors.find(candidate => candidate.id === 'member:story-mercenary-olaf')!.ref = { source: 'party', memberId: 'another-member' };
  assert.throws(() => validateStoryStageSnapshot(other), /演员身份不一致/);
  const wrongShape = structuredClone(snapshot);
  const wrongActor = wrongShape.scene.actors.find(candidate => candidate.id === 'member:story-mercenary-olaf')!;
  wrongActor.id = 'cast:olaf';
  wrongActor.ref = { source: 'story', runId: 'scene', instanceId: 'cast:olaf' };
  wrongShape.bindings = wrongShape.bindings.map(([alias, id]) =>
    [alias, id === 'member:story-mercenary-olaf' ? 'cast:olaf' : id] as [string, string]);
  assert.throws(() => validateStoryStageSnapshot(wrongShape), /演员身份不一致/);
});

test('a rebuilt unnamed actor does not borrow the declared character id', () => {
  let snapshot = resolveStoryScene(stage([
    member('olaf', { actor: 'olaf', memberId: 'story-mercenary-olaf', characterId: 'npc-249', x: 1, y: 2, visible: true }),
  ]), source([
    actor('member:story-mercenary-olaf', { actor: 'mercenary-olaf', memberId: 'story-mercenary-olaf', x: 1, y: 2 }),
  ]));
  snapshot = applyStorySceneAction(snapshot, { type: 'world-object', target: 'olaf', mode: 'create',
    command: { kind: 'place', entity: { id: 'story-unnamed', map: 'camp', actor: 'olaf', x: 8, y: 9 } } });
  const bound = boundSceneActor(snapshot, 'olaf')!;
  assert.equal(bound.id, 'entity:story-unnamed');
  assert.equal(bound.ref.source === 'party' ? bound.ref.memberId : undefined, undefined);
  assert.equal(snapshot.cast[0]?.characterId, undefined, '重绑到无名实体后不借声明身份');
  validateStoryStageSnapshot(snapshot);
});

test('a place command applies a declared flip and keeps an existing map flip when omitted', () => {
  const existing = actor('entity:eara', { actor: 'eara', flip: true, worldEntityId: 'eara', characterId: 'npc-475' });
  let kept = resolveStoryScene(stage([
    member('eara', { actor: 'eara', characterId: 'npc-475', worldEntityId: 'eara' }),
  ]), source([existing]));
  kept = applyStorySceneAction(kept, { type: 'world-object', target: 'eara', mode: 'reuse',
    command: { kind: 'place', entity: { id: 'eara', map: 'camp', actor: 'eara', characterId: 'npc-475', x: 12, y: 22 } } });
  assert.equal(boundSceneActor(kept, 'eara')!.flip, true, '省略 flip 时保留地图实体已有朝向');

  let placed = resolveStoryScene(stage([
    member('kiyan', { actor: 'lying', characterId: 'npc-505' }),
  ]), source());
  placed = applyStorySceneAction(placed, { type: 'world-object', target: 'kiyan', mode: 'reuse',
    command: { kind: 'place', entity: { id: 'lying-body', map: 'camp', actor: 'lying', characterId: 'npc-505', x: 24, y: 30, flip: true } } });
  assert.equal(boundSceneActor(placed, 'kiyan')!.flip, true, '剧情摆放声明的 flip 要落到演员上');
});
