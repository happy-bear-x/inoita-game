import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { EventEmitter } from 'node:events';
import { CONTROL_PARTS, type ControlSkin } from '../src/domain/control-skin.ts';
import {
  CONTROL_LAYOUT_STORAGE_KEY, ControlLayoutPreferences, resolveControlLayout, type StorageLike
} from '../src/ui/control-layout.ts';
import type { UiNode } from '../src/ui/dom/node.ts';
import { domAssets } from '../src/ui/dom/assets.ts';
import { ControlLayoutEditor } from '../src/ui/panels/control-layout-editor.ts';
import { controlViewport } from '../src/ui/viewport.ts';
import { installMenuDom, domEvent } from './support/menu-dom.ts';

after(installMenuDom());

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

test('dragging a scaled control keeps its scale and stays inside the viewport', t => {
  t.mock.method(domAssets, 'acquire', async (file: string) => ({
    source: { url: file, width: 32, height: 32, frame: { x: 0, y: 0, width: 32, height: 32 } },
    release() {}
  }));
  const storage = new MemoryStorage();
  storage.setItem(CONTROL_LAYOUT_STORAGE_KEY,
    JSON.stringify({ version: 2, positions: { 'slot-0': { x: .5, y: .5, scale: 2 } } }));
  const preferences = new ControlLayoutPreferences(storage);
  const scene = {
    events: new EventEmitter(),
    game: { events: new EventEmitter() },
    scale: Object.assign(new EventEmitter(), { width: 1024, height: 640 })
  } as never;
  const skin = Object.fromEntries(CONTROL_PARTS.map(part => [part, `${part}.png`])) as ControlSkin;
  const editor = new ControlLayoutEditor(scene, preferences, skin,
    { close: 'close.png', 'close-pressed': 'close-pressed.png' }, () => {});
  try {
    editor.open([]);
    const node = (editor as unknown as { canvas: { root: { list: UiNode[] } } }).canvas.root.list
      .find(value => value.getData('controlId') === 'slot-0')!;
    assert.equal(node.scaleX, 2, '按钮保持放大倍数');
    const bounds = node.getWorldTransformMatrix();
    const send = (name: string, x: number, isDown: boolean) =>
      domEvent(node.element, name, { id: 1, x, y: bounds.ty, isDown });
    send('pointerdown', bounds.tx, true);
    send('pointermove', bounds.tx + 600, true);
    send('pointermove', bounds.tx + 2000, true);
    assert.equal(node.scaleX, 2, '拖动过程中不把放大倍数算回 1 倍');
    assert.ok(node.x + node.width * node.scaleX / 2 <= 1024 + .5,
      `放大后的按钮不能拖出屏幕: ${node.x}`);
    send('pointerup', bounds.tx + 2000, false);
    const saved = preferences.snapshot()['slot-0']!;
    assert.equal(saved.scale, 2, '松手落盘保留放大倍数');
    const placement = resolveControlLayout(controlViewport(), preferences.snapshot())['slot-0'];
    assert.ok(Math.abs(placement.x - node.x) < .5, '松手后的位置与拖动中一致，不突然弹回');
    assert.ok(placement.x + placement.width / 2 <= 1024 + .5);
  } finally {
    editor.destroy();
  }
});
