import type { Campaign, CampaignQuest } from '../../domain/campaign.ts';
import { questTextParts } from '../../domain/quest-text.ts';
import type { GmActions } from '../../debug/gm-actions.ts';
import type { QuestCatalogEntry, QuestCatalogGroup } from '../../debug/quest-catalog.ts';
import { questJumpStages, type QuestStartMode, type QuestStartPlan } from '../../debug/quest-jump.ts';
import type { QuestStatus } from '../../domain/content.ts';
import { GOLD, type ScrollArea, type UiSurface } from '../widgets.ts';
import type { MenuTextClip } from '../dom/menu-text.ts';
import type { UiImage, UiNode } from '../dom/node.ts';
import { QuestSearchInput } from '../dom/quest-search-input.ts';

const QUEST_STATUS_LABELS: Record<QuestStatus, string> = {
  locked: '未解锁', available: '可接取', active: '进行中', ready: '待交付', completed: '已完成',
};
const QUEST_STATUS_COLORS: Record<QuestStatus, string> = {
  locked: '#8a7a62', available: '#8fd18a', active: '#ffd8a0', ready: '#ffb36b', completed: '#a9a294',
};
type QuestKindFilter = 'all' | 'main' | 'side';

const QUEST_ROW_HEIGHT = 56;
const QUEST_ENTRY_HEIGHT = 52;
const QUEST_LEFT = { x: 30, y: 70, width: 504, height: 350 } as const;
const QUEST_RIGHT = { x: 582, y: 70, width: 348, height: 350 } as const;
const QUEST_SEARCH = { x: QUEST_LEFT.x, y: 8, width: 210, height: 46 } as const;
const QUEST_FILTER = { x: QUEST_SEARCH.x + QUEST_SEARCH.width + 8, y: 8, width: 66, height: 46, gap: 6 } as const;
const QUEST_CONTENT_Y = 70;
const QUEST_DETAIL_HEIGHT = 282;
const QUEST_ENTRIES_HEIGHT = QUEST_RIGHT.y + QUEST_RIGHT.height - QUEST_CONTENT_Y;

export const clipText = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;

export const readableStoryText = (value: string): string => {
  const translated = value.replaceAll('보류_베스킨의 목걸이', '贝斯金的项链')
    .replaceAll('보류_뒷골목의 무법자들', '后巷的不法之徒').replaceAll('보류_위험한 연구', '危险的研究');
  if (/[가-힣]/.test(translated)) return '这段任务的中文说明尚未补全。';
  return translated.replace(/[·_]EP\d+[A-Z]?/g, '')
    .replace(/_BOSS战/g, '：首领战').replace(/BOSS/g, '首领').replaceAll('_', ' · ');
};

/** 调试页按纯文本显示任务说明，去掉 $R/$B/&N 这类原版排版标记。 */
const plainQuestText = (value: string): string =>
  questTextParts(readableStoryText(value)).map(part => 'break' in part ? ' ' : part.text).join('');

const normalizeQuestQuery = (value: string): string => value.replace(/\s+/g, '').toLowerCase();
const questTextMatches = (text: string, query: string): boolean =>
  text.replace(/\s+/g, '').toLowerCase().includes(query);

interface QuestSearchResult {
  group: QuestCatalogGroup;
  entry: QuestCatalogEntry;
}

function collectQuestSearchResults(
  groups: readonly QuestCatalogGroup[],
  query: string,
  extraText: (entry: QuestCatalogEntry) => string,
): QuestSearchResult[] {
  const results: QuestSearchResult[] = [];
  if (!query) return results;
  for (const group of groups) {
    const groupMatches = questTextMatches(group.definition.title, query)
      || questTextMatches(readableStoryText(group.definition.title), query);
    for (const entry of group.entries) {
      if (groupMatches || questTextMatches(entry.quest.title, query)
        || questTextMatches(readableStoryText(entry.quest.title), query)
        || questTextMatches(extraText(entry), query)) results.push({ group, entry });
    }
  }
  return results;
}

