import type { ActorDefinition } from './content.ts';
import type { Campaign } from './campaign.ts';
import type { StoryPlayerState } from './story-interface.ts';
import { Session } from './session.ts';
import type { ItemCatalog } from './items.ts';
import { BattleCharacter, type CharacterStatsCatalog } from './character-stats.ts';
import type { BattleCatalog } from './battle.ts';
import type { CompanionCatalog } from './party.ts';

export interface StoryClass {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** 仅在调试（GM）模式的新游戏职业选择页显示；正式模式隐藏。 */
  debugOnly?: boolean;
  attributes: { name: string; value: number }[];
  previewActor: ActorDefinition;
  playerActor: ActorDefinition;
  player: StoryPlayerState;
}
export interface StoryClassCatalog {
  defaultClass: string;
  background: string;
  assets: { selected: string; title: string; start: string; startPressed: string;
    descriptionTop: string; attributesTop: string; panelLeft: string; panelRight: string };
  classes: StoryClass[];
}

/** 按当前是否处于调试模式过滤新游戏可选职业；读档仍直接查全量 `catalog.classes`。 */
export function visibleStoryClasses(catalog: StoryClassCatalog, debugMode = false): StoryClass[] {
  return debugMode ? catalog.classes : catalog.classes.filter(entry => !entry.debugOnly);
}

/** 职业决定装备与属性；剧情仍通过同一个主角身份引用凯恩。
 *
 *  主角基础定义里的剧情姿态供静态剧本校验与未挂载衣柜的无头会话使用；
 *  正式运行与剧情舞台均由衣柜按实时穿戴从 `wardrobe.storyPoses` 动态合成。
 */
export function newStorySession(campaign: Campaign, hero: ActorDefinition, selected: StoryClass, items?: ItemCatalog, stats?:CharacterStatsCatalog, battle?:BattleCatalog, companions?:CompanionCatalog): Session {
  const appearance = { ...hero, clips: { ...hero.clips, ...selected.playerActor.clips },
    effectAnchor: selected.playerActor.effectAnchor ?? hero.effectAnchor };
  const fighter=items&&stats?new BattleCharacter(selected.id,stats,items):undefined;
  return new Session(campaign, selected.player, { classId: selected.id, appearance }, items, fighter,battle,stats,companions);
}
