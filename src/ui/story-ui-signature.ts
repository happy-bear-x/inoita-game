import { AUTO_SAVE_SLOT, MANUAL_SAVE_SLOT_COUNT, type SaveSlotRef, type SlotSummaryReading } from '../domain/save-game.ts';
import type { Session } from '../domain/session.ts';
import type { FullscreenStatus } from '../application/fullscreen.ts';
import type { ControlMode } from '../application/control-settings.ts';
import type { FrameRateLimit, RenderScale, TextureBatching } from '../application/display-settings.ts';

export const STORY_MENU_PAGES = [
  'status', 'bag', 'skills', 'party', 'quests', 'system',
  'save', 'load', 'settings', 'shop', 'crafting', 'forge', 'learn', 'debug'
] as const;
export type StoryMenuPage = typeof STORY_MENU_PAGES[number];

export interface StoryMenuSettingsView {
  music: number;
  effects: number;
  fps: boolean;
  frameRateLimit: FrameRateLimit;
  renderScale: RenderScale;
  textureBatching: TextureBatching;
  criticalDecorations: boolean;
  weather: boolean;
  fullscreen: FullscreenStatus;
  fullscreenActive: boolean;
  controlMode: ControlMode;
}

interface StoryMenuLearnView {
  entryId: string;
  selected?: string;
  message: string;
}

interface StoryMenuForgeView {
  targetId?: string;
  tab: string;
  confirming: boolean;
}

interface StoryMenuDebugView {
  noclip: boolean;
  doubleSpeed: boolean;
}

export interface StoryMenuViewModelSource {
  page: StoryMenuPage;
  selectedMemberId: string;
  session: Session;
  slotReading?: (slot: SaveSlotRef) => SlotSummaryReading;
  settings?: () => StoryMenuSettingsView;
  learn?: () => StoryMenuLearnView;
  forge?: () => StoryMenuForgeView;
  debug?: () => StoryMenuDebugView;
}

interface StoryMenuViewModel {
  page: StoryMenuPage;
  selectedMemberId?: string;
  bagRevision?: number;
  money?: number;
  questBookVersion?: number;
  skillsVersion?: number;
  memberLevel?: number;
  memberSkillsVersion?: number;
  memberPlayer?: string;
  skillPoints?: number;
  statPoints?: number;
  party?: string;
  groupModifiers?: string;
  slots?: string;
  settings?: StoryMenuSettingsView;
  learn?: StoryMenuLearnView;
  forge?: StoryMenuForgeView;
  debug?: StoryMenuDebugView;
}

function partyShape(session: Session): string {
  const party = session.party;
  return `${party?.activeIds.join('|') ?? ''}|${party?.controlledId ?? ''}`;
}

function groupShape(session: Session): string {
  return JSON.stringify(Object.entries(session.party?.groupModifiers() ?? {}).sort());
}

function partyDetail(session: Session): string {
  const party = session.party, hero = session.hero;
  return party?.activeIds.map(id => {
    if (id === 'player') return `player:${hero?.level ?? 0}:${hero?.skillPoints ?? 0}:${JSON.stringify(hero?.player ?? null)}`;
    const entry = party.get(id);
    return `${id}:${entry?.level ?? 0}:${entry?.skills.version ?? 0}:${JSON.stringify(entry?.player ?? null)}:${JSON.stringify([...(entry?.aiFrequency ?? new Map())])}`;
  }).join('|') ?? '';
}

function partyRosterShape(session: Session): string {
  const party = session.party;
  if (!party) return '';
  const snapshot = party.snapshot();
  const members = snapshot.members.map(member =>
    `${member.id}:${member.level}:${member.health}:${member.mana}:${member.experience}:${member.source}`).join(',');
  return `${snapshot.rosterSlots.join(',')}|${snapshot.reserves.join(',')}|${members}`;
}

function memberShape(session: Session, selectedMemberId: string): {
  level?: number;
  skillsVersion?: number;
  player?: string;
} {
  if (selectedMemberId === 'player') {
    return { level: session.hero?.level, player: JSON.stringify(session.hero?.player ?? null) };
  }
  const companion = session.party?.get(selectedMemberId);
  return { level: companion?.level, skillsVersion: companion?.skills.version, player: JSON.stringify(companion?.player ?? null) };
}

function slotsShape(read: ((slot: SaveSlotRef) => SlotSummaryReading) | undefined): string {
  if (!read) return '';
  const readings: SlotSummaryReading[] = [read(AUTO_SAVE_SLOT)];
  for (let slot = 0; slot < MANUAL_SAVE_SLOT_COUNT; slot++) readings.push(read(slot));
  return readings.map(reading => {
    if (reading.kind === 'empty') return 'empty';
    if (reading.kind === 'unreadable') return `unreadable:${reading.reason}`;
    const summary = reading.summary;
    return `ok:${summary.name ?? ''}:${summary.level}:${summary.className}:${summary.mapName}:${summary.savedAt ?? ''}:${summary.portrait}:${summary.screenshot?.length ?? 0}`;
  }).join('|');
}

export function storyMenuViewModel(source: StoryMenuViewModelSource): StoryMenuViewModel {
  const session = source.session, page = source.page;
  const bagRevision = session.bag.revision, money = session.money;
  const member = page === 'status' || page === 'bag' || page === 'skills' || page === 'crafting'
    ? memberShape(session, source.selectedMemberId) : undefined;
  switch (page) {
    case 'bag':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision, money,
        memberLevel: member?.level, party: partyShape(session) };
    case 'status':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision,
        memberLevel: member?.level, memberPlayer: member?.player,
        skillPoints: session.hero?.skillPoints ?? 0, statPoints: session.hero?.statPoints ?? 0,
        party: partyShape(session), groupModifiers: groupShape(session) };
    case 'skills':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision,
        skillsVersion: session.skills.version, memberSkillsVersion: member?.skillsVersion,
        memberLevel: member?.level, skillPoints: session.hero?.skillPoints ?? 0,
        party: partyShape(session) };
    case 'party':
      return { page, bagRevision, party: `${partyShape(session)}|${partyDetail(session)}|${partyRosterShape(session)}` };
    case 'quests':
      return { page, questBookVersion: session.questBook.version };
    case 'shop':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision, money, party: partyShape(session) };
    case 'crafting':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision, money,
        memberLevel: member?.level, party: partyShape(session) };
    case 'save':
    case 'load':
      return { page, slots: slotsShape(source.slotReading) };
    case 'settings':
      return { page, settings: source.settings?.() };
    case 'forge':
      return { page, selectedMemberId: source.selectedMemberId, bagRevision,
        forge: source.forge?.() ?? { tab: 'enchant', confirming: false } };
    case 'learn':
      return { page, bagRevision, skillsVersion: session.skills.version,
        learn: source.learn?.() ?? { entryId: '', message: '' } };
    case 'debug': {
      const detail = memberShape(session, source.selectedMemberId);
      return { page, selectedMemberId: source.selectedMemberId, bagRevision, money,
        questBookVersion: session.questBook.version,
        memberLevel: detail.level, memberPlayer: detail.player,
        skillPoints: session.hero?.skillPoints ?? 0, statPoints: session.hero?.statPoints ?? 0,
        party: `${partyShape(session)}|${partyDetail(session)}|${partyRosterShape(session)}`, groupModifiers: groupShape(session),
        debug: source.debug?.() ?? { noclip: false, doubleSpeed: false } };
    }
    case 'system':
      return { page };
    default:
      return { page };
  }
}

export function storyMenuSignature(source: StoryMenuViewModelSource): string {
  return JSON.stringify(storyMenuViewModel(source));
}
