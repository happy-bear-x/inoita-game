import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Session } from '../src/domain/session.ts';
import { Storefront } from '../src/domain/shop.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import type { CharacterStatsCatalog } from '../src/domain/character-stats.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import { parseShops } from '../src/application/content-validation.ts';
import { BAG_DESCRIPTION_WIDTH, BAG_OUTER_FRAME, DESCRIPTION_PANEL, descriptionPanel } from '../src/ui/bag-layout.ts';
import { POPUP_FRAME, cleanupLayout, shopLayout, tradeLayout, tradeMessageLayout } from '../src/ui/shop-layout.ts';
import { INVENTORY_LABELS, INVENTORY_SIDE_FILTERS } from '../src/domain/inventory.ts';
import { splitMoney } from '../src/domain/money.ts';
import { ShopPanel } from '../src/ui/panels/shop-panel.ts';
import { centerModal } from '../src/ui/panels/modal-placement.ts';
import { SOURCE_ASSETS, sourceAssetPath } from '../tools/asset-source.ts';

const read=<T>(name:string):T=>JSON.parse(fs.readFileSync(new URL(`../public/content/${name}.json`,import.meta.url),'utf8')) as T;
const items=read<ItemCatalog>('items'),stats=read<CharacterStatsCatalog>('character-stats'),shops=parseShops(read('shops'));
const campaign=read<Campaign>('campaign');
const item=(name:string)=>Object.values(items.items).find(value=>value.name===name)!;

class Node {
  height=24;label='';origin:{x:number;y:number}={x:0,y:0};children:Node[]=[];text='';color='';
  data:Record<string,unknown>={};alpha=1;interactive=true;visible=true;
  context={measureText:(text:string)=>({width:Array.from(text).length*12})};
  destroy(){}
  setOrigin(x:number,y?:number){this.origin={x,y:y??x};return this;}
  setData(key:string,value:unknown){this.data[key]=value;if(key==='label')this.label=String(value);return this;}
  getData(key:string){return this.data[key];}
  setAlpha(value:number){this.alpha=value;return this;}
  setInteractive(){this.interactive=true;return this;}
  disableInteractive(){this.interactive=false;return this;}
  setPosition(){return this;}setScale(){return this;}setColor(color:string){this.color=color;return this;}
  setFlipX(){return this;}setFlipY(){return this;}
  setFontSize(){return this;}setVisible(value=true){this.visible=value;return this;}setText(value:string){this.text=value;return this;}
  add(child:Node){this.children.push(child);return this;}
  addAt(child:Node,index:number){this.children.splice(index,0,child);return this;}
}
type Call = Record<string, unknown> & {node?:Node};
class Surface {
  calls:Call[]=[];visibleCalls=0;width=1024;height=640;
  root={x:0,y:0,width:1024,height:640,scaleX:1,scaleY:1,list:[] as Node[],
    setSize(width:number,height:number){this.width=width;this.height=height;return this;},
    getWorldTransformMatrix(){return {transformPoint:(x:number,y:number)=>({x,y}),scaleX:1,scaleY:1};},
    setPosition(x:number,y:number){this.x=x;this.y=y;return this;},
    setScale(scale:number){this.scaleX=scale;return this;}};
  staticRoot=new Node();
  staticLayer(_key:string,draw:()=>void){draw();}
  pruneDestroyed(){}
  frame(_frames:Record<string,string>,x:number,y:number,width:number,height:number){this.calls.push({kind:'frame',x,y,width,height});}
  border(_frames:Record<string,string>,x:number,y:number,width:number,height:number){this.calls.push({kind:'border',x,y,width,height});}
  image(file:string,x:number,y:number,width?:number,height?:number){this.calls.push({kind:'image',file,x,y,width,height});return new Node();}
  text(value:string,x:number,y:number,width=0,size=0,color?:string){
    const node=new Node();node.text=value;this.calls.push({kind:'text',value,x,y,width,size,color,node});return node;
  }
  rect(x:number,y:number,width:number,height:number,color:number,alpha:number){const node=new Node();this.calls.push({kind:'rect',x,y,width,height,color,alpha,node});return node;}
  textPlate(left:string,right:string,x:number,y:number,width:number){this.calls.push({kind:'textPlate',left,right,x,y,width});}
  button(label:string,x:number,y:number,width:number,height:number,action:()=>void,options:Record<string,unknown>){
    const node=new Node();
    const setEnabled=(enabled:boolean)=>{enabled?node.setInteractive():node.disableInteractive();node.setAlpha(enabled?1:.4);};
    node.setData('setEnabled',setEnabled);
    if(options?.disabled)setEnabled(false);
    this.calls.push({kind:'button',label,x,y,width,height,action,options,node});return node;
  }
  scroll(x:number,y:number,width:number,height:number){
    this.calls.push({kind:'scroll',x,y,width,height});
    return {content:new Node(),guard:()=>true,setHeight(){},scrollTop:0};
  }
  visible(){this.visibleCalls++;}
  get images(){return this.calls.filter(call=>call.kind==='image');}
  texts(value:string){return this.calls.filter(call=>call.kind==='text'&&call.value===value);}
  get frames(){return this.calls.filter(call=>call.kind==='frame'&&call.width===450);}
  get descriptionBorders(){return this.calls.filter((call,index)=>{
    const before=this.calls[index-1];
    return call.kind==='border'&&!!before&&before.kind==='rect'&&before.color===0;});}
  get descriptionFills(){return this.calls.filter(call=>call.kind==='rect'&&call.color===0&&call.alpha===1);}
  get buttons(){return this.calls.filter(call=>call.kind==='button'&&(call.label!==''||call.node?.label));}
}

