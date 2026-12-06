import type { UiNode } from '../dom/node.ts';
import { GOLD, type ScrollArea, type UiSurface } from '../widgets.ts';
import { AUTO_SAVE_SLOT, MANUAL_SAVE_SLOT_COUNT, saveSlotLabel, type SaveSlotRef, type SlotSummaryReading } from '../../domain/save-game.ts';

export function newestFirstSlots(read: (slot: number) => SlotSummaryReading): number[] {
  const readings = new Map<number, SlotSummaryReading>();
  const savedAt = (slot: number): number => {
    let reading = readings.get(slot);
    if (reading === undefined) { reading = read(slot); readings.set(slot, reading); }
    if (reading.kind !== 'ok') return -1;
    const value = reading.summary.savedAt;
    return typeof value === 'number' && Number.isFinite(value) ? value : -1;
  };
  return Array.from({ length: MANUAL_SAVE_SLOT_COUNT }, (_, slot) => slot)
    .sort((left, right) => savedAt(right) - savedAt(left) || left - right);
}

export const SAVE_BOARD = {
  panelWidth: 668,
  rowWidth: 634, rowHeight: 150, rowStep: 166, rowInset: 17,
  frameWidth: 668, frameHeight: 184
} as const;

export interface SaveBoardLayout {
  readonly autoTop: number;
  readonly listTop: number;
  readonly listHeight: number;
}

export const SAVE_BOARD_LAYOUT: SaveBoardLayout = {
  autoTop: 56,
  listTop: 56 + SAVE_BOARD.rowStep,
  listHeight: 386
};

const EMPTY_WIDTH = 173, EMPTY_HEIGHT = 68;
const PORTRAIT_HEIGHT = 126;
const SHOT_X = 20, SHOT_WIDTH = 180, SHOT_HEIGHT = 101;
const TEXT_X = 216, TEXT_WIDTH = 300;
const SAVE_SLOT_TEXT = '#e6d9a0';
const SAVE_SLOT_TIME_TEXT = '#b9ad86';
const CONTROL_WIDTH = 96, CONTROL_GAP = 20, CONTROL_COLUMN = CONTROL_WIDTH + CONTROL_GAP;

export interface SaveBoardControl { text: string; label: string; action: () => void }
export interface SaveBoardRow {
  reading: SlotSummaryReading;
  action?: () => void;
  label: string;
  title: string;
  auto?: boolean;
  controls?: readonly SaveBoardControl[];
}
interface SaveBoardAssets { frame: string; empty: string }

export interface SaveBoardTextSpec {
  key: string; text: string; x: number; y: number; size: number; color?: string; width?: number;
  anchorX?: number; anchorY?: number;
  scroll?: string; clip?: { top: number; bottom: number };
}
export interface SaveBoardTextSink { add(spec: SaveBoardTextSpec): void }

export function saveBoardOrigin(width: number, layout: SaveBoardLayout = SAVE_BOARD_LAYOUT): { x: number; y: number } {
  return { x: Math.round((width - SAVE_BOARD.panelWidth) / 2), y: layout.autoTop };
}

export function saveRowTitle(ref: SaveSlotRef, reading: SlotSummaryReading): string {
  const name = reading.kind === 'ok' ? reading.summary.name : undefined;
  if (ref === AUTO_SAVE_SLOT) return saveSlotLabel(ref);
  return name || saveSlotLabel(ref);
}

