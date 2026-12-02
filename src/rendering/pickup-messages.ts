import type Phaser from 'phaser';
import type { DropReward } from '../domain/drops.ts';
import type { ItemCatalog } from '../domain/items.ts';
import { splitMoney } from '../domain/money.ts';
import { itemNameColor } from '../ui/item-name-color.ts';
import type { DomUi } from '../ui/dom/dom-ui.ts';
import type { PendingAsset } from './scene-assets.ts';

const MESSAGE_LIMIT = 32;
const MESSAGE_SPACING_MS = 120;
/** 多条拾取提示的纵向行距：字号 20，留 4 像素空隙，避免同一时刻的两条文字压在一起。 */
const MESSAGE_ROW_STEP = 24;
/** 上浮距离必须小于行距，否则旧消息上浮后仍会压住刚复用的下一行。 */
const MESSAGE_LIFT = 4;
const units = ['gold', 'silver', 'copper'] as const;
type MoneyUnit = typeof units[number];
const textureKey = (unit: MoneyUnit): string => `pickup-money-${unit}`;

let measureCanvasContext: CanvasRenderingContext2D | null | undefined;

/** 用离屏 2D 画布测算文字宽度，避免插入 DOM 后调用 `getBoundingClientRect()` 强制同步重排布局。 */
function measureTextWidth(text: string, fontSize: number): number {
  if (measureCanvasContext === undefined && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas') as Partial<HTMLCanvasElement>;
    measureCanvasContext = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  }
  if (measureCanvasContext) {
    measureCanvasContext.font = `${fontSize}px sans-serif`;
    return measureCanvasContext.measureText(text).width;
  }
  let width = 0;
  for (let index = 0; index < text.length; index++) {
    width += text.charCodeAt(index) > 0x7f ? fontSize : fontSize * 0.55;
  }
  return width;
}

export function pickupMessageAssets(): PendingAsset[] {
  return units.map(unit => ({ kind: 'image', key: textureKey(unit), file: `assets/ui/items/pickup-money-${unit}.png` }));
}

export interface PickupAnchor { x: number; y: number; headAnchor: { x: number; y: number } }
interface PendingMessage { reward: DropReward; recipientId: string }
interface PooledItemRow {
  kind: 'item';
  dom: HTMLDivElement;
  text: HTMLSpanElement;
}
interface PooledMoneyRow {
  kind: 'money';
  dom: HTMLDivElement;
  parts: Record<MoneyUnit, { text: HTMLSpanElement; icon: HTMLImageElement }>;
}
type PooledRow = PooledItemRow | PooledMoneyRow;
interface ActiveMessage {
  node: PooledRow;
  dom: HTMLDivElement;
  width: number;
  recipientId: string;
  row: number;
  lift: number;
  tween?: Phaser.Tweens.Tween;
  /** 上次写入网页的最终坐标、显隐和画框/缩放；这些都没变时不再碰 DOM。 */
  screenX?: number;
  screenY?: number;
  display?: string;
  frameWidth?: number;
  frameHeight?: number;
  zoom?: number;
}

/** Each pickup follows its recipient and keeps its own native lifetime. */
export class PickupMessages {
  private readonly scene: Phaser.Scene;
  private readonly items: ItemCatalog;
  private readonly anchor: (recipientId: string) => PickupAnchor | undefined;
  private readonly domUi?: DomUi;
  private readonly visible: () => boolean;
  private readonly active = new Set<ActiveMessage>();
  private readonly itemPool: PooledItemRow[] = [];
  private readonly moneyPool: PooledMoneyRow[] = [];
  private readonly pending: PendingMessage[] = [];
  private next?: Phaser.Time.TimerEvent;
  private paused = false;
  private destroyed = false;

