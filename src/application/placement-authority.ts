import type { PlacementAuthority } from '../domain/content.ts';

interface PlacementAuthoritySource {
  readonly id: string;
  readonly authority?: PlacementAuthority;
}

/**
 * 内容编译期的一次性规则：显式 `authority` 优先，旧内容再按 ID 约定解码。
 *
 * 这里的结果会被写回解析后的内容；领域层只读字段，不再运行时拼前缀。
 */
export function resolvePlacementAuthority(value: PlacementAuthoritySource): PlacementAuthority {
  if (value.authority) return value.authority;
  const id = value.id;
  if (id.startsWith('quest-npc-located-')) return 'registered';
  if (id.startsWith('quest-npc-')) return 'npc';
  if (id.startsWith('story-') || id.startsWith('quest-target:')) return 'story';
  return 'static';
}
