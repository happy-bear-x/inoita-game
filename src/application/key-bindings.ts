import {
  DEFAULT_KEY_BINDINGS,
  KEY_ACTIONS,
  KEY_ACTION_LABELS,
  bindingFromKey,
  bindingKey,
  reservedBindingReason,
  type KeyBinding,
  type KeyBindingAction
} from '../domain/key-bindings.ts';
import { deviceStorage, readJsonStorage, writeJsonStorage, type StorageLike } from './device-storage.ts';

export type { StorageLike };

export const KEY_BINDINGS_STORAGE_KEY = 'inotia4.keys.v1';
const FORMAT = 1;

function defaults(): Record<KeyBindingAction, KeyBinding> {
  return Object.fromEntries(KEY_ACTIONS.map(action => [action, { ...DEFAULT_KEY_BINDINGS[action] }])) as Record<KeyBindingAction, KeyBinding>;
}

/**
 * 本机键位偏好。键位不进存档、不参与 `SAVE_FORMAT`；
 * 写盘失败只影响刷新后的保留，当前运行仍用内存里的绑定。
 */
export class KeyBindingPreferences {
  private readonly storage: StorageLike | null;
  private bindings: Record<KeyBindingAction, KeyBinding>;
  private readonly listeners = new Set<() => void>();

  constructor(storage?: StorageLike | null) {
    this.storage = storage === undefined ? deviceStorage() : storage;
    this.bindings = this.load();
  }

  get(action: KeyBindingAction): KeyBinding { return { ...this.bindings[action] }; }

  /** 检查一次绑定能否写入；返回给玩家看的中文原因，`undefined` 表示可用。 */
  validate(action: KeyBindingAction, binding: KeyBinding): string | undefined {
    const reserved = reservedBindingReason(binding);
    if (reserved) return reserved;
    const owner = this.actionFor(binding, action);
    if (owner) return `已被「${KEY_ACTION_LABELS[owner]}」占用`;
    return undefined;
  }

  /** 写入失败时返回原因，不抛异常；成功时写盘并通知订阅者。 */
  set(action: KeyBindingAction, binding: KeyBinding): string | undefined {
    const error = this.validate(action, binding);
    if (error) return error;
    this.bindings[action] = { ...binding };
    this.save();
    return undefined;
  }

  reset(): void {
    this.bindings = defaults();
    this.save();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 按键与绑定逐项比较，修饰键也必须一致；输入法合成中不算按键。 */
  matches(action: KeyBindingAction, event: KeyboardEvent): boolean {
    if (event.isComposing) return false;
    const binding = this.bindings[action];
    return binding.code === (event.code || event.key)
      && binding.shift === event.shiftKey
      && binding.ctrl === event.ctrlKey
      && binding.alt === event.altKey
      && binding.meta === event.metaKey;
  }

  /** 这个按键当前属于哪个动作；`except` 用来排除正在重绑的动作本身。 */
  actionFor(binding: KeyBinding, except?: KeyBindingAction): KeyBindingAction | undefined {
    const key = bindingKey(binding);
    return KEY_ACTIONS.find(action => action !== except && bindingKey(this.bindings[action]) === key);
  }

  private load(): Record<KeyBindingAction, KeyBinding> {
    return readJsonStorage(this.storage, KEY_BINDINGS_STORAGE_KEY, saved => {
      const result = defaults();
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return result;
      const { format, bindings } = saved as { format?: unknown; bindings?: unknown };
      if (format !== FORMAT || !bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return result;

      // 先合并全部有效项再统一判重，避免互换两个已绑定按键时误判冲突
      for (const action of KEY_ACTIONS) {
        const raw = (bindings as Record<string, unknown>)[action];
        if (typeof raw !== 'string') continue;
        const binding = bindingFromKey(raw);
        if (!binding || reservedBindingReason(binding)) continue;
        result[action] = binding;
      }
      const owners = new Map<string, KeyBindingAction[]>();
      for (const action of KEY_ACTIONS) {
        const key = bindingKey(result[action]);
        const list = owners.get(key);
        if (list) list.push(action); else owners.set(key, [action]);
      }
      for (const actions of owners.values())
        if (actions.length > 1) for (const action of actions) result[action] = { ...DEFAULT_KEY_BINDINGS[action] };

      const seen = new Set<string>();
      for (const action of KEY_ACTIONS) {
        const key = bindingKey(result[action]);
        if (seen.has(key)) return defaults();
        seen.add(key);
      }
      return result;
    }, defaults());
  }

  private save(): void {
    writeJsonStorage(this.storage, KEY_BINDINGS_STORAGE_KEY, {
      format: FORMAT,
      bindings: Object.fromEntries(KEY_ACTIONS.map(action => [action, bindingKey(this.bindings[action])]))
    });
    for (const listener of this.listeners) listener();
  }
}

export const keyBindings = new KeyBindingPreferences();