const open=(id:string,changed:()=>void=()=>{})=>{
  const session=new Session(campaign,undefined,undefined,items);
  const store=new Storefront(shops,items,stats,session,id,'shadow-camp',()=>0.1),surface=new Surface();
  const frames=Object.fromEntries(['popup-corner-nw','popup-corner-ne','popup-corner-sw','popup-corner-se',
    'popup-edge-horizontal','popup-edge-vertical','page-button-frame','page-button-selected',
    'column-cap-top','column-cap-bottom','close','close-pressed']
    .map(key=>[key,`assets/ui/menus/${key}.png`]));
  const panel=new ShopPanel(store,session,shops,frames,changed);
  const parent=new Surface();
  const description=new Surface();
  const texts:{page:Record<string,unknown>[];modal:Record<string,unknown>[];updated:Record<string,string>}=
    {page:[],modal:[],updated:{}};
  const target={
    scroll(_name:string,x:number,y:number,width:number,height:number,surfaceArg?:Surface){return (surfaceArg??surface).scroll(x,y,width,height);},
    setText(key:string,value:string){texts.updated[key]=value;},
    refresh(){},
  };
  const collect=()=>{
    texts.page=[];texts.modal=[];
    panel.renderText({add:spec=>texts.page.push(spec as unknown as Record<string,unknown>)});
    panel.renderModalText({add:spec=>texts.modal.push(spec as unknown as Record<string,unknown>)});
  };
  const draw=()=>{surface.calls=[];description.calls=[];panel.render(surface as never,surface as never,(width,height)=>centerModal(surface as never,parent as never,width,height),description as never,target as never);collect();};
  draw();
  return {store,session,surface,description,panel,draw,texts};
};
const textSpecs=(texts:{page:Record<string,unknown>[];modal:Record<string,unknown>[]},value:string,mode:'page'|'modal'='page')=>
  texts[mode].filter(spec=>spec.text===value);
const press=(surface:Surface,label:string)=>{
  const call=surface.calls.find(call=>call.kind==='button'&&String(call.node?.label??'').startsWith(label));
  assert.ok(call,`未找到按钮 ${label}`);(call.action as ()=>void)();
};
const boxButton=(surface:Surface,label:string)=>surface.buttons.find(call=>String(call.node?.label||call.label)===label)!;
const popupFrame=(surface:Surface)=>surface.calls.filter(call=>call.kind==='image'&&/popup-(corner|edge)/.test(String(call.file)))
  .map(call=>[String(call.file).split('/').pop(),call.x,call.y,call.width,call.height]);
/** 原版弹层图框的落点：四角 81×81、横条 (35,−46) 与 (35,高+45−81)、竖条 (−46,35) 与 (宽+45−81,35)。 */
const nativePopupFrame=(width:number,height:number)=>[
  ['popup-corner-nw.png',-46,-46,81,81],['popup-corner-ne.png',width-35,-46,81,81],
  ['popup-corner-sw.png',-46,height-35,81,81],['popup-corner-se.png',width-35,height-35,81,81],
  ['popup-edge-horizontal.png',35,-46,width-70,81],['popup-edge-horizontal.png',35,height-36,width-70,81],
  ['popup-edge-vertical.png',-46,35,81,height-70],['popup-edge-vertical.png',width-36,35,81,height-70],
];

test('shop layout keeps the native panel geometry',()=>{
  const general=shopLayout(false),classified=shopLayout(true);
  assert.deepEqual(general.leftFrame,{x:85,y:0,width:395,height:491});
  assert.deepEqual(classified.leftFrame,{x:18,y:0,width:462,height:491});
  assert.deepEqual(general.bagFrame,{x:484,y:0,width:395,height:491});
  assert.deepEqual(general.shelf,{x:121,y:80});assert.deepEqual(classified.shelf,{x:135,y:86});
  assert.deepEqual(general.title,{x:138,y:-35,width:288,height:82});
  assert.deepEqual(classified.title,{x:149,y:-35,width:288,height:82});
  assert.deepEqual(general.titleName,{x:282,y:6});
  assert.deepEqual(classified.category.button,{width:88,height:69,stride:69});
  assert.deepEqual(classified.category.plate,{x:135,y:41,width:323,height:34});
  assert.deepEqual(classified.category.name,{x:296,y:58});
  assert.deepEqual(classified.categoryColumn,{cap:{x:18,y:0,bottom:467,width:103,height:24},
    divider:{x:111,y:10,width:14,height:471}});
  assert.deepEqual(general.sideButtons,{x:857,y:36,width:57,height:67,offsets:[0,69,138,207,276,345]});
  assert.deepEqual(general.bag,{x:518,y:27,width:323,height:383,stride:83,columns:4});
  assert.deepEqual(general.money,{x:518,y:425,plate:{x:518,y:428,width:323,height:34},
    stride:103,coin:{width:44,height:40},digit:{x:44,y:6},color:'#ffffff'});
  assert.deepEqual(general.badge,{x:67,y:47,color:'#ffffff'});
  assert.equal(DESCRIPTION_PANEL.y,0);
  assert.equal(DESCRIPTION_PANEL.width,442);
  assert.equal(descriptionPanel(395).width,395);
  assert.equal(descriptionPanel(409).width,409);
  assert.equal(descriptionPanel(442).scroll.width,DESCRIPTION_PANEL.scroll.width);
  assert.equal(descriptionPanel(395).scroll.width,395-20-64,'从右边收窄');
  assert.equal(descriptionPanel(395).close.x,395-61,'关闭按钮跟着右边缘走（离右边缘 61 = 67 宽 + 探出 6）');
  assert.equal(descriptionPanel(395).menu.width,377-47,'底部菜单行同步收窄');
  assert.equal(descriptionPanel(462).close.x,462-61,'变宽时关闭按钮仍贴右边缘');
  assert.equal(descriptionPanel(462).scroll.width,378,'变宽时滚动区右侧留边不变');
  assert.equal(descriptionPanel(462).menu.width,377+20,'变宽时菜单行右侧留边不变');
  assert.equal(DESCRIPTION_PANEL.height,491);
  // 面板自带底色：内缩 10 取原版（UIDesc_Draw 的 GRPX_FillRectAlpha 参数 0x3c=60），
  // 内容区不透明，页面压暗由菜单弹层遮罩统一负责。
  assert.equal(DESCRIPTION_PANEL.inset,10);
  assert.equal(DESCRIPTION_PANEL.background,0x000000);
  assert.equal(DESCRIPTION_PANEL.backgroundAlpha,1);
  assert.deepEqual(DESCRIPTION_PANEL.title,{x:20,y:22,right:82,size:24});
  assert.deepEqual(DESCRIPTION_PANEL.scroll,{x:20,y:60,width:358});
  assert.deepEqual(DESCRIPTION_PANEL.close,{x:381,y:-6,size:67},'原版 349，本作右移到贴住右上角');
  assert.deepEqual(DESCRIPTION_PANEL.menu.offsets[1],126);
  const quantity=tradeLayout.quantity;
  assert.deepEqual(quantity.plate,{x:35,y:35,width:380,height:280});
  assert.ok(quantity.icon.x+quantity.icon.size<quantity.field.x);
  assert.equal(quantity.count.x,quantity.field.x+quantity.step.width);
  assert.equal(quantity.count.x+quantity.count.width,quantity.field.x+quantity.step.right);
  assert.deepEqual(quantity.textPlate,{x:63,y:168,width:323});
  assert.deepEqual(quantity.money,{x:63,y:165});
  // 确认框按原版 `UIPopupMsg_SetLayout` 定高：`max(文本高, 235) + 115`，
  // 所以正文不多的确认框与数量框同为 450×350，按钮行也同在 275。
  const message=tradeMessageLayout(2,true);
  assert.equal(tradeMessageLayout(1,false).height,350);
  assert.equal(message.height,350);
  assert.equal(message.textPlate.width,377);
  assert.deepEqual(message.button,{width:125,height:55,y:275,left:45,right:280});
  for(const [name,box] of [['数量框',quantity],['确认框',message]] as const){
    assert.deepEqual(box.plate,{x:35,y:35,width:380,height:280},`${name}黑底`);
    assert.deepEqual(box.button,{width:125,height:55,y:275,left:45,right:280},`${name}按钮行`);
    assert.equal(box.button.y+box.button.height,box.plate.y+box.plate.height+15,`${name}按钮行相对黑底`);
  }
  assert.ok(quantity.field.y>=quantity.plate.y,'数量框计数区落在黑底内');
  assert.ok(quantity.textPlate.y+34<=quantity.plate.y+quantity.plate.height,'数量框金额底板落在黑底内');
  assert.ok(message.text.y>=35,'确认框问题行落在黑底内');
  assert.deepEqual(POPUP_FRAME.corner,{size:81,outer:46,inner:35});
  assert.deepEqual(POPUP_FRAME.horizontal,{height:81,top:-46,bottom:45,inset:35});
  assert.deepEqual(POPUP_FRAME.vertical,{width:81,left:-46,right:45,top:35});
});