export interface GmQuestTabHost {
  readonly gm: GmActions;
  readonly campaign: Campaign;
  readonly hooks: {
    render(): void;
    requestStoryJump?(plan: QuestStartPlan): void;
  };
  readonly references: {
    readonly questRow?: string;
    readonly questRowSelected?: string;
    readonly questRowPressed?: string;
    readonly questReady?: string;
    readonly questMain?: string;
    readonly assets?: Readonly<Record<string, string>>;
    registerScroll?(name: string, scroll: ScrollArea): void;
    refresh?(): void;
    setText?(key: string, text: string): void;
    moveText?(key: string, text: string, y: number): void;
  };
  text(value: string, x: number, y: number, width?: number, size?: number, color?: string, scroll?: string, clip?: MenuTextClip): void;
  textAt(key: string, value: string, x: number, y: number, width?: number, size?: number, color?: string, scroll?: string, clip?: MenuTextClip): void;
  button(v: UiSurface, label: string, x: number, y: number, width: number, height: number, action: () => void, options?: Parameters<UiSurface['button']>[6], dataLabel?: string): UiNode;
  setResult(message: string): void;
}

export class GmQuestTabController {
  private readonly host: GmQuestTabHost;
  private readonly questSearch: QuestSearchInput;
  private questGroupId?: string;
  private questId?: string;
  private questPreview?: QuestStartPlan;
  private questList?: ScrollArea;
  private questEntryList?: ScrollArea;
  private questDetailScroll?: ScrollArea;
  private questListOffset = 0;
  private questListScrollTarget?: number;
  private questEntryOffset = 0;
  private questDetailOffset = 0;
  private questQuery = '';
  private questSearchList?: ScrollArea;
  private questSearchOffset = 0;
  private questInitialized = false;
  private kindFilter: QuestKindFilter = 'all';
  private readonly placementNames: ReadonlyMap<string, string>;

  constructor(host: GmQuestTabHost) {
    this.host = host;
    const placementNames = new Map<string, string>();
    for (const placement of host.campaign.placements) {
      if (placement.name) placementNames.set(placement.actor, placement.name);
    }
    this.placementNames = placementNames;
    this.questSearch = new QuestSearchInput({
      onInput: value => this.onQuestQuery(value),
      onSubmit: () => this.openFirstQuestSearchResult(),
      onEscape: () => this.clearQuestSearch(),
    });
  }

  get searchFocused(): boolean {
    return this.questSearch.focused;
  }

  layoutSearch(body: UiSurface, visible: boolean): void {
    if (!visible) { this.questSearch.hide(); return; }
    this.showQuestSearch(body);
  }

  hideSearch(): void {
    this.questSearch.hide();
  }

  refreshPreviewIfOpen(): void {
    if (this.questPreview) this.questPreview = this.previewQuest(this.questPreview.questId, this.questPreview.mode);
  }

  captureScrolls(): void {
    if (this.questList) { this.questListOffset = this.questListScrollTarget ?? this.questList.scrollTop; this.questListScrollTarget = undefined; this.questList = undefined; }
    if (this.questEntryList) { this.questEntryOffset = this.questEntryList.scrollTop; this.questEntryList = undefined; }
    if (this.questDetailScroll) { this.questDetailOffset = this.questDetailScroll.scrollTop; this.questDetailScroll = undefined; }
    if (this.questSearchList) { this.questSearchOffset = this.questSearchList.scrollTop; this.questSearchList = undefined; }
  }

  dispose(): void {
    this.questSearch.destroy();
    this.questSearchList = undefined;
  }

  render(body: UiSurface): string {
    this.showQuestSearch(body);
    const allGroups = this.host.gm.questCatalog();
    if (this.host.references.assets) {
      body.border(this.host.references.assets, 14, 56, 536, 378);
      body.border(this.host.references.assets, 566, 56, 380, 378);
    }
    if (!allGroups.length) {
      this.host.text('任务目录为空。', 60, 84, 900, 20);
      return '';
    }
    this.renderKindFilters(body);
    const groups = allGroups.filter(group => this.kindFilter === 'all' || group.kind === this.kindFilter);
    const group = groups.length ? this.questGroupFor(groups) : undefined;
    this.renderQuestGroupList(body, groups);
    const query = normalizeQuestQuery(this.questQuery);
    if (query) {
      this.renderQuestSearchResults(body, allGroups, query);
    } else if (!group) {
      this.questId = undefined; this.questPreview = undefined;
      this.host.text('当前筛选下没有任务组。', QUEST_RIGHT.x, QUEST_CONTENT_Y + 8, QUEST_RIGHT.width, 16, '#c8bda6');
    } else {
      const entry = group.entries.find(value => value.quest.id === this.questId);
      if (this.questId && !entry) { this.questId = undefined; this.questPreview = undefined; }
      if (this.questId) {
        if (this.questPreview?.questId !== this.questId) this.questPreview = this.previewQuest(this.questId);
        this.renderQuestDetail(body, group, this.questId);
      } else this.renderQuestGroupEntries(body, group);
    }
    const total = groups.reduce((count, value) => count + value.entries.length, 0);
    const scope = this.kindFilter === 'all' ? '全部' : this.kindFilter === 'main' ? '主线' : '支线';
    return `共 ${groups.length} 个任务组 · ${total} 个任务；当前显示${scope}任务，左栏按故事顺序排列。`;
  }

