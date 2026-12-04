import { formalPresentation } from './formal-presentation.ts';
import { domAssets } from './dom/assets.ts';
import { uiMount, type UiPointer, UiNode, UiImage, type UiSceneHost } from './dom/node.ts';
import { UI_EVENTS } from '../application/ui-events.ts';
import type { FormalUiContext } from '../application/ports.ts';
import { uiOcclusion, type GameUI, type GameUiView } from './game-ui.ts';
import { UiSurface, loadUiImages, GOLD } from './widgets.ts';
import { TEXT_COLORS } from './text-style.ts';
import { dialoguePages, layoutDialogueText, revealedRuns, type DialoguePage, type DialogueTextLayout } from './dialogue-text.ts';
import { instantMessagePoint } from './instant-message.ts';
import { FormalModalView } from './formal-modal-view.ts';
import { FormalChoiceView } from './formal-choice-view.ts';
import { SceneUiAssets } from './ui-asset-host.ts';
import { QuestPopup } from './panels/quest-popup.ts';
import { screenCoverage, surfaceScreenPoint } from './panels/modal-placement.ts';
import { withSurfaceTextMetrics } from './panels/description-text.ts';
import { frameRect, readSafeArea } from './viewport.ts';
import type { AssetLease } from '../application/assets.ts';
import type { DomLabel } from './dom/dom-ui.ts';

const DIALOGUE_TEXT_COLOR = '#f5eedf';

export class FormalUiView implements GameUiView {
  private readonly app: FormalUiContext;
  private surface!: UiSurface;
  private questPopup!: QuestPopup;
  private signature = '';
  private dialogueShell = false;
  private dialoguePortraitParent?: UiNode;
  private dialoguePortrait?: UiImage;
  private dialogueSpeakerSignature = '';
  private dialogueBodySignature = '';

  private dialogueLayout?: DialogueTextLayout;
  private baseLease?: AssetLease;
  private readonly uiAssets: SceneUiAssets;
  private readonly scene: UiSceneHost;
  private readonly request = new AbortController();
  private disposed = false;
  private background!: UiNode;
  private blocker!: UiNode;
  private domInstant?: DomLabel;
  private readonly instantStyle = new WeakMap<DomLabel, { text: string; alpha: string }>();
  private domSpeaker?: DomLabel;
  private modalView!: FormalModalView;
  private dialogueDomRuns: DomLabel[] = [];
  private choiceView!: FormalChoiceView;

