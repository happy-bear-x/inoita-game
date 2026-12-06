import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bagLayout, BAG_DESCRIPTION_WIDTH, BAG_OUTER_FRAME, DESCRIPTION_PANEL, descriptionActionLayout, descriptionPanel } from '../src/ui/bag-layout.ts';
import { EQUIPMENT_SLOT_ORDER } from '../src/domain/items.ts';
import { sourceAssetPath } from '../tools/asset-source.ts';

const menuPanels = JSON.parse(fs.readFileSync(
  new URL('../public/content/menu-panels.json', import.meta.url), 'utf8')) as {
    assets:Record<string, string>;
    equipmentSlots:{ id:string; name:string; x:number; y:number }[];
  };

test('bag layout keeps the native panel and grid geometry', () => {
  const layout = bagLayout();
  assert.deepEqual(layout.leftFrame, { x:85, y:0, width:409, height:491 });
  assert.deepEqual(layout.bagFrame, { x:496, y:0, width:395, height:491 });
  assert.deepEqual(layout.preview, { x:214, y:136, width:157, height:157 });
  assert.deepEqual(layout.grid, { x:530, y:27, width:323, height:383, stride:83, columns:4 });
  assert.equal(layout.grid.stride, 0x53);
  assert.equal(layout.grid.columns, 4);
  assert.equal(layout.grid.x + (layout.grid.columns - 1) * layout.grid.stride + layout.slot.size,
    layout.grid.x + layout.grid.width);
  assert.ok(layout.grid.height > 3 * layout.grid.stride + layout.slot.size, '增高后的背包格视口可展示超过 4 行');
});

test('bag slots draw at the native icon and selection offsets', () => {
  const { slot } = bagLayout();
  assert.deepEqual(slot, { size:74, icon:{ x:5, y:5, size:64 }, selection:{ x:-5, y:-5, size:84 } });
  for (const key of ['inventory-slot', 'inventory-selected']) {
    const png = fs.readFileSync(sourceAssetPath(menuPanels.assets[key]));
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.deepEqual([width, height], key === 'inventory-slot' ? [74, 74] : [84, 84], `${key} 原尺寸`);
  }
});

test('bag side rows and money follow the shared right frame', () => {
  const layout = bagLayout();
  assert.deepEqual(layout.sideButtons, { x:869, y:36, width:57, height:67,
    offsets:[0,69,138,207,276,345] });
  assert.equal(layout.sideButtons.offsets.length, 6);
  assert.deepEqual(layout.money, { x:530, y:425, plate:{ x:530, y:428, width:323, height:34 },
    stride:103, coin:{ width:44, height:40 }, digit:{ x:44, y:6 }, color:'#ffffff' });
  assert.equal(layout.money.plate.y - layout.money.y, 3);
  assert.deepEqual(layout.badge, { x:67, y:47, color:'#ffffff' });
});

test('description actions use two rows when there are four buttons', () => {
  const none = descriptionActionLayout(409, 0);
  assert.equal(none.scrollHeight, 417);
  const four = descriptionActionLayout(409, 4);
  assert.deepEqual([four.columns, four.rows, four.scrollHeight], [2, 2, 290]);
  assert.deepEqual(four.buttons.map(button => [button.x, button.y]),
    [[15, 360], [191, 360], [15, 422], [191, 422]]);
  assert.ok(four.buttons.every(button => button.x + button.width <= 409 && button.y + button.height <= 491));
  const three = descriptionActionLayout(409, 3);
  assert.deepEqual([three.columns, three.rows, three.scrollHeight], [3, 1, 352]);
  assert.deepEqual(three.buttons.map(button => button.x), [15, 141, 267]);
  const shop = descriptionActionLayout(409, 2, { reserveBottom: 44 });
  assert.equal(shop.scrollHeight, 308);
  assert.ok(DESCRIPTION_PANEL.scroll.y + shop.scrollHeight + 2 + 40 <= DESCRIPTION_PANEL.menu.y, '商店价格行位于动作按钮上方');
  const fourReserved = descriptionActionLayout(409, 4, { reserveBottom: 44 });
  assert.deepEqual([fourReserved.columns, fourReserved.rows, fourReserved.scrollHeight], [2, 2, 246]);
  assert.deepEqual(fourReserved.buttons.map(button => [button.x, button.y]),
    [[15, 360], [191, 360], [15, 422], [191, 422]]);
  assert.ok(DESCRIPTION_PANEL.scroll.y + fourReserved.scrollHeight + 2 + 40 <= fourReserved.buttons[0]!.y,
    '两行按钮带底部预留时价格带位于首行按钮上方');
  const five = descriptionActionLayout(384, 5);
  assert.deepEqual([five.columns, five.rows, five.scrollHeight], [2, 3, 228]);
  assert.ok(five.buttons.every(button => button.x + button.width <= 384 && button.y + button.height <= 491));
});

