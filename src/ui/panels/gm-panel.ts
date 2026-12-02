import type { Campaign } from '../../domain/campaign.ts';
import type { GmActions, GmCharacterState, GmItemEntry, GmItemFilter } from '../../debug/gm-actions.ts';
import type { QuestStartPlan } from '../../debug/quest-jump.ts';
import { INVENTORY_LABELS } from '../../domain/inventory.ts';
import { GOLD, type ScrollArea, type UiSurface } from '../widgets.ts';
import type { MenuTextClip, MenuTextSpec, MenuTextWriter } from '../dom/menu-text.ts';
import type { UiNode } from '../dom/node.ts';
import { GmQuestTabController, clipText, readableStoryText } from './gm-panel-quests.ts';

interface GmPanelHooks {
  close(): void;
  render(): void;
  runAction?<T>(action: () => T): T;
  requestStoryJump?(plan: QuestStartPlan): void;
}

interface GmReferences {
  itemSlot?: string;
  itemSelected?: string;
  questRow?: string;
  questRowSelected?: string;
  questRowPressed?: string;
  questReady?: string;
  questMain?: string;
  assets?: Readonly<Record<string, string>>;
  itemDetail?(itemId: string, close: () => void): void;
  updateItemDetail?(itemId: string | undefined, close: () => void): void;
  registerScroll?(name: string, scroll: ScrollArea): void;
  removeScroll?(scroll: ScrollArea): void;
  active?(): boolean;
  refresh?(): void;
  setText?(key: string, text: string): void;
  moveText?(key: string, text: string, y: number): void;
}

type GmPage = 'status' | 'character' | 'items' | 'quests';
const PAGES: readonly [GmPage, string][] = [
  ['status', '状态'], ['character', '人物'], ['items', '道具'], ['quests', '任务'],
];
const ITEM_FILTERS: readonly GmItemFilter[] = ['all', 'equipment', 'consumable', 'material', 'quest'];
const ITEM_COLUMNS = 10;
const ITEM_ROWS = 4;
const ITEM_SLOT = 64;
const ITEM_STRIDE = 72;
const ITEM_GRID_X = 60;
const ITEM_GRID_Y = 100;
const ITEM_MAX = 999;

export class GmPanel {
  private page: GmPage = 'status';
  private result = '';
  private characterId = 'player';
  private itemFilter: GmItemFilter = 'all';
  private itemQuantity = 1;
  private itemQuantityTextKey?: string;
  private itemSelected?: string;
  private itemDetail?: string;
  private itemScroll = 0;
  private writer?: MenuTextWriter;
  private tabButtons = new Map<GmPage, UiNode>();
  private tabText: MenuTextSpec[] = [];
  private contentNodes: UiNode[] = [];
  private contentScrolls: ScrollArea[] = [];
  private refreshItemPage?: () => void;
  private refreshStatusPage?: () => void;
  private reportSerial = 0;
  private characterControls?: {
    members: Map<string, { button: UiNode; key: string }>; values: string[]; level: UiNode; mana: UiNode;
    toggles: {
      invincible: { button: UiNode; key: string };
      infiniteMana: { button: UiNode; key: string };
      noCooldown: { button: UiNode; key: string };
      oneHitKill: { button: UiNode; key: string };
    };
    tenSkillPoints: { button: UiNode; key: string };
  };
  private textSerial = 0;
  private resultTextKey?: string;

  private readonly gm: GmActions;
  private readonly campaign: Campaign;
  private readonly hooks: GmPanelHooks;
  private readonly references: GmReferences;
  private readonly questTab: GmQuestTabController;

  // 启用 erasableSyntaxOnly：字段显式声明后在构造函数内赋值。
  constructor(gm: GmActions, campaign: Campaign, hooks: GmPanelHooks, references: GmReferences = {}) {
    this.gm = gm; this.campaign = campaign; this.hooks = hooks; this.references = references;
    this.questTab = new GmQuestTabController({
      gm, campaign, hooks, references,
      text: (value, x, y, width, size, color, scroll, clip) => this.text(value, x, y, width, size, color, scroll, clip),
      textAt: (key, value, x, y, width, size, color, scroll, clip) => this.textAt(key, value, x, y, width, size, color, scroll, clip),
      button: (v, label, x, y, width, height, action, options, dataLabel) => this.button(v, label, x, y, width, height, action, options, dataLabel),
      setResult: message => { this.result = message; },
    });
  }

