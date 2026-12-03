import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActorRef } from '../src/domain/actor-ref.ts';
import type { SceneActorState, SceneSnapshot } from '../src/domain/scene-snapshot.ts';
import { diffSceneActors } from '../src/domain/scene-delta.ts';

const actor=(id:string,ref:ActorRef,extra:Partial<SceneActorState>={}):SceneActorState=>({
  id,ref,actor:'guard',x:10,y:20,facing:'south',visible:true,...extra,
});
const snapshot=(actors:SceneActorState[]):SceneSnapshot=>({map:'camp',actors});

test('scene deltas follow source refs and report appear, update and remove',()=>{
  const before=snapshot([
    actor('gate',{source:'world',map:'camp',entityId:'gate'},{x:10}),
    actor('ally',{source:'party',memberId:'ally'},{visible:false}),
  ]);
  const after=snapshot([
    actor('gate',{source:'world',map:'camp',entityId:'gate'},{x:30}),
    actor('npc',{source:'world',map:'camp',entityId:'npc'},{x:40}),
  ]);
  const delta=diffSceneActors(before,after);
  assert.deepEqual(delta.changes.map(change=>[change.kind,change.ref]),[
    ['update',{source:'world',map:'camp',entityId:'gate'}],
    ['appear',{source:'world',map:'camp',entityId:'npc'}],
    ['remove',{source:'party',memberId:'ally'}],
  ]);
});

test('scene deltas ignore purely visual fields that are not in the commit contract',()=>{
  const before=snapshot([actor('gate',{source:'world',map:'camp',entityId:'gate'},{clip:'idle-south'})]);
  const after=snapshot([actor('gate',{source:'world',map:'camp',entityId:'gate'},{clip:'walk-east',alpha:.4})]);
  assert.deepEqual(diffSceneActors(before,after).changes,[]);
});

test('scene deltas report a party actor rebound to another world placement',()=>{
  const before=snapshot([actor('ally',{source:'party',memberId:'ally'},{placement:{map:'camp',entityId:'gate'}})]);
  const after=snapshot([actor('ally',{source:'party',memberId:'ally'},{placement:{map:'camp',entityId:'post'}})]);
  const delta=diffSceneActors(before,after);
  assert.deepEqual(delta.changes.map(change=>[change.kind,change.ref]),[
    ['update',{source:'party',memberId:'ally'}],
  ]);
});

test('scene deltas report characterId and authority changes for party actors',()=>{
  for(const patch of [{characterId:'other'},{authority:'npc' as const}]){
    const before=snapshot([actor('ally',{source:'party',memberId:'ally'},{characterId:'original',authority:'story'})]);
    const after=snapshot([actor('ally',{source:'party',memberId:'ally'},{characterId:'original',authority:'story',...patch})]);
    assert.deepEqual(diffSceneActors(before,after).changes.map(change=>change.kind),['update']);
  }
});

test('scene deltas reject duplicate source instances before they reach commit',()=>{
  assert.throws(()=>diffSceneActors(snapshot([]),snapshot([
    actor('one',{source:'world',map:'camp',entityId:'gate'}),
    actor('two',{source:'world',map:'camp',entityId:'gate'}),
  ])),/场景差量演员实例重复/);
});
