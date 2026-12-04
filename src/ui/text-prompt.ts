import { skinPrompt, placePrompt } from './dom/prompt-shell.ts';
import { SAVE_NAME_MAX_LENGTH, sanitizeSaveName } from '../domain/save-game.ts';

interface TextPromptOptions {
  title: string;
  initial: string;
  scale?: () => number;
  onConfirm(value: string): void;
  onCancel(): void;
}

/**
 * 手机系统键盘的输入层：原生 input 覆盖在画布之上，确认/取消后自己摘掉。
 *
 * 为什么不用 Phaser 画：手机的系统键盘只能由真实的 `<input>` 唤起，画布上画的
 * 文本框敲不出中文。这里只负责存档改名；修改密码用独立的三项表单。
 */
export class TextPrompt {
  private root?: HTMLDivElement;
  private form?: HTMLFormElement;
  private input?: HTMLInputElement;
  private options?: TextPromptOptions;
  private readonly cancelOnHide = () => { if (this.options) this.cancel(); };
  /** 输入框失焦后 Escape 也要能取消；在文档捕获阶段截住，避免外层键盘路由再处理一次。 */
  private readonly escape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.options) return;
    event.preventDefault();
    event.stopPropagation();
    this.cancel();
  };
  /**
   * 手机键盘弹出时 `visualViewport` 会缩小：把卡片放在可视区中心，
   * 输入框才不会被键盘盖住。没有 `visualViewport` 时退回窗口尺寸。
   */
  private releaseSkin?: () => void;
  private readonly place = () => placePrompt(this.form);

  get active(): boolean { return !!this.root; }

  show(options: TextPromptOptions): void {
    this.close();
    if (typeof document === 'undefined') return;
    this.options = options;
    const root = document.createElement('div');
    root.className = 'text-prompt';
    const form = document.createElement('form');
    form.autocomplete = 'off';
    const title = document.createElement('p');
    title.textContent = options.title;
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'text';
    input.enterKeyHint = 'done';
    input.maxLength = SAVE_NAME_MAX_LENGTH;
    input.setAttribute('autocomplete', 'off');
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.value = sanitizeSaveName(options.initial);
    const actions = document.createElement('div');
    actions.className = 'text-prompt-actions';
    const confirm = document.createElement('button');
    confirm.type = 'submit';
    confirm.textContent = '确定';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '取消';
    actions.append(confirm, cancel);
    form.append(title, input, actions);
    this.releaseSkin = skinPrompt(form, title, actions, options.scale);
    root.append(form);
    document.body.append(root);
    this.root = root; this.form = form; this.input = input;
    const normalize = (): void => {
      const filtered = sanitizeSaveName(input.value);
      if (filtered !== input.value) input.value = filtered;
    };
    input.addEventListener('input', event => {
      // 拼字过程中输入法会临时插入空格或分词撇号，回写会打断组合；等拼字结束再规范化。
      if ((event as InputEvent).isComposing) return;
      normalize();
    });
    input.addEventListener('compositionend', normalize);
    form.addEventListener('submit', event => { event.preventDefault(); this.confirm(); });
    cancel.addEventListener('click', () => this.cancel());
    if (typeof document !== 'undefined') document.addEventListener('keydown', this.escape, true);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', this.cancelOnHide, { once: true });
      window.addEventListener('resize', this.place);
      window.visualViewport?.addEventListener('resize', this.place);
      window.visualViewport?.addEventListener('scroll', this.place);
    }
    this.place();
    input.focus();
    input.select();
  }

  close(): void {
    if (typeof document !== 'undefined') document.removeEventListener('keydown', this.escape, true);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', this.cancelOnHide);
      window.removeEventListener('resize', this.place);
      window.visualViewport?.removeEventListener('resize', this.place);
      window.visualViewport?.removeEventListener('scroll', this.place);
    }
    const input = this.input;
    input?.blur();
    this.releaseSkin?.(); this.releaseSkin = undefined;
    this.root?.remove();
    this.root = undefined; this.form = undefined; this.input = undefined; this.options = undefined;
  }

  private confirm(): void {
    const options = this.options;
    if (!options) return;
    this.options = undefined;
    options.onConfirm(sanitizeSaveName(this.input?.value ?? ''));
    this.close();
  }

  private cancel(): void {
    const options = this.options;
    this.options = undefined;
    this.close();
    options?.onCancel();
  }
}
