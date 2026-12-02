import type { AssetLease } from '../application/assets.ts';
import type { ActorDefinition } from '../domain/content.ts';

// 只在渲染层登记；内容定义和存档继续只包含游戏数据。
const appearances = new WeakMap<ActorDefinition, () => AssetLease>();
const compositeSources = new WeakMap<ActorDefinition, readonly ActorDefinition[]>();

export function registerAppearance(actor: ActorDefinition, retain: () => AssetLease): void {
  appearances.set(actor, retain);
}

export function retainAppearance(actor: ActorDefinition): AssetLease | undefined {
  return appearances.get(actor)?.();
}

export function retireAppearance(actor: ActorDefinition): void {
  if (appearances.has(actor)) appearances.set(actor, () => {
    throw new DOMException('人物外观已释放', 'AbortError');
  });
}

/** 合并主合成外观与按需补合的局部动作外观，返回不可变新定义并联动持有全部底层租约。 */
export function mergeAppearances(base: ActorDefinition, ...extras: ActorDefinition[]): ActorDefinition {
  if (!extras.length) return base;
  const clips: ActorDefinition['clips'] = Object.assign({}, base.clips, ...extras.map(extra => extra.clips));
  const merged: ActorDefinition = { ...base, clips };
  const uniqueSources = [...new Set([base, ...extras].flatMap(actor => compositeSources.get(actor) ?? [actor]))];
  compositeSources.set(merged, uniqueSources);
  registerAppearance(merged, () => {
    const leases: AssetLease[] = [];
    try {
      for (const source of uniqueSources) {
        const lease = retainAppearance(source);
        if (lease) leases.push(lease);
      }
    } catch (error) {
      for (const lease of leases) lease.release();
      throw error;
    }
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        for (const lease of leases) lease.release();
      },
    };
  });
  return merged;
}