  get searchFocused(): boolean {
    return this.questTab.searchFocused;
  }

  layoutSearch(body: UiSurface): void {
    this.questTab.layoutSearch(body, this.page === 'quests');
  }

  dispose(): void {
    this.reportSerial++;
    this.questTab.dispose();
    this.writer = undefined;
  }

  render(body: UiSurface, writer?: MenuTextWriter): void {
    this.questTab.refreshPreviewIfOpen();
    this.tabButtons.clear(); this.tabText = []; this.textSerial = 0;
    this.writer = { add: spec => { this.tabText.push(spec); writer?.add(spec); } };
    PAGES.forEach(([page, label], index) => {
      const button = this.button(body, label, 532 + index * 108, 8, 104, 46, () => {
        if (this.page === page) return;
        if (page === 'quests') this.questTab.refreshPreviewIfOpen();
        this.page = page; this.result = ''; this.hooks.render();
      }, { selected: this.page === page, fontSize: 20 }, `调试页 ${label}`);
      this.tabButtons.set(page, button);
    });
    this.renderContent(body, writer);
  }
  update(body: UiSurface, writer?: MenuTextWriter): void {
    this.questTab.captureScrolls();
    for (const scroll of this.contentScrolls) {
      this.references.removeScroll?.(scroll); scroll.destroy();
      const index = body.scrolls.indexOf(scroll); if (index >= 0) body.scrolls.splice(index, 1);
    }
    for (const node of this.contentNodes) node.destroy();
    body.pruneDestroyed();
    for (const [page, button] of this.tabButtons) (button.getData('setSelected') as (selected: boolean) => void)(page === this.page);
    for (const spec of this.tabText) writer?.add(spec);
    this.textSerial = this.tabText.length; this.renderContent(body, writer);
  }
  private renderContent(body: UiSurface, writer?: MenuTextWriter): void {
    if (this.page !== 'quests') this.questTab.hideSearch();
    this.reportSerial++; this.writer = writer; this.characterControls = undefined; this.refreshItemPage = undefined; this.refreshStatusPage = undefined;
    const before = new Set(body.root.list), scrolls = new Set(body.scrolls);
    const hint = this.page === 'character' ? this.renderCharacter(body)
      : this.page === 'items' ? this.renderItems(body)
        : this.page === 'quests' ? this.questTab.render(body)
          : this.renderStatus(body);
    this.resultTextKey = `gm-text-${this.textSerial}`;
    this.text(this.result || hint, 60, 452, 900, 17, this.result ? '#ffd8a0' : '#c8bda6');
    this.contentNodes = body.root.list.filter(node => !before.has(node));
    this.contentScrolls = body.scrolls.filter(scroll => !scrolls.has(scroll));
    this.writer = undefined;
  }

  private text(value: string, x: number, y: number, width = 0, size = 22, color = GOLD,
    scroll?: string, clip?: MenuTextClip): void {
    this.textAt(`gm-text-${this.textSerial++}`, value, x, y, width, size, color, scroll, clip);
  }

  private textAt(key: string, value: string, x: number, y: number, width = 0, size = 22,
    color = GOLD, scroll?: string, clip?: MenuTextClip): void {
    this.writer?.add({
      key, text: value, x, y,
      style: { size, color, width: width || undefined, wrap: width ? 'word' : undefined },
      ...(scroll ? { scroll } : {}), ...(clip ? { clip } : {}),
    });
  }

  private button(v: UiSurface, label: string, x: number, y: number, width: number, height: number,
    action: () => void, options: Parameters<UiSurface['button']>[6] = {}, dataLabel = label) {
    const button = v.button('', x, y, width, height, action, options).setData('label', dataLabel);
    if (label && this.writer) this.writer.add({
      key: `gm-text-${this.textSerial++}`, text: label, x: x + width / 2, y: y + height / 2,
      style: {
        size: options.fontSize ?? Math.min(22, height * .42), color: GOLD,
        anchorX: .5, anchorY: .5, width: width - 12, align: 'center', wrap: 'word'
      },
    });
    return button;
  }

