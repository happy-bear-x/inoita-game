import { updateEquipmentLock } from '../slot-frame.ts';
import type { UiImage, UiNode } from '../dom/node.ts';
import type { Session } from '../../domain/session.ts';
import type { ItemInstance } from '../../domain/items.ts';
import type { ShopCatalog, Storefront } from '../../domain/shop.ts';
import { moneyText, splitMoney } from '../../domain/money.ts';
import { NumberPrompt } from '../number-prompt.ts';
import { itemDescriptionBody } from '../item-detail-lines.ts';
import { SHOP_DESCRIPTION_PRICE_RESERVE, tradeLayout, tradeMessageLayout, tradeMessageScrollLayout, type ShopLayout } from '../shop-layout.ts';
import { TEXT_COLORS } from '../text-style.ts';
import { BAG_DESCRIPTION_WIDTH, DESCRIPTION_PANEL, descriptionPanel, descriptionActionLayout } from '../bag-layout.ts';
import type { PlaceModal } from './modal-placement.ts';
import { descriptionTitleOverflow, drawDescriptionClose, drawDescriptionPanel, drawDescriptionRows, drawDescriptionTitle } from './description-panel.ts';
import { measureWrappedTextHeight } from './description-text.ts';
import { drawPopupPanel } from './popup-panel.ts';
import type { MenuTextSpec, MenuTextWriter } from '../dom/menu-text.ts';
import type { UiSurface, ScrollArea } from '../widgets.ts';

export interface ShopTextTarget {
  scroll(name: string, x: number, y: number, width: number, height: number, surface?: UiSurface): ScrollArea;
  setText(key: string, text: string): void;
  refresh(): void;
  updateDescription?(draw: () => void): void;
  updateModal?(draw: () => void): void;
  updatePage?(): void;
  runTrade?(action: () => void): void;
}

export type ShopTradeSelection = {
  kind: 'buy' | 'sell';
  id: string;
  step: 'description' | 'quantity' | 'confirm' | 'notice';
  quantity: number;
  error?: string;
};

export const QUANTITY_HOLD = { delayMs: 350, intervalMs: 80 } as const;
export const MONEY_UNITS = ['gold', 'silver', 'copper'] as const;
export const AREA_COLOR = TEXT_COLORS.primary;

export function addShopTextSpec(
  target: MenuTextSpec[],
  key: string,
  text: string,
  x: number,
  y: number,
  size: number,
  color?: string,
  anchorX = 0,
  anchorY = 0,
  style: Partial<MenuTextSpec['style']> = {},
  extras: Pick<MenuTextSpec, 'scroll' | 'clip'> = {},
): void {
  target.push({ key, text, x, y, style: { size, color, anchorX, anchorY, ...style }, ...extras });
}

export function drawMoneyCounters(
  v: UiSurface,
  assets: Record<string, string>,
  moneyLayout: ShopLayout['money'],
  amount: number,
  x: number,
  y: number,
  prefix: string,
  target: MenuTextSpec[],
): UiImage[] {
  const { stride, coin, digit, color } = moneyLayout;
  const value = splitMoney(amount);
  const icons: UiImage[] = [];
  MONEY_UNITS.forEach((unit, index) => {
    icons.push(v.image(assets[unit], x + index * stride, y, coin.width, coin.height));
    addShopTextSpec(target, `${prefix}-${unit}`, String(value[unit]), x + index * stride + digit.x, y + digit.y, 21, color);
  });
  return icons;
}

export interface ShopTradeModalHost {
  readonly store: Storefront;
  readonly session: Session;
  readonly catalog: ShopCatalog;
  readonly frames: Record<string, string>;
  readonly viewedMember: () => { classId: string; level: number } | undefined;
  readonly classNames?: Record<string, string>;
  readonly layout: ShopLayout;
  readonly cleaning: boolean;
  readonly incrementalDescription: boolean;
  readonly view?: UiSurface;
  readonly text?: ShopTextTarget;
  readonly placeModal?: PlaceModal;
  readonly selectionButtons: Map<string, UiNode>;
  selection?: ShopTradeSelection;
  detailText: MenuTextSpec[];
  modalText: MenuTextSpec[];
  scrollAt(surface: UiSurface, name: string, x: number, y: number, width: number, height: number): ScrollArea;
  changed(): void;
  cancel(): void;
  beginTrade(): void;
  maximum(kind: 'buy' | 'sell'): number;
  price(selection: ShopTradeSelection): number;
  refreshDescription(): boolean;
  refreshModal(): boolean;
  refreshCleanup(): void;
  updateAfterTrade(): boolean;
}