  private renderKindFilters(body: UiSurface): void {
    const filters: readonly [QuestKindFilter, string][] = [['all', '全部'], ['main', '主线'], ['side', '支线']];
    filters.forEach(([kind, label], index) => {
      this.host.button(body, label,
        QUEST_FILTER.x + index * (QUEST_FILTER.width + QUEST_FILTER.gap), QUEST_FILTER.y,
        QUEST_FILTER.width, QUEST_FILTER.height, () => this.setKindFilter(kind),
        { selected: this.kindFilter === kind, fontSize: 18 }, `任务筛选 ${label}`);
    });
    this.host.button(body, '当前',
      QUEST_FILTER.x + filters.length * (QUEST_FILTER.width + QUEST_FILTER.gap), QUEST_FILTER.y,
      QUEST_FILTER.width, QUEST_FILTER.height, () => this.jumpToCurrent(),
      { fontSize: 18 }, '回到当前任务');
  }

  private setKindFilter(kind: QuestKindFilter): void {
    if (this.kindFilter === kind) return;
    this.kindFilter = kind;
    this.questGroupId = undefined;
    this.questId = undefined;
    this.questPreview = undefined;
    this.questEntryOffset = 0;
    this.questDetailOffset = 0;
    this.questListOffset = 0;
    this.questListScrollTarget = undefined;
    this.clearQuestSearchState();
    this.host.setResult('');
    this.host.hooks.render();
  }

  private jumpToCurrent(): void {
    const allGroups = this.host.gm.questCatalog();
    const current = allGroups.find(group => group.current);
    if (!current) return;
    this.kindFilter = current.kind;
    this.questGroupId = current.definition.id;
    this.questId = undefined;
    this.questPreview = undefined;
    this.questEntryOffset = 0;
    this.questDetailOffset = 0;
    this.clearQuestSearchState();
    const index = allGroups
      .filter(group => group.kind === current.kind)
      .findIndex(group => group.definition.id === current.definition.id);
    this.questListOffset = Math.max(0, index * QUEST_ROW_HEIGHT - QUEST_ROW_HEIGHT);
    this.questListScrollTarget = this.questListOffset;
    this.host.setResult('');
    this.host.hooks.render();
  }

  private clearQuestSearchState(): void {
    this.questQuery = '';
    this.questSearch.setValue('');
    this.questSearch.blur();
    this.questSearchList = undefined;
    this.questSearchOffset = 0;
  }

  private showQuestSearch(body: UiSurface): void {
    const matrix = body.root.getWorldTransformMatrix();
    const origin = matrix.transformPoint(QUEST_SEARCH.x, QUEST_SEARCH.y);
    this.questSearch.show({
      left: origin.x, top: origin.y,
      width: QUEST_SEARCH.width * matrix.scaleX,
      height: QUEST_SEARCH.height * matrix.scaleY,
      fontSize: 16 * matrix.scaleY,
    }, { value: this.questQuery, placeholder: '搜索任务名或任务组' });
  }

  private onQuestQuery(value: string): void {
    if (value === this.questQuery) return;
    this.questQuery = value;
    this.questId = undefined; this.questPreview = undefined;
    this.questSearchList = undefined; this.questSearchOffset = 0;
    this.questEntryList = undefined; this.questEntryOffset = 0;
    this.questDetailScroll = undefined; this.questDetailOffset = 0;
    this.host.setResult('');
    this.host.hooks.render();
  }

  private openFirstQuestSearchResult(): void {
    const results = collectQuestSearchResults(
      this.host.gm.questCatalog(), normalizeQuestQuery(this.questQuery), entry => this.questSearchText(entry));
    const first = results[0];
    if (first) this.selectQuestSearchResult(first);
  }

  private questSearchText(entry: QuestCatalogEntry): string {
    const quest = entry.quest;
    const giver = quest.giver ? this.placementNames.get(quest.giver) ?? '' : '';
    const delivery = quest.delivery ? this.placementNames.get(quest.delivery) ?? '' : '';
    return `${plainQuestText(quest.description ?? '')} ${giver} ${delivery}`;
  }

