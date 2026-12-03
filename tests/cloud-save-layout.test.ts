import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTO_SAVE_SLOT, type SaveSlotRef } from '../src/domain/save-game.ts';
import {
  CLOUD_STATUS_SIZE,
  cloudStatusLine,
  cloudStatusScroll,
  summarizeCloudFailures,
} from '../src/ui/cloud-save-layout.ts';
import { TEXT_COLORS } from '../src/ui/text-style.ts';

test('failure summaries group identical reasons and compress consecutive slots', () => {
  const slots: SaveSlotRef[] = [AUTO_SAVE_SLOT, ...Array.from({ length: 10 }, (_, slot) => slot)];
  const failures = slots.map(slot => ({ slot, reason: '云端存档版本过旧，无法恢复' }));
  assert.equal(summarizeCloudFailures(failures), '自动存档、存档槽 1–10：云端存档版本过旧，无法恢复');
});

test('different reasons keep first-seen order and sort slots inside each group', () => {
  const failures = [
    { slot: 4, reason: '原因乙' },
    { slot: 0, reason: '原因甲' },
    { slot: 2, reason: '原因甲' },
    { slot: 6, reason: '原因乙' },
  ];
  assert.equal(summarizeCloudFailures(failures), '存档槽 5、存档槽 7：原因乙；存档槽 1、存档槽 3：原因甲');
});

test('consecutive slots compress into ranges while gaps stay separate', () => {
  const failures = [0, 1, 2, 5].map(slot => ({ slot, reason: '同一原因' }));
  assert.equal(summarizeCloudFailures(failures), '存档槽 1–3、存档槽 6：同一原因');
});

test('no failures produce no detail text', () => {
  assert.equal(summarizeCloudFailures([]), '');
});

test('the status scroll only grows when the status exceeds the viewport', () => {
  assert.deepEqual(cloudStatusScroll(138, CLOUD_STATUS_SIZE), { extent: 138, top: 0 });
  assert.deepEqual(cloudStatusScroll(138, CLOUD_STATUS_SIZE * 2 + 5), { extent: 138, top: 0 });
  assert.deepEqual(cloudStatusScroll(138, 76), { extent: 156, top: 18 });
  assert.deepEqual(cloudStatusScroll(138, 300), { extent: 380, top: 72 });
});

test('an unavailable cloud service shows the fallback status in danger color', () => {
  const line = cloudStatusLine({ available: false, account: '', loggedIn: false, busy: false });
  assert.equal(line.text, '云存档暂不可用，本机存档不受影响。');
  assert.equal(line.color, TEXT_COLORS.dangerSoft);
});
