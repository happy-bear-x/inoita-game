import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DomAssets } from '../src/ui/dom/assets.ts';
import { DomStatusHud } from '../src/ui/dom/status-hud.ts';
import type { StatusHudSkin } from '../src/domain/status-hud.ts';
import type { StoryPlayerState } from '../src/domain/story-interface.ts';
import type { ActiveCondition } from '../src/domain/combat-conditions.ts';

class Element extends EventTarget {
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  hidden = false; removed = false; src = ''; textContent = '';
  children: Element[] = [];
  attributes = new Map<string, string>();
  classList = { add: (..._names: string[]) => {} };
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name); }
  appendChild(child: Element) { this.children.push(child); return child; }
  remove() { this.removed = true; }
  setPointerCapture() {}
  hasPointerCapture() { return false; }
  releasePointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; }
}
function harness() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => new Element(), createElementNS: () => new Element() } });
  const restore = () => { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document'); };
  return { parent: new Element() as unknown as HTMLElement, restore };
}

test('status icons follow live conditions without waiting for a session notification', async () => {
  const h = harness();
  try {
    const skin = JSON.parse(fs.readFileSync(new URL('../public/content/status-hud.json', import.meta.url), 'utf8')) as StatusHudSkin;
    const assets = new DomAssets({ image: async () => ({ width: 24, height: 24 }), atlas: async url => JSON.parse(fs.readFileSync(new URL(`../public/${url}`, import.meta.url), 'utf8')) });
    const hero = { level: 5, health: 100, maxHealth: 100, mana: 100, maxMana: 100, experience: 0, nextLevelExperience: 50 } as StoryPlayerState;
    let conditions: readonly ActiveCondition[] = [], errors: unknown[] = [];
    const view = new DomStatusHud(h.parent, skin, {
      readPlayer: () => hero, readHero: () => hero,
      subscribe: () => () => {},
      readConditions: () => conditions
    }, error => errors.push(error), assets);
    view.layout({ width: 960, height: 640, insets: { top: 0, right: 0, bottom: 0, left: 0 } });
    view.setVisible(true);
    const playerRoot = (view.element as unknown as Element).children[0];
    const icons = () => playerRoot.children.filter(child =>
      child.style.width === `${skin.buffIcons.size}px` && child.style.height === `${skin.buffIcons.size}px`);
    const buff = (id: string, remainingMs: number): ActiveCondition =>
      ({ kind: 'buff', id, strength: 0, remainingMs, sourceId: 'player', stackCount: 1 }) as ActiveCondition;

    conditions = [buff('aimed-shot', 3000)];
    view.update(10);
    await new Promise(resolve => setTimeout(resolve, 0));
    const icon = icons()[0];
    assert.ok(icon, '限时 Buff 进入图标列表');
    assert.equal(icon.hidden, false, '图标显示');

    conditions = [buff('aimed-shot', 300)];
    view.update(14);
    assert.equal(icon.hidden, true, '剩余时间进入最后 30 帧后按帧闪烁');
    view.update(16);
    assert.equal(icon.hidden, false, '闪烁按帧恢复');

    conditions = [];
    view.update(18);
    assert.equal(icon.hidden, true, 'Buff 过期后图标消失');

    conditions = [buff('spring-mana-cost', 5000)];
    view.update(20);
    const manaIcon = icons()[0];
    assert.ok(manaIcon, '零蓝等不改变血蓝的 Buff 也进入列表');
    assert.equal(manaIcon.hidden, false);
    view.destroy();
    assert.deepEqual(errors, []);
  } finally { h.restore(); }
});