  private renderStatus(body: UiSurface): string {
    const text = (value: string, y: number, size: number, width = 0) => { const key = `gm-text-${this.textSerial}`; this.text(value, 60, y, width, size); return key; };
    const button = (label: string, x: number, y: number, width: number, height: number, action: () => void, options: Parameters<UiSurface['button']>[6] = {}) => {
      const key = `gm-text-${this.textSerial}`; return { key, button: this.button(body, label, x, y, width, height, action, options) };
    };
    const digest = this.gm.digest(), quests = digest.quests as { active: { id: string; title: string }[]; ready: unknown[]; current?: string };
    const location = digest.location as { map: string; x: number; y: number } | null, story = digest.story as { completedEvents: number; runs: unknown[] };
    const locationKey = text(`地图 ${location ? `${location.map} (${location.x},${location.y})` : '还没进图'}`, 70, 20);
    const questKey = text(`任务 进行中 ${quests.active.length} · 待交付 ${quests.ready.length}`, 102, 20);
    const storyKey = text(`剧情 已完成 ${story.completedEvents} 个事件 · 在跑 ${story.runs.length} 段`, 134, 20);
    button('上报当前状态', 60, 180, 220, 52, () => void this.onReport()).button.setData('label', '上报当前状态');
    button('脱困', 300, 180, 220, 52, () => this.onRescue()).button.setData('label', '脱困');
    const actionsKey = text(`最近操作：${this.gm.actions().slice(-3).map(entry => entry.call).join(' → ') || '（还没有）'}`, 276, 16, 900);
    const currentId = quests.current ?? quests.active[0]?.id, current = currentId ? this.campaign.quests.find(q => q.id === currentId) : undefined;
    const quest = button(current ? `完成任务：「${clipText(readableStoryText(current.title), 8)}」` : '立刻完成当前任务', 60, 316, 360, 48, () => this.onCompleteCurrentQuest(), { disabled: !current }); quest.button.setData('label', '立刻完成当前任务');
    const noclip = button(`穿墙：${this.gm.isNoclip() ? '开' : '关'}`, 440, 316, 220, 48, () => this.onToggleNoclip(), { selected: this.gm.isNoclip() }); noclip.button.setData('label', '穿墙');
    const speed = button(`2倍速度：${this.gm.isDoubleSpeed() ? '开' : '关'}`, 680, 316, 220, 48, () => this.onToggleDoubleSpeed(), { selected: this.gm.isDoubleSpeed() }); speed.button.setData('label', '2倍速度');
    this.refreshStatusPage = () => {
      const set = this.references.setText; if (!set) { this.hooks.render(); return; }
      const data = this.gm.digest(), q = data.quests as { active: { id: string; title: string }[]; ready: unknown[]; current?: string };
      const place = data.location as { map: string; x: number; y: number } | null, storyState = data.story as { completedEvents: number; runs: unknown[] };
      set(locationKey, `地图 ${place ? `${place.map} (${place.x},${place.y})` : '还没进图'}`);
      set(questKey, `任务 进行中 ${q.active.length} · 待交付 ${q.ready.length}`); set(storyKey, `剧情 已完成 ${storyState.completedEvents} 个事件 · 在跑 ${storyState.runs.length} 段`);
      set(actionsKey, `最近操作：${this.gm.actions().slice(-3).map(entry => entry.call).join(' → ') || '（还没有）'}`);
      const id = q.current ?? q.active[0]?.id, task = id ? this.campaign.quests.find(item => item.id === id) : undefined;
      set(quest.key, task ? `完成任务：「${clipText(readableStoryText(task.title), 8)}」` : '立刻完成当前任务'); quest.button.getData('setEnabled')?.(!!task);
      const wall = this.gm.isNoclip(), fast = this.gm.isDoubleSpeed(); set(noclip.key, `穿墙：${wall ? '开' : '关'}`); set(speed.key, `2倍速度：${fast ? '开' : '关'}`);
      noclip.button.getData('setSelected')?.(wall); speed.button.getData('setSelected')?.(fast);
      if (this.resultTextKey) set(this.resultTextKey, this.result);
    };
    return '提示：穿墙开启后可自由穿越障碍与NPC；2倍速度提升移动跑图效率；完成当前任务可直接结算奖励。';
  }
  private renderCharacter(body: UiSurface): string {
    const characters = this.gm.characters();
    if (!characters.length) { this.text('当前会话没有角色数据。', 60, 80, 900, 20); return ''; }
    if (!characters.some(character => character.id === this.characterId)) this.characterId = characters[0]!.id;
    const members = new Map<string, { button: UiNode; key: string }>();
    characters.forEach((character, index) => {
      const key = `gm-text-${this.textSerial}`;
      const button = this.button(body, `${character.name} Lv.${character.level}`, 60 + index * 180, 56, 170, 42, () => {
        if (this.characterId === character.id) return; this.characterId = character.id; this.result = ''; this.refreshCharacter();
      }, { selected: character.id === this.characterId }).setData('label', `角色 ${character.id}`);
      members.set(character.id, { button, key });
    });
    const selected = characters.find(character => character.id === this.characterId)!, values: string[] = [];
    const value = (text: string, y: number, size: number) => { values.push(`gm-text-${this.textSerial}`); this.text(text, 60, y, 900, size); };
    value(`等级 Lv.${selected.level}`, 112, 20);
    value(selected.nextLevelExperience > 0 ? `经验 ${selected.experience} / ${selected.nextLevelExperience}` : '经验 —（已满级）', 144, 18);
    value(`HP ${selected.health} / ${selected.maxHealth}`, 176, 18); value(`MP ${selected.mana} / ${selected.maxMana}`, 208, 18);
    value(`无敌 ${selected.invincible ? '开' : '关'} · 无限蓝 ${selected.infiniteMana ? '开' : '关'} · 一击必杀 ${selected.oneHitKill ? '开' : '关'} · 技能 ${selected.noCooldown ? '无 CD' : '正常冷却'}`, 240, 18);
    const level = this.button(body, '升一级', 60, 276, 160, 44, () => this.onLevelUp(), { disabled: !selected.alive || selected.nextLevelExperience <= 0 }).setData('label', '升一级');
    this.button(body, '回满 HP', 232, 276, 160, 44, () => this.onRestoreHealth()).setData('label', '回满 HP');
    const mana = this.button(body, '回满 MP', 404, 276, 160, 44, () => this.onRestoreMana(), { disabled: !selected.alive }).setData('label', '回满 MP');
    this.button(body, '全队回满', 576, 276, 160, 44, () => this.onRecoverParty()).setData('label', '全队回满');
    const toggle = (name: string, x: number, width: number, selectedValue: boolean, run: (current: GmCharacterState) => void) => {
      const key = `gm-text-${this.textSerial}`;
      const button = this.button(body, `${name}：${selectedValue ? '开' : '关'}`, x, 332, width, 44, () => {
        const current = this.gm.characters().find(character => character.id === this.characterId); if (current) run(current);
      }, { selected: selectedValue }).setData('label', name);
      return { button, key };
    };
    const toggles = {
      invincible: toggle('无敌', 60, 180, selected.invincible, current => this.onToggleInvincible(current)),
      infiniteMana: toggle('无限蓝', 252, 190, selected.infiniteMana, current => this.onToggleInfiniteMana(current)),
      noCooldown: toggle('技能无 CD', 454, 210, selected.noCooldown, current => this.onToggleNoCooldown(current)),
      oneHitKill: toggle('一击必杀', 676, 200, selected.oneHitKill, current => this.onToggleOneHitKill(current))
    };
    this.button(body, '技能全满', 60, 388, 180, 44, () => this.onMaxSkills()).setData('label', '技能全满');
    const tenEnabled = this.gm.isTenSkillPointsPerLevel();
    const tenKey = `gm-text-${this.textSerial}`;
    const tenButton = this.button(body, `升级10技能点：${tenEnabled ? '开' : '关'}`, 252, 388, 260, 44, () => this.onToggleTenSkillPoints(), { selected: tenEnabled }).setData('label', '升级10技能点');
    this.characterControls = { members, values, level, mana, toggles, tenSkillPoints: { button: tenButton, key: tenKey } };
    return '无敌只挡战斗伤害，不挡剧情改血；无限蓝让技能不耗 MP 且免疫吸蓝；开启「升级10技能点」后每次升级获得 10 个技能点。';
  }

