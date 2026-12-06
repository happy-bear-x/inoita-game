import { UiNode } from './dom/node.ts';
import { displaySettings } from '../application/display-settings.ts';
import { fullscreenActive, fullscreenStatus, setFullscreen } from '../application/fullscreen.ts';
import { controlSettings, nextControlMode, type ControlMode } from '../application/control-settings.ts';
import type { StoryUIContext } from '../application/ports.ts';
import { MENU_BODY_HEIGHT, MENU_BODY_WIDTH } from './menu-layout.ts';
import { GOLD, UiSurface, type ScrollArea } from './widgets.ts';
import { MenuTextLayer, type MenuTextWriter } from './dom/menu-text.ts';

const TITLE_Y = 8;
const ROW_START_Y = 56;
const ROW_STEP = 90;
const SETTINGS_ROWS = [
  'music',
  'effects',
  'fps',
  'frameRate',
  'renderScale',
  'textureBatching',
  'criticalDecorations',
  'weather',
  'fullscreen',
  'controlMode',
  'controlAction',
] as const;
type SettingsRowKey = typeof SETTINGS_ROWS[number];
const rowTop = (key: SettingsRowKey): number => ROW_START_Y + SETTINGS_ROWS.indexOf(key) * ROW_STEP;

const CONTROL_MODE_LABELS: Record<ControlMode, string> = { stick: '虚拟摇杆', dpad: '十字按键', keyboard: '电脑模式' };
const volumeText = (value: number): string => value <= 0 ? '关闭' : `${Math.round(value * 100)}%`;
interface SettingsPageHost {
  readonly body: UiSurface | undefined;
  readonly menuText: MenuTextLayer | undefined;
  scroll(name: string, x: number, y: number, width: number, height: number): ScrollArea;
  finishScroll(name: string, scroll: ScrollArea, height: number): void;
  openKeyBindingEditor(): void;
  openControlEditor(): void;
}
export class SettingsPage {
  private readonly app: Pick<StoryUIContext, 'audio'>;
  private readonly host: SettingsPageHost;
  private settingsFullscreenButton?: UiNode;
  constructor(app: Pick<StoryUIContext, 'audio'>, host: SettingsPageHost) { this.app = app; this.host = host; }
  syncFullscreen(): void { this.settingsFullscreenButton?.setData('label', `全屏：${fullscreenActive() ? '开启' : '关闭'}`); this.host.menuText?.renderPage('settings'); }
  destroy(): void { this.settingsFullscreenButton = undefined; }

