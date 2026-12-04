import type { StoryUIContext } from '../application/ports.ts';
import type { StoryMenuPage } from './story-ui-signature.ts';
import { GOLD, type UiSurface, type ScrollArea } from './widgets.ts';
import type { MenuTextWriter } from './dom/menu-text.ts';
interface SystemPageHost {
  readonly body: UiSurface;
  navigate(page: StoryMenuPage): void;
  close(): void;
  scroll(name: string, x: number, y: number, width: number, height: number): ScrollArea;
  finishScroll(name: string, scroll: ScrollArea, height: number): void;
  refresh(): void;
}
type SystemPageApp = Pick<StoryUIContext, 'gm' | 'rescuePlayer' | 'reportStatus' | 'ui' | 'returnToMenu'>;

export class SystemPage {
  private readonly app: SystemPageApp;
  private readonly host: SystemPageHost;
  private reportingFor?: StoryUIContext['reportStatus'];
  constructor(app: SystemPageApp, host: SystemPageHost) { this.app = app; this.host = host; }
  private actions(): readonly [string, () => void][] {
    const list: [string, () => void][] = [
      ['保存游戏', () => this.host.navigate('save')],
      ['读取存档', () => this.host.navigate('load')],
      ['设置', () => this.host.navigate('settings')],
      ['脱离卡死', () => this.onRescue()],
      ['上报当前状态', () => { void this.onReportStatus(); }],
    ];
    if (this.app.gm) list.push(['调试', () => this.host.navigate('debug')]);
    list.push(['返回主菜单', () => { this.host.close(); this.app.returnToMenu?.(); }]);
    return list;
  }
  private onRescue(): void {
    const result = this.app.rescuePlayer?.();
    if (!result) this.app.ui.showInstant('当前不在游戏中');
    else if (!result.ok) this.app.ui.showInstant(`脱离卡死失败：${result.reason ?? '未知原因'}`);
    else if (!result.moved) this.app.ui.showInstant('当前位置正常，不需要脱离卡死');
    else this.app.ui.showInstant('已脱离卡死');
  }
  private async onReportStatus(): Promise<void> {
    const report = this.app.reportStatus;
    if (!report) {
      this.app.ui.showInstant('当前不在游戏中');
      return;
    }
    if (this.reportingFor === report) return;
    this.reportingFor = report;
    this.app.ui.showInstant('正在上报…');
    try {
      const result = await report();
      if (this.app.reportStatus !== report) return;
      this.app.ui.showInstant(result.ok ? '上报成功' : `上报失败：${result.reason ?? '未知原因'}`);
    } catch (error) {
      if (this.app.reportStatus !== report) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.app.ui.showInstant(`上报失败：${reason || '未知原因'}`);
    } finally {
      if (this.reportingFor === report) this.reportingFor = undefined;
    }
  }
  render(): void {
    const actions = this.actions();
    const scroll = this.host.scroll('system', 0, 0, 960, 431), content = scroll.content, gap = 80;
    actions.forEach(([label, action], index) => this.host.body.button('', 320, 70 + index * gap, 300, 66, action, { parent: content }).setData('label', label));
    this.host.finishScroll('system', scroll, 70 + (actions.length - 1) * gap + 66 + 20);
    this.host.refresh();
  }
  renderText(writer: MenuTextWriter): void {
    this.actions().forEach(([label], index) =>
      writer.add({ key: `system-action-${index}`, text: label, x: 502, y: 275 + index * 80, style: { size: 22, color: GOLD, anchorX: .5, anchorY: .5 }, scroll: 'system', clip: { top: 172, bottom: 603 } }));
  }
}