test('shop assets keep their native pixel sizes',()=>{
  for(const [file,width,height] of [['gold',44,40],['silver',44,40],['copper',44,40],['slot',74,74],['selection',84,84],
      ['merchant-title',288,82],['text-plate-left',9,34],['text-plate-right',9,34],
      ['count-left',51,58],['count-left-pressed',51,58],['count-right',51,58],['count-right-pressed',51,58]] as const){
    const png=fs.readFileSync(sourceAssetPath(`assets/ui/shop/${file}.png`));
    assert.equal(png.readUInt32BE(16),width,`${file} 宽度`);assert.equal(png.readUInt32BE(20),height,`${file} 高度`);
  }
  for(const [file,width,height] of [['category-cap-top',103,24],['category-cap-bottom',103,24],['category-divider',14,411]] as const){
    const png=fs.readFileSync(sourceAssetPath(`assets/ui/shop/${file}.png`));
    assert.equal(png.readUInt32BE(16),width,`${file} 宽度`);assert.equal(png.readUInt32BE(20),height,`${file} 高度`);
  }
  for(const [file,width,height] of [['popup-corner-nw',81,81],['popup-corner-ne',81,81],['popup-corner-sw',81,81],['popup-corner-se',81,81],
      ['popup-edge-horizontal',380,81],['popup-edge-vertical',81,304]] as const){
    const png=fs.readFileSync(sourceAssetPath(`assets/ui/menus/${file}.png`));
    assert.equal(png.readUInt32BE(16),width,`${file} 宽度`);assert.equal(png.readUInt32BE(20),height,`${file} 高度`);
  }
  for(const file of fs.readdirSync(`${SOURCE_ASSETS}/assets/ui/shop`).filter(name=>/^(dagger|bow|cloth|hat)\.png$/.test(name))){
    const png=fs.readFileSync(sourceAssetPath(`assets/ui/shop/${file}`));
    assert.equal(png.readUInt32BE(16),88,`${file} 宽度`);assert.equal(png.readUInt32BE(20),69,`${file} 高度`);
  }
});

test('shop panel draws money, slots and badges at the native coordinates',()=>{
  const {surface,texts}=open('merchandise-dealer-b09d9585');
  assert.deepEqual(surface.calls.filter(call=>call.kind==='border').map(call=>[call.x,call.y,call.width,call.height]),
    [[85,0,395,491],[484,0,456,491]]);
  assert.equal(surface.calls.filter(call=>call.kind==='frame').length,0,'两栏都不铺底');
  const title=surface.images.find(call=>String(call.file).includes('merchant-title'))!;
  assert.deepEqual([title.x,title.y,title.width,title.height],[138,-35,288,82]);
  const titleText=textSpecs(texts,'杂货商人')[0]!;
  assert.deepEqual([titleText.x,titleText.y], [282,6]);
  const slots=surface.images.filter(call=>String(call.file).includes('/slot.png'));
  assert.equal(slots.length,40);assert.deepEqual([slots[0].x,slots[0].y,slots[0].width,slots[0].height],[0,0,74,74],'货架槽位在滚动内容内使用局部坐标');
  const icons=surface.images.filter(call=>String(call.file).includes('/items/'));
  assert.ok(icons.every(call=>call.width===64&&call.height===64));
  assert.deepEqual([icons[0].x,icons[0].y],[5,5]);
  const coins=surface.images.filter(call=>/(gold|silver|copper)\.png$/.test(String(call.file)));
  assert.deepEqual(coins.map(call=>[call.x,call.y,call.width,call.height]),[[518,425,44,40],[621,425,44,40],[724,425,44,40]]);
  const digits=texts.page.filter(spec=>String(spec.key).startsWith('shop-money-'));
  assert.deepEqual(digits.map(spec=>[spec.x,spec.y]),[[562,431],[665,431],[768,431]]);
  assert.deepEqual([surface.calls.find(call=>call.kind==='textPlate')!.x,surface.calls.find(call=>call.kind==='textPlate')!.y], [518,428]);
  const scrolls=surface.calls.filter(call=>call.kind==='scroll');
  assert.deepEqual(scrolls.map(call=>[call.x,call.y,call.width,call.height]),[[121,80,323,383],[518,27,323,383]]);
  const badge=texts.page.find(spec=>spec.text==='5')! as {x:number;y:number;style:{color?:string;anchorX?:number;anchorY?:number}};
  assert.equal(badge.style.color,'#ffffff');assert.deepEqual([badge.style.anchorX,badge.style.anchorY],[1,0]);
  assert.deepEqual([badge.x,badge.y],[518+67,27+47]);
});

