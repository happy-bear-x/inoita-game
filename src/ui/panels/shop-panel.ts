import { updateEquipmentLock } from '../slot-frame.ts';
import { drawBagRail } from './bag-rail.ts';
import type { UiImage, UiNode } from '../dom/node.ts';
import type { Session } from '../../domain/session.ts';
import type { ItemInstance } from '../../domain/items.ts';
import type { ShopCatalog, Storefront, EquipmentSaleQuote } from '../../domain/shop.ts';
import { moneyText, splitMoney } from '../../domain/money.ts';
import { INVENTORY_COLUMNS, INVENTORY_LABELS, INVENTORY_MIN_ROWS, INVENTORY_SIDE_FILTERS, matchesFilter, type InventoryFilter } from '../../domain/inventory.ts';
import { cleanupLayout, shopLayout, type ShopLayout } from '../shop-layout.ts';
import { TEXT_COLORS } from '../text-style.ts';
import { BAG_DESCRIPTION_WIDTH, descriptionPanel, SIDE_FILTER_TEXT_SIZE } from '../bag-layout.ts';
import type { PlaceModal } from './modal-placement.ts';
import type { MenuTextSpec, MenuTextWriter } from '../dom/menu-text.ts';
import type { UiSurface, ScrollArea } from '../widgets.ts';
import { AREA_COLOR, MONEY_UNITS, QUANTITY_HOLD, ShopTradeModalController, addShopTextSpec, drawMoneyCounters, type ShopTextTarget, type ShopTradeSelection } from './shop-trade-modal.ts';

const SHELF_COLUMNS = INVENTORY_COLUMNS;
const SHELF_ROWS = INVENTORY_MIN_ROWS;
const SHELF_SLOTS = SHELF_COLUMNS * SHELF_ROWS;
const BATCH_BAR = { offsetY: -44, height: 40, toggleWidth: 150, actionOffsetX: 158, cleanupWidth: 200 } as const;
const CLEANUP_RARITIES = [
  { name: '白装', color: '#ffffff' },
  { name: '绿装', color: '#4eff00' },
  { name: '蓝装', color: '#00b4ff' },
  { name: '黄装', color: '#ffe600' },
  { name: '紫装', color: '#b977ff' },
] as const;

export class ShopPanel {
  private selection?: ShopTradeSelection;
  private batch = false;
  private cleaning = false;
  private cleanupLevel = 0;
  private cleanupRarities = new Set<number>([0]);
  private cleanupQuote?: EquipmentSaleQuote;
  private normalBagOffset = 0;
  private pendingBagOffset?: number;
  private cleanupSellButton?: UiNode;
  private cleanupMinus?: UiNode;
  private cleanupQualityButtons = new Map<number, UiNode>();
  private cleanupNodes: UiNode[] = [];
  private filterButtons = new Map<InventoryFilter, UiNode>();
  private cleanupError?: string;
  private sellingCleanup = false;
  private readonly batchSelection = new Set<string>();
  private batchError?: string;
  private bagScroll?: ScrollArea;
  private shelfScroll?: ScrollArea;
  private categoryScroll?: ScrollArea;
  private pageText: MenuTextSpec[] = [];
  private modalText: MenuTextSpec[] = [];
  private detailText: MenuTextSpec[] = [];
  private text?: ShopTextTarget;
  private view?: UiSurface;
  private description?: UiSurface;
  private modal?: UiSurface;
  private selectionButtons = new Map<string, UiNode>();
  private categoryButtons = new Map<string, UiNode>();
  private bagSlots: UiImage[] = [];
  private shelfSlots: UiImage[] = [];
  private filterHighlight?: UiNode;
  private selectionMarker?: UiImage;
  private batchControls: UiNode[] = [];
  private batchMarkers = new Map<string, UiImage>();
  private batchSellButton?: UiNode;
  private batchToggleButton?: UiNode;
  private cleanupEntryButton?: UiNode;
  private moneyIcons: UiImage[] = [];
  private incrementalDescription = false;
  private bagOffset = 0;
  private shelfOffset = 0;
  private categoryOffset = 0;
  private filter: InventoryFilter = 'all';
  private layout: ShopLayout = shopLayout(false);
  private placeModal?: PlaceModal;
  private readonly store: Storefront;
  private readonly session: Session;
  private readonly catalog: ShopCatalog;
  private readonly frames: Record<string, string>;
  private readonly changed: () => void;
  private readonly viewedMember: () => { classId: string; level: number } | undefined;
  private readonly notify?: (message: string) => void;
  private readonly tradeModal: ShopTradeModalController;

  constructor(
    store: Storefront,
    session: Session,
    catalog: ShopCatalog,
    frames: Record<string, string>,
    changed: () => void,
    viewedMember?: () => { classId: string; level: number } | undefined,
    classNames?: Record<string, string>,
    notify?: (message: string) => void,
  ) {
    this.store = store;
    this.session = session;
    this.catalog = catalog;
    this.frames = frames;
    this.changed = changed;
    this.viewedMember = viewedMember ?? (() => session.party?.get(session.party.controlledId) ?? session.hero);
    this.notify = notify;
    const panel = this;
    this.tradeModal = new ShopTradeModalController({
      store,
      session,
      catalog,
      frames,
      viewedMember: this.viewedMember,
      classNames,
      get layout() { return panel.layout; },
      get cleaning() { return panel.cleaning; },
      get incrementalDescription() { return panel.incrementalDescription; },
      get view() { return panel.view; },
      get text() { return panel.text; },
      get placeModal() { return panel.placeModal; },
      get selectionButtons() { return panel.selectionButtons; },
      get selection() { return panel.selection; },
      set selection(value) { panel.selection = value; },
      get detailText() { return panel.detailText; },
      set detailText(value) { panel.detailText = value; },
      get modalText() { return panel.modalText; },
      set modalText(value) { panel.modalText = value; },
      scrollAt: (surface, name, x, y, width, height) => panel.scrollAt(surface, name, x, y, width, height),
      changed: () => panel.changed(),
      cancel: () => panel.cancel(),
      beginTrade: () => panel.beginTrade(),
      maximum: kind => panel.maximum(kind),
      price: selection => panel.price(selection),
      refreshDescription: () => panel.refreshDescription(),
      refreshModal: () => panel.refreshModal(),
      refreshCleanup: () => panel.refreshCleanup(),
      updateAfterTrade: () => panel.updateAfterTrade(),
    });
  }