  private perform<T>(action: () => T): T { return this.hooks.runAction ? this.hooks.runAction(action) : action(); }
  private refreshCharacter(): void {
    const controls = this.characterControls, setText = this.references.setText;
    if (!controls || !setText) { this.hooks.render(); return; }
    const characters = this.gm.characters(), selected = characters.find(character => character.id === this.characterId);
    if (!selected || characters.length !== controls.members.size) { this.hooks.render(); return; }
    for (const character of characters) {
      const control = controls.members.get(character.id); if (!control) { this.hooks.render(); return; }
      setText(control.key, `${character.name} Lv.${character.level}`); control.button.getData('setSelected')?.(character.id === this.characterId);
    }
    const values = [`等级 Lv.${selected.level}`, selected.nextLevelExperience > 0 ? `经验 ${selected.experience} / ${selected.nextLevelExperience}` : '经验 —（已满级）',
    `HP ${selected.health} / ${selected.maxHealth}`, `MP ${selected.mana} / ${selected.maxMana}`,
    `无敌 ${selected.invincible ? '开' : '关'} · 无限蓝 ${selected.infiniteMana ? '开' : '关'} · 一击必杀 ${selected.oneHitKill ? '开' : '关'} · 技能 ${selected.noCooldown ? '无 CD' : '正常冷却'}`];
    values.forEach((value, index) => setText(controls.values[index], value));
    controls.level.getData('setEnabled')?.(selected.alive && selected.nextLevelExperience > 0); controls.mana.getData('setEnabled')?.(selected.alive);
    for (const [key, label] of [['invincible', '无敌'], ['infiniteMana', '无限蓝'], ['noCooldown', '技能无 CD'], ['oneHitKill', '一击必杀']] as const) {
      const control = controls.toggles[key], enabled = selected[key]; control.button.getData('setSelected')?.(enabled); setText(control.key, `${label}：${enabled ? '开' : '关'}`);
    }
    const tenEnabled = this.gm.isTenSkillPointsPerLevel();
    controls.tenSkillPoints.button.getData('setSelected')?.(tenEnabled);
    setText(controls.tenSkillPoints.key, `升级10技能点：${tenEnabled ? '开' : '关'}`);
    if (this.resultTextKey) setText(this.resultTextKey, this.result || '无敌只挡战斗伤害，不挡剧情改血；无限蓝让技能不耗 MP 且免疫吸蓝；开启「升级10技能点」后每次升级获得 10 个技能点。');
  }