test('classified shops draw the native category column and name plate',()=>{
  const {surface,texts}=open('weapons-dealer-f31d78ce');
  const title=surface.images.find(call=>String(call.file).includes('merchant-title'))!;
  assert.deepEqual([title.x,title.y],[149,-35]);
  const buttons=surface.calls.filter(call=>call.kind==='button'&&String((call.options as Record<string,unknown>).image??'').includes('/shop/'));
  assert.equal(buttons.length,9);
  assert.ok(buttons.every(call=>call.width===88&&call.height===69),'分类按钮保持素材原尺寸');
  assert.deepEqual(buttons.map(call=>call.y),[0,69,138,207,276,345,414,483,552]);
  const plate=surface.calls.find(call=>call.kind==='textPlate')!;
  assert.deepEqual([plate.x,plate.y,plate.width],[135,41,323]);
  const category=texts.page.find(spec=>spec.key==='shop-category-name')! as
    {x:number;y:number;style:{anchorX?:number;anchorY?:number}};
  assert.deepEqual([category.x,category.y],[296,58]);
  assert.deepEqual([category.style.anchorX,category.style.anchorY],[.5,.5],'分类名居中于底板');
  const scrolls=surface.calls.filter(call=>call.kind==='scroll');
  assert.deepEqual(scrolls.map(call=>[call.x,call.y,call.width,call.height]),[[28,10,88,472],[135,86,323,383],[518,27,323,383]]);
  const decorations=surface.calls.filter(call=>call.kind==='image'&&/category-(cap|divider)/.test(String(call.file)));
  assert.deepEqual(decorations.map(call=>[String(call.file).split('/').pop(),call.x,call.y,call.width,call.height]),
    [['category-cap-top.png',18,0,103,24],['category-cap-bottom.png',18,467,103,24],['category-divider.png',111,10,14,471]]);
});

test('the two-handed shelf scrolls to every listed weapon',()=>{
  const {surface,store}=open('weapons-dealer-f31d78ce');
  press(surface,'双手武器');
  const offers=store.offers.filter(offer=>!offer.sold);
  assert.ok(offers.length>16,'双手页签超过 16 条');
  const labels=surface.buttons.map(call=>String(call.node?.label??call.label));
  for(const offer of offers){
    const name=items.items[offer.instance.item]!.name;
    assert.ok(labels.includes(`购买 ${name}`),`货架按钮应包含 ${name}`);
  }
});

test('both shops keep the bag category column on the right of the bag frame',()=>{
  // 原版 `UIStore_DrawInvenBagGroup` 在这 6 格里切换背包分类：卖东西时看到的就是筛出来的那一类，
  // 所以这一列在商店里也是分类按钮，不是空着的。
  const labels=INVENTORY_SIDE_FILTERS.map(filter=>INVENTORY_LABELS[filter]);
  for(const id of ['merchandise-dealer-b09d9585','weapons-dealer-f31d78ce']){
    const {surface,session,draw}=open(id),side=shopLayout(id.startsWith('weapons')).sideButtons;
    const buttons=surface.calls.filter(call=>call.kind==='button'&&labels.includes(String(call.node?.label??'')));
    assert.deepEqual(buttons.map(call=>call.node!.label),labels,`${id} 右侧这一列是六个分类`);
    assert.deepEqual(buttons.map(call=>[call.x,call.y]),side.offsets.map(offset=>[side.x,side.y+offset]));
    assert.ok(buttons.every(call=>call.width===side.width&&call.height===side.height),'按钮 57×57');
    const highlights=()=>surface.calls.filter(call=>call.kind==='rect'&&call.color===0xe2c88d&&call.alpha===.10);
    const pick=(label:string)=>{const call=surface.calls.filter(item=>item.kind==='button'&&String(item.node?.label??'')===label).at(-1)!;(call.action as ()=>void)();draw();};
    assert.deepEqual(highlights().map(call=>[call.x,call.y,call.width,call.height]),[[side.x,side.y,side.width,side.height]]);
    pick(labels[2]);
    assert.deepEqual(highlights().map(call=>[call.x,call.y]),[[side.x,side.y+side.offsets[2]]]);
    pick(labels.at(-1)!);
    assert.deepEqual(highlights().map(call=>[call.x,call.y]),[[side.x,side.y+side.offsets.at(-1)!]]);
    pick(labels[0]);
    const sellable=(label:string)=>surface.calls.filter(call=>call.kind==='button'&&String(call.node?.label??'')===label).length;
    session.bag.add('shadow-mercenary-emblem');session.bag.add('dagger');draw();
    assert.equal(sellable('出售 教团勇士徽章'),1,'默认全部里能看到不可出售的物品');
    (buttons.find(call=>call.node!.label===INVENTORY_LABELS.weapon)!.action as ()=>void)();draw();
    assert.equal(sellable('出售 短剑'),1,'武器分类里有短剑');
    assert.equal(sellable('出售 教团勇士徽章'),0,'武器分类里没有消耗品');
  }
});