  get modalOpen(): boolean { return !!this.selection && this.selection.step !== 'description'; }
  get active(): boolean { return !!this.selection || this.batch || this.cleaning; }
  get prompting(): boolean { return this.tradeModal.prompting; }
  get quantityButtons() { return this.tradeModal.quantityButtons; }

  destroy(): void {
    this.tradeModal.closePrompt();
  }

  captureScroll(): void {
    this.bagOffset = this.pendingBagOffset ?? this.bagScroll?.scrollTop ?? this.bagOffset;
    this.pendingBagOffset = undefined;
    this.shelfOffset = this.shelfScroll?.scrollTop ?? this.shelfOffset;
    this.categoryOffset = this.categoryScroll?.scrollTop ?? this.categoryOffset;
  }

  cancel(): void {
    this.tradeModal.closePrompt();
    if (this.batch && !this.selection) { this.toggleBatch(); return; }
    if (this.cleaning) {
      if (this.selection) {
        this.selection = undefined;
        if (!this.refreshDescription()) this.changed();
      } else this.leaveCleanup();
      return;
    }
    const selection = this.selection;
    const incremental = this.incrementalDescription;
    this.selection = undefined;
    if (!this.batch) this.batchSelection.clear();
    this.batchError = undefined;
    if (incremental && selection) {
      this.refreshDescription();
      if (selection.step !== 'description') this.text?.updateModal?.(() => {});
      return;
    }
    this.changed();
  }

  debugTrade(step: 'description' | 'quantity', kind: 'buy' | 'sell' = 'buy'): void {
    if (kind === 'buy') {
      const offers = this.store.offers.filter(offer => !offer.sold);
      const stackable = offers.find(offer => {
        const item = this.session.bag.catalog.items[offer.instance.item];
        return item && !offer.limited && item.stackable;
      });
      const offer = step === 'quantity' ? (stackable ?? offers[0]) : offers[0];
      if (!offer) return;
      this.select('buy', offer.id);
    } else {
      const entry = this.session.bag.entries.find(value => this.store.sellPrice(value) > 0);
      if (!entry) return;
      this.select('sell', entry.id);
    }
    if (this.selection && step === 'quantity') {
      this.selection.step = step;
      this.selection.quantity = Math.min(2, Math.max(1, this.maximum(this.selection.kind)));
    }
    this.changed();
  }

  private select(kind: 'buy' | 'sell', id: string): void {
    this.selection = { kind, id, step: 'description', quantity: 1 };
    const entry = kind === 'sell' ? this.session.bag.get(id) : undefined;
    if (kind === 'sell' && (!entry || this.store.sellPrice(entry) === 0)) this.selection.step = 'notice';
    if (this.refreshDescription()) {
      if (this.selection.step === 'description' || this.refreshModal()) {
        this.incrementalDescription = true;
        return;
      }
    }
    this.changed();
  }

  private syncFilterVisibility(): void {
    const visible = !this.cleaning && !(this.selection?.step === 'description' && this.selection.kind === 'buy');
    this.filterHighlight?.setVisible(visible);
    for (const button of this.filterButtons.values()) button.setVisible(visible);
  }

  private refreshDescription(): boolean {
    const view = this.view;
    const description = this.description;
    const target = this.text;
    if (!view || !description || !target?.updateDescription) return false;
    this.selectionMarker?.destroy();
    this.selectionMarker = undefined;
    const selection = this.selection;
    if (selection) {
      const button = this.selectionButtons.get(`${selection.kind}:${selection.id}`);
      if (button) {
        const slot = this.layout.slot.selection;
        this.selectionMarker = view.image(this.catalog.assets.selection, slot.x, slot.y, slot.size, slot.size, button);
      }
    }
    for (const control of this.batchControls) control.setVisible(!selection && !this.cleaning);
    this.batchSellButton?.setVisible(!selection && !this.cleaning);
    this.syncFilterVisibility();
    target.updateDescription(() => {
      this.detailText = [];
      if (selection?.step === 'description') this.tradeModal.renderDescription(description, selection);
    });
    return true;
  }

  private beginTrade(): void {
    const selection = this.selection!;
    selection.step = this.maximum(selection.kind) > 1 ? 'quantity' : 'confirm';
    if (this.incrementalDescription && this.refreshModal()) return;
    this.changed();
  }

  private refreshModal(): boolean {
    const modal = this.modal;
    const target = this.text;
    if (!modal || !target?.updateModal) return false;
    this.syncFilterVisibility();
    target.updateModal(() => this.tradeModal.renderModal(modal));
    return true;
  }