  constructor(scene: Phaser.Scene, items: ItemCatalog, options: { anchor: (recipientId: string) => PickupAnchor | undefined; domUi?: DomUi; visible?: () => boolean }) {
    this.scene = scene; this.items = items; this.anchor = options.anchor; this.domUi = options.domUi; this.visible = options.visible ?? (() => true);
    scene.events.on('postupdate', this.update, this);
  }
  enqueue(rewards: readonly DropReward[], recipientId: string): void {
    if (this.destroyed) return;
    for (const reward of rewards) {
      if (this.pending.length + this.active.size >= MESSAGE_LIMIT) break;
      this.pending.push({ reward, recipientId });
    }
    this.startNext();
  }
  setPaused(paused: boolean): void {
    if (this.destroyed || this.paused === paused) return;
    this.paused = paused;
    if (this.next) this.next.paused = paused;
    for (const entry of this.active) {
      const display = paused ? 'none' : 'flex';
      entry.dom.style.display = display; entry.display = display;
      if (paused) entry.tween?.pause(); else entry.tween?.resume();
    }
    if (!paused) this.startNext();
  }
  private startNext(): void {
    if (this.destroyed || this.paused || this.next) return;
    let message: PendingMessage | undefined;
    while ((message = this.pending.shift())) {
      if (!this.anchor(message.recipientId)) continue;
      this.show(message);
      this.next = this.scene.time.delayedCall(MESSAGE_SPACING_MS, () => { this.next = undefined; this.startNext(); });
      break;
    }
  }
  private acquireItemRow(layer: HTMLElement): PooledItemRow {
    const pooled = this.itemPool.pop();
    if (pooled) {
      pooled.dom.className = 'dom-pickup';
      layer.appendChild(pooled.dom);
      return pooled;
    }
    const dom = document.createElement('div');
    dom.className = 'dom-pickup';
    Object.assign(dom.style, {
      position: 'absolute', left: '0', top: '0', display: 'flex', alignItems: 'center',
      lineHeight: '1', whiteSpace: 'nowrap', pointerEvents: 'none',
      color: '#ffffff', textShadow: '0 1px 2px rgba(0,0,0,.7)',
    });
    const text = document.createElement('span');
    dom.appendChild(text);
    layer.appendChild(dom);
    return { kind: 'item', dom, text };
  }
  private acquireMoneyRow(layer: HTMLElement): PooledMoneyRow {
    const pooled = this.moneyPool.pop();
    if (pooled) {
      pooled.dom.className = 'dom-pickup';
      for (const key of units) {
        pooled.parts[key].text.remove();
        pooled.parts[key].icon.remove();
      }
      layer.appendChild(pooled.dom);
      return pooled;
    }
    const dom = document.createElement('div');
    dom.className = 'dom-pickup';
    Object.assign(dom.style, {
      position: 'absolute', left: '0', top: '0', display: 'flex', alignItems: 'center',
      lineHeight: '1', whiteSpace: 'nowrap', pointerEvents: 'none',
      color: '#ffffff', textShadow: '0 1px 2px rgba(0,0,0,.7)',
    });
    const makePart = (unit: MoneyUnit) => {
      const text = document.createElement('span');
      const icon = document.createElement('img');
      icon.src = `./assets/ui/items/pickup-money-${unit}.png`;
      icon.alt = '';
      icon.decoding = 'async';
      return { text, icon };
    };
    const parts: Record<MoneyUnit, { text: HTMLSpanElement; icon: HTMLImageElement }> = {
      gold: makePart('gold'),
      silver: makePart('silver'),
      copper: makePart('copper'),
    };
    layer.appendChild(dom);
    return { kind: 'money', dom, parts };
  }
  private show({ reward, recipientId }: PendingMessage): void {
    const occupied = new Set([...this.active].map(entry => entry.row));
    let row = 0; while (occupied.has(row)) row++;
    if (!this.domUi) return;
    const layer = this.domUi.layer('world');
    if (!layer) return;
    const unit = this.domUi.storyUnit(this.scene.cameras.main);
    const gap = 4 * unit;
    const fontSize = 20 * unit;
    let node: PooledRow;
    let width = 0;
    if (reward.kind === 'money') {
      const moneyRow = this.acquireMoneyRow(layer);
      moneyRow.dom.style.gap = `${gap}px`;
      moneyRow.dom.style.fontSize = `${fontSize}px`;
      const amount = splitMoney(reward.amount);
      const iconWidth = Math.max(8, 16 * unit);
      let childCount = 0;
      for (const key of units) {
        if (!amount[key]) continue;
        const part = moneyRow.parts[key];
        const label = String(amount[key]);
        part.text.textContent = label;
        part.icon.style.cssText = `width:${iconWidth}px;height:auto;image-rendering:pixelated`;
        moneyRow.dom.append(part.text, part.icon);
        width += measureTextWidth(label, fontSize) + gap + iconWidth;
        if (childCount > 0) width += gap;
        childCount++;
      }
      node = moneyRow;
    } else {
      const itemRow = this.acquireItemRow(layer);
      itemRow.dom.style.gap = `${gap}px`;
      itemRow.dom.style.fontSize = `${fontSize}px`;
      const name = this.items.items[reward.item].name;
      itemRow.text.textContent = name;
      itemRow.text.style.color = itemNameColor(reward.roll?.rarity) ?? '';
      width = measureTextWidth(name, fontSize);
      node = itemRow;
    }
    const entry: ActiveMessage = { node, dom: node.dom, width: Math.max(8, Math.ceil(width)), recipientId, row, lift: 0 };
    this.active.add(entry); this.position(entry);
    entry.tween = this.scene.tweens.add({
      targets: entry, lift: MESSAGE_LIFT, delay: 1440, duration: 960, ease: 'Linear',
      onComplete: () => this.remove(entry)
    });
  }
  private position(entry: ActiveMessage): void {
    const anchor = this.anchor(entry.recipientId);
    if (!anchor) { this.remove(entry); return; }
    if (!this.domUi) return;
    const camera = this.scene.cameras.main, point = this.domUi.worldToScreen(camera, anchor.x, anchor.y + anchor.headAnchor.y);
    const zoom = camera.zoom, unit = this.domUi.storyUnit(camera), frame = this.domUi.frameSize(camera);
    const width = entry.width;
    const right = point.x + anchor.headAnchor.x * zoom + 20 * zoom;
    const x = right + width > frame.width - 8 ? point.x - anchor.headAnchor.x * zoom - 20 * zoom - width : right;
    const y = point.y + (entry.row * MESSAGE_ROW_STEP - 37 - entry.lift) * unit;
    const display = this.visible() ? 'flex' : 'none';
    // 投影每帧都算；最终坐标、显隐、画框和缩放都没变时，省掉字符串和两项样式写入。
    if (entry.screenX === x && entry.screenY === y && entry.display === display && entry.zoom === zoom
      && entry.frameWidth === frame.width && entry.frameHeight === frame.height) return;
    entry.screenX = x; entry.screenY = y; entry.display = display; entry.zoom = zoom;
    entry.frameWidth = frame.width; entry.frameHeight = frame.height;
    entry.dom.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    entry.dom.style.display = display;
  }
  private update(): void { for (const entry of this.active) this.position(entry); }
  private remove(entry: ActiveMessage): void {
    if (!this.active.delete(entry)) return;
    entry.tween?.remove();
    entry.dom.remove();
    const pooledCount = this.itemPool.length + this.moneyPool.length;
    if (this.destroyed || pooledCount >= MESSAGE_LIMIT) return;
    if (entry.node.kind === 'item') this.itemPool.push(entry.node);
    else this.moneyPool.push(entry.node);
  }
  clear(): void {
    if (this.destroyed) return;
    this.next?.remove(false); this.next = undefined; this.pending.length = 0;
    for (const entry of [...this.active]) this.remove(entry);
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true; this.next?.remove(false); this.next = undefined; this.pending.length = 0;
    this.scene.events.off('postupdate', this.update, this);
    for (const entry of [...this.active]) this.remove(entry);
    this.itemPool.length = 0;
    this.moneyPool.length = 0;
  }
}
