import type { WorldIndex } from '../../domain/content.ts';
import type { MenuPanels } from '../../domain/menu-panels.ts';
import { questJournal, questJournalText } from '../../domain/quest-journal.ts';
import type { Session } from '../../domain/session.ts';
import { QUEST_TEXT_COLORS, measureQuestText } from './quest-text.ts';
import { TEXT_COLORS } from '../text-style.ts';
import { GOLD, UiSurface, type ScrollArea } from '../widgets.ts';
import type { MenuTextSpec, MenuTextWriter } from '../dom/menu-text.ts';
import type { UiImage, UiNode } from '../dom/node.ts';

type ScrollFactory = (view: UiSurface, name: string, x: number, y: number, width: number, height: number) => ScrollArea;
type QuestTab = 'main' | 'side';

const QUEST_TAB_TOP = 2;
const QUEST_TAB_HEIGHT = 22;
const QUEST_LIST_TOP = 28;
const QUEST_LIST_HEIGHT = 375;

export class QuestPanel {
  private selectedGroup?: string;
  private detailVisible = false;
  private tab?: QuestTab;
  private list?: ScrollArea;
  private detail?: ScrollArea;
  private view?: UiSurface;
  private rows = new Map<string, UiNode>();
  private listOffsets: Record<QuestTab, number> = { main: 0, side: 0 };
  private detailOffset = 0;
  private readonly session: Session;
  private readonly world: WorldIndex;
  private readonly panels: MenuPanels;
  private readonly changed: () => void;
  private readonly scrollArea: ScrollFactory;
  private readonly refreshText: () => void;
  private readonly rerenderText: () => void;
  private textSpecs: MenuTextSpec[] = [];
  private groups?: { questVersion: number; value: ReturnType<typeof questJournal> };

  constructor(session: Session, world: WorldIndex, panels: MenuPanels, changed: () => void,
    scrollArea?: ScrollFactory, refreshText: () => void = () => { }, rerenderText: () => void = () => { }) {
    this.session = session; this.world = world; this.panels = panels; this.changed = changed;
    this.scrollArea = scrollArea ?? ((view, _name, x, y, width, height) => view.scroll(x, y, width, height));
    this.refreshText = refreshText;
    this.rerenderText = rerenderText;
  }

  reset(): void {
    this.selectedGroup = undefined; this.detailVisible = false; this.tab = undefined;
    this.list = undefined; this.detail = undefined; this.listOffsets = { main: 0, side: 0 }; this.detailOffset = 0;
    this.textSpecs = []; this.view = undefined; this.rows.clear();
  }

  captureScroll(): void {
    if (this.list && this.tab) this.listOffsets[this.tab] = this.list.scrollTop;
    if (this.detail) this.detailOffset = this.detail.scrollTop;
  }

  private select(id: string): void {
    this.captureScroll();
    const previous = this.selectedGroup;
    this.selectedGroup = id; this.detailVisible = true; this.detailOffset = 0;
    for (const key of [previous, id]) {
      if (!key) continue;
      const face = this.rows.get(key)?.getData('face') as UiImage | undefined;
      face?.load(this.panels.assets[key === id ? 'quest-row-selected' : 'quest-row']);
    }
    const group = this.groups?.value.find(group => group.definition.id === id);
    if (!group || !this.view) { this.changed(); return; }
    this.renderDetail(this.view, group);
    this.rerenderText();
  }

  renderText(writer: MenuTextWriter): void {
    for (const spec of this.textSpecs) writer.add(spec);
  }

  private hideDetail(): void {
    if (!this.detailVisible) return;
    this.detailVisible = false;
    this.detail?.cancelGesture();
    if (this.detail) this.detail.visible = false;
    if (!this.textSpecs.some(spec => spec.key.startsWith('quest-detail-'))) return;
    this.textSpecs = this.textSpecs.filter(spec => !spec.key.startsWith('quest-detail-'));
    this.rerenderText();
  }