  render(): void {
    const v = this.host.body!, audio = this.app.audio;
    const scroll = this.host.scroll('settings', 0, 0, MENU_BODY_WIDTH, MENU_BODY_HEIGHT), content = scroll.content;
    if (audio) for (const key of ['music', 'effects'] as const) {
      const top = rowTop(key);
      const slider = v.slider(key, 485, top + 33, 400, audio.settings[key], value => {
        audio.setVolume(key, value);
        this.host.menuText?.setText('settings', `${key}-value`, volumeText(value));
      }, content);
      void slider;
    }
    const fpsButton = v.button('', 485, rowTop('fps'), 220, 66, () => {
      displaySettings.setFps(!displaySettings.fps);
      fpsButton.setData('label', displaySettings.fps ? '开启' : '关闭');
      this.host.menuText?.renderPage('settings');
    }, { parent: content }).setData('label', displaySettings.fps ? '开启' : '关闭');
    const frameRateLimit = displaySettings.frameRateLimit;
    const frameRateButtons: UiNode[] = [];
    for (const [index, limit] of ([30, 60] as const).entries()) {
      frameRateButtons.push(v.button('', 485 + index * 230, rowTop('frameRate'), 220, 66, () => {
        displaySettings.setFrameRateLimit(limit);
        frameRateButtons.forEach((button, i) => button.getData('setSelected')?.(i === index));
      }, { parent: content, selected: frameRateLimit === limit }).setData('label', `${limit} 帧`));
    }
    const renderScale = displaySettings.renderScale;
    const scaleButtons: UiNode[] = [];
    for (const scale of ([1, 2, 3] as const)) {
      scaleButtons.push(v.button('', 485 + (scale - 1) * 140, rowTop('renderScale'), 120, 66, () => {
        displaySettings.setRenderScale(scale);
        scaleButtons.forEach((button, index) => button.getData('setSelected')?.(index + 1 === scale));
      }, { parent: content, selected: renderScale === scale }).setData('label', `${scale}×`));
    }
    const batching = displaySettings.textureBatching;
    const batchingLabel = { auto: '自动', multi: '多纹理', single: '单纹理' }[batching];
    const batchingButton = v.button('', 485, rowTop('textureBatching'), 260, 66, () => {
      const current = displaySettings.textureBatching;
      displaySettings.setTextureBatching(current === 'auto' ? 'multi' : current === 'multi' ? 'single' : 'auto');
      batchingButton.setData('label', `纹理批次：${{ auto: '自动', multi: '多纹理', single: '单纹理' }[displaySettings.textureBatching]}`);
      this.host.menuText?.renderPage('settings');
    }, { parent: content }).setData('label', `纹理批次：${batchingLabel}`);
    const decorations = displaySettings.criticalDecorations;
    const decorationsButton = v.button('', 485, rowTop('criticalDecorations'), 220, 66, () => {
      displaySettings.setCriticalDecorations(!displaySettings.criticalDecorations);
      decorationsButton.setData('label', displaySettings.criticalDecorations ? '开启' : '关闭');
      this.host.menuText?.renderPage('settings');
    }, { parent: content }).setData('label', decorations ? '开启' : '关闭');
    const weather = displaySettings.weather;
    const weatherButton = v.button('', 485, rowTop('weather'), 220, 66, () => {
      displaySettings.setWeather(!displaySettings.weather);
      weatherButton.setData('label', displaySettings.weather ? '开启' : '关闭');
      this.host.menuText?.renderPage('settings');
    }, { parent: content }).setData('label', weather ? '开启' : '关闭');
    const fullscreenTop = rowTop('fullscreen');
    const fullscreen = fullscreenStatus();
    if (fullscreen === 'available') {
      const active = fullscreenActive();
      this.settingsFullscreenButton = v.button('', 485, fullscreenTop, 220, 66, () => setFullscreen(!fullscreenActive()), { parent: content })
        .setData('label', '全屏：' + (active ? '开启' : '关闭'));
    } else {
      this.settingsFullscreenButton = undefined;
      const label = fullscreen === 'packaged' ? '已全屏' : '不支持';
      v.button('', 485, fullscreenTop, 220, 66, () => { }, { parent: content, disabled: true })
        .setData('label', '全屏：' + label);
    }
    const modeTop = rowTop('controlMode');
    const modeLabel = CONTROL_MODE_LABELS[controlSettings.mode];
    const modeButton = v.button('', 485, modeTop, 220, 66, () => {
      controlSettings.setMode(nextControlMode(controlSettings.mode));
      modeButton.setData('label', `操作方式：${CONTROL_MODE_LABELS[controlSettings.mode]}`);
      actionButton.setData('label', controlSettings.mode === 'keyboard' ? '修改键位' : '拖动调整');
      this.host.menuText?.renderPage('settings');
    }, { parent: content }).setData('label', `操作方式：${modeLabel}`);
    const actionTop = rowTop('controlAction');
    const actionButton = v.button('', 485, actionTop, 220, 66, () => {
      if (controlSettings.mode === 'keyboard') this.host.openKeyBindingEditor();
      else this.host.openControlEditor();
    }, { parent: content }).setData('label', controlSettings.mode === 'keyboard' ? '修改键位' : '拖动调整');
    this.host.finishScroll('settings', scroll, actionTop + 80);
    this.host.menuText?.renderPage('settings');
  }
  renderText(writer: MenuTextWriter): void {
    const audio = this.app.audio;
    const add = (key: string, value: string, x: number, y: number, size: number, anchorX = 0, anchorY = 0): void =>
      writer.add({ key, text: value, x, y, style: { size, color: GOLD, anchorX, anchorY }, scroll: 'settings', clip: { top: 0, bottom: MENU_BODY_HEIGHT } });
    add('title', '环境设置', 473, TITLE_Y, 29, .5, 0);
    if (audio) for (const [key, label] of [['music', '音乐'], ['effects', '音效']] as const) {
      const top = rowTop(key);
      add(`${key}-label`, label, 260, top + 15, 25);
      add(`${key}-value`, volumeText(audio.settings[key]), 903, top + 33, 18, 0, .5);
    }
    const fpsTop = rowTop('fps');
    add('fps-label', '帧率显示', 260, fpsTop + 15, 25);
    add('fps-toggle', displaySettings.fps ? '开启' : '关闭', 595, fpsTop + 33, 22, .5, .5);
    const frameRateTop = rowTop('frameRate');
    add('frame-rate-label', '帧率上限', 260, frameRateTop + 15, 25);
    add('frame-rate-30', '30 帧', 595, frameRateTop + 33, 22, .5, .5);
    add('frame-rate-60', '60 帧', 825, frameRateTop + 33, 22, .5, .5);
    const scaleTop = rowTop('renderScale');
    add('render-scale-label', '画面精度', 260, scaleTop + 15, 25);
    for (const scale of ([1, 2, 3] as const)) add(`render-scale-${scale}`, `${scale}×`, 545 + (scale - 1) * 140, scaleTop + 33, 22, .5, .5);
    add('render-scale-hint', '数字越大越清晰，最高到屏幕', 260, scaleTop + 50, 16);
    const batchingTop = rowTop('textureBatching');
    const batchingLabel = { auto: '自动', multi: '多纹理', single: '单纹理' }[displaySettings.textureBatching];
    add('texture-batching-label', '纹理批次', 260, batchingTop + 15, 25);
    add('texture-batching-toggle', batchingLabel, 615, batchingTop + 33, 22, .5, .5);
    const criticalTop = rowTop('criticalDecorations');
    add('critical-label', '暴击光效', 260, criticalTop + 15, 25);
    add('critical-toggle', displaySettings.criticalDecorations ? '开启' : '关闭', 595, criticalTop + 33, 22, .5, .5);
    const weatherTop = rowTop('weather');
    add('weather-label', '天气效果', 260, weatherTop + 15, 25);
    add('weather-toggle', displaySettings.weather ? '开启' : '关闭', 595, weatherTop + 33, 22, .5, .5);
    const fullscreenTop = rowTop('fullscreen');
    add('fullscreen-label', '全屏', 260, fullscreenTop + 15, 25);
    const fullscreen = fullscreenStatus();
    add('fullscreen-toggle', fullscreen === 'available' ? (fullscreenActive() ? '开启' : '关闭') : (fullscreen === 'packaged' ? '已全屏' : '不支持'),
      595, fullscreenTop + 33, 22, .5, .5);
    const modeTop = rowTop('controlMode');
    add('control-mode-label', '操作方式', 260, modeTop + 15, 25);
    add('control-mode-toggle', CONTROL_MODE_LABELS[controlSettings.mode], 595, modeTop + 33, 22, .5, .5);
    const actionTop = rowTop('controlAction');
    const keyboard = controlSettings.mode === 'keyboard';
    add('control-action-label', keyboard ? '键位设置' : '控件位置', 260, actionTop + 15, 25);
    add('control-action-toggle', keyboard ? '修改键位' : '拖动调整', 595, actionTop + 33, 22, .5, .5);
  }
}