test('a wrapped item name pushes the description content down',()=>{
  const original=items.items['healing-potion-s']!.name,long='非常非常长的恢复药水名称用来测试换行不会覆盖正文'.repeat(2);
  const baselineShop=open('merchandise-dealer-b09d9585');
  press(baselineShop.surface,`购买 ${original}`);baselineShop.draw();
  const baseline=baselineShop.description.calls.filter(call=>call.kind==='scroll').at(-1)!,
    baselineY=Number(baseline.y),baselineBottom=baselineY+Number(baseline.height);
  items.items['healing-potion-s']!.name=long;
  try{
    const {surface,description,draw}=open('merchandise-dealer-b09d9585');
    press(surface,`购买 ${long}`);draw();
    const scroll=description.calls.filter(call=>call.kind==='scroll').at(-1)!;
    assert.ok(Number(scroll.y)>baselineY,'物品名换行后正文滚动区下移');
    assert.equal(Number(scroll.y)+Number(scroll.height),baselineBottom,'正文区底边仍停在价格带上方');
  }finally{items.items['healing-potion-s']!.name=original;}
});

test('picking an item first opens the description panel on the opposite column',()=>{
  const {store,surface,description,session,draw,texts}=open('merchandise-dealer-b09d9585');
  session.gainMoney(1_000_000);
  const general=shopLayout(false),potion=item('恢复药水（小）');
  press(surface,'购买 恢复药水（小）');draw();
  assert.equal(surface.visibleCalls,0,'说明面板不占弹层画布');
  assert.deepEqual(surface.frames,[],'主画布上不开弹框');
  assert.equal(textSpecs(texts,potion.name).length,1,'面板不画物品图片，只写一行物品名');
  assert.equal(textSpecs(texts,potion.typeName).length,0,'正文不再写「药水（恢复）」这类类型名');
  assert.equal(textSpecs(texts,`等级 ${potion.level}`).length,potion.level?1:0,'有等级的物品才写等级行（这瓶药水是 0 级）');
  assert.equal(textSpecs(texts,potion.description).length,1);
  assert.equal(surface.descriptionFills.length,0,'底色不画在内容块上');
  assert.equal(surface.descriptionBorders.length,0,'图框不画在内容块上');
  assert.equal((textSpecs(texts,potion.description)[0] as {scroll?:string}).scroll,'shop-detail','说明正文跟随说明面板自己的滚动区');
  const panel=descriptionPanel(BAG_DESCRIPTION_WIDTH),left=general.bagFrame.x,close=boxButton(description,'关闭'),buy=boxButton(description,'购买');
  assert.deepEqual(description.descriptionBorders.map(call=>[call.x,call.y,call.width,call.height]),
    [[left,panel.y,panel.width,panel.height]]);
  assert.equal(panel.width,BAG_OUTER_FRAME.width,'盖背包栏时面板铺满整个右框宽度并覆盖分类列');
  assert.equal(panel.close.x+panel.close.size,panel.width+6,'铺满右框后关闭钮仍贴在面板右缘（探出 6）');
  assert.deepEqual(description.descriptionFills.map(call=>[call.x,call.y,call.width,call.height]),
    [[left+panel.inset,panel.y+panel.inset,panel.width-panel.inset*2,panel.height-panel.inset*2]]);
  assert.deepEqual(textSpecs(texts,potion.name).map(spec=>[spec.x,spec.y,(spec.style as {width?:number}).width,(spec.style as {size:number}).size]),
    [[left+panel.title.x,panel.y+panel.title.y,panel.width-panel.title.right,panel.title.size]]);
  assert.deepEqual([close.x,close.y],[left+panel.close.x,panel.y+panel.close.y]);
  assert.equal((close.options as {image?:string}).image,'assets/ui/menus/close.png','关闭钮画原版圆钮，不是方块按钮');
  assert.equal((close.options as {pressed?:string}).pressed,'assets/ui/menus/close-pressed.png','按下时叠原版那张橙色圆环，不在圆钮上罩方块');
  assert.deepEqual([buy.x,buy.y],[left+panel.menu.x+panel.menu.offsets[1],panel.y+panel.menu.y]);
  const scroll=description.calls.filter(call=>call.kind==='scroll').at(-1)!;
  assert.deepEqual([scroll.x,scroll.y,scroll.width,scroll.height],
    [left+panel.scroll.x,panel.y+panel.scroll.y,panel.scroll.width,308]);
  assert.deepEqual([buy.width,buy.height],[panel.menu.button.width,panel.menu.button.height]);
  assert.equal(texts.page.some(spec=>String(spec.key).startsWith('shop-money-')),false,'被面板盖住的金币行不再输出');
  assert.equal(texts.page.some(spec=>String(spec.key).startsWith('shop-badge-')),false,'被面板盖住的角标不再输出');
  assert.equal(texts.page.some(spec=>spec.key==='shop-title'),true,'面板外的店名照常显示');
  const filterLabels=INVENTORY_SIDE_FILTERS.map(filter=>INVENTORY_LABELS[filter]);
  const visibleFilterButtons=()=>surface.calls.filter(call=>call.kind==='button'&&filterLabels.includes(String(call.node?.label??''))&&call.node?.visible);
  const visibleFilterHighlight=()=>surface.calls.some(call=>call.kind==='rect'&&call.color===0xe2c88d&&call.alpha===.10&&call.node?.visible);
  assert.equal(texts.page.some(spec=>String(spec.key).startsWith('shop-filter-')),false,'被面板盖住的分类按钮文字不再输出');
  assert.equal(visibleFilterButtons().length,0,'被面板盖住的分类按钮同步隐藏');
  assert.equal(visibleFilterHighlight(),false,'被面板盖住的分类高亮同步隐藏');
  const priceY=panel.y+panel.scroll.y+308+2,priceX=left+panel.scroll.x;
  assert.ok(priceY+40<=panel.y+panel.menu.y,'价格行与底部操作按钮保持间距不重叠');
  const priceCoins=description.images.filter(call=>/(gold|silver|copper)\.png$/.test(String(call.file)));
  const offer=store.offers.find(value=>!value.sold&&session.bag.catalog.items[value.instance.item].name===potion.name)!;
  const buyPrice=splitMoney(store.buyPrice(offer.id));
  assert.deepEqual(priceCoins.map(call=>[call.x,call.y,call.width,call.height]),
    [[priceX+46,priceY,44,40],[priceX+46+103,priceY,44,40],[priceX+46+206,priceY,44,40]]);
  for(const unit of ['gold','silver','copper'] as const){
    const digit=texts.page.find(spec=>spec.key===`shop-detail-price-${unit}`)! as {text:string;x:number;y:number};
    assert.equal(digit.text,String(buyPrice[unit]),`${unit} 单价`);
    assert.deepEqual([digit.x,digit.y],[priceX+46+['gold','silver','copper'].indexOf(unit)*103+44,priceY+6]);
  }
  const label=texts.page.find(spec=>spec.key==='shop-detail-price-label')! as {x:number;y:number;style:{size:number}};
  assert.deepEqual([label.x,label.y,label.style.size],[priceX,priceY+20,18]);
  (close.action as ()=>void)();draw();
  assert.equal(textSpecs(texts,potion.description).length,0);
  assert.equal(texts.page.some(spec=>String(spec.key).startsWith('shop-money-')),true,'关闭面板后金币行恢复');
  assert.equal(texts.page.filter(spec=>String(spec.key).startsWith('shop-filter-')).length,filterLabels.length,'关闭面板后分类按钮文字恢复');
  assert.equal(visibleFilterButtons().length,filterLabels.length,'关闭面板后分类按钮恢复显示');
  assert.equal(visibleFilterHighlight(),true,'关闭面板后分类高亮恢复显示');
  press(surface,'出售 恢复药水（小）');draw();
  const sell=boxButton(description,'出售');
  const shelfPanel=descriptionPanel(general.leftFrame.width);
  assert.deepEqual([sell.x,sell.y],[general.leftFrame.x+shelfPanel.menu.x+shelfPanel.menu.offsets[1],panel.y+shelfPanel.menu.y]);
  assert.equal(shelfPanel.width,general.leftFrame.width,'卖出时与货架栏同宽');
  assert.equal(description.descriptionBorders.at(-1)!.x,general.leftFrame.x,'卖出时面板落在货架那一栏');
  assert.ok(texts.page.some(spec=>String(spec.key).startsWith('shop-money-')),'卖出面板盖货架栏，金币行照常显示');
  assert.equal(texts.page.some(spec=>spec.key==='shop-title'),false,'被面板盖住的店名让位');
  const potionEntry=session.bag.entries.find(entry=>session.bag.catalog.items[entry.item].name===potion.name)!;
  const sellPrice=splitMoney(store.sellPrice(potionEntry));
  for(const unit of ['gold','silver','copper'] as const){
    const digit=texts.page.find(spec=>spec.key===`shop-detail-price-${unit}`)! as {text:string};
    assert.equal(digit.text,String(sellPrice[unit]),`卖出 ${unit} 单价`);
  }
  assert.equal(textSpecs(texts,`数量：${session.bag.get(session.bag.entries[0].id)!.quantity}`).length,0,'数量显示在物品格角标中');
  session.bag.add('shadow-mercenary-emblem');draw();
  press(surface,'出售 教团勇士徽章');draw();
  assert.equal(textSpecs(texts,'此物品无法出售','modal').length,1);
  assert.equal(textSpecs(texts,item('教团勇士徽章').description).length,0);
});