  private clearQuestSearch(): void {
    const hadQuery = this.questQuery.length > 0;
    this.questSearch.blur();
    this.questSearch.setValue('');
    this.questQuery = '';
    if (!hadQuery) return;
    this.questSearchList = undefined; this.questSearchOffset = 0;
    this.questEntryList = undefined; this.questEntryOffset = 0;
    this.questDetailScroll = undefined; this.questDetailOffset = 0;
    this.host.setResult('');
    this.host.hooks.render();
  }

  private selectQuestSearchResult(result: QuestSearchResult): void {
    const groups = this.host.gm.questCatalog();
    const groupIndex = groups.findIndex(group => group.definition.id === result.group.definition.id);
    this.questSearch.blur();
    this.questSearch.setValue('');
    this.questQuery = '';
    this.questGroupId = result.group.definition.id;
    this.questId = result.entry.quest.id;
    this.questPreview = this.previewQuest(result.entry.quest.id);
    this.questSearchList = undefined; this.questSearchOffset = 0;
    this.questEntryList = undefined; this.questEntryOffset = 0;
    this.questDetailScroll = undefined; this.questDetailOffset = 0;
    this.questListScrollTarget = Math.max(0, groupIndex * QUEST_ROW_HEIGHT - QUEST_ROW_HEIGHT);
    this.questListOffset = this.questListScrollTarget;
    this.host.setResult('');
    this.host.hooks.render();
  }

  private renderQuestSearchResults(body: UiSurface, groups: readonly QuestCatalogGroup[], query: string): void {
    const results = collectQuestSearchResults(groups, query, entry => this.questSearchText(entry));
    const height = QUEST_ENTRIES_HEIGHT;
    const list = body.scroll(QUEST_RIGHT.x, QUEST_CONTENT_Y, QUEST_RIGHT.width, height);
    this.questSearchList = list;
    this.host.references.registerScroll?.('gm-quest-search', list);
    const clip = { top: QUEST_CONTENT_Y, bottom: QUEST_CONTENT_Y + height } as const;
    if (!results.length) {
      this.host.textAt('gm-quest-search-empty', '没有匹配的任务', QUEST_RIGHT.x, QUEST_CONTENT_Y + 8,
        QUEST_RIGHT.width, 16, '#c8bda6', 'gm-quest-search', clip);
    }
    const rowHeight = QUEST_ENTRY_HEIGHT;
    const cells = Array.from({ length: Math.ceil(height / rowHeight) + 1 }, (_, slot) => {
      const title = `gm-quest-search-${slot}-title`;
      const meta = `gm-quest-search-${slot}-meta`;
      let current: QuestSearchResult | undefined;
      const button = this.host.button(body, '', 0, slot * rowHeight, QUEST_RIGHT.width, rowHeight, () => {
        if (current) this.selectQuestSearchResult(current);
      }, {
        ...(this.host.references.questRow ? { image: this.host.references.questRow } : {}),
        ...(this.host.references.questRowPressed ? { pressed: this.host.references.questRowPressed } : {}),
        parent: list.content, guard: list.guard,
      });
      this.host.textAt(title, '', QUEST_RIGHT.x + 12, QUEST_CONTENT_Y + slot * rowHeight + 7,
        QUEST_RIGHT.width - 24, 16, GOLD, 'gm-quest-search', clip);
      this.host.textAt(meta, '', QUEST_RIGHT.x + 12, QUEST_CONTENT_Y + slot * rowHeight + 29,
        QUEST_RIGHT.width - 24, 12, '#c8bda6', 'gm-quest-search', clip);
      return {
        button,
        set: (value: QuestSearchResult | undefined, index: number): void => {
          current = value;
          button.setVisible(!!value);
          if (!value) {
            this.host.references.setText?.(title, ''); this.host.references.setText?.(meta, '');
            return;
          }
          const y = index * rowHeight;
          button.setPosition(0, y).setData('label', `搜索任务 ${readableStoryText(value.entry.quest.title)}`);
          const titleText = clipText(readableStoryText(value.entry.quest.title), 22);
          const kind = value.group.kind === 'main' ? '主线' : '支线';
          const map = this.questMap(value.entry.quest);
          const metaText = clipText(
            `${kind} · ${readableStoryText(value.group.definition.title)} · ${QUEST_STATUS_LABELS[value.entry.status]}${map ? ` · ${map}` : ''}`,
            30,
          );
          if (this.host.references.moveText) {
            this.host.references.moveText(title, titleText, QUEST_CONTENT_Y + y + 7);
            this.host.references.moveText(meta, metaText, QUEST_CONTENT_Y + y + 29);
          } else {
            this.host.references.setText?.(title, titleText);
            this.host.references.setText?.(meta, metaText);
          }
        },
      };
    });
    list.setHeight(Math.max(height, results.length * rowHeight));
    list.scrollTop = this.questSearchOffset;
    let firstRow = -1;
    const updateRows = () => {
      const first = Math.floor(list.scrollTop / rowHeight);
      if (first === firstRow) return;
      firstRow = first;
      cells.forEach((cell, slot) => cell.set(results[first + slot], first + slot));
    };
    list.onScroll = () => {
      this.questSearchOffset = list.scrollTop;
      updateRows();
      this.host.references.refresh?.();
    };
    updateRows();
  }

