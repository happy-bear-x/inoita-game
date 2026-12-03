export class ActionPressGate {
  private pointer: number | null = null;
  press(pointer: number): boolean {
    if (this.pointer !== null) return false;
    this.pointer = pointer;
    return true;
  }
  release(pointer: number): void {
    if (this.pointer === pointer) this.pointer = null;
  }
  reset(): void {
    this.pointer = null;
  }
}