test('batch sale hides unsellable items, toggles picks and sells the whole stack at once',()=>{
  const {surface,session,store,draw,texts}=open('merchandise-dealer-b09d9585');
  session.bag.add('shadow-mercenary-emblem');draw();
  press(surface,'批量出售');draw();
  assert.ok(surface.buttons.some(call=>String(call.node?.label)==='退出批量'),'开启后按钮变成退出批量');
  assert.ok(!surface.buttons.some(call=>String(call.node?.label)==='选择 教团勇士徽章'),'批量模式隐藏不可出售物品');
  const entry=session.bag.entries.find(value=>value.item==='healing-potion-s')!;
  const before=session.money,price=store.sellPrice(entry)*entry.quantity;
  press(surface,'选择 恢复药水（小）');draw();
  const action=surface.buttons.find(call=>String(call.node?.label)==='出售选中')!;
  assert.equal((action.options as {disabled?:boolean}).disabled,false);
  assert.ok(texts.page.some(spec=>String(spec.text).startsWith('合计 ')),'金额栏改显示本次合计');
  (action.action as ()=>void)();draw();
  assert.equal(session.money,before+price);assert.equal(session.bag.count('healing-potion-s'),0,'整组一次卖完');
  assert.ok(surface.buttons.some(call=>String(call.node?.label)==='出售选中'),'卖完仍留在批量模式');
});

test('cancel from a batch purchase description keeps the batch selection and hides batch actions',()=>{
  const {surface,panel,draw,texts}=open('merchandise-dealer-b09d9585');
  press(surface,'批量出售');draw();
  press(surface,'选择 恢复药水（小）');draw();
  assert.equal(textSpecs(texts,'出售选中（1）').length,1,'批量选中已显示');
  press(surface,'购买 恢复药水（小）');draw();
  assert.ok(!surface.buttons.some(call=>String(call.node?.label)==='出售选中'&&call.node?.visible),'说明打开时隐藏出售选中按钮');
  assert.equal(textSpecs(texts,'出售选中（1）').length,0,'说明打开时隐藏出售选中文字');
  panel.cancel();draw();
  assert.ok(surface.buttons.some(call=>String(call.node?.label)==='退出批量'),'取消说明后仍在批量模式');
  assert.ok(surface.buttons.some(call=>String(call.node?.label)==='出售选中'),'取消说明后恢复批量按钮');
  assert.equal(textSpecs(texts,'出售选中（1）').length,1,'勾选保持');
  press(surface,'退出批量');draw();
  assert.ok(surface.buttons.some(call=>String(call.node?.label)==='批量出售'),'再按一次才退出批量');
});

