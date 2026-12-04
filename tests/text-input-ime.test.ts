import test from 'node:test';
import assert from 'node:assert/strict';
import { installMenuDom, domWindow, type MenuElement } from './support/menu-dom.ts';
import { TextPrompt } from '../src/ui/text-prompt.ts';
import { CloudCredentialsInput } from '../src/ui/cloud-credentials-input.ts';

type FakeInput = MenuElement & { value: string };

function inputEvent(composing: boolean): Event {
  const event = new Event('input', { bubbles: true });
  Object.defineProperty(event, 'isComposing', { value: composing });
  return event;
}

function compositionEnd(): Event {
  return new Event('compositionend', { bubbles: true });
}

test('save name prompt leaves IME composition alone and normalizes after it ends', t => {
  t.after(installMenuDom());
  const prompt = new TextPrompt();
  t.after(() => prompt.close());
  prompt.show({ title: '存档名称', initial: '', onConfirm() {}, onCancel() {} });
  const root = domWindow.children[0]!.children.find(node => node.className === 'text-prompt')!;
  assert.ok(root, '弹窗已挂到文档');
  const body = root.children[0]!.children.find(node => node.className === 'text-prompt-body')!;
  const input = body.children[0] as FakeInput;
  input.value = "xi'an";
  input.dispatchEvent(inputEvent(true));
  assert.equal(input.value, "xi'an", '拼字期间不改写输入法的临时文本');
  input.value = '你好 世界';
  input.dispatchEvent(compositionEnd());
  assert.equal(input.value, '你好世界', '拼字结束后再过滤空格');
  input.value = '第一章!';
  input.dispatchEvent(inputEvent(false));
  assert.equal(input.value, '第一章', '非拼字输入仍按原规则过滤');
});

test('cloud account input skips IME composition and normalizes at composition end', t => {
  t.after(installMenuDom());
  const values: string[] = [];
  const view = new CloudCredentialsInput({ onAccount: value => values.push(value), onPassword() {} });
  t.after(() => view.destroy());
  view.show();
  const layer = document.getElementById('game-frame') as unknown as MenuElement;
  const root = layer.children.find(node => node.className === 'cloud-credentials')!;
  assert.ok(root, '账号输入层已挂到画框');
  const account = root.children[0] as FakeInput;
  account.value = 'ni hao';
  account.dispatchEvent(inputEvent(true));
  assert.equal(account.value, 'ni hao', '拼字期间不回写输入框');
  assert.deepEqual(values, [], '拼字期间不把临时文本写回账号状态');
  account.value = '玩家 一';
  account.dispatchEvent(compositionEnd());
  assert.equal(account.value, '玩家一', '拼字结束后再过滤');
  assert.deepEqual(values, ['玩家一']);
});
