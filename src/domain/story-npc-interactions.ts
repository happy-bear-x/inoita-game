import type { Campaign, CampaignQuest } from './campaign.ts';
import type { ActorDefinition, ChoiceOption, DialogueLine, EntityPlacement } from './content.ts';
import type { InnRestQuote } from './inns.ts';
import { moneyText } from './money.ts';
import { healerRevivalQuote } from './party-revival.ts';
import type { Session } from './session.ts';
import type { StoryEvent } from './story-graph.ts';

export interface StoryNpcInteractionHost {
  readonly campaign: Campaign;
  readonly session: Session;
  readonly signal: AbortSignal;
  dialogue(line: DialogueLine): Promise<void>;
  choice(prompt: string, options: ChoiceOption[], description?: string): Promise<ChoiceOption>;
  questNotice(kind: 'start' | 'complete', quest: CampaignQuest): Promise<void>;
  notifyInteraction(actorId: string, map: string | undefined, entityId: string): Promise<boolean>;
  approach(event: StoryEvent, entity: Pick<EntityPlacement, 'actor' | 'characterId' | 'id'>, map?: string): Promise<boolean>;
  allowsAutomaticEvent(event: StoryEvent): boolean;
  script(name: string): Promise<boolean>;
  markManualCheckpoint(): void;
  projectTargetInteraction(signal: AbortSignal): Promise<void>;
}

export async function runHealerVisit(host: StoryNpcInteractionHost, actor: ActorDefinition, revive: () => void): Promise<void> {
  const quote = healerRevivalQuote(host.session);
  if (!quote.memberIds.length) {
    await host.dialogue({ actor: actor.id, speaker: actor.name, text: '现在没有需要复活的同伴。' });
    return;
  }
  const answer = await host.choice(
    actor.name,
    [{ label: '复活同伴', value: 'revive' }, { label: '离开', value: 'cancel' }],
    `${actor.description}\n\n复活费用：${moneyText(quote.cost)}`,
  );
  if (answer.value !== 'revive') return;
  if (host.session.money < healerRevivalQuote(host.session).cost) {
    await host.dialogue({ actor: actor.id, speaker: actor.name, text: '金币不足，无法治疗受伤的灵魂。' });
    return;
  }
  revive();
  host.markManualCheckpoint();
}

export async function runInnkeeperVisit(
  host: StoryNpcInteractionHost,
  actor: ActorDefinition,
  quote: InnRestQuote,
  rest: () => void,
): Promise<void> {
  if (host.session.money < quote.cost) {
    await host.dialogue({ actor: actor.id, speaker: actor.name, text: '您的金币不足。' });
    return;
  }
  const description = `${actor.description ? `${actor.description}\n\n` : ''}休息费用：${moneyText(quote.cost)}`;
  const answer = await host.choice('是否现在休息？', [{ label: '休息', value: 'rest' }, { label: '离开', value: 'cancel' }], description);
  if (answer.value !== 'rest') return;
  rest();
  host.markManualCheckpoint();
}

export async function runEntityInteraction(
  host: StoryNpcInteractionHost,
  entity: EntityPlacement,
  actor: ActorDefinition,
): Promise<void> {
  const map = host.session.storyWorld.currentLocation?.map;
  if (await host.notifyInteraction(entity.actor, map, entity.id)) return;
  const near = host.session.nearEvent(entity, map);
  if (near && host.allowsAutomaticEvent(near) && await host.approach(near, entity, map)) return;
  if (entity.objective) {
    if (!host.session.canInteract(entity.objective, entity.id)) {
      await host.dialogue({ actor: entity.actor, speaker: actor.name, text: '现在没有需要在这里完成的任务。' });
    } else if (entity.afterInteractScript) {
      await host.script(entity.afterInteractScript);
    } else {
      host.session.interact(entity.objective, entity.id);
      host.markManualCheckpoint();
    }
    return;
  }
  await talkToNpc(host, entity, actor);
  host.session.interact(entity.actor, entity.id, entity.characterId);
  if (entity.id.startsWith('quest-target:')) {
    await host.projectTargetInteraction(host.signal);
    host.markManualCheckpoint();
  }
}

async function talkToNpc(host: StoryNpcInteractionHost, entity: EntityPlacement, actor: ActorDefinition): Promise<void> {
  const quest = host.session.npcQuestSlot(entity.actor, entity.characterId);
  if (!quest) {
    const text = entity.hint || actor.description;
    if (!text) return;
    await host.dialogue({ actor: entity.actor, speaker: entity.name ?? actor.name, text });
    return;
  }
  const status = host.session.status(quest.id);
  if (quest.interactionEvent) {
    const event = host.campaign.events.find(candidate => candidate.id === quest.interactionEvent)!;
    await host.approach(event, entity, host.session.storyWorld.currentLocation?.map);
    return;
  }
  if (status === 'available') {
    if (quest.offerScript) await host.script(quest.offerScript);
    else {
      host.session.accept(quest.id);
      host.markManualCheckpoint();
      await host.questNotice('start', quest);
    }
  } else if (status === 'ready') {
    await settleQuest(host, quest);
    if (!quest.completeScript) {
      host.markManualCheckpoint();
      await host.questNotice('complete', quest);
    }
  } else {
    await host.dialogue({ actor: entity.actor, speaker: actor.name, text: quest.progressText });
  }
}

async function settleQuest(host: StoryNpcInteractionHost, quest: CampaignQuest): Promise<void> {
  if (quest.completeScript) await host.script(quest.completeScript);
  else host.session.complete(quest.id);
}
