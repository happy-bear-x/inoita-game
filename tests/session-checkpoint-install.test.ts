import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionCheckpoint } from '../src/domain/session-checkpoint.ts';
import type { Session, SessionState } from '../src/domain/session.ts';

test('install stores a detached snapshot and undefined clears the checkpoint', () => {
  const checkpoint = new SessionCheckpoint<{ marker: number }>();
  const state = { saved: true } as unknown as SessionState;
  const session = {
    hasLivingMember: true,
    capturePersistentState: () => structuredClone(state),
  } as unknown as Session;
  const summary = { mapId: 'forest', mapName: '森林', savedAt: 1_700_000_000_000 };

  assert.equal(checkpoint.capture(session, summary, { marker: 1 }), true);
  assert.deepEqual(checkpoint.summary, summary);
  const peeked = checkpoint.peek()!;
  peeked.world.marker = 2;
  checkpoint.install(peeked);
  peeked.world.marker = 99;
  assert.deepEqual(checkpoint.peek()!.world, { marker: 2 }, 'install 克隆快照，不能和调用方共享');
  assert.deepEqual(checkpoint.peek()!.session, state);

  checkpoint.install(undefined);
  assert.equal(checkpoint.available, false);
  assert.equal(checkpoint.summary, undefined);
  assert.equal(checkpoint.peek(), undefined);
});
