import assert from 'node:assert/strict';
import fs from 'node:fs';

export function atlasImageSize(file: string | URL): { w: number; h: number } {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', `不是 WebP：${String(file)}`);
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', `不是 WebP：${String(file)}`);
  assert.equal(bytes.toString('ascii', 12, 16), 'VP8L', `图集页必须是无损 WebP：${String(file)}`);
  assert.equal(bytes[20], 0x2f, `无损 WebP 签名错误：${String(file)}`);
  const bits = bytes.readUInt32LE(21);
  return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
}