/** 存档时间：`2026-10-19 21:04`。手工补零，不依赖 Intl。 */
function formatSavedAt(savedAt?: number): string {
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return '';
  const date = new Date(savedAt), pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function drawSaveBoardRow(
  view: UiSurface, assets: SaveBoardAssets, origin: { x: number; y: number }, top: number,
  row: SaveBoardRow, parent?: UiNode, sink?: SaveBoardTextSink, layout: SaveBoardLayout = SAVE_BOARD_LAYOUT
): UiNode | undefined {
  view.image(assets.frame, origin.x, top, SAVE_BOARD.frameWidth, SAVE_BOARD.frameHeight, parent);
  const left = origin.x + SAVE_BOARD.rowInset, bottom = top + SAVE_BOARD.rowInset;
  const key = parent ? `list-${top}` : `auto-${top}`;
  const text = (part: string, value: string, x: number, y: number, width: number, size: number, color: string,
    anchorX = 0, anchorY = 0): void => {
    if (!sink) {
      const result = view.text(value, x, y, width, size, color, parent);
      if (anchorX || anchorY) result.setOrigin(anchorX, anchorY);
      return;
    }
    const offset = parent ? saveBoardOrigin(view.width, layout) : { x: 0, y: 0 };
    sink.add({
      key: `${key}-${part}`, text: value, x: offset.x + x, y: (parent ? layout.listTop : 0) + y, width: width || undefined,
      size, color, anchorX, anchorY,
      ...(parent ? { scroll: 'slots', clip: { top: layout.listTop, bottom: layout.listTop + layout.listHeight } } : {})
    });
  };
  if (row.reading.kind === 'ok') {
    const summary = row.reading.summary;
    if (summary.screenshot) {
      const shotY = bottom + 12 + Math.round((PORTRAIT_HEIGHT - SHOT_HEIGHT) / 2);
      view.imageContain(summary.screenshot, left + SHOT_X, shotY, SHOT_WIDTH, SHOT_HEIGHT, parent);
    }
    text('title', row.title, left + TEXT_X, bottom + 14, TEXT_WIDTH, 24, SAVE_SLOT_TEXT);
    text('map', summary.mapName, left + TEXT_X, bottom + 48, TEXT_WIDTH, 20, SAVE_SLOT_TEXT);
    text('level', `LV.${summary.level} · ${summary.className}`, left + TEXT_X, bottom + 78, TEXT_WIDTH, 18, SAVE_SLOT_TEXT);
    const savedAt = formatSavedAt(summary.savedAt);
    if (savedAt) text('time', savedAt, left + TEXT_X, bottom + 106, TEXT_WIDTH, 18, SAVE_SLOT_TIME_TEXT);
  } else {
    view.image(assets.empty, origin.x + Math.round((SAVE_BOARD.panelWidth - EMPTY_WIDTH) / 2), top + Math.round((SAVE_BOARD.frameHeight - EMPTY_HEIGHT) / 2), EMPTY_WIDTH, EMPTY_HEIGHT, parent);
    if (row.reading.kind === 'unreadable') {
      text('title', row.title, left + TEXT_X, bottom + 14, TEXT_WIDTH, 24, SAVE_SLOT_TEXT);
      text('status', row.reading.reason, left + TEXT_X, bottom + 48, TEXT_WIDTH, 18, SAVE_SLOT_TIME_TEXT);
    } else if (row.auto) {
      text('title', row.title, left + 170, bottom + 58, 340, 24, SAVE_SLOT_TEXT);
    }
  }
  const rowButton = row.action ? view.button('', left, bottom, row.controls?.length ? SAVE_BOARD.rowWidth - CONTROL_COLUMN : SAVE_BOARD.rowWidth, SAVE_BOARD.rowHeight, row.action,
    { bare: true, parent }).setData('label', row.label) : undefined;
  row.controls?.forEach((control, index) => {
    const x = left + SAVE_BOARD.rowWidth - CONTROL_WIDTH;
    const y = bottom + (index === 0 ? 20 : 76);
    view.button('', x, y, CONTROL_WIDTH, 44, control.action, { parent }).setData('label', control.label);
    text(`control-${index}`, control.text, x + CONTROL_WIDTH / 2, y + 22, 0, 20, GOLD, .5, .5);
  });
  return rowButton;
}


export class SaveBoardList {
  private readonly rows = new Map<number, { top: number; nodes: UiNode[]; texts: SaveBoardTextSpec[]; button?: UiNode }>();
  constructor(privateView: UiSurface, privateScroll: ScrollArea, privateAssets: SaveBoardAssets,
    rowFor: (slot: number) => SaveBoardRow, layout: SaveBoardLayout = SAVE_BOARD_LAYOUT) {
    this.view = privateView; this.scroll = privateScroll; this.assets = privateAssets; this.rowFor = rowFor; this.layout = layout;
  }
  private readonly view: UiSurface;
  private readonly scroll: ScrollArea;
  private readonly assets: SaveBoardAssets;
  private readonly rowFor: (slot: number) => SaveBoardRow;
  private readonly layout: SaveBoardLayout;

  render(order: readonly number[]): SaveBoardTextSpec[] {
    this.rows.clear(); order.forEach((slot, index) => this.paint(slot, index)); return this.texts(order);
  }
  update(changed: number, order: readonly number[]): SaveBoardTextSpec[] {
    const previous = this.rows.get(changed);
    if (previous) { for (const node of previous.nodes) node.destroy(); this.rows.delete(changed); }
    order.forEach((slot, index) => {
      const row = this.rows.get(slot), top = index * SAVE_BOARD.rowStep;
      if (!row) { this.paint(slot, index); return; }
      const delta = top - row.top; if (!delta) return;
      row.top = top; for (const node of row.nodes) node.setY(node.y + delta);
      for (const spec of row.texts) spec.y += delta;
    });
    this.view.pruneDestroyed(); return this.texts(order);
  }
  updateTitle(slot: number, title: string): void {
    const row = this.rows.get(slot); if (!row) return;
    row.button?.setData('label', title);
    const spec = row.texts.find(value => value.key === `save-slot-${slot}-title`); if (spec) spec.text = title;
  }
  private texts(order: readonly number[]): SaveBoardTextSpec[] { return order.flatMap(slot => this.rows.get(slot)?.texts ?? []); }
  private paint(slot: number, index: number): void {
    const top = index * SAVE_BOARD.rowStep, before = new Set(this.scroll.content.list), texts: SaveBoardTextSpec[] = [];
    let button: UiNode | undefined;
    button = drawSaveBoardRow(this.view, this.assets, { x: 0, y: 0 }, top, this.rowFor(slot), this.scroll.content, {
      add: spec => {
        spec.key = `save-slot-${slot}-${spec.key.replace(/^list-\d+-/, '')}`; texts.push(spec);
      }
    }, this.layout);
    const nodes = this.scroll.content.list.filter(node => !before.has(node));
    this.rows.set(slot, { top, nodes, texts, button });
  }
}
