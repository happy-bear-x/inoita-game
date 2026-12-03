import { SKILL_BINDING_ACTIONS, type KeyBindingAction } from '../../domain/key-bindings.ts';
import type { KeyBindingPreferences } from '../../application/key-bindings.ts';
import { editingText, type InputRouter } from '../../application/input-router.ts';

export interface KeyboardSceneSource {
  readonly input?: {
    readonly keyboard?: {
      on(event: 'keydown', fn: (event: KeyboardEvent) => unknown): unknown;
      off(event: 'keydown', fn: (event: KeyboardEvent) => unknown): unknown;
    } | null;
  };
}

interface KeyboardActionHandlers {
  skill(slot: number): void;
  cycle(): void;
  previousMember(): void;
  nextMember(): void;
}

export class KeyboardActions {
  private readonly scene: KeyboardSceneSource;
  private readonly bindings: KeyBindingPreferences;
  private readonly handlers: KeyboardActionHandlers;
  private unregisterInput?: () => void;
  private readonly keydown = (event: KeyboardEvent): boolean => {
    if (event.isComposing || editingText()) return false;
    for (let index = 0; index < SKILL_BINDING_ACTIONS.length; index++) {
      if (this.dispatch(SKILL_BINDING_ACTIONS[index], event, () => this.handlers.skill(index + 1))) return true;
    }
    if (this.dispatch('wheel.next', event, () => this.handlers.cycle())) return true;
    if (this.dispatch('party.previous', event, () => this.handlers.previousMember())) return true;
    return this.dispatch('party.next', event, () => this.handlers.nextMember());
  };

  constructor(scene: KeyboardSceneSource, bindings: KeyBindingPreferences, handlers: KeyboardActionHandlers, router?: InputRouter) {
    this.scene = scene; this.bindings = bindings; this.handlers = handlers;
    if (router) this.unregisterInput = router.register('world', this.keydown);
    else scene.input?.keyboard?.on('keydown', this.keydown);
  }

  private dispatch(action: KeyBindingAction, event: KeyboardEvent, run: () => void): boolean {
    if (!this.bindings.matches(action, event)) return false;
    event.preventDefault();
    if (!event.repeat) run();
    return true;
  }

  destroy(): void {
    this.unregisterInput?.();
    this.unregisterInput = undefined;
    this.scene.input?.keyboard?.off('keydown', this.keydown);
  }
}
