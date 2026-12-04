import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import EventEmitter from 'eventemitter3';

execFileSync(process.execPath, ['tools/patch-phaser.ts']);
const bundle = readFileSync('node_modules/phaser/dist/phaser.esm.js', 'utf8');

type ContainerParent = { exclusive: boolean; onChildDestroyed: () => void; remove: () => void };
type ContainerMethods = {
  removeHandler: (this: ContainerParent, gameObject: EventEmitter) => void;
};

function readRemoveHandler(): ContainerMethods {
  // Phaser 的 dist 使用 CRLF，先统一换行再按源码锚点切片。
  const source = bundle.replace(/\r\n/g, '\n');
  const start = source.indexOf('    removeHandler: function (gameObject)');
  const end = source.indexOf('    /**\n     * Takes a Point-like object', start);
  assert.ok(start >= 0 && end > start, '找不到 removeHandler 源码片段');
  // 片段是对象字面量里的一段方法，包成 `({ ... })` 后可直接求值。
  return runInNewContext(`({${source.slice(start, end)}})`, {
    Events: { DESTROY: 'destroy' },
  }) as ContainerMethods;
}

test('Container.removeHandler unbinds the onChildDestroyed listener addHandler registers', () => {
  const { removeHandler } = readRemoveHandler();
  // `remove` 是 Container 自己的移除方法；缺陷实现正是拿它去解绑销毁监听。
  const parent: ContainerParent = { exclusive: false, onChildDestroyed: () => {}, remove: () => {} };
  const gameObject = new EventEmitter();

  // addHandler 的注册形态，用来复现移除前监听器已在位。
  gameObject.once('destroy', parent.onChildDestroyed, parent);
  assert.equal(gameObject.listenerCount('destroy'), 1);

  removeHandler.call(parent, gameObject);
  assert.equal(gameObject.listenerCount('destroy'), 0);
});

test('runtime patches are idempotent', () => {
  execFileSync(process.execPath, ['tools/patch-phaser.ts']);
  assert.equal(readFileSync('node_modules/phaser/dist/phaser.esm.js', 'utf8'), bundle);
});