export class ShopTradeModalController {
  quantityButtons?: { minus: UiNode; plus: UiNode };
  private readonly numberPrompt = new NumberPrompt();
  private readonly host: ShopTradeModalHost;

  constructor(host: ShopTradeModalHost) {
    this.host = host;
  }

  get prompting(): boolean {
    return this.numberPrompt.active;
  }

  closePrompt(): void {
    this.numberPrompt.close();
  }

  renderDescription(v: UiSurface, selection: ShopTradeSelection): void {
    const h = this.host;
    const offer = selection.kind === 'buy' ? h.store.offers.find(item => item.id === selection.id && !item.sold) : undefined;
    const entry: ItemInstance | undefined = selection.kind === 'buy' ? offer?.instance : h.session.bag.get(selection.id);
    if (!entry) { h.selection = undefined; return; }
    const item = h.session.bag.catalog.items[entry.item];
    const covered = selection.kind === 'buy' ? h.layout.bagFrame : h.layout.leftFrame;
    const panel = descriptionPanel(selection.kind === 'buy' ? BAG_DESCRIPTION_WIDTH : covered.width);
    const left = covered.x;
    const top = panel.y;
    v.rect(left, top, panel.width, DESCRIPTION_PANEL.height, 0x000000, 0).setInteractive();
    drawDescriptionPanel(v, h.frames, left, top, panel.width, DESCRIPTION_PANEL.height);
    const member = h.viewedMember();
    const body = itemDescriptionBody({
      item,
      entry,
      numbers: h.store.characterStats.equipment[entry.item],
      catalog: h.store.characterStats,
      grades: h.catalog.grades,
      member,
      classNames: h.classNames,
      gemNames: entry.gems.map(id => h.session.bag.catalog.items[id]?.name),
      skill: entry.skill ? h.session.bag.catalog.skillDescriptions?.[entry.skill] : undefined,
      concealed: offer?.concealed,
    });
    const writer: MenuTextWriter = { add: spec => h.detailText.push(spec) };
    drawDescriptionTitle(body.title, left, top, panel.width, body.color, { writer, keyPrefix: 'shop-detail-title' });
    const ownEquipment = selection.kind === 'sell' && !!item.equipment;
    const actions: { label: string; run: () => void; disabled?: boolean }[] = [];
    if (!h.cleaning) {
      actions.push({ label: selection.kind === 'buy' ? '购买' : '出售', run: () => h.beginTrade(), disabled: selection.kind === 'sell' && !!entry.locked });
    }
    if (ownEquipment) {
      actions.push({
        label: entry.locked ? '解锁' : '上锁',
        run: () => {
          if (!h.text?.runTrade) {
            h.session.bag.setLocked(entry.id, !entry.locked);
            if (h.cleaning) h.selection = undefined;
            h.changed();
            return;
          }
          h.text.runTrade(() => h.session.bag.setLocked(entry.id, !entry.locked));
          if (h.cleaning) { h.refreshCleanup(); return; }
          const button = h.selectionButtons.get(`sell:${entry.id}`);
          const current = h.session.bag.get(entry.id);
          if (button && current && h.view) updateEquipmentLock(h.view, button, !!current.locked);
          if (!h.refreshDescription()) h.changed();
        },
      });
    }
    const actionLayout = descriptionActionLayout(panel.width, actions.length, { reserveBottom: SHOP_DESCRIPTION_PRICE_RESERVE });
    const titleOverflow = descriptionTitleOverflow(v, body.title, panel.width, panel.title.y, panel.scroll.y, actionLayout.scrollHeight);
    const scrollTop = top + panel.scroll.y + titleOverflow;
    const detailHeight = Math.max(60, actionLayout.scrollHeight - titleOverflow);
    const detail = h.scrollAt(v, 'shop-detail', left + panel.scroll.x, scrollTop, panel.scroll.width, detailHeight);
    detail.onScroll = () => h.text?.refresh();
    const contentHeight = drawDescriptionRows(v, body.rows, panel.scroll.width, {
      writer,
      keyPrefix: 'shop-detail-row',
      x: left + panel.scroll.x,
      y: scrollTop,
      scroll: 'shop-detail',
      clip: { top: scrollTop, bottom: scrollTop + detailHeight },
    });
    detail.setHeight(contentHeight);
    drawDescriptionClose(v, h.frames, panel, left, top, () => h.cancel());
    const priceY = scrollTop + detailHeight + 2;
    const priceX = left + panel.scroll.x;
    const coinX = priceX + 46;
    const coinValue = splitMoney(h.price(selection));
    const { stride, coin, digit, color } = h.layout.money;
    addShopTextSpec(h.detailText, 'shop-detail-price-label', '价格', priceX, priceY + 20, 18, AREA_COLOR, 0, .5);
    MONEY_UNITS.forEach((unit, index) => {
      v.image(h.catalog.assets[unit], coinX + index * stride, priceY, coin.width, coin.height);
      addShopTextSpec(h.detailText, `shop-detail-price-${unit}`, String(coinValue[unit]), coinX + index * stride + digit.x, priceY + digit.y, 21, color);
    });
    actions.forEach((action, index) => {
      const r = actionLayout.buttons[index]!;
      v.button('', left + r.x, top + r.y, r.width, r.height, action.run, { disabled: action.disabled }).setData('label', action.label);
      addShopTextSpec(h.detailText, `shop-detail-action-${index}`, action.label, left + r.x + r.width / 2, top + r.y + r.height / 2, Math.min(22, r.height * .42), undefined, .5, .5);
    });
  }