  constructor(scene: UiSceneHost, app: FormalUiView['app'], assets: SceneUiAssets) { this.scene = scene; this.app = app; this.uiAssets = assets; }
  resize(): void { this.modalView.invalidate(); this.signature = ''; this.layoutDomText(); this.sync(this.app.ui); this.app.ui.reflowDialogue(); }
  create(): void {
    this.background = new UiNode(this.scene, uiMount(this.scene, 'overlay')).setSize(1, 1).setFillStyle(0, 1).setDepth(998); this.blocker = new UiNode(this.scene, uiMount(this.scene, 'overlay')).setSize(1, 1).setDepth(999).setInteractive();
    this.blocker.on('pointerdown', (pointer: UiPointer) => this.app.ui.pressDialogue(pointer.id))
      .on('pointerup', (pointer: UiPointer) => this.app.ui.releaseDialogue(pointer.id))
      .on('pointerupoutside', () => this.app.ui.resetInput());
    this.surface = new UiSurface(this.scene, 960, 640, 1000, 'overlay');
    const domUi = this.app.domUi;
    if (domUi) {
      this.domInstant = domUi.label('screen', 'dom-instant', { x: .5, y: 0 });
      this.domSpeaker = domUi.label('overlay', 'dom-speaker');
      this.layoutDomText();
    }
    this.modalView = new FormalModalView(this.scene, this.app);
    this.choiceView = new FormalChoiceView(this.scene, this.app.domUi);
    this.questPopup = new QuestPopup(this.scene, () => this.app.ui.ready && !this.app.ui.suspended, this.app.domUi);
    this.surface.enabled = () => !this.app.ui.suspended;
    void loadUiImages(['/assets/ui/loading-background.webp'], undefined, this.request.signal).then(lease => { if (this.disposed) { lease.release(); return; } this.baseLease = lease; this.signature = ''; this.sync(this.app.ui); }).catch(error => { if (!this.request.signal.aborted) console.error(error); });
    this.sync(this.app.ui);
  }
  destroy(): void {
    if (this.disposed) return; this.disposed = true; this.request.abort();
    this.uiAssets.releaseContent(); this.surface?.destroy(); this.questPopup?.destroy(); this.baseLease?.release(); this.domInstant?.remove(); this.domInstant = undefined; this.domSpeaker?.remove(); this.domSpeaker = undefined; for (const run of this.dialogueDomRuns) run.remove(); this.dialogueDomRuns.length = 0; this.choiceView?.destroy(); this.modalView?.destroy();
    this.background?.destroy(); this.blocker?.destroy();
  }
  key = (event: KeyboardEvent): boolean => {
    if (this.app.ui.suspended || this.app.ui.worldRebuildCover) return false;
    if (this.app.ui.keyBindingEditing) return false;
    if (this.app.storyUI?.menuOpen) return false;
    if (this.app.ui.defeatState && event.key === 'Escape') { event.preventDefault(); this.app.ui.cancelDefeatConfirmation(); return true; }
    if (this.app.ui.quest) { this.questPopup.key(event); return true; }
    if (event.key === 'Enter' || event.key === ' ') { if (this.app.ui.canSkip) { event.preventDefault(); this.app.ui.advance(); return true; } }
    if (this.app.ui.loadingState || this.app.ui.defeatState || (typeof window !== 'undefined' && window.innerHeight > window.innerWidth)) return this.modalView.key(event);
    return this.app.ui.choices ? this.choiceView.key(event) : this.surface.key(event);
  };
  /**
   * 菜单打开时 `key` 会让路，输入路由不能再声明独占：否则弹层把按键吞掉，
   * 菜单又收不到，整场键盘谁都收不到。菜单关闭时按原有弹层规则独占。
   */
  modalExclusive = (): boolean => {
    if (this.app.storyUI?.menuOpen) return false;
    return this.app.ui.suspended || this.app.ui.worldRebuildCover || !!this.app.ui.defeatState
      || !!this.app.ui.quest || !!this.app.ui.loadingState || !!this.app.ui.choices;
  };
  resetInput(): void { this.scene.game?.events?.emit(UI_EVENTS.cancelInput); }
  update(): void { this.syncInstantMessage(); this.choiceView?.update(); }
  private syncInstantMessage(): void {
    const ui = this.app.ui, message = ui.instant.text;
    const hidden = !message || !!ui.loadingState || ui.defeated || ui.suspended || ui.worldRebuildCover || !!ui.dialogueLine || !!ui.choices || !!ui.quest;
    if (!this.domInstant) return;
    this.domInstant.setVisible(!hidden);
    if (hidden) { this.instantStyle.delete(this.domInstant); return; }
    this.domInstant.setText(message!);
    const alpha = String(ui.instant.alpha), cached = this.instantStyle.get(this.domInstant);
    if (cached?.text === message && cached.alpha === alpha) return;
    this.instantStyle.set(this.domInstant, { text: message!, alpha });
    this.domInstant.setStyle({ opacity: alpha });
  }
  private layoutDomText(): void {
    const scale = this.surfacePoint(0, 0).scale, frame = frameRect(), point = instantMessagePoint(frame.width, frame.height);
    this.domInstant?.setPosition(point.x, point.y);
    this.domInstant?.setStyle({
      fontSize: `${Math.max(12, 24 * scale)}px`,
      color: GOLD,
      textShadow: '0 1px 2px rgba(0,0,0,.7)',
      maxWidth: `${Math.max(240, frame.width - 32)}px`,
      whiteSpace: 'pre-wrap',
      textAlign: 'center',
      zIndex: '2',
    });
  }
  async preloadPortraits(files: string[], signal: AbortSignal, progress: (value: number) => void): Promise<void> {
    const missing = [...new Set(files)].filter(file => !domAssets.peek(file));
    if (!missing.length) { progress(1); return; }
    await this.uiAssets.preloadFiles(missing, signal, progress);
  }
  async portrait(file: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted(); this.request.signal.throwIfAborted(); if (domAssets.peek(file)) return;
    const lease = await loadUiImages([file], undefined, signal ?? this.request.signal);
    if (this.disposed || signal?.aborted) { lease.release(); signal?.throwIfAborted(); this.request.signal.throwIfAborted(); }
    this.uiAssets.retain(lease);
  }
  private dialogueSafeEdges(): { left: number; right: number } {
    const frame = frameRect(), safe = readSafeArea(), scale = this.surface.root.scaleX || 1;
    const physicalLeft = -this.surface.root.x / scale;
    return { left: physicalLeft + safe.left / scale, right: physicalLeft + (frame.width - safe.right) / scale };
  }
  private textBox(ui: GameUI): { x: number; y: number; width: number; lines: number; size: number } {
    const edges = this.dialogueSafeEdges(), usable = edges.right - edges.left;
    if (ui.dialogueLine?.presentation === 'screen') return { x: edges.left + 60, y: 240, width: usable - 120, lines: 4, size: 28 };
    const left = ui.dialogueLine?.actor === ui.playerActor && !!ui.portraitFile;
    return { x: edges.left + (left ? 452 : 30), y: 478, width: usable - (ui.portraitFile ? 482 : 60), lines: 3, size: 24 };
  }
  /**
   * 用真实 Text 的上下文量文字：与 Phaser 自己排版时的度量一致，分页和绘制才不会各切各的。
   * 行高取 `Text.height + lineSpacing`——`UiSurface.text` 固定 `lineSpacing: 5`，
   * 逐行画的间距要和它原来一次画整段时一样。探测用的 Text 用完即毁，不会留在画面上。
   */
  private dialogueMetrics<T>(size: number, use: (measure: (text: string) => number, lineHeight: number) => T): T {
    return withSurfaceTextMetrics(this.surface, size, use);
  }
  paginate(ui: GameUI, text: string): DialoguePage[] {
    const box = this.textBox(ui);
    return this.dialogueMetrics(box.size, measure => dialoguePages(text, { width: box.width, lines: box.lines, measure }));
  }
  renderText(ui: GameUI): void {
    const layout = this.dialogueLayout; if (!layout) return;
    let index = 0;
    for (const line of revealedRuns(layout, ui.revealed))
      for (const run of line.runs) { const target = this.dialogueDomRuns[index++]; if (target) target.setText(run.text); }
  }
  /**
   * 只重建对白正文：框、立绘、说话人和控件留在原地，正文 Text 按位置复用。
   * Phaser 的每个 Text 都有自己的画布纹理；翻页时销毁再新建几十个是演出卡顿的主因。
   */
  private surfacePoint(x: number, y: number): { x: number; y: number; scale: number } {
    return surfaceScreenPoint(this.surface, x, y);
  }
  private hideDialogueDom(): void {
    this.domSpeaker?.setVisible(false);
    for (const run of this.dialogueDomRuns) run.setVisible(false);
  }
  private renderDialogueBody(ui: GameUI): void {
    const domUi = this.app.domUi; if (!domUi) return;
    const box = this.textBox(ui), screen = ui.dialogueLine?.presentation === 'screen';
    const next: { text: string; x: number; y: number; color: string }[] = [];
    this.dialogueMetrics(box.size, (measure, lineHeight) => {
      const layout = layoutDialogueText(ui.dialoguePageMarkup, DIALOGUE_TEXT_COLOR, box.width, measure);
      this.dialogueLayout = layout;
      const top = screen ? 320 - layout.lines.length * lineHeight / 2 : box.y;
      layout.lines.forEach((line, index) => {
        const offset = screen ? (box.width - line.width) / 2 : 0;
        for (const run of line.runs) next.push({ text: run.text, x: box.x + offset + run.x, y: top + index * lineHeight, color: run.key });
      });
    });
    for (const [index, run] of next.entries()) {
      let target = this.dialogueDomRuns[index];
      if (!target) { target = domUi.label('overlay', 'dom-dialogue-run'); this.dialogueDomRuns.push(target); }
      const point = this.surfacePoint(run.x, run.y);
      target.setText(run.text).setPosition(point.x, point.y);
      target.setStyle({ fontSize: `${Math.max(10, box.size * point.scale)}px`, color: run.color });
      target.setVisible(true);
    }
    for (let index = next.length; index < this.dialogueDomRuns.length; index++)this.dialogueDomRuns[index].setVisible(false);
    this.renderText(ui);
  }
  private syncDialogueSpeaker(ui: GameUI, signature: string): void {
    this.dialogueSpeakerSignature = signature;
    const parent = this.dialoguePortraitParent, v = this.surface, line = ui.dialogueLine; if (!parent || !v || !line) return;
    const edges = this.dialogueSafeEdges(), left = line.actor === ui.playerActor;
    if (ui.portraitFile) {
      if (!this.dialoguePortrait) this.dialoguePortrait = v.image(ui.portraitFile, left ? edges.left : edges.right, 606, undefined, 516, parent);
      else if (this.dialoguePortrait.getData('file') !== ui.portraitFile) this.dialoguePortrait.load(ui.portraitFile);
      this.dialoguePortrait.setPosition(left ? edges.left : edges.right, 606).setOrigin(left ? 0 : 1, 1).setVisible(true);
    } else this.dialoguePortrait?.setVisible(false);
    const point = this.surfacePoint(this.textBox(ui).x, 428), speaker = line.speaker ?? '';
    this.domSpeaker?.setText(speaker).setPosition(point.x, point.y).setStyle({ fontSize: `${Math.max(10, 25 * point.scale)}px`, color: TEXT_COLORS.primary }).setVisible(!!speaker);
  }