  private questGroupFor(groups: readonly QuestCatalogGroup[]): QuestCatalogGroup {
    if (!this.questInitialized) {
      this.questInitialized = true;
      const current = groups.find(group => group.current);
      if (current) {
        this.questGroupId = current.definition.id;
        this.questId = undefined;
        this.questPreview = undefined;
        this.questEntryOffset = 0; this.questDetailOffset = 0;
        this.questListOffset = Math.max(0, groups.indexOf(current) * QUEST_ROW_HEIGHT - QUEST_ROW_HEIGHT);
      }
    }
    let selected = groups.find(group => group.definition.id === this.questGroupId);
    if (!selected) {
      selected = groups.find(group => group.current) ?? groups[0]!;
      this.questGroupId = selected.definition.id;
      this.questId = undefined; this.questPreview = undefined;
    }
    return selected;
  }

  private renderQuestGroupList(body: UiSurface, groups: readonly QuestCatalogGroup[]): void {
    const list = body.scroll(QUEST_LEFT.x, QUEST_LEFT.y, QUEST_LEFT.width, QUEST_LEFT.height);
    this.questList = list;
    this.host.references.registerScroll?.('gm-quest-groups', list);
    const width = 500, height = QUEST_ROW_HEIGHT;
    const clip = { top: QUEST_LEFT.y, bottom: QUEST_LEFT.y + QUEST_LEFT.height } as const;
    const cells: {
      button: UiNode; main?: UiImage; ready?: UiImage;
      set(value: QuestCatalogGroup | undefined, index: number): void;
    }[] = Array.from({ length: Math.ceil(QUEST_LEFT.height / height) + 1 }, (_, slot) => {
      const title = `gm-quest-group-${slot}-title`;
      const summary = `gm-quest-group-${slot}-summary`;
      const tag = `gm-quest-group-${slot}-tag`;
      let current: QuestCatalogGroup | undefined;
      let faceFile: string | undefined;
      const button = this.host.button(body, '', 0, slot * height, width, height, () => {
        const item = current;
        if (!item) return;
        if (item.definition.id === this.questGroupId && !this.questId && !this.questQuery) return;
        this.questQuery = ''; this.questSearch.setValue(''); this.questSearch.blur();
        this.questSearchList = undefined; this.questSearchOffset = 0;
        this.questEntryList = undefined;
        this.questDetailScroll = undefined; this.questDetailOffset = 0;
        this.questEntryOffset = 0;
        this.questGroupId = item.definition.id;
        this.questId = undefined; this.questPreview = undefined;
        this.host.setResult('');
        this.host.hooks.render();
      }, {
        ...(this.host.references.questRow ? { image: this.host.references.questRow } : {}),
        ...(this.host.references.questRowPressed ? { pressed: this.host.references.questRowPressed } : {}),
        parent: list.content, guard: list.guard,
      });
      const main = this.host.references.questMain
        ? body.image(this.host.references.questMain, 5, 5, 63, 45, button) : undefined;
      const ready = this.host.references.questReady
        ? body.image(this.host.references.questReady, 441, 4, 54, 47, button) : undefined;
      this.host.textAt(title, '', QUEST_LEFT.x + 75, QUEST_LEFT.y + slot * height + 7, 360, 17, GOLD, 'gm-quest-groups', clip);
      this.host.textAt(summary, '', QUEST_LEFT.x + 75, QUEST_LEFT.y + slot * height + 31, 360, 13, '#c8bda6', 'gm-quest-groups', clip);
      this.host.textAt(tag, '', QUEST_LEFT.x + 12, QUEST_LEFT.y + slot * height + 20, 60, 14, '#d9b26b', 'gm-quest-groups', clip);
      return {
        button, main, ready,
        set: (value: QuestCatalogGroup | undefined, index: number): void => {
          current = value;
          button.setVisible(!!value);
          main?.setVisible(!!value && value.kind === 'main');
          ready?.setVisible(!!value?.ready);
          if (!value) {
            this.host.references.setText?.(title, ''); this.host.references.setText?.(summary, ''); this.host.references.setText?.(tag, '');
            return;
          }
          const y = index * height;
          button.setPosition(0, y).setData('label', `任务组 ${readableStoryText(value.definition.title)}`);
          const selected = value.definition.id === this.questGroupId;
          const face = button.getData('face') as UiImage | undefined;
          const file = selected ? this.host.references.questRowSelected ?? this.host.references.questRow : this.host.references.questRow;
          if (face && file && faceFile !== file) { faceFile = file; face.load(file); }
          const titleText = clipText(readableStoryText(value.definition.title), 24);
          const anchorText = value.kind === 'side' && this.kindFilter === 'side' && value.anchorMainGroupTitle
            ? ` · 解锁于${clipText(readableStoryText(value.anchorMainGroupTitle), 8)}` : '';
          const summaryText = this.questGroupSummary(value) + anchorText;
          const tagText = value.kind === 'side' ? '支线' : '';
          if (this.host.references.moveText) {
            this.host.references.moveText(title, titleText, QUEST_LEFT.y + y + 7);
            this.host.references.moveText(summary, summaryText, QUEST_LEFT.y + y + 31);
            this.host.references.moveText(tag, tagText, QUEST_LEFT.y + y + 20);
          } else {
            this.host.references.setText?.(title, titleText);
            this.host.references.setText?.(summary, summaryText);
            this.host.references.setText?.(tag, tagText);
          }
        },
      };
    });
    list.setHeight(Math.max(0, groups.length * height - 8));
    list.scrollTop = this.questListOffset;
    let firstRow = -1;
    const updateRows = () => {
      const first = Math.floor(list.scrollTop / height);
      if (first === firstRow) return;
      firstRow = first;
      cells.forEach((cell, slot) => cell.set(groups[first + slot], first + slot));
    };
    list.onScroll = () => {
      this.questListOffset = list.scrollTop;
      updateRows();
      this.host.references.refresh?.();
    };
    updateRows();
  }

