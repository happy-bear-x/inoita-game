import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActorRef } from '../src/domain/actor-ref.ts';
import type { SceneActorState } from '../src/domain/scene-snapshot.ts';
import { actorInstanceKey, assertUniqueActorInstances, duplicateVisibleActors } from '../src/domain/actor-census.ts';

const actor = (id: string, ref: ActorRef, extra: Partial<SceneActorState> = {}): SceneActorState => ({
  id, ref, actor: 'guard', x: 10, y: 20, facing: 'south', visible: true, ...extra,
});

test('actor identity uses the source instance instead of the shared character number', () => {
  assert.equal(actorInstanceKey(actor('one', {source: 'world', map: 'hall', entityId: 'entity-one'}, {characterId: 'npc-1'})), 'world:entity-one');
  assert.equal(actorInstanceKey(actor('two', {source: 'party', memberId: 'ally'})), 'party|ally');
  assert.equal(actorInstanceKey(actor('three', {source: 'combat', map: 'hall', enemyKey: 'wolf-1'}, {enemyId: 'wolf'})), 'combat|hall||wolf-1');
  assert.equal(actorInstanceKey(actor('four', {source: 'story', runId: 'scene', instanceId: 'four'}, {characterId: 'npc-1'})), 'story|scene|four');
});

test('two different map entities sharing a character number are not duplicates', () => {
  const actors = [
    actor('one', {source: 'world', map: 'hall', entityId: 'entity-one'}, {characterId: 'npc-1'}),
    actor('two', {source: 'world', map: 'hall', entityId: 'entity-two'}, {characterId: 'npc-1'}),
  ];
  assert.equal(duplicateVisibleActors(actors).size, 0);
});

test('the same instance drawn twice is reported, while a hidden copy is not a visual duplicate', () => {
  const actors = [
    actor('one', {source: 'world', map: 'hall', entityId: 'entity-one'}),
    actor('two', {source: 'world', map: 'hall', entityId: 'entity-one'}),
    actor('hidden', {source: 'world', map: 'hall', entityId: 'entity-two'}, {visible: false}),
    actor('hidden-again', {source: 'world', map: 'hall', entityId: 'entity-two'}, {visible: false}),
  ];
  assert.deepEqual([...duplicateVisibleActors(actors).keys()], ['world:entity-one']);
  assert.throws(() => assertUniqueActorInstances(actors, '测试舞台'), /测试舞台演员实例重复.*entity-one/);
});

test('a party instance bound to a world placement duplicates that world copy', () => {
  const actors = [
    actor('ally', {source: 'party', memberId: 'ally'}, {placement: {map: 'hall', entityId: 'entity-one'}}),
    actor('copy', {source: 'world', map: 'hall', entityId: 'entity-one'}),
  ];
  assert.deepEqual([...duplicateVisibleActors(actors).keys()], ['world:entity-one']);
});