  sync(ui: GameUI): void {
    if (this.disposed || !this.surface) return;
    if (!ui.dialogueLine || uiOcclusion(ui) || ui.quest || ui.choices) this.hideDialogueDom();
    const portrait = window.innerHeight > window.innerWidth;
    const cover = ui.worldRebuildCover;
    const skipBackdrop = ui.skipBackdrop;
    const presentation = formalPresentation(ui, portrait, !!this.app.director?.canSkip);
    this.questPopup.sync(ui.quest, this.app.storyInterface?.assets ?? {}, id => ui.questItemName?.(id) ?? id, !!presentation.quest);
    this.modalView.sync(ui, portrait, cover);
    const showSkip = presentation.showSkip;
    const defeat = ui.defeatState;
    this.app.domUi?.setOccluded(uiOcclusion(ui));
    const shell = ui.dialogueLine
      ? JSON.stringify([ui.dialogueLine.presentation ?? 'box'])
      : null;
    const speakerSignature = JSON.stringify([ui.dialogueLine?.speaker, ui.dialogueLine?.actor, ui.portraitFile, ui.playerActor]);
    const bodySignature = JSON.stringify([ui.dialoguePageMarkup, ui.dialogueLine?.presentation, speakerSignature]);
    const signature = JSON.stringify([ui.mode, ui.loadingState?.label, !!ui.loadingState?.retry, ui.failed, ui.suspended, portrait, cover, skipBackdrop, defeat, shell, ui.dialogueLine ? null : ui.portraitFile, showSkip, ui.choices?.prompt, ui.choices?.description, ui.choices?.options, ui.quest?.definition.id, ui.quest?.kind]);
    if (signature === this.signature) {
      if (this.dialogueShell && !uiOcclusion(ui) && bodySignature !== this.dialogueBodySignature) {
        if (speakerSignature !== this.dialogueSpeakerSignature) this.syncDialogueSpeaker(ui, speakerSignature);
        this.dialogueBodySignature = bodySignature; this.renderDialogueBody(ui);
      }
      return;
    }
    this.signature = signature; this.dialogueShell = false; this.dialoguePortraitParent = undefined; this.dialoguePortrait = undefined; this.dialogueSpeakerSignature = ''; this.choiceView?.hide(ui.choices);
    const v = this.surface; v.clear(); v.layout(0); this.dialogueLayout = undefined; v.visible(true);
    const { width, height } = frameRect();
    this.background.setVisible(presentation.backgroundVisible).setSize(width, height)
      .setFillStyle(0x000000, presentation.backgroundAlpha);
    this.blocker.setVisible(presentation.blockInput).setSize(width, height); if (this.blocker.input) this.blocker.input.hitArea.setSize(width, height);
    if (presentation.panel === 'choice' && ui.choices) {
      this.choiceView.render(ui.choices);
    } else if (presentation.panel === 'dialogue' && ui.dialogueLine) {
      if (ui.dialogueLine.presentation !== 'screen') {
        const screen = screenCoverage(v); v.rect(screen.left, 399, screen.width, 218, 0x000000, .7); const edge = this.app.storyInterface?.assets['dialogue-edge']; if (edge) { v.image(edge, screen.left, 399, screen.width, 17); v.image(edge, screen.left, 600, screen.width, 17); }
        this.dialoguePortraitParent = v.container(0, 0); this.syncDialogueSpeaker(ui, speakerSignature);
      } else this.domSpeaker?.setVisible(false);
      this.renderDialogueBody(ui);
      this.dialogueShell = true;
    }
    if (showSkip) { const skin = this.app.controlSkin; v.button('', this.dialogueSafeEdges().right - 168, 16, 136, 62, () => this.app.director?.skip(), { image: skin?.skip ? skin.skip : undefined, pressed: skin?.['skip-pressed'], guard: () => ui.ready && !ui.suspended && !!this.app.director?.canSkip }).setData('label', '跳过'); }
    this.dialogueBodySignature = bodySignature;
    if (uiOcclusion(ui)) { this.hideDialogueDom(); this.choiceView?.hide(ui.choices); }
    v.layout(0);
  }
}