  private questGroupSummary(group: QuestCatalogGroup): string {
    const summary = group.summary;
    const state = group.ready ? '待交付'
      : summary.active > 0 ? '进行中'
      : summary.available > 0 ? '可接取'
      : summary.completed === summary.total ? '已完成'
      : '未解锁';
    return `${group.current ? '当前 · ' : ''}${summary.completed}/${summary.total} 完成 · ${state}`;
  }

  private renderQuestGroupEntries(body: UiSurface, group: QuestCatalogGroup): void {
    const height = QUEST_ENTRIES_HEIGHT;
    const list = body.scroll(QUEST_RIGHT.x, QUEST_CONTENT_Y, QUEST_RIGHT.width, height);
    this.questEntryList = list;
    this.host.references.registerScroll?.('gm-quest-entries', list);
    const clip = { top: QUEST_CONTENT_Y, bottom: QUEST_CONTENT_Y + height } as const;
    const kind = group.kind === 'main' ? '主线' : '支线';
    const anchor = group.anchorMainGroupTitle ? ` · 解锁于 ${readableStoryText(group.anchorMainGroupTitle)}` : '';
    this.host.textAt('gm-quest-entries-title', clipText(readableStoryText(group.definition.title), 18),
      QUEST_RIGHT.x, QUEST_CONTENT_Y, 348, 17, GOLD, 'gm-quest-entries', clip);
    this.host.textAt('gm-quest-entries-meta', `${kind} · ${group.entries.length} 个任务${anchor}`,
      QUEST_RIGHT.x, QUEST_CONTENT_Y + 22, 348, 13, '#c8bda6', 'gm-quest-entries', clip);
    group.entries.forEach((entry, index) => {
      const y = 40 + index * QUEST_ENTRY_HEIGHT;
      this.host.button(body, '', 0, y, QUEST_RIGHT.width, QUEST_ENTRY_HEIGHT, () => {
        if (this.questId === entry.quest.id) return;
        this.questEntryOffset = list.scrollTop;
        this.questId = entry.quest.id;
        this.questPreview = this.previewQuest(entry.quest.id);
        this.questDetailOffset = 0;
        this.host.setResult(this.questPreview ? '' : `无法预览任务 ${entry.quest.title}`);
        this.host.hooks.render();
      }, {
        ...(this.host.references.questRow ? { image: this.host.references.questRow } : {}),
        ...(this.host.references.questRowPressed ? { pressed: this.host.references.questRowPressed } : {}),
        parent: list.content, guard: list.guard,
      }).setData('label', `任务 ${readableStoryText(entry.quest.title)}`);
      this.host.textAt(`gm-quest-entry-${index}-title`, clipText(readableStoryText(entry.quest.title), 22),
        QUEST_RIGHT.x + 12, QUEST_CONTENT_Y + y + 7, QUEST_RIGHT.width - 24, 16, GOLD, 'gm-quest-entries', clip);
      this.host.textAt(`gm-quest-entry-${index}-status`, this.questEntryStatus(entry),
        QUEST_RIGHT.x + 12, QUEST_CONTENT_Y + y + 29, QUEST_RIGHT.width - 24, 12, QUEST_STATUS_COLORS[entry.status], 'gm-quest-entries', clip);
    });
    if (!group.entries.length)
      this.host.text('这个任务组没有任务。', QUEST_RIGHT.x, QUEST_CONTENT_Y + 48, 340, 16, '#c8bda6');
    list.setHeight(Math.max(height, 40 + group.entries.length * QUEST_ENTRY_HEIGHT));
    list.scrollTop = this.questEntryOffset;
    list.onScroll = () => {
      this.questEntryOffset = list.scrollTop;
      this.host.references.refresh?.();
    };
  }