  private renderItems(body: UiSurface): string {
    let entries = this.gm.items(this.itemFilter);
    const grid = body.scroll(ITEM_GRID_X, ITEM_GRID_Y, ITEM_COLUMNS * ITEM_STRIDE, ITEM_ROWS * ITEM_STRIDE);
    let selectedId = this.itemSelected;
    let refreshSelection = () => { };
    const slots = Array.from({ length: Math.min(this.gm.items('all').length, ITEM_COLUMNS * (ITEM_ROWS + 1)) }, () => {
      let entry: GmItemEntry | undefined;
      const button = this.button(body, '', 0, 0, ITEM_SLOT, ITEM_SLOT,
        () => {
          if (!entry) return; this.itemSelected = entry.id; this.itemDetail = entry.id; this.itemQuantity = 1; this.result = '';
          if (!this.references.updateItemDetail || !this.references.setText) { this.hooks.render(); return; }
          refreshSelection(); if (this.resultTextKey) this.references.setText(this.resultTextKey, `共 ${entries.length} 件；不含地面拾取物品。`);
          this.references.updateItemDetail(entry.id, () => { this.itemDetail = undefined; this.references.updateItemDetail?.(undefined, () => { }); });
        },
        { ...(this.references.itemSlot ? { image: this.references.itemSlot } : {}), parent: grid.content, guard: grid.guard });
      const icon = body.image('', 4, 4, ITEM_SLOT - 8, ITEM_SLOT - 8, button);
      const selected = this.references.itemSelected ? body.image(this.references.itemSelected, -5, -5, ITEM_SLOT + 10, ITEM_SLOT + 10, button) : undefined;
      return {
        button, icon, selected, set(value: GmItemEntry | undefined, index: number) {
          button.setVisible(!!value); if (!value) { entry = undefined; return; }
          button.setPosition((index % ITEM_COLUMNS) * ITEM_STRIDE, Math.floor(index / ITEM_COLUMNS) * ITEM_STRIDE);
          if (entry?.icon !== value.icon) icon.load(value.icon);
          entry = value; button.setData('label', `道具 ${value.id}`);
          selected?.setVisible(value.id === selectedId);
        }
      };
    });
    // 滚动范围按实际行数给；每次重画后恢复上次的位置。
    grid.setHeight(Math.ceil(entries.length / ITEM_COLUMNS) * ITEM_STRIDE);
    grid.scrollTop = this.itemScroll;
    let firstSlot = -1;
    const updateSlots = () => {
      const first = Math.floor(grid.scrollTop / ITEM_STRIDE) * ITEM_COLUMNS;
      if (first === firstSlot) return; firstSlot = first;
      slots.forEach((slot, index) => slot.set(entries[first + index], first + index));
    };
    grid.onScroll = () => { this.itemScroll = grid.scrollTop; updateSlots(); };
    updateSlots();

    const selected = entries.find(entry => entry.id === this.itemSelected);
    const nameKey = `gm-text-${this.textSerial}`; this.text(selected ? clipText(selected.name, 10) : '选一件物品', 786, 92, 150, 15);
    const categoryKey = `gm-text-${this.textSerial}`; this.text(selected ? `${INVENTORY_LABELS[selected.category]} · Lv.${selected.level}` : '', 786, 136, 150, 14);
    const ownedKey = `gm-text-${this.textSerial}`; this.text(selected ? `持有 ${selected.owned}` : '', 786, 160, 150, 14);
    this.itemQuantityTextKey = `gm-text-${this.textSerial}`;
    this.text(`数量 ${this.itemQuantity}`, 786, 184, 150, 16);
    // 按钮上的字要短到能放进 66×34；完整含义留在 label 上，键盘与测试仍按它查找。
    this.button(body, '-10', 786, 210, 66, 34, () => this.stepQuantity(-10)).setData('label', '数量 -10');
    this.button(body, '+10', 866, 210, 66, 34, () => this.stepQuantity(10)).setData('label', '数量 +10');
    this.button(body, '-1', 786, 246, 66, 34, () => this.stepQuantity(-1)).setData('label', '数量 -1');
    this.button(body, '+1', 866, 246, 66, 34, () => this.stepQuantity(1)).setData('label', '数量 +1');
    this.button(body, '+100', 786, 282, 66, 34, () => this.stepQuantity(100)).setData('label', '数量 +100');
    this.button(body, '归 1', 866, 282, 66, 34,
      () => this.setQuantity(1)).setData('label', '数量归 1');
    const give = this.button(body, '加入背包', 786, 324, 150, 44, () => this.onGiveItem(entries.find(entry => entry.id === this.itemSelected)),
      { disabled: !selected }).setData('label', '加入背包');
    refreshSelection = () => {
      selectedId = this.itemSelected; firstSlot = -1; updateSlots();
      const current = entries.find(entry => entry.id === selectedId);
      this.references.setText?.(nameKey, current ? clipText(current.name, 10) : '选一件物品');
      this.references.setText?.(categoryKey, current ? `${INVENTORY_LABELS[current.category]} · Lv.${current.level}` : '');
      this.references.setText?.(ownedKey, current ? `持有 ${current.owned}` : '');
      this.references.setText?.(this.itemQuantityTextKey!, `数量 ${this.itemQuantity}`);
      (give.getData('setEnabled') as (enabled: boolean) => void)(!!current);
    };
    const moneyKey = `gm-text-${this.textSerial}`; this.text(`金币 ${this.gm.money()}`, 60, 412, 200, 16);
    this.refreshItemPage = () => {
      if (!this.references.setText) { this.hooks.render(); return; }
      entries = this.gm.items(this.itemFilter); refreshSelection();
      this.references.setText(moneyKey, `金币 ${this.gm.money()}`);
      if (this.resultTextKey) this.references.setText(this.resultTextKey, this.result);
    };
    const moneyBands: readonly (readonly [string, number])[] = [['+1万', 10_000], ['+10万', 100_000], ['+100万', 1_000_000]];
    moneyBands.forEach(([label, amount], index) =>
      this.button(body, label, 280 + index * 100, 404, index === 2 ? 100 : 90, 40,
        () => this.onGainMoney(amount)).setData('label', `金币 ${label}`));
    this.text('滚轮或拖动列表查看更多', 610, 412, 340, 16);
    const filterButtons = new Map<GmItemFilter, UiNode>();
    ITEM_FILTERS.forEach((filter, index) => {
      const button = this.button(body, INVENTORY_LABELS[filter], 60 + index * 110, 56, 104, 32,
        () => {
          if (this.itemFilter === filter) return;
          this.itemFilter = filter; this.itemScroll = 0; this.itemSelected = undefined; this.itemDetail = undefined; this.result = '';
          if (!this.references.updateItemDetail || !this.references.setText) { this.hooks.render(); return; }
          entries = this.gm.items(filter); grid.setHeight(Math.ceil(entries.length / ITEM_COLUMNS) * ITEM_STRIDE); grid.scrollTop = 0;
          for (const [key, control] of filterButtons) (control.getData('setSelected') as (value: boolean) => void)(key === filter);
          refreshSelection(); if (this.resultTextKey) this.references.setText(this.resultTextKey, `共 ${entries.length} 件；不含地面拾取物品。`);
          this.references.updateItemDetail(undefined, () => { });
        },
        { selected: this.itemFilter === filter }).setData('label', `过滤 ${INVENTORY_LABELS[filter]}`);
      filterButtons.set(filter, button);
    });
    // 详情画在装配方提供的说明层上（与背包详情同一套面板）；关闭后重画本页。
    if (this.itemDetail && this.references.itemDetail)
      this.references.itemDetail(this.itemDetail, () => { this.itemDetail = undefined; if (this.references.updateItemDetail) this.references.updateItemDetail(undefined, () => { }); else this.hooks.render(); });
    return `共 ${entries.length} 件；不含地面拾取物品。`;
  }

