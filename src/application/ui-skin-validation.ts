import type { BattleCatalog } from '../domain/battle.ts';
import type { ChangelogCatalog } from '../domain/changelog.ts';
import type { ActorDefinition, WorldIndex } from '../domain/content.ts';
import { CONTROL_PARTS, type ControlSkin } from '../domain/control-skin.ts';
import { ITEM_NOTICES } from '../domain/item-application.ts';
import { EQUIPMENT_SLOTS, EQUIPMENT_SLOT_ORDER } from '../domain/items.ts';
import {
  CHARACTER_ASSETS,
  ITEM_ACTION_ASSETS,
  PARTY_ASSETS,
  QUEST_ASSETS,
  SKILL_AI_ASSETS,
  SKILL_ASSETS,
  type MenuPanels,
} from '../domain/menu-panels.ts';
import {
  STATUS_PARTS,
  type HudCenteredRect,
  type HudGauge,
  type HudInset,
  type HudRect,
  type StatusHudSkin,
} from '../domain/status-hud.ts';
import type { StoryClassCatalog } from '../domain/story-class.ts';
import { MINIMAP_ASSETS, type StoryInterface } from '../domain/story-interface.ts';
import {
  CHANGELOG_FORMAT_VERSION,
  actor,
  array,
  boolean,
  count,
  file,
  integer,
  nonEmptyText,
  number,
  object,
  optional,
  positive,
  record,
  requireValue,
  shape,
  strings,
  text,
  type Check,
} from './validation-primitives.ts';

const storyInterface = shape<StoryInterface>({
  assets: record(file),
  portraits: record(file),
  player: object({ level: count, health: integer, maxHealth: count, mana: integer, maxMana: count, experience: integer, nextLevelExperience: count }),
});

export function parseStoryInterface(value: unknown): StoryInterface {
  storyInterface(value, 'storyInterface');
  const result = value as StoryInterface;
  for (const key of MINIMAP_ASSETS) requireValue(result.assets[key], 'storyInterface', `界面素材缺失 ${key}`);
  for (const key of [
    'edge-horizontal', 'edge-vertical', 'corner-nw', 'corner-ne', 'corner-sw', 'corner-se',
    'tab-status', 'tab-bag', 'tab-skills', 'tab-party', 'tab-quests', 'tab-system',
    'slot', 'close', 'confirm', 'back', 'dialogue-edge', 'menu', 'save', 'save-slot',
    'save-empty', 'quest-popup-window', 'quest-popup-rule', 'money-gold', 'money-silver', 'money-copper',
  ]) {
    requireValue(result.assets[key], 'storyInterface', `界面素材缺失 ${key}`);
  }
  const p = result.player;
  requireValue(p.health <= p.maxHealth && p.mana <= p.maxMana && p.experience < p.nextLevelExperience, 'storyInterface.player', '当前状态超过上限');
  return result;
}

export function validateStoryPortraits(world: WorldIndex, content: StoryInterface): void {
  for (const key of Object.keys(world.portraits)) requireValue(content.portraits[key], `storyInterface.portraits.${key}`, '缺少触屏版立绘');
}

export function parseChangelog(value: unknown): ChangelogCatalog {
  shape<ChangelogCatalog>({
    version: count,
    releases: array(shape({ gameVersion: nonEmptyText, entries: array(nonEmptyText) })),
  })(value, 'changelog');
  const result = value as ChangelogCatalog;
  requireValue(result.version === CHANGELOG_FORMAT_VERSION, 'changelog.version', `只支持版本 ${CHANGELOG_FORMAT_VERSION}`);
  requireValue(new Set(result.releases.map(release => release.gameVersion)).size === result.releases.length, 'changelog.releases', '游戏版本不能重复');
  return result;
}

const menuPanels = shape<MenuPanels>({
  itemMessages: record(text),
  assets: record(file),
  equipmentSlots: array(object({ id: text, name: text, x: number, y: number, emptyIcon: file })),
  skillPositions: array(object({ column: integer, row: integer })),
  skillColumns: array(object({ label: text, image: file })),
  classes: record(object({ preview: file })),
  character: object({
    portraits: record(object({ image: file, partyIcon: file })),
    classPortraits: record(file),
    combatLabels: strings,
    labels: object({ statPoints: text, skillPoints: text, health: text, mana: text, experience: text }),
  }),
  skillPanel: object({ labels: object({ initialSkillPoints: text, resetButton: text }) }),
});