  private questEntryStatus(entry: QuestCatalogEntry): string {
    const parts = [QUEST_STATUS_LABELS[entry.status]];
    if (entry.hidden || entry.internal) parts.push('日志外任务');
    return parts.join(' · ');
  }

  private renderQuestDetail(body: UiSurface, group: QuestCatalogGroup, questId: string): void {
    const stages = questJumpStages(questId);
    const height = QUEST_DETAIL_HEIGHT - stages.length * 32;
    const clip = { top: QUEST_CONTENT_Y, bottom: QUEST_CONTENT_Y + height };
    const scroll = body.scroll(QUEST_RIGHT.x, QUEST_CONTENT_Y, QUEST_RIGHT.width, height);
    this.questDetailScroll = scroll;
    this.host.references.registerScroll?.('gm-quest-detail', scroll);
    const entry = group.entries.find(value => value.quest.id === questId)!;
    const quest = entry.quest;
    const plan = this.questPreview?.questId === questId ? this.questPreview : undefined;
    let y = QUEST_CONTENT_Y, index = 0;
    const line = (text: string, size: number, color = GOLD, width = 0, gap = 3): void => {
      if (!text) return;
      this.host.textAt(`gm-quest-detail-${index++}`, text, QUEST_RIGHT.x, y, width, size, color, 'gm-quest-detail', clip);
      const chars = width > 0 ? Math.max(1, Math.floor(width / Math.max(1, size))) : 0;
      const lines = chars ? Math.max(1, Math.ceil(Array.from(text).length / chars)) : 1;
      y += lines * (size + 5) + gap;
    };
    const kind = group.kind === 'main' ? '主线' : '支线';
    line(clipText(readableStoryText(quest.title), 20), 19, GOLD, 0, 4);
    line(`${kind} · ${clipText(readableStoryText(group.definition.title), 16)} · ${QUEST_STATUS_LABELS[entry.status]}`,
      14, QUEST_STATUS_COLORS[entry.status], QUEST_RIGHT.width, 5);
    if (group.kind === 'side' && group.anchorMainGroupTitle)
      line(`解锁于：${clipText(readableStoryText(group.anchorMainGroupTitle), 20)}`, 13, '#c8bda6', QUEST_RIGHT.width, 4);
    if (entry.hidden || entry.internal) line('日志外任务', 12, '#c8bda6', QUEST_RIGHT.width, 4);
    if (plan?.fallback) line(plan.mode === 'ready'
      ? '没有可接取入口，会直接放到待交付状态。'
      : '没有可接取入口，只能从进行中开始。', 13, '#ffd8a0', 340, 4);
    if (!plan) line('无法预览任务起点。', 13, '#ffd8a0', 340, 4);
    line(plainQuestText(quest.description), 14, '#d8cdb8', 340, 6);
    const placement = this.host.campaign.placements.find(value => value.actor === quest.giver
      || (quest.giverCharacterId !== undefined && value.characterId === quest.giverCharacterId));
    const giver = placement?.name ?? quest.giver, map = this.questMap(quest, plan) ?? placement?.map;
    if (giver || map)
      line(`${giver ? `发布者：${giver}` : ''}${giver && map ? '    ' : ''}${map ? `地图：${map}` : ''}`,
        13, '#c8bda6', 340, 5);
    if (quest.goals.length) {
      line('目标进度', 14, GOLD, 0, 2);
      for (const goal of quest.goals) {
        const current = entry.progress.goals[goal.id] ?? 0;
        line(`· ${goal.label ?? goal.target} ${current}/${goal.quantity}`, 13, '#c8bda6', 330, 2);
      }
    }
    const changes = plan ? plan.changedQuests.filter(change => change.id !== questId) : [];
    line(`将补前置 ${changes.length} 个`, 14, GOLD, 0, 2);
    for (const change of changes.slice(0, 8))
      line(`· ${clipText(readableStoryText(change.title), 18)}（${QUEST_STATUS_LABELS[change.from]} → ${QUEST_STATUS_LABELS[change.to]}）`,
        13, '#c8bda6', 330, 2);
    if (changes.length > 8) line(`…另有 ${changes.length - 8} 个`, 13, '#c8bda6', 330, 4);
    if (plan?.accept) {
      line(plan.accept.eventId
        ? `接取剧情：${plan.accept.eventId}（脚本 ${plan.accept.script}）`
        : `接取剧情：${plan.accept.script}（无对应事件，直接播放）`, 13, '#c8bda6', 340, 4);
    } else {
      line(plan?.mode === 'available' ? '到达发布者后可接取任务。' : '从所选任务阶段继续。', 13, '#c8bda6', 340, 4);
    }
    if (plan?.destination)
      line(`传送：${plan.destination.map} (${plan.destination.x},${plan.destination.y})`, 13, '#c8bda6', 340, 4);
    const warnings = [...(plan?.warnings ?? [])];
    for (const gap of plan?.conditionPatch.unsatisfied ?? [])
      if (!warnings.some(warning => warning.includes(gap))) warnings.push(gap);
    for (const warning of warnings) line(`注意：${warning}`, 13, '#ffd8a0', 340, 2);
    line('开始前会先打开存档页，保存成功后自动跳转。', 12, '#c8bda6', 340, 2);
    scroll.setHeight(Math.max(height, y - QUEST_CONTENT_Y + 6));
    scroll.scrollTop = this.questDetailOffset;
    scroll.onScroll = () => {
      this.questDetailOffset = scroll.scrollTop;
      this.host.references.refresh?.();
    };

    stages.forEach((stage, index) => {
      this.host.button(body, stage.label, QUEST_RIGHT.x, clip.bottom + 4 + index * 32, QUEST_RIGHT.width, 28, () => {
        this.questPreview = this.previewQuest(questId, stage.mode);
        this.questDetailOffset = 0;
        this.host.hooks.render();
      }, { disabled: plan?.mode === stage.mode, fontSize: 15 });
    });
    const label = stages.length ? '跳到所选现场' : plan?.mode === 'ready' ? '跳到待交付'
      : plan?.mode === 'active' ? '跳到进行中' : '跳到可接取';
    this.host.button(body, label, QUEST_RIGHT.x, 358, QUEST_RIGHT.width, 30, () => {
      if (!plan) return;
      if (this.host.hooks.requestStoryJump) this.host.hooks.requestStoryJump(plan);
      else void this.host.gm.startStoryJump(plan);
    }, { disabled: !plan, fontSize: 16 });
    this.host.button(body, '返回任务组', QUEST_RIGHT.x, 392, QUEST_RIGHT.width, 28,
      () => this.backToQuestGroup(), { fontSize: 15 });
  }

  private questMap(quest: CampaignQuest, plan?: QuestStartPlan): string | undefined {
    if (plan?.destination) return plan.destination.map;
    const place = quest.places?.available;
    if (place?.type === 'fixed') return place.map;
    if (place?.type === 'alternatives') return place.spots[0]?.map;
    return this.host.campaign.placements.find(placement => placement.actor === quest.giver)?.map;
  }

  private previewQuest(questId: string, mode: QuestStartMode = 'available'): QuestStartPlan | undefined {
    try {
      let result = this.host.gm.previewQuestDebug(questId, mode);
      if (result.plan?.mode === 'available' && result.plan.conditionPatch.unsatisfied.length) {
        const fallback = result.plan.quest.completion === 'talk' ? 'ready' : 'active';
        result = this.host.gm.previewQuestDebug(questId, fallback);
      }
      return result.ok ? result.plan : undefined;
    } catch { return undefined; }
  }

  private backToQuestGroup(): void {
    this.questId = undefined; this.questPreview = undefined;
    this.questDetailOffset = 0; this.host.setResult('');
    this.host.hooks.render();
  }
}
