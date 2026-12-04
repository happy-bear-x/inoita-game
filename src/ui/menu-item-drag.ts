import type { UiPointer } from './dom/node.ts';

interface DragGhost {
  setPosition(x: number, y: number): unknown;
  destroy(): void;
}

interface DragScroll {
  contains(pointer: UiPointer): boolean;
  cancelGesture(): void;
}

interface DragGesture {
  entry: string;
  scroll: DragScroll;
  activate(): DragGhost | undefined;
  drop(entry: string, pointer: UiPointer): void;
}

interface DragHost {
  delay(ms: number, callback: () => void): { remove(): unknown };
  movementThreshold(): number;
  suspended(): boolean;
}

interface PendingDrag {
  gesture: DragGesture;
  pointer: number;
  x: number;
  y: number;
  timer?: { remove(): unknown };
  active: boolean;
  ghost?: DragGhost;
}

export class MenuItemDrag {
  private readonly host: DragHost;
  private pending?: PendingDrag;
  private clickSuppressed = false;
  private clickResetScheduled = false;

  constructor(host: DragHost) { this.host = host; }

  get suppressClick(): boolean { return this.clickSuppressed; }

  start(pointer: UiPointer, gesture: DragGesture): void {
    if (!gesture.scroll.contains(pointer)) return;
    this.cancel();
    this.clickSuppressed = false;
    this.clickResetScheduled = false;
    const pending: PendingDrag = { gesture, pointer: pointer.id, x: pointer.x, y: pointer.y, active: false };
    this.pending = pending;
    pending.timer = this.host.delay(350, () => {
      if (this.pending !== pending) return;
      if (this.host.suspended()) { this.cancel(); return; }
      pending.active = true;
      this.clickSuppressed = true;
      gesture.scroll.cancelGesture();
      if (this.pending !== pending) return;
      const ghost = gesture.activate();
      if (this.pending !== pending) ghost?.destroy();
      else pending.ghost = ghost;
    });
  }

  move(pointer: UiPointer): void {
    const pending = this.pending;
    if (!pending || pending.pointer !== pointer.id) return;
    if (!pending.active && Math.hypot(pointer.x - pending.x, pointer.y - pending.y) > this.host.movementThreshold()) this.cancel();
    else if (pending.active) pending.ghost?.setPosition(pointer.x, pointer.y);
  }

  end(pointer: UiPointer): void {
    const pending = this.pending;
    if (!pending || pending.pointer !== pointer.id) return;
    this.cancel();
    if (pending.active) pending.gesture.drop(pending.gesture.entry, pointer);
  }

  cancel(): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.timer?.remove();
    pending?.ghost?.destroy();
    this.scheduleClickReset();
  }

  /**
   * 拖拽松手时浏览器在同一轮事件派发里还会触发一次按钮点击，需要挡掉；
   * 但键盘选中不经过 pointerdown，抑制必须在本次松手之后自动解除，否则整局失效。
   */
  private scheduleClickReset(): void {
    if (!this.clickSuppressed || this.clickResetScheduled) return;
    this.clickResetScheduled = true;
    setTimeout(() => {
      this.clickResetScheduled = false;
      this.clickSuppressed = false;
    }, 0);
  }
}