  private stepQuantity(delta: number): void {
    this.setQuantity(this.itemQuantity + delta);
  }

  private setQuantity(value: number): void {
    this.itemQuantity = Math.max(1, Math.min(ITEM_MAX, value));
    if (this.itemQuantityTextKey && this.references.setText)
      this.references.setText(this.itemQuantityTextKey, `数量 ${this.itemQuantity}`);
    else this.hooks.render();
  }

  private onLevelUp(): void {
    const result = this.perform(() => this.gm.levelUp(this.characterId));
    this.result = result.ok ? `已升到 Lv.${result.level}` : `升级失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onMaxSkills(): void {
    const result = this.perform(() => this.gm.maxSkills(this.characterId));
    this.result = result.ok
      ? (result.learned || result.maxed
        ? `技能已全满：新学 ${result.learned ?? 0} 门，升级 ${result.maxed ?? 0} 门`
        : '技能已经全满')
      : `技能全满失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onRestoreHealth(): void {
    const result = this.perform(() => this.gm.restoreHealth(this.characterId));
    this.result = result.ok ? 'HP 已回满' : `回血失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onRestoreMana(): void {
    const result = this.perform(() => this.gm.restoreMana(this.characterId));
    this.result = result.ok ? 'MP 已回满' : `回蓝失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onRecoverParty(): void {
    const result = this.perform(() => this.gm.recoverParty());
    this.result = result.ok ? `全队回满${result.reason ? `（${result.reason}）` : ''}` : `全队回满失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onToggleInvincible(character: GmCharacterState): void {
    const result = this.perform(() => this.gm.setInvincible(character.id, !character.invincible));
    this.result = result.ok ? `无敌：${!character.invincible ? '开' : '关'}` : `切换失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onToggleInfiniteMana(character: GmCharacterState): void {
    const result = this.perform(() => this.gm.setInfiniteMana(character.id, !character.infiniteMana));
    this.result = result.ok ? `无限蓝：${!character.infiniteMana ? '开' : '关'}` : `切换失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onToggleOneHitKill(character: GmCharacterState): void {
    const result = this.perform(() => this.gm.setOneHitKill(character.id, !character.oneHitKill));
    this.result = result.ok ? `一击必杀：${!character.oneHitKill ? '开' : '关'}` : `切换失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onToggleNoCooldown(character: GmCharacterState): void {
    const result = this.perform(() => this.gm.setNoCooldown(character.id, !character.noCooldown));
    this.result = result.ok ? `技能无 CD：${!character.noCooldown ? '开' : '关'}` : `切换失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onToggleTenSkillPoints(): void {
    const next = !this.gm.isTenSkillPointsPerLevel();
    const result = this.perform(() => this.gm.setTenSkillPointsPerLevel(next));
    this.result = result.ok ? (next ? '升级技能点已改为每级 10 个' : '升级技能点已恢复默认（每级 1 个）') : `切换失败：${result.reason}`;
    this.refreshCharacter();
  }
  private onGiveItem(entry: GmItemEntry | undefined): void {
    if (!entry) return;
    const result = this.perform(() => this.gm.giveItem(entry.id, this.itemQuantity));
    this.result = result.ok
      ? `已加入 ${result.name} ×${result.requested}（持有 ${result.total}）`
      : `发放失败：${result.reason}`;
    if (this.refreshItemPage) this.refreshItemPage(); else this.hooks.render();
  }
  private onGainMoney(amount: number): void {
    const result = this.perform(() => this.gm.gainMoney(amount));
    this.result = result.ok ? `金币 +${amount}，现有 ${result.money}` : `加金币失败：${result.reason}`;
    if (this.refreshItemPage) this.refreshItemPage(); else this.hooks.render();
  }

  private async onReport(): Promise<void> {
    const serial = ++this.reportSerial, result = await this.gm.report();
    if (serial !== this.reportSerial || this.references.active && (!this.references.active() || this.page !== 'status')) return;
    this.result = result.ok ? '已上报：服务器 .diagnostics/client-errors.jsonl 里能查到。' : `上报失败：${result.reason}`;
    if (this.refreshStatusPage) this.refreshStatusPage(); else this.hooks.render();
  }
  private onCompleteCurrentQuest(): void {
    const result = this.perform(() => this.gm.completeCurrentQuest());
    this.result = result.reason ?? (result.ok ? '任务已完成' : '完成任务失败');
    if (result.ok) { this.hooks.close(); return; }
    if (this.refreshStatusPage) this.refreshStatusPage(); else this.hooks.render();
  }
  private onToggleNoclip(): void {
    const next = !this.gm.isNoclip();
    this.perform(() => this.gm.setNoclip(next));
    this.result = next ? '穿墙模式已开启' : '穿墙模式已关闭';
    if (this.refreshStatusPage) this.refreshStatusPage(); else this.hooks.render();
  }
  private onToggleDoubleSpeed(): void {
    const next = !this.gm.isDoubleSpeed();
    this.perform(() => this.gm.setDoubleSpeed(next));
    this.result = next ? '已开启 2 倍速度' : '已恢复正常速度';
    if (this.refreshStatusPage) this.refreshStatusPage(); else this.hooks.render();
  }
  private onRescue(): void {
    const result = this.perform(() => this.gm.rescue());
    const place = (value: unknown) => {
      const point = value as { x?: number; y?: number } | undefined;
      return point && typeof point.x === 'number' ? `(${point.x},${point.y})` : '未知位置';
    };
    this.result = !result.ok ? `脱困失败：${result.reason}`
      : result.moved ? `已从 ${place(result.from)} 搬到 ${place(result.to)}`
        : '当前位置整个碰撞盒站得住，不需要脱困';
    if (this.refreshStatusPage) this.refreshStatusPage(); else this.hooks.render();
  }
}