export function parseMenuPanels(value: unknown): MenuPanels {
  menuPanels(value, 'menuPanels');
  const result = value as MenuPanels;
  for (const key of [...ITEM_NOTICES, 'craft-incompatible', 'craft-needs-chaos', 'craft-epic', 'craft-max', 'craft-money', 'craft-materials', 'craft-target', 'craft-confirm']) {
    requireValue(result.itemMessages[key]?.trim(), 'menuPanels.itemMessages', `缺少装备加工提示 ${key}`);
  }
  for (const key of [
    'edge-horizontal', 'edge-vertical', 'corner-nw', 'corner-ne', 'corner-sw', 'corner-se',
    'page-button-frame', 'page-button-selected', 'text-plate-left', 'text-plate-right',
    'inventory-slot', 'inventory-selected', 'craft-button', 'craft-button-pressed',
    'craft-button-disabled', 'craft-money-gold', 'craft-money-silver', 'craft-money-copper',
    'message-edge', 'message-ok', 'message-ok-pressed', 'message-yes', 'message-yes-pressed',
    'message-no', 'message-no-pressed', 'close', 'confirm', 'back', 'menu-back', 'menu-back-pressed',
    ...CHARACTER_ASSETS, ...ITEM_ACTION_ASSETS, ...SKILL_ASSETS, ...SKILL_AI_ASSETS, ...QUEST_ASSETS, ...PARTY_ASSETS,
  ]) {
    requireValue(result.assets[key], 'menuPanels.assets', `缺少菜单素材 ${key}`);
  }
  requireValue(result.character.portraits.kiyan, 'menuPanels.character.portraits', '缺少主角属性页立绘');
  requireValue(result.character.combatLabels.length === 11 && new Set(result.character.combatLabels).size === 11 && result.character.combatLabels.every(label => label.trim()), 'menuPanels.character.combatLabels', '需要十一个独立战斗属性');
  const slots = new Set(result.equipmentSlots.map(slot => slot.id));
  requireValue(result.skillColumns.length === 3 && new Set(result.skillColumns.map(column => column.label)).size === 3 && result.skillColumns.every(column => column.label.trim()), 'menuPanels.skillColumns', '需要三个独立技能列标题');
  requireValue(slots.size === 10 && result.equipmentSlots.length === 10 && EQUIPMENT_SLOTS.every(slot => slots.has(slot)), 'menuPanels.equipmentSlots', '需要十个独立装备槽');
  requireValue(result.equipmentSlots.every((slot, index) => slot.id === EQUIPMENT_SLOT_ORDER[index]), 'menuPanels.equipmentSlots', '装备槽顺序与界面次序不一致');
  requireValue(result.skillPanel.labels.initialSkillPoints.trim() && result.skillPanel.labels.resetButton.trim(), 'menuPanels.skillPanel.labels', '需要设置页的初始技能点与初始化按钮文案');
  requireValue(result.skillPositions.length === 15 && new Set(result.skillPositions.map(p => `${p.column},${p.row}`)).size === 15, 'menuPanels.skillPositions', '需要十五个独立技能位置');
  for (const p of result.skillPositions) requireValue(p.column < 3 && p.row < 6, 'menuPanels.skillPositions', '技能位置超出排列范围');
  return result;
}

export function validateMenuClasses(menu: MenuPanels, catalog: BattleCatalog): void {
  requireValue(Object.keys(menu.classes).length === catalog.classes.length, 'menuPanels.classes', '职业数量不匹配');
  for (const c of catalog.classes) {
    requireValue(menu.classes[c.id] && c.skills.length === menu.skillPositions.length, c.id, '缺少职业菜单资料或技能排列不匹配');
    requireValue(menu.character.classPortraits[c.id], 'menuPanels.character.classPortraits', `缺少职业立绘 ${c.id}`);
    requireValue(menu.assets[`party-class-${c.id}`], 'menuPanels.assets', `缺少队伍职业图标 party-class-${c.id}`);
  }
}

const storyClasses = shape<StoryClassCatalog>({
  defaultClass: text,
  background: file,
  assets: object({ selected: file, title: file, start: file, startPressed: file, descriptionTop: file, attributesTop: file, panelLeft: file, panelRight: file }),
  classes: array(object({
    id: text,
    name: text,
    description: text,
    icon: file,
    debugOnly: optional(boolean),
    attributes: array(object({ name: text, value: integer })),
    previewActor: actor,
    playerActor: actor,
    player: object({ level: count, health: integer, maxHealth: count, mana: integer, maxMana: count, experience: integer, nextLevelExperience: count }),
  })),
});

export function parseStoryClasses(value: unknown): StoryClassCatalog {
  storyClasses(value, 'storyClasses');
  const result = value as StoryClassCatalog;
  const formalClasses = result.classes.filter(c => !c.debugOnly);
  requireValue(formalClasses.length === 6 && new Set(result.classes.map(c => c.id)).size === result.classes.length, 'storyClasses', '需要六个不同正式职业且职业标识不能重复');
  requireValue(formalClasses.some(c => c.id === result.defaultClass), 'storyClasses.defaultClass', '默认职业不存在或不能是仅调试职业');
  for (const entry of result.classes) {
    requireValue(entry.playerActor.headAnchor, entry.id, '头顶状态条需要人物头部锚点');
    requireValue(entry.previewActor.clips['idle-south'], 'storyClasses.' + entry.id, '缺少预览待机动画');
    for (const pose of ['idle', 'walk', 'attack']) {
      for (const dir of ['south', 'west', 'north', 'east']) {
        requireValue(entry.playerActor.clips[`${pose}-${dir}` as keyof ActorDefinition['clips']], entry.id, `缺少 ${pose}-${dir}`);
      }
    }
    requireValue(entry.attributes.length === 5, entry.id, '需要五项基础属性');
    const p = entry.player;
    requireValue(p.health <= p.maxHealth && p.mana <= p.maxMana && p.experience < p.nextLevelExperience, entry.id, '当前状态超过上限');
  }
  return result;
}