test('description panel keeps the native panel, scroll, close and menu rects', () => {
  const { leftFrame, bagFrame } = bagLayout(), description = DESCRIPTION_PANEL;
  assert.equal(description.width, 442);
  assert.equal(description.height, leftFrame.height);
  assert.equal(description.y, 0);
  assert.deepEqual([leftFrame.x, bagFrame.x], [85, 496], '物品停在左栏，身上装备停在右栏');
  assert.deepEqual([description.inset, description.background, description.backgroundAlpha], [10, 0x000000, 1]);
  assert.deepEqual(description.title, { x:20, y:22, right:82, size:24 });
  assert.deepEqual(description.scroll, { x:20, y:60, width:358 });
  assert.deepEqual(description.close, { x:381, y:-6, size:67 });
  assert.deepEqual([description.menu.x, description.menu.y, description.menu.width, description.menu.height],
    [15, 422, 377, 55]);
  assert.deepEqual(description.menu.button, { width:125, height:55, stride:126 });
  assert.deepEqual(description.menu.offsets, { 1:126, 2:64, 3:0 });
  assert.equal(description.menu.offsets[3] + 2 * description.menu.button.stride + description.menu.button.width,
    description.menu.width);
  assert.deepEqual([leftFrame.x, bagFrame.x], [85, 496]);
  const defaultScrollHeight = descriptionActionLayout(description.width, 1).scrollHeight;
  for (const part of [
    { x:description.scroll.x, y:description.scroll.y, width:description.scroll.width, height:defaultScrollHeight },
    { x:description.menu.x, y:description.menu.y, width:description.menu.width, height:description.menu.height },
  ]) {
    assert.ok(part.x >= 0 && part.x + part.width <= description.width, '件横向收在面板内');
    assert.ok(part.y + part.height <= description.height, '件纵向收在面板内');
  }
  assert.deepEqual([description.close.y, description.close.x + description.close.size - description.width], [-6, 6],
    '关闭钮探出面板上、右各 6 像素');
  for (const width of [395, 409, 442, 462]) {
    const panel = descriptionPanel(width);
    assert.equal(panel.close.x + panel.close.size - panel.width, 6, `${width} 宽的面板关闭钮都探出右边缘 6`);
  }
  assert.ok(description.width > bagFrame.width, '面板比右栏宽，关闭按钮正好落在右上角');
  for (const part of [
    { name:'滚动区', y:description.y + description.scroll.y, height:defaultScrollHeight },
    { name:'操作行', y:description.y + description.menu.y, height:description.menu.height },
  ]) {
    assert.ok(part.y >= 0, `${part.name}不出内容区上沿`);
    assert.ok(part.y + part.height <= leftFrame.height, `${part.name}不出内容区下沿`);
  }
  assert.equal(BAG_DESCRIPTION_WIDTH, BAG_OUTER_FRAME.width);
  assert.equal(BAG_DESCRIPTION_WIDTH, 456);
  const bagDescription = descriptionPanel(BAG_DESCRIPTION_WIDTH);
  assert.equal(bagDescription.scroll.width, 372);
  assert.equal(bagDescription.close.x + 67, 456 + 6);
  assert.equal(description.y + description.close.y, -6);
  assert.equal(description.close.x + description.close.size, description.width + 6, '关闭按钮右缘探出面板右缘 6 像素');
});

test('equipment slots stay in the native display order', () => {
  assert.deepEqual([...EQUIPMENT_SLOT_ORDER],
    ['head', 'neck', 'ring', 'accessory', 'body', 'back', 'main-hand', 'off-hand', 'hands', 'feet']);
  assert.deepEqual(menuPanels.equipmentSlots.map(slot => slot.id), [...EQUIPMENT_SLOT_ORDER],
    '内容里的装备槽必须与界面次序一致');
  for (const slot of menuPanels.equipmentSlots) {
    assert.ok(Number.isInteger(slot.x) && Number.isInteger(slot.y), `${slot.id} 坐标`);
  }
});