  render(view: UiSurface): void {
    this.textSpecs = []; this.view = view; this.rows.clear();
    const questVersion = this.session.questBook.version, cached = this.groups;
    const allGroups = cached?.questVersion === questVersion ? cached.value
      : (this.groups = { questVersion, value: questJournal(this.session.campaign, this.session.quests) }).value;
    const tab = this.currentTab(allGroups);
    const groups = allGroups.filter(group => group.definition.kind === tab);
    const assets = this.panels.assets;
    if (!groups.some(group => group.definition.id === this.selectedGroup)) {
      const first = groups[0];
      this.selectedGroup = first?.definition.id;
      this.detailVisible = !!first;
      this.detailOffset = 0;
    }
    this.detail = undefined;
    view.border(assets, 14, 0, 556, 431);
    view.border(assets, 572, 0, 374, 431);
    const hasGroups = allGroups.length > 0;
    if (hasGroups) this.renderTabs(view, allGroups, tab);
    const list = this.list = this.scrollArea(view, 'quest-list', 35, QUEST_LIST_TOP, 514, QUEST_LIST_HEIGHT);
    list.onScroll = () => { this.hideDetail(); this.refreshText(); };
    if (!groups.length) {
      this.textSpecs.push({
        key: 'quest-empty',
        text: !hasGroups ? '暂无进行中的任务'
          : tab === 'main' ? '暂无进行中的主线任务' : '暂无进行中的支线任务',
        x: 292,
        y: 216,
        style: { size: 22, color: GOLD, anchorX: 0.5, anchorY: 0.5 },
      });
    }
    groups.forEach((group, index) => {
      const main = group.definition.kind === 'main', selected = group.definition.id === this.selectedGroup;
      const row = view.button('', 0, index * 64, 514, 56, () => this.select(group.definition.id), {
        image: assets[selected ? 'quest-row-selected' : 'quest-row'], pressed: assets['quest-row-pressed'],
        parent: list.content, guard: list.guard,
      }).setData('label', group.definition.title);
      this.rows.set(group.definition.id, row);
      if (main) view.image(assets['quest-main'], 5, 5, 63, 45, row);
      this.textSpecs.push({
        key: `quest-row-${group.definition.id}`, text: group.definition.title,
        x: 35 + (main ? 70 : 10), y: QUEST_LIST_TOP + index * 64 + 13,
        scroll: 'quest-list', clip: { top: QUEST_LIST_TOP, bottom: QUEST_LIST_TOP + QUEST_LIST_HEIGHT },
        style: { size: 24, color: TEXT_COLORS.primary, width: main ? 381 : 441, wrap: 'word' }
      });
      if (group.ready) view.image(assets['quest-ready'], 459, 4, 54, 47, row);
    });
    list.setHeight(Math.max(0, groups.length * 64 - 8));
    list.scrollTop = this.listOffsets[tab];

    const selected = groups.find(group => group.definition.id === this.selectedGroup);
    if (!selected || !this.detailVisible) return;
    this.renderDetail(view, selected);
  }

  private currentTab(groups: ReturnType<typeof questJournal>): QuestTab {
    if (this.tab) return this.tab;
    const current = groups.find(group => group.ready) ?? groups[0];
    this.tab = current?.definition.kind ?? 'main';
    return this.tab;
  }

  private renderTabs(view: UiSurface, groups: ReturnType<typeof questJournal>, active: QuestTab): void {
    const counts: Record<QuestTab, number> = { main: 0, side: 0 };
    for (const group of groups) counts[group.definition.kind]++;
    for (const [index, tab] of (['main', 'side'] as const).entries()) {
      const selected = tab === active, x = 35 + index * 256;
      view.button('', x, QUEST_TAB_TOP, 250, QUEST_TAB_HEIGHT, () => this.switchTab(tab), { bare: true })
        .setData('label', tab === 'main' ? '任务页签 主线' : '任务页签 支线');
      this.textSpecs.push({
        key: `quest-tab-${tab}`, text: `${tab === 'main' ? '主线' : '支线'} ${counts[tab]}`,
        x: x + 125, y: QUEST_TAB_TOP + QUEST_TAB_HEIGHT / 2,
        style: {
          size: 18, color: selected ? GOLD : TEXT_COLORS.muted, width: 250,
          anchorX: 0.5, anchorY: 0.5, align: 'center',
        },
      });
    }
  }

  private switchTab(tab: QuestTab): void {
    if (this.tab === tab) return;
    this.captureScroll();
    this.tab = tab;
    this.selectedGroup = undefined;
    this.detailVisible = false;
    this.detailOffset = 0;
    this.changed();
  }

  private renderDetail(view: UiSurface, selected: ReturnType<typeof questJournal>[number]): void {
    this.textSpecs = this.textSpecs.filter(spec => !spec.key.startsWith('quest-detail-'));
    const detail = this.detail ?? (this.detail = this.scrollArea(view, 'quest-detail', 594, 20, 330, 390));
    detail.visible = true;
    detail.onScroll = () => this.refreshText();
    const text = questJournalText(selected, id => this.world.actors[id].name);
    const layout = measureQuestText(view, text, 330, 20);
    layout.lines.forEach((line, lineIndex) => {
      line.runs.forEach((run, runIndex) => {
        this.textSpecs.push({
          key: `quest-detail-${lineIndex}-${runIndex}`, text: run.text,
          x: 594 + run.x, y: 20 + lineIndex * layout.lineHeight, scroll: 'quest-detail',
          clip: { top: 20, bottom: 410 }, style: { size: 20, color: QUEST_TEXT_COLORS[run.tone] }
        });
      });
    });
    detail.setHeight(layout.height);
    detail.scrollTop = this.detailOffset;
  }
}
