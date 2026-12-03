import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActorRef } from '../src/domain/actor-ref.ts';
import { actorRefKey } from '../src/domain/actor-ref.ts';
import { actorWorldPlacement, type SceneActorState, type SceneSnapshot } from '../src/domain/scene-snapshot.ts';
import { assertScenePlan, planScene } from '../src/domain/scene-plan.ts';

const actor=(id:string,ref:ActorRef,extra:Partial<SceneActorState>={}):SceneActorState=>({
  id,ref,actor:'guard',x:10,y:20,facing:'south',visible:true,...extra,
});
const snapshot=(actors:SceneActorState[]):SceneSnapshot=>({map:'camp',actors});

test('actor references carry their scope instead of using a global id',()=>{
  const left=actorRefKey({source:'world',map:'camp',entityId:'gate'});
  const right=actorRefKey({source:'world',map:'other',entityId:'gate'});
  assert.notEqual(left,right);
  assert.equal(left,'world|camp|gate');
});

test('party identity stays separate from its world write-back target',()=>{
  const ally=actor('olaf',{source:'party',memberId:'story-mercenary-olaf'},{placement:{map:'camp',entityId:'story-character-npc-249'}});
  assert.equal(actorRefKey(ally.ref),'party|story-mercenary-olaf');
  assert.deepEqual(actorWorldPlacement(ally),{map:'camp',entityId:'story-character-npc-249'});
});

test('the scene plan rejects two visible actors for one source instance',()=>{
  const plan=planScene(snapshot([
    actor('first',{source:'world',map:'camp',entityId:'gate'}),
    actor('second',{source:'world',map:'camp',entityId:'gate'}),
  ]));
  assert.equal(plan.visible.get('world|camp|gate')?.length,2);
  assert.throws(()=>assertScenePlan(plan),/场景计划演员实例重复.*world\|camp\|gate/);
});

test('hidden copies stay out of the visible plan and actor aliases stay separate',()=>{
  const plan=planScene(snapshot([
    actor('first',{source:'world',map:'camp',entityId:'gate'}),
    actor('hidden',{source:'world',map:'camp',entityId:'gate'},{visible:false}),
  ]),[['gate','first']]);
  assert.equal(plan.visible.get('world|camp|gate')?.length,1);
  assert.deepEqual(plan.actors.find(entry=>entry.actorId==='first')?.aliases,['gate']);
  assert.doesNotThrow(()=>assertScenePlan(plan));
});

test('two aliases cannot point at the same plan actor',()=>{
  const plan=planScene(snapshot([actor('first',{source:'world',map:'camp',entityId:'gate'})]),[['one','first'],['two','first']]);
  assert.throws(()=>assertScenePlan(plan),/场景计划演员重复绑定/);
});