  private maximum(kind: 'buy' | 'sell'): number {
    const selection = this.selection!;
    if (kind === 'sell') return this.session.bag.get(selection.id)?.quantity ?? 1;
    const offer = this.store.offers.find(item => item.id === selection.id && !item.sold);
    return offer ? this.store.buyLimit(offer.id) : 1;
  }

  private cleanupSettings() {
    return { maximumLevel: this.cleanupLevel, rarities: [...this.cleanupRarities] };
  }

  private enterCleanup(): void {
    this.normalBagOffset = this.bagScroll?.scrollTop ?? this.bagOffset;
    this.bagOffset = 0;
    this.pendingBagOffset = 0;
    this.cleaning = true;
    this.batch = false;
    this.batchSelection.clear();
    this.selection = undefined;
    this.cleanupLevel = this.viewedMember()?.level ?? 1;
    this.cleanupRarities = new Set([0]);
    this.cleanupError = undefined;
    if (!this.updateCleanupMode()) this.changed();
  }

  private leaveCleanup(): void {
    this.cleaning = false;
    this.selection = undefined;
    this.cleanupQuote = undefined;
    this.cleanupError = undefined;
    this.bagOffset = this.normalBagOffset;
    this.pendingBagOffset = this.normalBagOffset;
    if (!this.updateCleanupMode()) this.changed();
  }

  private updateCleanupMode(): boolean {
    const v = this.view;
    const target = this.text;
    const scroll = this.bagScroll;
    if (!v || !target?.updatePage || !scroll) return false;
    this.selectionMarker?.destroy();
    this.selectionMarker = undefined;
    target.updateDescription?.(() => { this.detailText = []; });
    for (const [key, button] of this.selectionButtons) if (key.startsWith('buy:')) button.getData('setEnabled')?.(!this.cleaning);
    for (const button of this.categoryButtons.values()) button.getData('setEnabled')?.(!this.cleaning);
    this.syncFilterVisibility();
    for (const button of this.batchControls) button.setVisible(!this.cleaning);
    if (this.cleaning) {
      this.cleanupQuote = this.store.previewCleanup(this.cleanupSettings());
      this.bagOffset = 0;
      scroll.scrollTop = 0;
      const before = new Set(v.root.list);
      this.renderCleanupControls(v);
      this.renderCleanupText(v);
      this.cleanupNodes = v.root.list.filter(node => !before.has(node));
    } else {
      for (const node of this.cleanupNodes) node.destroy();
      this.cleanupNodes = [];
      this.cleanupQualityButtons.clear();
      this.pageText = this.pageText.filter(spec => !spec.key.startsWith('cleanup-') || spec.key === 'cleanup-entry');
    }
    this.renderBagCells(v);
    if (!this.cleaning) { scroll.scrollTop = this.normalBagOffset; this.pendingBagOffset = undefined; }
    v.pruneDestroyed();
    target.updatePage();
    return true;
  }

  private sellCleanup(): void {
    if (this.sellingCleanup || !this.cleanupQuote?.entries.length) return;
    this.sellingCleanup = true;
    try {
      const count = this.cleanupQuote.entries.length;
      let total = 0;
      const sell = () => { total = this.store.sellCleanup(this.cleanupQuote!, this.cleanupSettings()); };
      if (this.text?.runTrade) this.text.runTrade(sell); else sell();
      const wallet = splitMoney(this.session.money);
      for (const unit of MONEY_UNITS) {
        const spec = this.pageText.find(value => value.key === `shop-money-${unit}`);
        if (spec) spec.text = String(wallet[unit]);
      }
      this.leaveCleanup();
      this.notify?.(`已出售 ${count} 件装备，获得 ${moneyText(total)}`);
    } catch (error) {
      this.cleanupError = (error as Error).message;
      const summary = this.pageText.find(spec => spec.key === 'cleanup-summary');
      if (summary && this.text?.updatePage) {
        summary.text = this.cleanupError;
        summary.style.color = TEXT_COLORS.danger;
        this.text.updatePage();
      } else this.changed();
    } finally {
      this.sellingCleanup = false;
    }
  }

