import type { EntityPlacement, Facing, QuestGuidance, QuestGroupDefinition, StartPlacement, CampaignEnemyPlacement } from './content.ts';
import type { QuestRules } from './quest-book.ts';
import type { QuestPlaces, StoryGraph } from './story-graph.ts';
import type { StoryCondition } from './story-condition.ts';

type QuestAcceptance = 'automatic' | 'optional';

interface ExitRule { id:string; map:string; condition:StoryCondition }

export interface CampaignQuest extends QuestRules {
  title:string;
  description:string;
  descriptionTargets?:{target:string;characterId?:string;label?:string}[];
  giver?:string;
  giverCharacterId?:string;
  delivery?:string;
  deliveryCharacterId?:string;
  places?: QuestPlaces;
  targetChanges?:{goal:string;enemyId:string;actor:string;removeAfterInteraction:boolean;changedText:string;interactText:string}[];
  guidance:QuestGuidance;
  acceptance?:QuestAcceptance;
  offerScript?:string|null;
  completeScript?:string|null;
  progressText:string;
  completeText:string;
}
export interface CampaignPlacement extends EntityPlacement {
  map:string;
  facing?:Facing;
  condition:StoryCondition;
}
export interface Campaign extends StoryGraph {
  contentVersion:number;
  start:StartPlacement;
  quests:CampaignQuest[];
  questGroups:QuestGroupDefinition[];
  placements:CampaignPlacement[];
  mapEntryPlacements?:CampaignPlacement[];
  enemyPlacements?:CampaignEnemyPlacement[];
  exitRules?:ExitRule[];
}
