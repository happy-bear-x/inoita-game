import type { Session, SessionState } from './session.ts';

/** 检查点摘要：用于阵亡界面展示回退位置与记录时刻，不必深拷贝整份快照。 */
export interface CheckpointSummary {
  mapId: string;
  mapName: string;
  savedAt: number;
}

export interface CheckpointSnapshot<WorldState> {
  session: SessionState;
  summary: CheckpointSummary;
  world: WorldState;
}

type CheckpointSessionSource = Pick<Session, 'hasLivingMember' | 'capturePersistentState'>;

/** 合并当前会话的存档级不可回滚进度（已拔出的古老武器），避免死亡回滚让同一把剑被反复拔取。 */
export function mergePreservedCheckpointProgress(
  target: SessionState,
  current?: Pick<Session, 'legendaryWeapons'>,
): SessionState {
  if (!current) return target;
  const currentUsed = current.legendaryWeapons.captureState().used;
  if (!currentUsed.length) return target;
  const merged = new Set<string>(target.legendaryWeapons?.used ?? []);
  for (const key of currentUsed) merged.add(key);
  return { ...target, legendaryWeapons: { used: [...merged].sort() } };
}

/** 单格内存安全检查点：使用与持久存档一致的紧凑会话快照，只由世界侧提供可序列化现场。 */
export class SessionCheckpoint<WorldState = undefined> {
  private snapshot?: CheckpointSnapshot<WorldState>;
  get available(): boolean { return !!this.snapshot; }

  /** 检查点里是否至少有一名存活队员（零深拷贝快速校验）。 */
  get hasLivingParty(): boolean {
    return !!this.snapshot && hasLivingParty(this.snapshot.session);
  }
  get summary(): CheckpointSummary | undefined { return this.snapshot ? { ...this.snapshot.summary } : undefined; }
  peek(): CheckpointSnapshot<WorldState> | undefined { return this.snapshot ? structuredClone(this.snapshot) : undefined; }
  /** 装回一份先前 `peek()` 出来的快照（剧情跳转前后恢复）；传 `undefined` 等价于清空。 */
  install(snapshot: CheckpointSnapshot<WorldState> | undefined): void {
    this.snapshot = snapshot ? structuredClone(snapshot) : undefined;
  }
  capture(session: CheckpointSessionSource, summary: CheckpointSummary, world: WorldState): boolean {
    // 全灭状态不是安全点：保留上一份快照，别让死亡面板恢复回来又立刻全灭。
    if (!session.hasLivingMember) return false;
    // 复用持久态快照（带子系统版本号缓存并剥离演出演员外观），避免热路径全量深拷贝。
    const state = session.capturePersistentState();
    this.snapshot = { session: state, summary: { ...summary }, world };
    return true;
  }
  clear(): void { this.snapshot = undefined; }
}

/**
 * 检查点会话里上阵队伍是否至少还有一人活着。
 * 旧测试或损坏的局部快照没有血量的，按「无法判断」放行，让真正的存档校验去拒绝。
 */
export function hasLivingParty(state: SessionState | undefined): boolean {
  if (!state) return true;
  const heroHealth = state.hero?.health ?? state.player?.health;
  const party = state.party;
  if (!party) return heroHealth === undefined ? true : heroHealth > 0;
  const members = new Map(party.members.map(member => [member.id, member.health]));
  const living = party.slots.some(id => {
    if (!id) return false;
    if (id === 'player') return (heroHealth ?? 0) > 0;
    return (members.get(id) ?? 0) > 0;
  });
  return living || (heroHealth === undefined ? true : heroHealth > 0);
}