  private stepCleanupLevel(step: number): void {
    const value = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, this.cleanupLevel + step));
    if (value === this.cleanupLevel) return;
    this.cleanupLevel = value;
    this.refreshCleanup();
  }

  private refreshCleanup(): void {
    const v = this.view;
    const target = this.text;
    if (!v || !target?.updatePage) {
      this.selection = undefined;
      this.cleanupError = undefined;
      this.changed();
      return;
    }
    const hadSelection = !!this.selection;
    this.selection = undefined;
    this.cleanupError = undefined;
    this.selectionMarker?.destroy();
    this.selectionMarker = undefined;
    if (hadSelection) target.updateDescription?.(() => { this.detailText = []; });
    this.cleanupQuote = this.store.previewCleanup(this.cleanupSettings());
    this.renderBagCells(v);
    this.cleanupSellButton?.getData('setEnabled')?.(this.cleanupQuote.entries.length > 0 && !this.sellingCleanup);
    this.cleanupMinus?.getData('setEnabled')?.(this.cleanupLevel > 0);
    const summary = this.pageText.find(spec => spec.key === 'cleanup-summary');
    if (summary) {
      summary.text = `待售 ${this.cleanupQuote.entries.length} 件 · ${moneyText(this.cleanupQuote.total)}`;
      summary.style.color = AREA_COLOR;
    }
    const level = this.pageText.find(spec => spec.key === 'cleanup-level');
    if (level) level.text = String(this.cleanupLevel);
    for (const [index, button] of this.cleanupQualityButtons) button.getData('setSelected')?.(this.cleanupRarities.has(index));
    target.updatePage();
  }

  private renderCleanupControls(v: UiSurface): void {
    const l = cleanupLayout;
    const button = (label: string, r: { x: number; y: number; width: number; height: number }, run: () => void, hold = false) =>
      v.button('', r.x, r.y, r.width, r.height, run, { hold: hold ? QUANTITY_HOLD : undefined }).setData('label', label);
    button('返回商店', l.back, () => this.leaveCleanup());
    this.cleanupSellButton = button('全部出售', l.sell, () => this.sellCleanup());
    this.cleanupMinus = button('降低等级上限', l.minus, () => this.stepCleanupLevel(-1), true);
    button('提高等级上限', l.plus, () => this.stepCleanupLevel(1), true);
  }

  private renderCleanupText(v: UiSurface): void {
    const l = cleanupLayout;
    const q = l.qualities;
    const quote = this.cleanupQuote!;
    this.cleanupSellButton?.getData('setEnabled')?.(quote.entries.length > 0 && !this.sellingCleanup);
    this.cleanupMinus?.getData('setEnabled')?.(this.cleanupLevel > 0);
    this.buttonText('cleanup-back', '返回商店', l.back.x, l.back.y, l.back.width, l.back.height);
    this.buttonText('cleanup-sell', '全部出售', l.sell.x, l.sell.y, l.sell.width, l.sell.height);
    this.addPage(
      'cleanup-summary',
      this.cleanupError ?? `待售 ${quote.entries.length} 件 · ${moneyText(quote.total)}`,
      l.summary.x, l.summary.y, 20, this.cleanupError ? TEXT_COLORS.danger : AREA_COLOR, .5, .5,
      { width: l.summary.width, align: 'center', wrap: 'word' },
    );
    this.addPage('cleanup-level-label', '装备等级 ≤', l.level.x, l.level.y + 22, 22, AREA_COLOR, 0, .5);
    this.addPage('cleanup-level', String(this.cleanupLevel), l.levelValue.x, l.levelValue.y, 24, AREA_COLOR, .5, .5);
    this.buttonText('cleanup-minus', '−', l.minus.x, l.minus.y, l.minus.width, l.minus.height);
    this.buttonText('cleanup-plus', '＋', l.plus.x, l.plus.y, l.plus.width, l.plus.height);
    this.cleanupQualityButtons.clear();
    CLEANUP_RARITIES.forEach(({ name, color }, index) => {
      const x = q.x + index * (q.width + q.gap);
      const button = v.button('', x, q.y, q.width, q.height, () => {
        if (this.cleanupRarities.has(index)) this.cleanupRarities.delete(index); else this.cleanupRarities.add(index);
        this.refreshCleanup();
      }, { selected: this.cleanupRarities.has(index) }).setData('label', name);
      this.cleanupQualityButtons.set(index, button);
      this.addPage(`cleanup-quality-${index}`, name, x + q.width / 2, q.y + q.height / 2, 18, color, .5, .5);
    });
  }

  private toggleBatch(): void {
    this.batch = !this.batch;
    this.selection = undefined;
    this.batchSelection.clear();
    this.batchError = undefined;
    if (!this.refreshBatchMode()) this.changed();
  }

  private refreshBatchMode(): boolean {
    const v = this.view;
    const target = this.text;
    const toggle = this.batchToggleButton;
    if (!v || !target?.updatePage || !toggle) return false;
    for (const marker of this.batchMarkers.values()) marker.destroy();
    this.batchMarkers.clear();
    const label = this.batch ? '退出批量' : '批量出售';
    toggle.setData('label', label);
    toggle.getData('setSelected')?.(this.batch);
    const toggleText = this.pageText.find(spec => spec.key === 'shop-batch-toggle');
    if (toggleText) toggleText.text = label;
    const bar = this.layout.bagFrame;
    const barY = bar.y + BATCH_BAR.offsetY;
    const actionX = bar.x + BATCH_BAR.actionOffsetX;
    const width = bar.width - BATCH_BAR.actionOffsetX;
    this.pageText = this.pageText.filter(spec =>
      !spec.key.startsWith('shop-money-') && spec.key !== 'shop-batch-label'
      && spec.key !== 'shop-batch-sell' && spec.key !== 'cleanup-entry');
    if (this.batch) {
      this.cleanupEntryButton?.setVisible(false);
      this.moneyIcons.forEach(icon => icon.setVisible(false));
      if (!this.batchSellButton) {
        this.batchSellButton = v.button('', actionX, barY, width, BATCH_BAR.height, () => this.sellBatch(), { fontSize: 16, disabled: true }).setData('label', '出售选中');
      }
      this.batchSellButton.setVisible(true);
      const plate = this.layout.money.plate;
      this.addPage('shop-batch-label', `合计 ${moneyText(0)}`, plate.x + plate.width / 2, plate.y + 2, 20, this.layout.money.color, .5, 0, { width: plate.width, align: 'center', wrap: 'word' });
      this.buttonText('shop-batch-sell', '出售选中（0）', actionX, barY, width, BATCH_BAR.height, 16);
      this.updateBatchStats();
    } else {
      this.batchSellButton?.setVisible(false);
      if (!this.cleanupEntryButton) {
        this.cleanupEntryButton = v.button('', actionX, barY, BATCH_BAR.cleanupWidth, BATCH_BAR.height, () => this.enterCleanup(), {}).setData('label', '清理装备');
        this.batchControls.push(this.cleanupEntryButton);
      }
      this.cleanupEntryButton.setVisible(true);
      this.buttonText('cleanup-entry', '清理装备', actionX, barY, BATCH_BAR.cleanupWidth, BATCH_BAR.height);
      if (!this.moneyIcons.length) {
        this.moneyIcons = drawMoneyCounters(v, this.catalog.assets, this.layout.money, this.session.money, this.layout.money.x, this.layout.money.y, 'shop-money', this.pageText);
      } else {
        this.moneyIcons.forEach(icon => icon.setVisible(true));
        const wallet = splitMoney(this.session.money);
        const money = this.layout.money;
        MONEY_UNITS.forEach((unit, index) =>
          this.addPage(`shop-money-${unit}`, String(wallet[unit]), money.x + index * money.stride + money.digit.x, money.y + money.digit.y, 21, money.color));
      }
    }
    this.renderBagCells(v);
    target.updatePage();
    return true;
  }

  private toggleBatchEntry(id: string): void {
    if (this.batchSelection.has(id)) this.batchSelection.delete(id); else this.batchSelection.add(id);
    this.batchError = undefined;
    const button = this.selectionButtons.get(`sell:${id}`);
    const v = this.view;
    if (!button || !v || !this.text?.updatePage) { this.changed(); return; }
    const marker = this.batchMarkers.get(id);
    if (this.batchSelection.has(id)) {
      if (!marker) {
        const r = this.layout.slot.selection;
        this.batchMarkers.set(id, v.image(this.catalog.assets.selection, r.x, r.y, r.size, r.size, button));
      }
    } else if (marker) {
      marker.destroy();
      this.batchMarkers.delete(id);
    }
    this.updateBatchStats();
    this.text.updatePage();
  }

  private updateBatchStats(): void {
    const entries = this.batchEntries();
    const total = entries.reduce((sum, { entry, price }) => sum + price * entry.quantity, 0);
    const summary = this.pageText.find(spec => spec.key === 'shop-batch-label');
    if (summary) {
      summary.text = this.batchError ?? `合计 ${moneyText(total)}`;
      summary.style.color = this.batchError ? '#e9a08a' : this.layout.money.color;
    }
    const label = this.pageText.find(spec => spec.key === 'shop-batch-sell');
    if (label) label.text = `出售选中（${entries.length}）`;
    this.batchSellButton?.getData('setEnabled')?.(entries.length > 0);
  }

  private batchEntries(): { entry: ItemInstance; price: number }[] {
    const result: { entry: ItemInstance; price: number }[] = [];
    for (const id of [...this.batchSelection]) {
      const entry = this.session.bag.get(id);
      const price = entry ? this.store.sellPrice(entry) : 0;
      if (!entry || entry.locked || price <= 0) { this.batchSelection.delete(id); continue; }
      result.push({ entry, price });
    }
    return result;
  }

  private sellBatch(): void {
    if (this.selection) return;
    const entries = this.batchEntries();
    if (!entries.length) return;
    const selected = [...this.batchSelection];
    this.batchSelection.clear();
    try {
      const sell = () => this.store.sellMany(entries.map(({ entry }) => ({ id: entry.id, quantity: entry.quantity })));
      if (this.text?.runTrade) this.text.runTrade(sell); else sell();
      this.batchError = undefined;
      for (const marker of this.batchMarkers.values()) marker.destroy();
      this.batchMarkers.clear();
      if (this.text?.runTrade) {
        if (!this.updateAfterTrade()) this.changed();
        else { this.updateBatchStats(); this.text.updatePage?.(); }
      }
    } catch (error) {
      for (const id of selected) this.batchSelection.add(id);
      this.batchError = (error as Error).message;
      if (this.text?.updatePage) { this.updateBatchStats(); this.text.updatePage(); } else this.changed();
    }
  }

  private price(selection: ShopTradeSelection): number {
    if (selection.kind === 'buy') return this.store.buyPrice(selection.id);
    const entry = this.session.bag.get(selection.id);
    return entry ? this.store.sellPrice(entry) : 0;
  }

  private addPage(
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
    addShopTextSpec(this.pageText, key, text, x, y, size, color, anchorX, anchorY, style, extras);
  }

  private buttonText(
    key: string,
    label: string,
    x: number,
    y: number,
    width: number,
    height: number,
    size = Math.min(22, height * .42),
  ): void {
    this.addPage(key, label, x + width / 2, y + height / 2, size, undefined, .5, .5);
  }

  private descriptionCovered(): { x: number; y: number; width: number; height: number } | undefined {
    const selection = this.selection;
    if (!selection || selection.step !== 'description') return;
    const covered = selection.kind === 'buy' ? this.layout.bagFrame : this.layout.leftFrame;
    const panel = descriptionPanel(selection.kind === 'buy' ? BAG_DESCRIPTION_WIDTH : covered.width);
    return { x: covered.x, y: panel.y, width: panel.width, height: panel.height };
  }

  renderText(writer: MenuTextWriter): void {
    const covered = this.descriptionCovered();
    for (const spec of this.pageText) {
      if (
        !(this.cleaning && (spec.key.startsWith('shop-filter-') || spec.key === 'shop-batch-toggle' || spec.key === 'cleanup-entry'))
        && !(this.selection && (spec.key === 'shop-batch-toggle' || spec.key === 'shop-batch-sell' || spec.key === 'cleanup-entry'))
        && (!covered || spec.x < covered.x || spec.x > covered.x + covered.width || spec.y < covered.y || spec.y > covered.y + covered.height)
      ) {
        writer.add(spec);
      }
    }
    for (const spec of this.detailText) writer.add(spec);
  }

  renderModalText(writer: MenuTextWriter): void {
    for (const spec of this.modalText) writer.add(spec);
  }

  private scrollAt(surface: UiSurface, name: string, x: number, y: number, width: number, height: number): ScrollArea {
    return this.text?.scroll(name, x, y, width, height, surface) ?? surface.scroll(x, y, width, height);
  }

  private renderBagCells(v: UiSurface): void {
    const scroll = this.bagScroll!;
    const { bag, slot } = this.layout;
    const session = this.session;
    const catalog = this.catalog;
    const offset = this.bagSlots.length ? scroll.scrollTop : this.bagOffset;
    const entries = this.cleaning
      ? this.cleanupQuote!.entries.map(value => value.entry)
      : session.bag.entries.filter(entry => matchesFilter(session.bag.catalog.items[entry.item], this.filter)
          && (!this.batch || !entry.locked && this.store.sellPrice(entry) > 0));
    const slots = Math.max(SHELF_SLOTS, Math.ceil(entries.length / bag.columns) * bag.columns);
    while (this.bagSlots.length < slots) {
      const index = this.bagSlots.length;
      const x = index % bag.columns * bag.stride;
      const y = Math.floor(index / bag.columns) * bag.stride;
      const frame = v.image(catalog.assets.slot, x, y, slot.size, slot.size, scroll.content);
      scroll.content.addAt(frame, index);
      this.bagSlots.push(frame);
    }
    while (this.bagSlots.length > slots) this.bagSlots.pop()!.destroy();
    const old = new Map([...this.selectionButtons].filter(([key]) => key.startsWith('sell:')));
    this.pageText = this.pageText.filter(spec => !spec.key.startsWith('shop-badge-'));
    if (this.selection?.kind === 'sell') { this.selectionMarker?.destroy(); this.selectionMarker = undefined; }
    for (let index = 0; index < entries.length; index++) {
      const x = index % bag.columns * bag.stride;
      const y = Math.floor(index / bag.columns) * bag.stride;
      const entry = entries[index];
      const item = session.bag.catalog.items[entry.item];
      const key = `sell:${entry.id}`;
      let button = old.get(key);
      old.delete(key);
      if (!button) {
        button = v.button('', x, y, slot.size, slot.size, () => this.batch ? this.toggleBatchEntry(entry.id) : this.select('sell', entry.id),
          { bare: true, parent: scroll.content, guard: scroll.guard }).setData('label', `${this.batch ? '选择' : '出售'} ${item.name}`);
        v.image(item.icon, slot.icon.x, slot.icon.y, slot.icon.size, slot.icon.size, button);
        updateEquipmentLock(v, button, !!entry.locked);
        this.selectionButtons.set(key, button);
      } else button.setPosition(x, y);
      button.setData('label', `${this.batch ? '选择' : '出售'} ${item.name}`);
      if (entry.quantity > 1) {
        this.addPage(`shop-badge-${index}`, String(entry.quantity), bag.x + x + this.layout.badge.x, bag.y + y + this.layout.badge.y,
          20, this.layout.badge.color, 1, 0, {}, { scroll: 'shop-bag', clip: { top: bag.y, bottom: bag.y + bag.height } });
      }
      if (this.selection?.id === entry.id) {
        this.selectionMarker = v.image(catalog.assets.selection, slot.selection.x, slot.selection.y, slot.selection.size, slot.selection.size, button);
      } else if (this.batchSelection.has(entry.id) && !this.batchMarkers.has(entry.id)) {
        this.batchMarkers.set(entry.id, v.image(catalog.assets.selection, slot.selection.x, slot.selection.y, slot.selection.size, slot.selection.size, button));
      }
    }
    for (const [key, button] of old) { button.destroy(); this.selectionButtons.delete(key); }
    v.pruneDestroyed();
    scroll.setHeight(Math.ceil(slots / bag.columns) * bag.stride);
    scroll.scrollTop = offset;
  }

  private selectCategory(name: string): void {
    if (this.cleaning || this.store.category === name) return;
    const previous = this.store.category;
    this.store.selectCategory(name);
    if (previous) (this.categoryButtons.get(previous)?.getData('face') as UiImage | undefined)?.load(this.catalog.assets[previous]);
    (this.categoryButtons.get(name)?.getData('face') as UiImage | undefined)?.load(this.catalog.assets[`${name}-selected`]);
    if (this.selection?.kind === 'buy') { this.selection = undefined; this.refreshDescription(); }
    this.shelfOffset = 0;
    const view = this.view;
    if (!view) { this.changed(); return; }
    this.renderShelf(view);
    const categoryText = this.catalog.categories[name].name;
    const spec = this.pageText.find(value => value.key === 'shop-category-name');
    if (spec) spec.text = categoryText;
    this.text?.setText('shop-category-name', categoryText);
  }

  private renderShelf(v: UiSurface): void {
    const scroll = this.shelfScroll;
    if (!scroll) return;
    const { slot } = this.layout;
    const offers = this.store.offers;
    const rows = Math.max(SHELF_ROWS, Math.ceil(offers.length / SHELF_COLUMNS));
    const slots = rows * SHELF_COLUMNS;
    while (this.shelfSlots.length < slots) {
      const index = this.shelfSlots.length;
      const x = index % SHELF_COLUMNS * slot.stride;
      const y = Math.floor(index / SHELF_COLUMNS) * slot.stride;
      const frame = v.image(this.catalog.assets.slot, x, y, slot.size, slot.size, scroll.content);
      scroll.content.addAt(frame, index);
      this.shelfSlots.push(frame);
    }
    while (this.shelfSlots.length > slots) this.shelfSlots.pop()!.destroy();
    const old = new Map([...this.selectionButtons].filter(([key]) => key.startsWith('buy:')));
    for (let index = 0; index < offers.length; index++) {
      const offer = offers[index];
      if (offer.sold) continue;
      const x = index % SHELF_COLUMNS * slot.stride;
      const y = Math.floor(index / SHELF_COLUMNS) * slot.stride;
      const item = this.session.bag.catalog.items[offer.instance.item];
      const key = `buy:${offer.id}`;
      let button = old.get(key);
      old.delete(key);
      if (!button) {
        button = v.button('', x, y, slot.size, slot.size, () => this.select('buy', offer.id),
          { bare: true, disabled: this.cleaning, parent: scroll.content, guard: scroll.guard })
          .setData('label', `购买 ${item.name}`);
        v.image(item.icon, slot.icon.x, slot.icon.y, slot.icon.size, slot.icon.size, button);
        this.selectionButtons.set(key, button);
      } else button.setPosition(x, y);
      if (this.selection?.id === offer.id) {
        this.selectionMarker = v.image(this.catalog.assets.selection, slot.selection.x, slot.selection.y, slot.selection.size, slot.selection.size, button);
      }
    }
    for (const [key, button] of old) { button.destroy(); this.selectionButtons.delete(key); }
    v.pruneDestroyed();
    scroll.setHeight(rows * slot.stride);
    scroll.scrollTop = this.shelfOffset;
  }

  private updateAfterTrade(): boolean {
    const v = this.view;
    const target = this.text;
    if (!v || !target?.updatePage || !target.updateModal || !this.refreshDescription()) return false;
    this.shelfOffset = this.shelfScroll?.scrollTop ?? this.shelfOffset;
    this.renderShelf(v);
    this.renderBagCells(v);
    const wallet = splitMoney(this.session.money);
    for (const unit of MONEY_UNITS) {
      const spec = this.pageText.find(value => value.key === `shop-money-${unit}`);
      if (spec) spec.text = String(wallet[unit]);
    }
    target.updateModal(() => {});
    target.updatePage();
    return true;
  }

  render(v: UiSurface, modal: UiSurface, placeModal?: PlaceModal, description?: UiSurface, text?: ShopTextTarget): void {
    this.placeModal = placeModal;
    this.pageText = [];
    this.modalText = [];
    this.detailText = [];
    this.text = text;
    this.view = v;
    this.description = description;
    this.modal = modal;
    this.incrementalDescription = false;
    this.selectionButtons.clear();
    this.categoryButtons.clear();
    this.batchMarkers.clear();
    this.batchSellButton = undefined;
    this.batchToggleButton = undefined;
    this.cleanupEntryButton = undefined;
    this.cleanupNodes = [];
    this.filterButtons.clear();
    this.moneyIcons = [];
    this.bagSlots = [];
    this.shelfSlots = [];
    this.filterHighlight = undefined;
    this.selectionMarker = undefined;
    this.batchControls = [];
    const { store, session, catalog } = this;
    const classified = store.shop.categories.length > 0;
    const layout = this.layout = shopLayout(classified);
    const { leftFrame, bagFrame, title, shelf, bag, slot, category } = layout;
    if (this.cleaning) this.cleanupQuote = this.store.previewCleanup(this.cleanupSettings());
    v.staticLayer(`shop:${store.shop.name}:${classified}`, () => {
      v.border(this.frames, leftFrame.x, leftFrame.y, leftFrame.width, leftFrame.height, v.staticRoot);
      drawBagRail(v, this.frames, bagFrame.x, v.staticRoot);
      v.image(catalog.assets['merchant-title'], title.x, title.y, title.width, title.height, v.staticRoot);
      if (classified) {
        const column = layout.categoryColumn;
        v.image(catalog.assets['category-cap-top'], column.cap.x, column.cap.y, column.cap.width, column.cap.height, v.staticRoot);
        v.image(catalog.assets['category-cap-bottom'], column.cap.x, column.cap.bottom, column.cap.width, column.cap.height, v.staticRoot);
        v.image(catalog.assets['category-divider'], column.divider.x, column.divider.y, column.divider.width, column.divider.height, v.staticRoot);
        v.textPlate(catalog.assets['text-plate-left'], catalog.assets['text-plate-right'], category.plate.x, category.plate.y, category.plate.width, v.staticRoot);
      }
      v.textPlate(catalog.assets['text-plate-left'], catalog.assets['text-plate-right'], layout.money.plate.x, layout.money.plate.y, layout.money.plate.width, v.staticRoot);
    });
    this.addPage('shop-title', store.shop.name, layout.titleName.x, layout.titleName.y, 26, AREA_COLOR, .5, .5);
    if (classified) {
      this.categoryScroll = this.scrollAt(v, 'shop-category', category.scroll.x, category.scroll.y, category.scroll.width, category.scroll.height);
      store.shop.categories.forEach((name, index) => {
        const button = v.button('', 0, index * category.button.stride, category.button.width, category.button.height,
          () => this.selectCategory(name),
          { image: catalog.assets[`${name}${store.category === name ? '-selected' : ''}`], parent: this.categoryScroll!.content, guard: this.categoryScroll!.guard, disabled: this.cleaning })
          .setData('label', catalog.categories[name].name);
        this.categoryButtons.set(name, button);
      });
      this.categoryScroll.setHeight(store.shop.categories.length * category.button.stride);
      this.categoryScroll.scrollTop = this.categoryOffset;
      this.addPage('shop-category-name', catalog.categories[store.category!].name, category.name.x, category.name.y, 22, AREA_COLOR, .5, .5);
    }
    const shelfWidth = SHELF_COLUMNS * slot.stride - (slot.stride - slot.size);
    const shelfHeight = bag.height;
    this.shelfScroll = this.scrollAt(v, 'shop-shelf', shelf.x, shelf.y, shelfWidth, shelfHeight);
    this.renderShelf(v);
    this.bagScroll = this.scrollAt(v, 'shop-bag', bag.x, bag.y, bag.width, bag.height);
    this.renderBagCells(v);
    const batchItems = this.batch ? this.batchEntries() : [];
    const batchTotal = batchItems.reduce((sum, { entry, price }) => sum + price * entry.quantity, 0);
    if (this.batch) {
      const plate = layout.money.plate;
      const label = this.batchError ?? `合计 ${moneyText(batchTotal)}`;
      this.addPage('shop-batch-label', label, plate.x + plate.width / 2, plate.y + 2, 20, this.batchError ? '#e9a08a' : layout.money.color, .5, 0, { width: plate.width, align: 'center', wrap: 'word' });
    } else {
      this.moneyIcons = drawMoneyCounters(v, catalog.assets, layout.money, session.money, layout.money.x, layout.money.y, 'shop-money', this.pageText);
    }
    const side = layout.sideButtons;
    INVENTORY_SIDE_FILTERS.forEach((filter, index) => {
      if (this.filter === filter) {
        this.filterHighlight = v.rect(side.x, side.y + side.offsets[index], side.width, side.height, 0xe2c88d, .10);
      }
      const button = v.button('', side.x, side.y + side.offsets[index], side.width, side.height, () => {
        if (this.filter === filter) return;
        this.filter = filter;
        this.bagOffset = 0;
        if (this.bagScroll) this.bagScroll.scrollTop = 0;
        this.batchSelection.clear();
        this.batchError = undefined;
        if (!this.text?.updatePage) { this.changed(); return; }
        for (const marker of this.batchMarkers.values()) marker.destroy();
        this.batchMarkers.clear();
        this.filterHighlight?.setPosition(side.x, side.y + side.offsets[index]);
        this.renderBagCells(v);
        if (this.batch) this.updateBatchStats();
        this.text.updatePage();
      }, { bare: true });
      this.addPage(`shop-filter-${filter}`, INVENTORY_LABELS[filter], side.x + side.width / 2,
        side.y + side.offsets[index] + side.height / 2, SIDE_FILTER_TEXT_SIZE, undefined, .5, .5,
        { width: side.width - 6, align: 'center', wrap: 'word' });
      button.setData('label', INVENTORY_LABELS[filter]);
      this.filterButtons.set(filter, button);
    });
    this.syncFilterVisibility();
    if (this.cleaning) {
      const before = new Set(v.root.list);
      this.renderCleanupControls(v);
      this.renderCleanupText(v);
      this.cleanupNodes = v.root.list.filter(node => !before.has(node));
    }
    const batchBar = this.layout.bagFrame;
    const barY = batchBar.y + BATCH_BAR.offsetY;
    const actionX = batchBar.x + BATCH_BAR.actionOffsetX;
    const batchLabel = this.batch ? '退出批量' : '批量出售';
    this.batchToggleButton = v.button('', batchBar.x, barY, BATCH_BAR.toggleWidth, BATCH_BAR.height, () => this.toggleBatch(), { fontSize: 16, selected: this.batch })
      .setData('label', batchLabel).setVisible(!this.selection && !this.cleaning);
    this.batchControls.push(this.batchToggleButton);
    this.buttonText('shop-batch-toggle', batchLabel, batchBar.x, barY, BATCH_BAR.toggleWidth, BATCH_BAR.height, 16);
    if (!this.batch) {
      this.cleanupEntryButton = v.button('', actionX, barY, BATCH_BAR.cleanupWidth, BATCH_BAR.height, () => this.enterCleanup(), {})
        .setData('label', '清理装备').setVisible(!this.selection && !this.cleaning);
      this.batchControls.push(this.cleanupEntryButton);
      this.buttonText('cleanup-entry', '清理装备', actionX, barY, BATCH_BAR.cleanupWidth, BATCH_BAR.height);
    } else {
      const pickLabel = `出售选中（${batchItems.length}）`;
      const width = batchBar.width - BATCH_BAR.actionOffsetX;
      this.batchSellButton = v.button('', actionX, barY, width, BATCH_BAR.height, () => this.sellBatch(), { fontSize: 16, disabled: !batchItems.length })
        .setData('label', '出售选中').setVisible(!this.selection && !this.cleaning);
      this.buttonText('shop-batch-sell', pickLabel, actionX, barY, width, BATCH_BAR.height, 16);
    }
    if (this.selection) {
      if (this.selection.step === 'description') this.tradeModal.renderDescription(description ?? v, this.selection);
      else this.tradeModal.renderModal(modal);
    }
  }

  renderBox(
    v: UiSurface,
    lines: (string | undefined)[],
    confirm: () => void,
    options?: { total?: number; disabled?: boolean; cancel?: boolean },
  ): void {
    this.tradeModal.renderBox(v, lines, confirm, options);
  }
}
