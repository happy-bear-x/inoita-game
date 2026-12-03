const indexes = new WeakMap<readonly object[], Map<string, object>>();

export function combatActor<T extends object>(actors: readonly T[], id: string, key: (actor: T) => string): T | undefined {
  let index = indexes.get(actors);
  if (!index) { index = new Map(actors.map(actor => [key(actor), actor])); indexes.set(actors, index); }
  return index.get(id) as T | undefined;
}
export function refreshCombatActors(actors: readonly object[]): void { indexes.delete(actors); }