test('trade follows the native steps: description, quantity box, then confirmation',()=>{
  const {surface,description,session,draw,texts}=open('merchandise-dealer-b09d9585');
  session.gainMoney(1_000_000);
  assert.equal(surface.visibleCalls,0,'没有选中时不开弹层');
  press(surface,'购买 恢复药水（小）');draw();
  assert.equal(textSpecs(texts,item('恢复药水（小）').description).length,1,'说明面板画出物品说明');
  (boxButton(description,'购买').action as ()=>void)();draw();
  const {field,step,button,plate,icon,textPlate}=tradeLayout.quantity;
  assert.deepEqual(popupFrame(surface),nativePopupFrame(450,350));
  assert.deepEqual(surface.calls.filter(call=>call.kind==='rect'&&call.x===plate.x&&call.y===plate.y).map(call=>[call.x,call.y,call.width,call.height]),
    [[plate.x,plate.y,plate.width,plate.height]]);
  const itemIcon=surface.images.find(call=>call.x===icon.x&&call.y===icon.y);
  assert.ok(itemIcon,'数量框画了物品图标');
  assert.deepEqual([itemIcon.width,itemIcon.height],[icon.size,icon.size]);
  const arrows=surface.calls.filter(call=>call.kind==='button'&&String((call.options as Record<string,unknown>|undefined)?.image??'').includes('count-'));
  assert.deepEqual(arrows.map(call=>[call.x,call.y,call.width,call.height]),[[field.x,field.y,step.width,step.height],[field.x+step.right,field.y,step.width,step.height]]);
  const count=texts.modal.find(spec=>spec.key==='shop-quantity-count')! as
    {x:number;y:number;style:{color?:string;anchorX?:number}};
  assert.deepEqual([count.x,count.y,count.style.color],[tradeLayout.quantity.count.x+tradeLayout.quantity.count.width/2,field.y+field.height/2,'#e2cb9e']);
  assert.equal(count.style.anchorX,.5);
  const input=surface.calls.find(call=>call.kind==='button'&&call.node?.getData('label')==='输入数量')!;
  assert.deepEqual([input.x,input.y,input.width,input.height],[tradeLayout.quantity.count.x,field.y,tradeLayout.quantity.count.width,field.height]);
  const moneyPlate=surface.calls.find(call=>call.kind==='textPlate'&&call.x===textPlate.x&&call.y===textPlate.y)!;
  assert.equal(moneyPlate.width,323);
  assert.deepEqual([boxButton(surface,'确定').x,boxButton(surface,'确定').y,boxButton(surface,'确定').width,boxButton(surface,'确定').height],
    [button.left,button.y,button.width,button.height]);
  assert.deepEqual([boxButton(surface,'取消').x,boxButton(surface,'取消').y],[button.right,button.y]);
  (boxButton(surface,'确定').action as ()=>void)();draw();
  const message=tradeMessageLayout(1,true,24),boxTop=0;
  assert.deepEqual(popupFrame(surface),nativePopupFrame(450,message.height));
  assert.equal(textSpecs(texts,'确定购买 恢复药水（小）？','modal').length,1);
  const coins=surface.images.filter(call=>/(gold|silver|copper)\.png$/.test(String(call.file))&&(call.x as number)<400);
  assert.deepEqual(coins.map(call=>[call.x,call.y]),
    [0,103,206].map(offset=>[message.money.x+offset,boxTop+message.money.y]));
  assert.ok(message.text.y>=message.plate.y&&message.text.y+34<=message.plate.y+200,'问题行落在黑底上半区');
  const question=textSpecs(texts,'确定购买 恢复药水（小）？','modal')[0] as
    {y:number;style:{anchorX?:number;anchorY?:number}};
  assert.deepEqual([question.style.anchorX,question.style.anchorY],[.5,0],'纵轴原点取顶边');
  const buttonTop=boxTop+message.button.y,buttonBottom=buttonTop+message.button.height;
  assert.ok((question.y as number)+16<=(coins[0].y as number),'问题行不压金额');
  assert.ok((coins[0].y as number)+40<=buttonTop,'金额不压按钮行');
  assert.ok(boxTop+message.height-buttonBottom>=20,'按钮行到框底留边');
  assert.equal(field.width,260);assert.equal(step.height,58);
});

test('each dialog centres its own box in the menu canvas',()=>{
  const {surface,description,session,draw}=open('merchandise-dealer-b09d9585');
  session.gainMoney(1_000_000);
  const centred=(width:number,height:number)=>[(1024-width)/2,(640-height)/2];
  press(surface,'购买 恢复药水（小）');draw();
  (boxButton(description,'购买').action as ()=>void)();draw();
  const quantity=tradeLayout.quantity;
  assert.deepEqual([surface.root.x,surface.root.y],centred(quantity.width,quantity.height),'数量框按自己的尺寸居中');
  (boxButton(surface,'确定').action as ()=>void)();draw();
  const message=tradeMessageLayout(1,true);
  assert.equal(message.height,quantity.height,'确认框与数量框同为原版的 450×350');
  assert.deepEqual([surface.root.x,surface.root.y],centred(message.width,message.height),'确认框按自己的尺寸居中');
});

test('long confirm text scrolls inside the opaque box and keeps the buttons below it',()=>{
  const {surface,panel,texts}=open('merchandise-dealer-b09d9585');
  const renderBox=(panel as unknown as {renderBox:(v:Surface,lines:(string|undefined)[],confirm:()=>void,options:{total?:number})=>void}).renderBox;
  surface.calls=[];
  renderBox.call(panel,surface,Array.from({length:12},(_,index)=>`第 ${index} 行很长的确认说明`),()=>{}, {total:123});
  const scroll=surface.calls.find(call=>call.kind==='scroll'&&call.width===410);
  assert.ok(scroll,'正文超过可用高度时建立滚动区');
  assert.ok((scroll.height as number)<=200,'滚动区不压到按钮行');
  assert.equal(boxButton(surface,'确定').y,275,'按钮行仍固定在框底');
  texts.modal=[];panel.renderModalText({add:spec=>texts.modal.push(spec as unknown as Record<string,unknown>)});
  assert.ok(texts.modal.some(spec=>spec.scroll==='shop-confirm'&&spec.clip),'弹层文字跟随滚动区裁剪');
});

test('non-stackable and unsellable items skip the quantity box',()=>{
  const weapons=open('weapons-dealer-f31d78ce');
  weapons.session.gainMoney(1_000_000);
  press(weapons.surface,'购买 短剑');weapons.draw();
  (boxButton(weapons.description,'购买').action as ()=>void)();weapons.draw();
  const purchase=tradeMessageLayout(1,true);
  assert.deepEqual(popupFrame(weapons.surface),nativePopupFrame(450,purchase.height),'不可堆叠商品直接确认');
  const general=open('merchandise-dealer-b09d9585');
  general.session.bag.add('shadow-mercenary-emblem');general.draw();
  press(general.surface,'出售 教团勇士徽章');general.draw();
  assert.equal(textSpecs(general.texts,'此物品无法出售','modal').length,1);
  const notice=tradeMessageLayout(1,false),noticeTop=0;
  assert.deepEqual([boxButton(general.surface,'确定').x,boxButton(general.surface,'确定').y],[(450-125)/2,noticeTop+notice.button.y]);
  assert.equal(general.surface.buttons.filter(call=>call.label==='取消').length,0);
});