  renderModal(v: UiSurface): void {
    const h = this.host;
    h.modalText = [];
    const selection = h.selection!;
    const offer = selection.kind === 'buy' ? h.store.offers.find(item => item.id === selection.id && !item.sold) : undefined;
    const entry: ItemInstance | undefined = selection.kind === 'buy' ? offer?.instance : h.session.bag.get(selection.id);
    if (!entry) { h.selection = undefined; return; }
    const item = h.session.bag.catalog.items[entry.item];
    const buying = selection.kind === 'buy';
    const verb = buying ? '购买' : '出售';
    v.visible(true);
    if (selection.step === 'notice') {
      this.renderBox(v, ['此物品无法出售'], () => h.cancel(), { cancel: false });
      return;
    }
    const total = h.price(selection) * selection.quantity;
    if (selection.step === 'quantity') {
      this.renderQuantity(v, selection, total, item.icon);
      return;
    }
    const insufficient = buying && h.session.money < total;
    this.renderBox(
      v,
      [`确定${verb} ${item.name}${selection.quantity > 1 ? ` × ${selection.quantity}` : ''}？`, selection.error ?? (insufficient ? '金币不足' : undefined)],
      () => {
        if (h.selection !== selection) return;
        h.selection = undefined;
        let failed = true;
        try {
          const trade = () => {
            if (buying) h.store.buy(selection.id, selection.quantity);
            else h.store.sell(selection.id, selection.quantity);
          };
          if (h.incrementalDescription && h.text?.runTrade) h.text.runTrade(trade); else trade();
          failed = false;
        } catch (error) {
          selection.error = (error as Error).message;
          h.selection = selection;
        }
        if (failed) {
          if (!h.incrementalDescription || !h.refreshModal()) h.changed();
        } else if (h.incrementalDescription && !h.updateAfterTrade()) {
          h.changed();
        }
      },
      { total, disabled: insufficient },
    );
  }