export function parseControlSkin(value: unknown): ControlSkin {
  record(file)(value, 'controlSkin');
  const skin = value as ControlSkin;
  for (const key of CONTROL_PARTS) requireValue(skin[key], 'controlSkin', `操作素材缺失 ${key}`);
  return skin;
}

const hudRect = shape<HudRect>({ x: number, y: number, width: positive, height: positive });
const hudCenteredRect = shape<HudCenteredRect>({ centerX: number, centerY: number, width: positive, height: positive });
const hudInset = shape<HudInset>({ left: number, top: number, right: number, bottom: number });
const hudGauge = shape<HudGauge>({ x: number, y: number, fillOffset: integer, fillWidth: count, startWidth: count, endWidth: count, height: count });

export function parseStatusHud(value: unknown): StatusHudSkin {
  const color: Check = (v, p) => {
    text(v, p);
    requireValue(/^#[0-9a-f]{6}$/i.test(v as string), p, '需要六位颜色');
  };
  const gauges = object({ health: hudGauge, mana: hudGauge, experience: hudGauge });
  object({
    assets: record(file),
    player: object({ width: count, height: count, inset: hudInset, portrait: hudRect, level: hudRect, gauges }),
    member: object({ slots: array(count), width: count, height: count, inset: hudInset, portrait: hudRect, level: hudRect, gauges }),
    buffIcons: object({ size: count, step: count, catalog: record(file) }),
    target: object({ width: count, height: count, name: hudRect, gauge: hudGauge, specialMark: optional(hudCenteredRect) }),
    overhead: object({ frame: hudRect, leader: hudRect, health: object({ x: number, y: number, width: count, height: count, color }), mana: object({ x: number, y: number, width: count, height: count, color }) }),
    levelColors: array(object({ minDifference: number, color })),
  })(value, 'statusHud');
  const result = value as StatusHudSkin;
  for (const part of STATUS_PARTS) requireValue(result.assets[part], 'statusHud.assets', `状态素材缺失 ${part}`);
  requireValue(
    result.levelColors.length > 0 && result.levelColors.every((entry, i) => Number.isInteger(entry.minDifference) && (!i || result.levelColors[i - 1].minDifference > entry.minDifference)),
    'statusHud.levelColors',
    '等级阈值必须按降序排列',
  );
  for (const panel of [result.player, result.member]) {
    const { left, top, right, bottom } = panel.inset;
    requireValue(left >= 0 && top >= 0 && right >= 0 && bottom >= 0 && left + right < panel.width && top + bottom < panel.height, 'statusHud.inset', '面板透明留白必须非负且小于面板尺寸');
  }
  for (const [size, rects] of [[result.player, [result.player.portrait, result.player.level]], [result.target, [result.target.name]], [result.member, [result.member.portrait, result.member.level]]] as const) {
    for (const rect of rects) requireValue(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= size.width && rect.y + rect.height <= size.height, 'statusHud', '布局超出面板');
  }
  const mark = result.target.specialMark;
  if (mark) {
    requireValue(
      mark.centerX - mark.width / 2 >= 0 && mark.centerX + mark.width / 2 <= result.target.width
      && mark.centerY - mark.height / 2 >= 0 && mark.centerY + mark.height / 2 <= result.target.height,
      'statusHud',
      '特殊标记超出面板',
    );
  }
  for (const [size, list] of [[result.player, Object.values(result.player.gauges)], [result.target, [result.target.gauge]], [result.member, Object.values(result.member.gauges)]] as const) {
    for (const g of list) requireValue(g.x >= 0 && g.y >= 0 && g.x + g.fillOffset + g.fillWidth + g.endWidth <= size.width && g.y + g.height <= size.height, 'statusHud', '血条超出面板');
  }
  requireValue(result.member.slots.length > 0 && result.member.slots.every((slot, i) => slot >= 0 && (!i || result.member.slots[i - 1] < slot)), 'statusHud.member.slots', '队友面板槽位必须递增');
  requireValue(result.buffIcons.size > 0 && result.buffIcons.step > 0, 'statusHud.buffIcons', '状态图标尺寸与间距必须为正');
  for (const [name, assetFile] of Object.entries(result.buffIcons.catalog)) requireValue(name.length > 0 && !!assetFile, 'statusHud.buffIcons.catalog', '状态图标条目无效');
  return result;
}