test('quantity arrows repaint only the box, never the whole menu',()=>{
  let repaints=0;
  const {surface,description,store,session,draw,texts}=open('merchandise-dealer-b09d9585',()=>{repaints++;});
  session.gainMoney(1_000_000);
  press(surface,'购买 恢复药水（小）');draw();
  (boxButton(description,'购买').action as ()=>void)();draw();
  const arrow=(name:string)=>surface.calls.find(call=>call.kind==='button'&&String((call.options as Record<string,unknown>|undefined)?.image??'').includes(name))!;
  const plus=arrow('count-right'),minus=arrow('count-left');
  const count=()=>({text:texts.updated['shop-quantity-count']??'1'});
  const digits=()=>['gold','silver','copper'].map(unit=>texts.updated[`shop-quantity-money-${unit}`]??'');
  const offer=store.offers.find(value=>!value.sold&&session.bag.catalog.items[value.instance.item].name==='恢复药水（小）')!;
  const price=store.buyPrice(offer.id);
  assert.deepEqual([count().text,(minus.node as Node).interactive],['1',false],'数量 1 时减号是灰的');
  const before=repaints;
  (plus.action as ()=>void)();
  assert.equal(repaints,before,'点加号不重画整个菜单');
  assert.equal(count().text,'2','数量就地改成 2');
  const doubled=splitMoney(price*2);
  assert.deepEqual(digits(),[String(doubled.gold),String(doubled.silver),String(doubled.copper)],'金额跟着数量一起改');
  assert.equal((minus.node as Node).interactive,true,'数量回到 2 时减号恢复可点');
  (minus.action as ()=>void)();
  assert.equal(repaints,before,'点减号同样不重画');
  assert.deepEqual([count().text,(minus.node as Node).interactive],['1',false]);
});

test('cleanup controls sit above the grid, preview details and lock without selling',()=>{
  const {surface,description,session,panel,draw,texts}=open('merchandise-dealer-b09d9585');
  const id=Object.keys(items.items).find(id=>items.items[id].equipment&&!items.items[id].equipment!.locked&&items.items[id].level<=1&&stats.equipment[id])!;
  session.bag.add(id);const state=session.bag.captureState(),entry=state.instances.find(e=>e.item===id)!;entry.numbers={modifiers:[],gemModifiers:[],magicPercent:0,sockets:0,enhancementUses:0,...entry.numbers,grade:2};session.bag.restoreState(state);draw();
  press(surface,'清理装备');draw();
  assert.ok(textSpecs(texts,String(session.hero?.level??1)).length);
  for(const label of ['返回商店','全部出售','提高等级上限','白装','紫装']){
    const btn=boxButton(surface,label);
    assert.ok(Number(btn.y)>=-102&&Number(btn.y)+Number(btn.height)<0,`${label} 落在顶部 2 行区域 [-102, 0) 内`);
  }
  const classifiedTitle=shopLayout(true).title;
  assert.ok(cleanupLayout.back.y+cleanupLayout.back.height<=classifiedTitle.y,'清理第 1 行不压商店标题牌');
  assert.ok(cleanupLayout.qualities.x>=classifiedTitle.x+classifiedTitle.width,'清理第 2 行品质钮避开商店标题牌');
  const summaryLeft=cleanupLayout.summary.x-cleanupLayout.summary.width/2,summaryRight=cleanupLayout.summary.x+cleanupLayout.summary.width/2;
  assert.ok(cleanupLayout.back.x+cleanupLayout.back.width<summaryLeft,'清理第 1 行返回钮与汇总文案留出间距');
  assert.ok(summaryRight<cleanupLayout.level.x,'清理第 1 行汇总文案与等级区互不重叠');
  assert.ok(cleanupLayout.level.x<cleanupLayout.minus.x&&cleanupLayout.minus.x+cleanupLayout.minus.width<cleanupLayout.levelValue.x
    &&cleanupLayout.levelValue.x<cleanupLayout.plus.x&&cleanupLayout.plus.x+cleanupLayout.plus.width<=cleanupLayout.level.x+cleanupLayout.level.width,
    '清理第 1 行等级控件横向有序不重叠');
  assert.ok(cleanupLayout.level.x+cleanupLayout.level.width<cleanupLayout.sell.x,'清理第 1 行等级区与全部出售钮互不重叠');
  assert.equal((boxButton(surface,'白装').options as {selected:boolean}).selected,true);
  assert.equal((boxButton(surface,'绿装').options as {selected:boolean}).selected,false);
  assert.equal(textSpecs(texts,'白装').length,1);
  assert.equal(texts.page.some(spec=>String(spec.text).includes('✓')||String(spec.text).includes('□')),false);
  press(surface,'白装');draw();
  assert.equal((boxButton(surface,'白装').options as {selected:boolean}).selected,false);
  assert.equal(textSpecs(texts,'暂无可出售装备').length,0);
  assert.equal(surface.images.filter(call=>call.file===shops.assets.slot).length,40,'无可售装备时保留空格子');
  press(surface,'白装');draw();
  assert.deepEqual((boxButton(surface,'提高等级上限').options as {hold:unknown}).hold,{delayMs:350,intervalMs:80});
  press(surface,'提高等级上限');draw();assert.ok(textSpecs(texts,String((session.hero?.level??1)+1)).length);
  press(surface,`出售 ${items.items[id].name}`);draw();
  assert.ok(boxButton(description,'上锁'));press(description,'上锁');draw();
  assert.equal(session.bag.get(entry.id)!.locked,true);assert.ok(boxButton(surface,'返回商店'));
  panel.cancel();draw();assert.ok(boxButton(surface,'清理装备'));
});