  renderBox(
    v: UiSurface,
    lines: (string | undefined)[],
    confirm: () => void,
    { total = 0, disabled = false, cancel = true }: { total?: number; disabled?: boolean; cancel?: boolean } = {},
  ): void {
    const h = this.host;
    const shown = (lines.filter(Boolean) as string[]).map(value => {
      const question = value.includes('？');
      return { value, size: question ? 26 : 22, color: question ? undefined : '#e9a08a' };
    });
    const heights = shown.map(line => measureWrappedTextHeight(v, line.value, 410, line.size, line.color ?? '#ffffff'));
    const contentHeight = heights.reduce((sum, height) => sum + height, 0) + Math.max(0, shown.length - 1) * 3;
    const bodyCapacity = total > 0 ? 162 : 200;
    const scrollLayout = contentHeight > bodyCapacity ? tradeMessageScrollLayout(contentHeight, total > 0) : undefined;
    const box = scrollLayout ?? tradeMessageLayout(shown.length, total > 0, contentHeight);
    const { button } = box;
    h.placeModal?.(box.width, box.height);
    drawPopupPanel(v, h.frames, box.width, box.height);
    if (scrollLayout) {
      const scroll = h.scrollAt(v, 'shop-confirm', scrollLayout.body.x, scrollLayout.body.y, scrollLayout.body.width, scrollLayout.body.height);
      scroll.setHeight(contentHeight);
      scroll.scrollTop = 0;
      let y = scrollLayout.body.y;
      shown.forEach((line, index) => {
        h.modalText.push({
          key: `shop-confirm-line-${index}`,
          text: line.value,
          x: scrollLayout.text.x,
          y,
          style: { size: line.size, color: line.color, anchorX: .5, anchorY: 0, width: 410, align: 'center', wrap: 'word' },
          scroll: 'shop-confirm',
          clip: { top: scrollLayout.body.y, bottom: scrollLayout.body.y + scrollLayout.body.height },
        });
        y += heights[index]! + 3;
      });
    } else {
      let y = box.text.y;
      shown.forEach((line, index) => {
        addShopTextSpec(h.modalText, `shop-confirm-line-${index}`, line.value, box.text.x, y, line.size, line.color, .5, 0, { width: 410, align: 'center', wrap: 'word' });
        y += heights[index]! + 3;
      });
    }
    if (total) {
      v.textPlate(h.catalog.assets['text-plate-left'], h.catalog.assets['text-plate-right'], box.textPlate.x, box.textPlate.y, box.textPlate.width);
      drawMoneyCounters(v, h.catalog.assets, h.layout.money, total, box.money.x, box.money.y, 'shop-confirm-money', h.modalText);
    }
    if (cancel) {
      v.button('', button.right, button.y, button.width, button.height, () => h.cancel()).setData('label', '取消');
      addShopTextSpec(h.modalText, 'shop-confirm-cancel', '取消', button.right + button.width / 2, button.y + button.height / 2, Math.min(22, button.height * .42), undefined, .5, .5);
    }
    const confirmX = cancel ? button.left : (box.width - button.width) / 2;
    v.button('', confirmX, button.y, button.width, button.height, confirm, { disabled }).setData('label', '确定');
    addShopTextSpec(h.modalText, 'shop-confirm-accept', '确定', confirmX + button.width / 2, button.y + button.height / 2, Math.min(22, button.height * .42), undefined, .5, .5);
  }

