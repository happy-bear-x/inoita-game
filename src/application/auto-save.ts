import type { SaveGame } from '../domain/save-game.ts';
import type { Session } from '../domain/session.ts';

interface AutoSavePorts<World = unknown> {
  /** 世界还没就绪（换图、未进图）时返回 undefined，这一次就不写。 */
  capture(): SaveGame<World> | undefined;
  /** 同步写自动槽；页面即将隐藏等不能等下一帧的路径用它。 */
  write(game: SaveGame<World>): void;
  /** 常规写自动槽：允许先截存档缩略图再写；不提供时退回同步 `write`。 */
  writeAsync?(game: SaveGame<World>, isLatest: () => boolean): Promise<void>;
  /** 只在游戏进行中启用；标题页和职业选择页没有可存的世界。 */
  enabled(): boolean;
  /** 演出或菜单锁着时不抢写，等解锁后再写。 */
  locked?: () => boolean;
  now?: () => number;
}

const DEFAULT_DEBOUNCE_MS = 1200;
const DEFAULT_MIN_GAP_MS = 2000;
const DEFAULT_RETRY_MS = 2000;
const DEFAULT_INTERVAL_MS = 300_000;

/**
 * 自动存档：把「进图、剧情事件完成、任务变化、定时」四种触发合并成低频写入。
 *
 * 触发可能在同一秒里连着来（进图后立刻播剧情、剧情里接任务），所以 `request` 只记
 * 一次待写，去抖窗口结束后写一份；两次写入之间至少隔 `minGapMs`，避免写风暴。
 */
export class AutoSaver<World = unknown> {
  private readonly ports: AutoSavePorts<World>;
  private readonly debounceMs: number;
  private readonly minGapMs: number;
  private readonly retryMs: number;
  private debounce?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private lastWrite = -Infinity;
  private waiting = false;
  private writeSequence = 0;

  constructor(ports: AutoSavePorts<World>, options: { debounceMs?: number; minGapMs?: number; retryMs?: number } = {}) {
    this.ports = ports;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.minGapMs = options.minGapMs ?? DEFAULT_MIN_GAP_MS;
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  }

  /** 记一次待写；窗口内的重复触发合并。 */
  request(): void {
    if (!this.ports.enabled() || this.debounce) return;
    this.debounce = setTimeout(() => { this.debounce = undefined; this.flush(); }, this.debounceMs);
  }

  /** 立即尝试写入；条件不满足时安排重试。`stop()` 之后不再重试。 */
  flush(): void {
    if (!this.ports.enabled()) return;
    const now = this.ports.now?.() ?? Date.now();
    if ((this.ports.locked?.() ?? false) || now - this.lastWrite < this.minGapMs) {
      this.retry();
      return;
    }
    const game = this.ports.capture();
    if (!game) { this.retry(); return; }
    this.waiting = false;
    this.lastWrite = now;
    const sequence = ++this.writeSequence;
    if (this.ports.writeAsync) {
      void this.ports.writeAsync(game, () => sequence === this.writeSequence).catch(error => console.warn('自动存档写入失败', error));
      return;
    }
    try { this.ports.write(game); }
    catch (error) { console.warn('自动存档写入失败', error); }
  }

  /**
   * 页面即将隐藏、进程可能被系统回收时同步写一次。
   * 跳过去抖与最小间隔，也不安排重试；调用方负责在进入挂起状态之前调用。
   */
  flushForBackground(): void {
    if (!this.ports.enabled()) return;
    if (this.debounce) { clearTimeout(this.debounce); this.debounce = undefined; }
    this.waiting = false;
    if (this.ports.locked?.() ?? false) return;
    const game = this.ports.capture();
    if (!game) return;
    this.lastWrite = this.ports.now?.() ?? Date.now();
    this.writeSequence++;
    try { this.ports.write(game); }
    catch (error) { console.warn('自动存档写入失败', error); }
  }

  /**
   * 任务接取/完成时触发自动存档。任务状态也可能由导演的交互路径直接改，
   * 不只走剧情提交，所以订阅会话；纯目标进度推进不触发。
   */
  watchQuests(session: Session): () => void {
    let statuses = new Map<string, string>([...session.quests].map(([id, state]) => [id, state.status]));
    let version = session.questBook.version;
    let restoration = session.restorationVersion;
    return session.subscribe(() => {
      if (session.restorationVersion !== restoration) {
        restoration = session.restorationVersion;
        version = session.questBook.version;
        statuses = new Map<string, string>([...session.quests].map(([id, state]) => [id, state.status]));
        return;
      }
      if (session.questBook.version === version) return;
      version = session.questBook.version;
      let changed = false;
      const next = new Map<string, string>();
      for (const [id, state] of session.quests) {
        next.set(id, state.status);
        if (statuses.get(id) !== state.status) {
          // 诊断记录所有真实状态变化（含可接取、可交付），存档仍只在接取和完成时触发。
          globalThis.storyDiagnostics?.record('quest-change', { quest: id, status: state.status }, false);
          if (state.status === 'active' || state.status === 'completed') changed = true;
        }
      }
      statuses = next;
      if (changed) this.request();
    });
  }

  /** 定时存档；重复调用会先停掉旧计时器。 */
  start(intervalMs = DEFAULT_INTERVAL_MS): void {
    this.stopTimer();
    this.interval = setInterval(() => this.request(), intervalMs);
  }

  stop(): void {
    this.writeSequence++;
    this.stopTimer();
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = undefined;
    this.waiting = false;
  }

  private retry(): void {
    if (this.waiting || this.debounce) return;
    this.waiting = true;
    this.debounce = setTimeout(() => { this.debounce = undefined; this.waiting = false; this.flush(); }, this.retryMs);
  }

  private stopTimer(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }
}