  private renderQuantity(v: UiSurface, selection: ShopTradeSelection, total: number, icon: string): void {
    const h = this.host;
    const box = tradeLayout.quantity;
    const { field, step, button } = box;
    const maximum = h.maximum(selection.kind);
    h.placeModal?.(box.width, box.height);
    drawPopupPanel(v, h.frames, box.width, box.height);
    v.image(icon, box.icon.x, box.icon.y, box.icon.size, box.icon.size);
    const minus = v.button('', field.x, field.y, step.width, step.height, () => this.stepQuantity(-1),
      { image: h.catalog.assets['count-left'], pressed: h.catalog.assets['count-left-pressed'], disabled: selection.quantity <= 1, hold: QUANTITY_HOLD });
    const plus = v.button('', field.x + step.right, field.y, step.width, step.height, () => this.stepQuantity(1),
      { image: h.catalog.assets['count-right'], pressed: h.catalog.assets['count-right-pressed'], disabled: selection.quantity >= maximum, hold: QUANTITY_HOLD });
    addShopTextSpec(h.modalText, 'shop-quantity-count', String(selection.quantity), box.count.x + box.count.width / 2, box.count.y + box.count.height / 2, 30, box.count.color, .5, .5, { width: box.count.width, align: 'center' });
    v.button('', box.count.x, box.count.y, box.count.width, box.count.height, () => this.beginQuantityInput(selection), { bare: true }).setData('label', '输入数量');
    v.textPlate(h.catalog.assets['text-plate-left'], h.catalog.assets['text-plate-right'], box.textPlate.x, box.textPlate.y, box.textPlate.width);
    this.quantityButtons = { minus, plus };
    drawMoneyCounters(v, h.catalog.assets, h.layout.money, total, box.money.x, box.money.y, 'shop-quantity-money', h.modalText);
    this.syncQuantity();
    v.button('', button.left, button.y, button.width, button.height, () => {
      selection.step = 'confirm';
      if (!h.incrementalDescription || !h.refreshModal()) h.changed();
    }).setData('label', '确定');
    addShopTextSpec(h.modalText, 'shop-quantity-confirm', '确定', button.left + button.width / 2, button.y + button.height / 2, Math.min(22, button.height * .42), undefined, .5, .5);
    v.button('', button.right, button.y, button.width, button.height, () => h.cancel()).setData('label', '取消');
    addShopTextSpec(h.modalText, 'shop-quantity-cancel', '取消', button.right + button.width / 2, button.y + button.height / 2, Math.min(22, button.height * .42), undefined, .5, .5);
  }

  private stepQuantity(delta: number): void {
    const h = this.host;
    const selection = h.selection;
    if (!selection) return;
    const next = Math.min(h.maximum(selection.kind), Math.max(1, selection.quantity + delta));
    if (next === selection.quantity) return;
    selection.quantity = next;
    this.syncQuantity();
  }

  private beginQuantityInput(selection: ShopTradeSelection): void {
    const h = this.host;
    this.quantityButtons?.minus.cancelPress();
    this.quantityButtons?.plus.cancelPress();
    if (h.selection !== selection) return;
    const buying = selection.kind === 'buy';
    const maximum = h.maximum(selection.kind);
    const price = h.price(selection);
    this.numberPrompt.show({
      scale: () => h.view?.root.getWorldTransformMatrix().scaleX ?? 1,
      title: buying ? '购买数量' : '出售数量',
      hint: buying
        ? (maximum < 1 ? '当前金币不足' : `单价 ${moneyText(price)} · 当前金币 ${moneyText(h.session.money)} · 最多 ${maximum} 件`)
        : `最多可卖 ${maximum} 件`,
      initial: selection.quantity,
      minimum: 1,
      maximum,
      overMessage: limit => buying ? (limit < 1 ? '金币不足' : `金币不足，最多可买 ${limit} 件`) : `最多只能卖 ${limit} 件`,
      onConfirm: value => {
        if (h.selection !== selection) return;
        selection.quantity = value;
        this.syncQuantity();
      },
      onCancel: () => {},
    });
  }

  private syncQuantity(): void {
    const h = this.host;
    const selection = h.selection;
    const buttons = this.quantityButtons;
    if (!selection || !buttons) return;
    const quantity = selection.quantity;
    const maximum = h.maximum(selection.kind);
    const value = splitMoney(h.price(selection) * quantity);
    h.text?.setText('shop-quantity-count', String(quantity));
    MONEY_UNITS.forEach(unit => h.text?.setText(`shop-quantity-money-${unit}`, String(value[unit])));
    this.enableButton(buttons.minus, quantity > 1);
    this.enableButton(buttons.plus, quantity < maximum);
  }

  private enableButton(button: UiNode, enabled: boolean): void {
    (button.getData('setEnabled') as ((value: boolean) => void) | undefined)?.(enabled);
  }
}
