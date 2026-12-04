import assert from 'node:assert/strict';
import test, {after, afterEach} from 'node:test';
import {AUTO_SAVE_SLOT,MANUAL_SAVE_SLOT_COUNT,SaveSlots,SAVE_FORMAT,type SaveSlotRef} from '../src/domain/save-game.ts';
import type {MenuContext} from '../src/application/ports.ts';
import type {StoryWorldViewSnapshot} from '../src/application/world-snapshot.ts';
import type {CloudSaveEntry,CloudSavePort,CloudSession} from '../src/application/cloud-save.ts';
import {CLOUD_PAGE} from '../src/ui/cloud-save-layout.ts';
import {EventEmitter} from 'node:events';
import {InputRouter} from '../src/application/input-router.ts';
import {routeSurfaceKey, surfaceFocusables} from '../src/ui/dom/surface.ts';
import {installMenuDom,menuFrame} from './support/menu-dom.ts';
after(installMenuDom());
menuFrame.width=1200;
const {TitleMenuController}=await import('../src/ui/title-menu-controller.ts');
type TitleMenuViewFactory=import('../src/ui/title-menu-controller.ts').TitleMenuViewFactory;
const activeControllers=new Set<InstanceType<typeof TitleMenuController>>();
afterEach(()=>{for(const controller of activeControllers)controller.dispose();activeControllers.clear();});
class Button {
  readonly visible=true;readonly shown=true;readonly input:{enabled:boolean};
  x=0;y=0;width=0;height=0;active=true;parentContent?:{list:unknown[]};
  destroy(){this.active=false;if(this.parentContent)this.parentContent.list=this.parentContent.list.filter(node=>node!==this);}
  setY(value:number){this.y=value;return this;}
  private readonly data=new Map<string,unknown>();
  constructor(label:string,action:()=>void,disabled=false){this.input={enabled:!disabled};this.data.set('label',label);this.data.set('action',action);this.data.set('setEnabled',(value:boolean)=>{this.input.enabled=value;});}
  setData(key:string,value:unknown){this.data.set(key,value);return this;}
  getData(key:string){return this.data.get(key);}
}
interface TextNode { value:string; x:number; y:number; size:number; origin:[number,number]; handlers:Map<string,()=>void> }
interface FakeScroll {
  x:number;y:number;width:number;height:number;extent:number;scrollTop:number;
  content:{list:unknown[];add():void;remove():void;removeAll():void};
  setHeight(value:number):void;layout():void;destroy():void;onScroll?:()=>void;
}
class FakeDomLabel {
  text='';x=0;y=0;visible=true;removed=false;
  anchor=[0,0];
  readonly style:Record<string,unknown>={};
  element:{remove:()=>void;parentElement?:unknown}={remove:()=>{}};
  setText(value:string){this.text=value;return this;}
  setPosition(x:number,y:number){this.x=x;this.y=y;return this;}
  setAnchor(x:number,y:number){this.anchor=[x,y];return this;}
  setVisible(value:boolean){this.visible=value;return this;}
  setStyle(value:Partial<CSSStyleDeclaration>){Object.assign(this.style,value);return this;}
  remove(){this.removed=true;}
}

function fakeView(width:number,height:number){
  const stub=(_file?:string,_x?:number,y=0,_width?:number,_height?:number,parent?:{list:unknown[]})=>{
    const value:{y:number;active:boolean;element:{remove:()=>void};[key:string]:unknown}={y,active:true,element:{remove(){}}};
    for(const name of ['setOrigin','setFlipY','setDisplaySize','setAlpha','setScale','setPosition'])value[name]=()=>value;
    value.setY=(next:number)=>{value.y=next;return value;};value.destroy=()=>{value.active=false;if(parent)parent.list=parent.list.filter(node=>node!==value);};
    parent?.list?.push(value);return value;
  };
  let overlay:unknown, overlayRelayout:(()=>void)|undefined;
  const zones:{handlers:Map<string,()=>void>}[]=[];
  return {
    width,height,depth:200,
    mount:{children:[] as unknown[],appendChild(element:{parentElement?:unknown}){element.parentElement=this;this.children.push(element);}},
    root:{width,height,visible:true,shown:true,bringToTop:()=>{},setSize:function(width:number,height:number){this.width=width;this.height=height;return this;},setPosition:function(){return this;},setScale:function(){return this;},add:()=>{},getWorldTransformMatrix:()=>({tx:0,ty:0,scaleX:1,scaleY:1,transformPoint:(x:number,y:number)=>({x,y})})},
    setOverlay(node:unknown,relayout:(()=>void)|undefined){overlay=node;overlayRelayout=relayout;},
    relayoutOverlay(){overlayRelayout?.();},
    buttons:[] as Button[],texts:[] as string[],textNodes:[] as TextNode[],scrolls:[] as FakeScroll[],zones,
    sliders:[] as {label:string;value:number;setValue:(value:number)=>void}[],enabled:()=>true,focusIndex:-1,
    scene:{game:{events:{emit:()=>{}}},scale:{width,height},add:{zone:()=>{const handlers=new Map<string,()=>void>();const zone={handlers,setOrigin(){return zone;},setInteractive(){return zone;},on(event:string,handler:()=>void){handlers.set(event,handler);return zone;}};zones.push(zone);return zone;}}},
    focus(){},layout(){},visible(){},destroy(){this.clear();},image:stub,
    measureText(value:string,size:number){return Array.from(value).length*size*.55;},
    text(value:string,x:number,y:number,_width:number,size:number){
      this.texts.push(value);
      const node:TextNode={value,x,y,size,origin:[0,0],handlers:new Map()};this.textNodes.push(node);
      const lines=_width>0?Math.max(1,Math.ceil(Array.from(value).length*size*.55/_width)):1;
      const label={height:lines*(size+5)-5,context:{measureText:(text:string)=>({width:Array.from(text).length*size*.55})},
        setOrigin:(originX:number,originY:number)=>{node.origin=[originX,originY];return label;},
        setPosition:(nextX:number,nextY:number)=>{node.x=nextX;node.y=nextY;return label;},
        setAlign:()=>label,destroy:()=>{},
        setInteractive:()=>label,on:(event:string,handler:()=>void)=>{node.handlers.set(event,handler);return label;}};
      return label;
    },rect(){const handlers=new Map<string,()=>void>();const zone={handlers,setInteractive(){return zone;},on(event:string,handler:()=>void){handlers.set(event,handler);return zone;}};zones.push(zone);return zone;},
    border(){},frame(){},
    clear(){this.buttons=[];this.texts=[];this.scrolls=[];this.sliders=[];this.focusIndex=-1;(overlay as {destroy?:()=>void}|undefined)?.destroy?.();overlay=undefined;overlayRelayout=undefined;},
    pruneDestroyed(){this.buttons=this.buttons.filter(button=>button.active);},
    slider(label:string,_x:number,_y:number,_width:number,value:number,onChange:(value:number)=>void){
      const slider={label,value,setValue:(next:number)=>{slider.value=next;onChange(next);}};
      this.sliders.push(slider);return slider;
    },
    button(label:string,x:number,y:number,width:number,height:number,action:()=>void,options:{disabled?:boolean;parent?:{list:unknown[]}}={}){
      const button=new Button(label,action,options.disabled);
      Object.assign(button,{x,y,width,height});button.parentContent=options.parent;options.parent?.list?.push(button);this.buttons.push(button);return button;
    },
    key(event:KeyboardEvent){return routeSurfaceKey(this as never,event);},
    focusables(){return surfaceFocusables(this as never);},
    scroll(x:number,y:number,width:number,height:number){
      const content={ list:[] as unknown[], add(){}, remove(){}, removeAll(){} };
      const value:FakeScroll={x,y,width,height,extent:0,scrollTop:0,content,setHeight(extent:number){value.extent=extent;},layout(){},destroy(){}};
      this.scrolls.push(value);return value;
    },
  };
}
async function fixture(gmMode?:MenuContext['gmMode'],cloud?:CloudSavePort,options:{active?:()=>boolean}={}){
  const entries=new Map<string,string>(),events:string[]=[],signals:AbortSignal[]=[];
  const saves=new SaveSlots<StoryWorldViewSnapshot>({getItem:key=>entries.get(key)??null,setItem:(key,value)=>{entries.set(key,value);},removeItem:key=>{entries.delete(key);}});
  const domLabels:FakeDomLabel[]=[];
  const domUi={label:()=>{const label=new FakeDomLabel();domLabels.push(label);return label;}};
  const app:MenuContext={inputRouter:new InputRouter({textInputFocused:()=>false}),saves,gmMode,cloud,ui:{ready:true,suspended:false,setMode:()=>{},loading:()=>{},menuLoaded:()=>{},error:()=>{}},
    loadChangelog:async()=>({version:2,releases:[]}),
    validateCloudSave:async()=>{},enterGame:async()=>{events.push('new');},resumeSlot:async(slot,signal)=>{events.push(`load:${slot}`);if(signal)signals.push(signal);}};
  Object.defineProperty(app,'domUi',{value:domUi});
  const view=fakeView(1200,640),modal=fakeView(1024,640);
  const popupMask={visible:false,setSize(){return this;},setFillStyle(){return this;},setDepth(){return this;},setVisible(value:boolean){this.visible=value;return this;},setInteractive(){return this;},destroy(){this.visible=false;}};
  const backdrop={setOrigin(){return this;},setPosition(){return this;},setScale(){return this;},setDisplaySize(){return this;},fitting(){return this;},destroy(){}};
  let credCallbacks:{onAccount(value:string):void;onPassword(value:string):void}|undefined,credFocused=false;
  const credentialsView={get focused(){return credFocused;},show(){},hide(){},blur(){credFocused=false;},setRects(){},setValues(){},destroy(){credFocused=false;}};
  const views:TitleMenuViewFactory={
    createSurface:(w)=>(w===1200?view:modal) as never,
    createBackdrop:()=>backdrop as never,
    createPopupMask:()=>popupMask as never,
    createCredentials:opts=>{credCallbacks=opts;return credentialsView as never;},
  };
  const scale=Object.assign(new EventEmitter(),{width:1200,height:640,zoom:1});
  const runtime={events:new EventEmitter(),scale,sys:{isActive:options.active??(()=>true)},textures:{exists:()=>true}};
  const titleAssets={preloadResident:async()=>{}} as never;
  const controller=new TitleMenuController(runtime as never,app,titleAssets,()=>{},views);
  activeControllers.add(controller);
  await controller.open();
  const clickIn=(surface:ReturnType<typeof fakeView>,label:string)=>{
    const node=surface.buttons.find(button=>button.getData('label')===label);
    assert.ok(node,label);assert.equal(node.input.enabled,true);(node.getData('action') as ()=>void)();
  };
  const click=(label:string)=>clickIn(view,label);
  const key=(value:string)=>view.key({key:value,preventDefault:()=>{}} as KeyboardEvent);
  const route=(value:string)=>(controller as unknown as {routeKey(event:KeyboardEvent):boolean})
    .routeKey({key:value,preventDefault:()=>{}} as KeyboardEvent);
  const domTexts=()=>domLabels.filter(label=>label.visible&&!label.removed).map(label=>label.text);
  const setCredentials=(account:string,password:string)=>{credCallbacks?.onAccount(account);credCallbacks?.onPassword(password);};
  return {controller,app,entries,events,signals,view,modal,popupMask,click,clickModal:(label:string)=>clickIn(modal,label),key,route,saves,domLabels,domTexts,setCredentials};
}
const saved=(savedAt?:number)=>JSON.stringify({format:SAVE_FORMAT,summary:{...(savedAt===undefined?{}:{savedAt}),classId:'dark-knight',className:'黑暗骑士',level:1,mapId:'map',mapName:'营地',portrait:'portrait.png'},session:{},world:{location:{map:'map',x:0,y:0,facing:'south'},generatedEntities:[]}});

test('title changelog loads on demand and only renders visible entries',async()=>{
  const f=await fixture();
  const entries=Array.from({length:40},(_,index)=>`第 ${index+1} 条更新说明。`.repeat(6));
  let loads=0;
  f.app.loadChangelog=async()=>{loads++;return {version:2 as const,releases:[{gameVersion:'v1.0.6',entries},{gameVersion:'v1.0.5',entries:['旧版本专属内容']},...Array.from({length:8},(_,index)=>({gameVersion:`v0.0.${index}`,entries:[]}))]};};
  f.click('更新日志');
  assert.equal(loads,1,'点按钮才加载更新日志');
  assert.ok(f.domTexts().includes('正在加载更新日志…'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.domTexts().includes('v1.0.6 更新说明'),'默认显示最新版本');
  for(const name of ['开始游戏','环境设置','挑战模式']){
    const background=f.domLabels.find(label=>label.text===name&&label.visible&&!label.removed);
    assert.ok(background,`${name} 仍在弹层后显示`);
    assert.equal(background.style.zIndex,'125','主菜单文字位于遮罩和弹层后方');
    assert.equal(background.element.parentElement,f.view.mount);
  }
  const labels=()=>f.domTexts().filter(text=>/^\d+\. 第 /.test(text));
  assert.ok(labels().some(text=>text.includes('第 1 条')),'首条可见');
  assert.ok(labels()[0]!.startsWith('1. '),'条目前带序号');
  assert.ok(labels().length>0&&labels().length<entries.length,`只渲染可视条目，实际 ${labels().length} 条`);
  const versionLabel=f.domLabels.find(label=>label.text==='v1.0.5'&&label.visible)!;
  assert.ok(versionLabel);
  const versionY=versionLabel.y;
  const versions=f.modal.scrolls[0]!;
  const scroll=f.modal.scrolls[1]!;
  scroll.scrollTop=scroll.extent-scroll.height;
  scroll.onScroll?.();
  assert.ok(labels().some(text=>text.includes('第 40 条')),'滚到底显示最后一条');
  assert.ok(!labels().some(text=>text.includes('第 1 条')),'滚出视口的条目不渲染');
  assert.equal(versionLabel.y,versionY,'正文滚动时左侧版本号保持原位');
  versions.scrollTop=68;versions.onScroll?.();
  assert.equal(versionLabel.y,versionY-68,'版本号跟随左侧列表滚动');
  assert.equal(f.modal.scrolls[1]?.scrollTop,scroll.extent-scroll.height,'左侧滚动不影响正文');
  const homeButton=f.view.buttons.find(button=>button.getData('label')==='开始游戏');
  const closeButton=f.modal.buttons.find(button=>button.getData('label')==='关闭更新日志');
  f.clickModal('v1.0.5');
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='开始游戏'),homeButton);
  assert.equal(f.modal.buttons.find(button=>button.getData('label')==='关闭更新日志'),closeButton);
  assert.equal(f.modal.scrolls[0],versions);
  assert.equal(f.modal.scrolls[1],scroll);
  assert.ok(f.domTexts().includes('v1.0.5 更新说明'));
  assert.ok(f.domTexts().includes('1. 旧版本专属内容'));
  assert.equal(f.modal.scrolls[1]?.scrollTop,0,'切换版本后正文回到顶部');
  assert.equal(f.modal.scrolls[0]?.scrollTop,68,'切换版本后保留版本列表位置');
  f.clickModal('关闭更新日志');
  assert.equal(f.popupMask.visible,false);
  assert.ok(!f.domLabels.some(label=>label.visible&&label.style.zIndex==='125'),'关闭弹窗后隐藏背景文字层');
  assert.ok(f.domTexts().includes('开始游戏'),'关闭后主菜单文字正常显示');
  assert.ok(!f.domTexts().some(text=>text.includes('第 1 条')),'关闭弹窗后日志文字撤掉');
});

test('changelog loader keeps its receiver and empty entries show the empty state',async()=>{
  const f=await fixture();
  let receiver:unknown;
  f.app.loadChangelog=function(this:unknown){receiver=this;return Promise.resolve({version:2 as const,releases:[]});};
  f.click('更新日志');
  assert.ok(f.domTexts().includes('正在加载更新日志…'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(receiver,f.app,'作为对象方法调用，this 不能丢');
  assert.ok(f.domTexts().includes('更新说明'),'空日志也保留标题');
  assert.ok(f.domTexts().includes('暂无更新日志。'),'空日志显示暂无数据');
});

test('changelog reports load errors and starts from the newest version after reopening',async()=>{
  const f=await fixture();let loads=0;let releases=0;
  f.app.loadChangelog=async()=>{
    if(++loads===1)throw new Error('网络不可用');
    return {version:2,releases:[{gameVersion:'v1.0.6',entries:['最新内容']},{gameVersion:'v1.0.5',entries:[]}]};
  };
  f.app.releaseChangelog=()=>{releases++;};
  f.click('更新日志');await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.domTexts().includes('更新日志加载失败：网络不可用'));
  f.clickModal('关闭更新日志');
  f.click('更新日志');await new Promise(resolve=>setImmediate(resolve));
  f.clickModal('v1.0.5');
  assert.ok(f.domTexts().includes('暂无更新日志。'));
  const scroll=f.modal.scrolls[1]!;
  scroll.scrollTop=10;scroll.onScroll?.();
  assert.ok(!f.domTexts().some(text=>text.includes('undefined')||/^\d+\. /.test(text)),'滚动不生成伪条目');
  f.clickModal('关闭更新日志');
  f.click('更新日志');await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.domTexts().includes('v1.0.6 更新说明'));
  assert.ok(f.domTexts().includes('1. 最新内容'));
  assert.equal(releases,2);
});

test('closing and reopening changelog ignores an earlier pending response',async()=>{
  const f=await fixture();
  let resolveOld!:(value:{version:2;releases:{gameVersion:string;entries:string[]}[]})=>void;
  const old=new Promise<{version:2;releases:{gameVersion:string;entries:string[]}[]}>(resolve=>{resolveOld=resolve;});
  let calls=0;
  f.app.loadChangelog=()=>++calls===1?old:Promise.resolve({version:2,releases:[{gameVersion:'v2',entries:['新内容']}]});
  f.click('更新日志');f.clickModal('关闭更新日志');f.click('更新日志');
  await new Promise(resolve=>setImmediate(resolve));
  resolveOld({version:2,releases:[{gameVersion:'v1',entries:['过期内容']}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.domTexts().includes('v2 更新说明'));
  assert.ok(f.domTexts().includes('1. 新内容'));
  assert.ok(!f.domTexts().includes('1. 过期内容'));
});

test('menu draws after assets finish while the scene is paused',async()=>{
  let active=false;
  const f=await fixture(undefined,undefined,{active:()=>active});
  assert.equal(f.view.buttons.length,0,'暂停时跳过首次绘制');
  active=true;f.controller.renderOnResume();
  assert.ok(f.view.buttons.some(button=>button.getData('label')==='开始游戏'),'恢复后补画标题菜单');
  f.click('开始游戏');
  assert.ok(f.view.buttons.some(button=>button.getData('label')==='云存档'),'恢复后的按钮可以操作');
});

test('start opens one auto row plus ten manual slots and an empty slot launches class selection',async()=>{
  const f=await fixture();f.click('开始游戏');assert.deepEqual(f.events,[]);
  assert.deepEqual(f.view.buttons.map(button=>button.getData('label')),
    ['返回主菜单','云存档',...Array.from({length:10},(_,slot)=>`存档槽 ${slot+1}`)]);
  f.click('存档槽 3');assert.deepEqual(f.events,['new']);
});

test('manual slots list newest first while keeping their slot identities',async()=>{
  const f=await fixture();
  f.entries.set('inotia4.story.v1.slot0',saved(100));
  f.entries.set('inotia4.story.v1.slot4',saved(400));
  f.entries.set('inotia4.story.v1.slot7',saved(250));
  f.click('开始游戏');
  const rows=f.view.buttons.map(button=>String(button.getData('label')))
    .filter(label=>/^存档槽 \d+$/.test(label));
  assert.deepEqual(rows,['存档槽 5','存档槽 8','存档槽 1','存档槽 2','存档槽 3','存档槽 4','存档槽 6','存档槽 7','存档槽 9','存档槽 10'],
    '有存档的按时间倒序，空槽按槽号排在后面');
  f.click('存档槽 5');assert.deepEqual(f.events,['load:4'],'显示位置变了，操作仍落在原槽');
});

test('mixed slots load existing saves, start empty slots and leave damaged slots unavailable',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());f.entries.set('inotia4.story.v1.slot1','broken JSON');
  f.click('开始游戏');assert(!f.view.buttons.some(button=>button.getData('label')==='存档槽 2'));
  f.click('存档槽 1');f.click('存档槽 3');assert.deepEqual(f.events,['load:0','new']);
  assert.equal(f.signals[0].aborted,false);f.click('返回主菜单');assert.equal(f.signals[0].aborted,true);
});

test('title slots delete a manual save only after the native confirmation',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());f.entries.set('inotia4.story.v1.slot1','broken JSON');
  const directAudio:string[]=[];
  Object.defineProperty(f.app,'audio',{value:{ui(name:string){directAudio.push(name);}}});
  f.click('开始游戏');
  assert(!f.view.buttons.some(button=>String(button.getData('label')).startsWith('自动存档 ')));
  assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 1 改名'));
  assert(!f.view.buttons.some(button=>button.getData('label')==='存档槽 2 改名'));
  assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 2 删除'));
  const deleteButton=f.view.buttons.find(button=>button.getData('label')==='存档槽 1 删除');
  const slotsScroll=f.view.scrolls.at(-1);
  f.click('存档槽 1 删除');
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='存档槽 1 删除'),deleteButton);
  assert.equal(f.view.scrolls.at(-1),slotsScroll);
  assert.equal(f.entries.has('inotia4.story.v1.slot0'),true);
  assert(f.domTexts().includes('删除后无法恢复，确定删除这个存档？'));
  assert(f.domLabels.some(label=>label.visible&&!label.removed&&label.style.opacity==='0.35'),
    '确认框打开时页面文字压暗而不是消失');
  assert.equal(f.view.enabled(),false,'确认框打开时存档页不接受输入');
  f.clickModal('否');
  assert.equal(f.entries.has('inotia4.story.v1.slot0'),true);
  assert.equal(f.view.enabled(),true,'取消后恢复输入');
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='存档槽 1 删除'),deleteButton);
  assert.equal(f.view.scrolls.at(-1),slotsScroll);
  f.click('存档槽 1 删除');f.clickModal('是');
  assert.equal(f.entries.has('inotia4.story.v1.slot0'),false);
  assert(!f.view.buttons.some(button=>button.getData('label')==='存档槽 1 删除'),'空槽不再给出删除');
  assert.deepEqual(directAudio,[],'标题页删除落盘回调不重复播放按钮点击音');
});

test('title confirmation takes Tab and Enter before the page underneath',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  f.click('开始游戏');f.click('存档槽 1 删除');
  assert.ok(f.domTexts().includes('删除后无法恢复，确定删除这个存档？'));
  assert.equal(f.route('Tab'),true,'Tab 聚焦确认框按钮');
  assert.equal(f.view.focusIndex,-1,'底层存档页不抢焦点');
  assert.equal(f.modal.focusIndex,0);
  assert.equal(f.route('Enter'),true);
  assert.equal(f.entries.has('inotia4.story.v1.slot0'),false,'回车确认删除');
});

test('title changelog can be closed with keyboard focus',async()=>{
  const f=await fixture();
  f.app.loadChangelog=async()=>({version:2,releases:[{gameVersion:'v1.0.6',entries:['最新内容']}]});
  f.click('更新日志');await settle();
  let label='';
  for(let step=0;step<=f.modal.buttons.length;step+=1){
    f.route('Tab');
    const focused=f.modal.buttons[f.modal.focusIndex];
    label=String(focused?.getData('label')??'');
    if(label==='关闭更新日志')break;
  }
  assert.equal(label,'关闭更新日志','Tab 能聚焦更新日志的关闭按钮');
  assert.equal(f.view.focusIndex,-1,'底层主菜单不抢焦点');
  assert.equal(f.route('Enter'),true);
  assert.equal(f.popupMask.visible,false,'回车关闭更新日志');
  assert.ok(!f.domTexts().some(text=>text.includes('最新内容')));
});

test('title ignores Escape while a save is loading',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  f.click('开始游戏');f.click('存档槽 1');
  assert.equal(f.signals.at(-1)?.aborted,false);
  const ui=f.app.ui as unknown as {ready:boolean};
  ui.ready=false;
  assert.equal(f.route('Escape'),true,'读档中 Esc 被吞掉');
  assert.equal((f.controller as unknown as {page:string}).page,'slots','读档中 Esc 不返回主菜单');
  assert.equal(f.signals.at(-1)?.aborted,false,'读档信号没有被中断');
  ui.ready=true;
  assert.equal(f.route('Escape'),true);
  assert.equal((f.controller as unknown as {page:string}).page,'home','读档结束后 Esc 恢复正常返回');
});

test('title shows a visible notice when deleting a save cannot be persisted',async t=>{
  t.mock.method(console,'warn',()=>{});
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  f.saves.flush=()=>Promise.reject(new Error('IndexedDB 写入失败'));
  f.click('开始游戏');f.click('存档槽 1 删除');f.clickModal('是');
  await settle();
  assert.ok(f.domTexts().includes('删除存档失败，请稍后重试。'),'删除落盘失败给出可见提示');
  assert.ok(f.view.buttons.some(button=>button.getData('label')==='返回主菜单'),'提示后面仍保留存档页');
  f.clickModal('确认');
  assert.ok(!f.domTexts().includes('删除存档失败，请稍后重试。'),'确认后关闭提示');
});

test('title shows a visible notice when renaming a save cannot be persisted',async t=>{
  t.mock.method(console,'warn',()=>{});
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  f.saves.flush=()=>Promise.reject(new Error('IndexedDB 写入失败'));
  f.app.promptText=async()=>'新名字';
  f.click('开始游戏');f.click('存档槽 1 改名');
  await settle();
  assert.ok(f.domTexts().includes('存档改名失败，请稍后重试。'),'改名落盘失败给出可见提示');
  f.clickModal('确认');
  assert.equal(f.view.enabled(),true,'关闭提示后恢复输入');
});

test('title save deletion moves other rows without rebuilding them',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved(200));f.entries.set('inotia4.story.v1.slot1',saved(100));
  f.click('开始游戏');const kept=f.view.buttons.find(button=>button.getData('label')==='存档槽 2')!,oldY=kept.y;
  const rename=f.view.buttons.find(button=>button.getData('label')==='存档槽 2 改名')!,scroll=f.view.scrolls.at(-1);
  f.click('存档槽 1 删除');f.clickModal('是');
  assert.equal(f.saves.inspect(0).kind,'empty');assert.equal(f.view.buttons.find(button=>button.getData('label')==='存档槽 2'),kept);
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='存档槽 2 改名'),rename);
  assert.equal(f.view.scrolls.at(-1),scroll);assert.equal(kept.y,oldY-166);
});

test('title slots rename a manual save through the system keyboard',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  const initials:string[]=[];
  f.app.promptText=async(initial:string)=>{initials.push(initial);return '第一章';};
  f.click('开始游戏');const slot=f.view.buttons.find(button=>button.getData('label')==='存档槽 1')!;
  const rename=f.view.buttons.find(button=>button.getData('label')==='存档槽 1 改名')!,scroll=f.view.scrolls.at(-1);f.click('存档槽 1 改名');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(initials,[''],'改名以存档现有名字为初值');
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='第一章'),slot,'行标题更新并保留按钮');
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='存档槽 1 改名'),rename);assert.equal(f.view.scrolls.at(-1),scroll);
  assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 1 删除'),'控件仍用固定的槽位名');
  const reading=f.saves.inspect(0);
  assert.equal(reading.kind==='ok'?reading.game.summary.name:undefined,'第一章');
  assert.equal(f.view.enabled(),true,'改名结束后恢复输入');
});

test('canceling title save rename keeps the current list',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  let finish!:(name:string|undefined)=>void;f.app.promptText=()=>new Promise(resolve=>{finish=resolve;});
  f.click('开始游戏');const button=f.view.buttons.find(value=>value.getData('label')==='存档槽 1 改名')!;
  f.click('存档槽 1 改名');assert.equal(f.view.enabled(),false);finish(undefined);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.view.buttons.find(value=>value.getData('label')==='存档槽 1 改名'),button);assert.equal(f.view.enabled(),true);
});

test('title save rename ignores input after leaving the save page',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot0',saved());
  let finish!:(name:string|undefined)=>void;f.app.promptText=()=>new Promise(resolve=>{finish=resolve;});
  f.click('开始游戏');f.click('存档槽 1 改名');f.click('返回主菜单');finish('迟到的名称');
  await new Promise(resolve=>setImmediate(resolve));
  const reading=f.saves.inspect(0);assert.equal(reading.kind==='ok'?reading.game.summary.name:undefined,undefined);
  assert(f.view.buttons.some(button=>button.getData('label')==='开始游戏'));
});

test('the auto save sits on top of the list and a renamed manual slot shows its name',async()=>{
  const f=await fixture();
  f.entries.set('inotia4.story.v1.auto',saved());
  f.entries.set('inotia4.story.v1.slot0',saved().replace('"classId":"dark-knight"','"name":"第一章","classId":"dark-knight"'));
  f.click('开始游戏');
  const labels=f.view.buttons.map(button=>button.getData('label'));
  assert.equal(labels[1],'云存档','云存档入口在标题栏');
  assert.equal(labels[2],'自动存档','自动存档固定在存档列表第一位');
  assert.equal(labels[3],'第一章','手动槽显示自定义名字');
  f.click('自动存档');f.click('第一章');
  assert.deepEqual(f.events,['load:auto','load:0']);
});

test('older development saves enter the same empty-slot class flow',async()=>{
  const f=await fixture();f.entries.set('inotia4.story.v1.slot1',JSON.stringify({format:0}));
  f.click('开始游戏');f.click('存档槽 2');assert.deepEqual(f.events,['new']);
});

test('title settings keeps every row inside a scrolling panel',async()=>{
  const f=await fixture();f.click('环境设置');
  assert(f.domTexts().includes('背景音乐'));assert(f.domTexts().includes('音效'));
  assert(!f.domTexts().some(text=>text.includes('语言')||text.includes('简体中文')));
  assert.deepEqual(f.view.buttons.map(button=>button.getData('label')),
    ['返回主菜单','全屏：不支持']);
  assert.deepEqual(f.view.sliders.map(slider=>slider.label),['music','effects']);
  assert(f.view.sliders.every(slider=>slider.value===1),'音频默认满音量');
  const scroll=f.view.scrolls.at(-1);assert.ok(scroll);
  assert.deepEqual([scroll.x,scroll.y,scroll.width,scroll.height],[240,190,720,297]);
  const rows=f.view.buttons.filter(button=>String(button.getData('label')).includes('：'));
  assert.equal(rows.length,1);
  assert(rows.every(row=>row.y>=0&&row.y+row.height<=scroll.extent),'每一行都在滚动内容的高度内');
});

test('title fullscreen changes keep settings controls and scroll position',async()=>{
  const root=document.documentElement as HTMLElement & {requestFullscreen?:()=>Promise<void>};
  const previous=root.requestFullscreen;
  root.requestFullscreen=async()=>{};
  try{
    const f=await fixture();f.click('环境设置');
    const button=f.view.buttons.find(button=>button.getData('label')==='全屏：关');
    const scroll=f.view.scrolls.at(-1);
    assert.ok(button);assert.ok(scroll);
    Object.defineProperty(document,'fullscreenElement',{configurable:true,value:root});
    document.dispatchEvent(new Event('fullscreenchange'));
    assert.equal(f.view.buttons.find(item=>item.getData('label')==='全屏：开'),button);
    assert.equal(f.view.scrolls.at(-1),scroll);
    assert.ok(f.domTexts().includes('开'));
  }finally{
    if(previous)root.requestFullscreen=previous;else Reflect.deleteProperty(root,'requestFullscreen');
    Reflect.deleteProperty(document,'fullscreenElement');
  }
});

test('title settings uses volume sliders and leftmost means silence',async()=>{
  const f=await fixture();
  const audio={settings:{music:1,effects:1},setVolume(channel:'music'|'effects',value:number){this.settings[channel]=value;}};
  Object.defineProperty(f.app,'audio',{value:audio});
  f.click('环境设置');
  const music=f.view.sliders.find(slider=>slider.label==='music')!;
  const effects=f.view.sliders.find(slider=>slider.label==='effects')!;
  music.setValue(0);effects.setValue(.5);
  assert.equal(audio.settings.music,0,'最左边是静音');
  assert.equal(audio.settings.effects,.5);
  assert.equal(music.value,0);
});

test('challenge mode is disabled and is excluded from native keyboard focus',async()=>{
  const f=await fixture(),challenge=f.view.buttons.find(button=>button.getData('label')==='挑战模式');assert.ok(challenge);assert.equal(challenge.input.enabled,false);
  const focus=surfaceFocusables(f.view as never);
  assert.deepEqual(focus.map(button=>button.getData('label')),['开始游戏','环境设置','更新日志']);
  f.key('Tab');f.key('Enter');assert.deepEqual(f.events,[]);assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 1'));
});

test('challenge mode needs five hidden clicks before starting the pressure test',async()=>{
  const f=await fixture();let starts=0;
  f.app.startPressureTest=async()=>{starts++;};
  const click=()=>{const handler=f.view.zones[0]!.handlers.get('pointerdown');assert.ok(handler);handler();};
  for(let index=0;index<4;index++)click();
  assert.equal(starts,0,'前四次只计数');
  click();
  assert.equal(starts,1,'第五次点击才进入压测');
  click();
  assert.equal(starts,1,'触发后计数归零，不会连续进入');
});

test('the version number sits bottom-right at menu-button size and toggles GM',async()=>{
  const gm={on:false,toggles:0,toggle(){this.on=!this.on;this.toggles+=1;return this.on;}};
  const f=await fixture(gm);
  const node=f.domLabels.find(text=>text.text==='v2.0.0');assert.ok(node);
  assert.equal(Number.parseFloat(String(node.style.fontSize)),36,'版本号与主菜单按钮同字号');
  assert.deepEqual(node.anchor,[1,1],'以右下角为锚点');
  assert.equal(node.x,1180);assert.equal(node.y,612);
  const notice=f.domLabels.find(text=>text.text.includes('同人作品'));assert.ok(notice,'版本号下方有同人作品说明');
  assert.equal(Number.parseFloat(String(notice.style.fontSize)),14);
  assert.deepEqual(notice.anchor,[1,1]);
  assert.equal(notice.x,1180);assert.ok(notice.y>612,'说明在版本号下方');
  assert.equal(gm.toggles,0);

  f.view.zones.at(-1)!.handlers.get('pointerdown')!();
  assert.equal(gm.toggles,1);assert.equal(gm.on,true);
  assert.ok(f.domTexts().includes('调试：开'),'打开后左下角出现状态指示');

  f.view.zones.at(-1)!.handlers.get('pointerdown')!();
  assert.equal(gm.on,false);
  assert.ok(!f.domTexts().includes('调试：开'));
});

test('a rejected title load returns to usable slots after dismissing the loading error',async t=>{
  t.mock.method(console,'error',()=>{});
  const f=await fixture();let retry:(()=>void)|undefined;
  f.app.resumeSlot=async()=>{throw new Error('存档内容无效');};
  const ui=f.app.ui as {ready:boolean;menuLoaded:()=>void;error:(message:string,retry:()=>void)=>void};
  ui.error=(message,again)=>{assert.equal(message,'存档内容无效');ui.ready=false;retry=again;};
  ui.menuLoaded=()=>{ui.ready=true;};
  f.entries.set('inotia4.story.v1.slot0',saved());f.click('开始游戏');f.click('存档槽 1');
  await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(ui.ready,false);assert.ok(retry);
  retry();assert.equal(ui.ready,true);assert.equal(f.view.enabled(),true);
  f.click('存档槽 2');assert.deepEqual(f.events,['new']);
});

const settle=async()=>{for(let index=0;index<12;index+=1)await new Promise(resolve=>setImmediate(resolve));};
const cloudEntry=(slot:SaveSlotRef,format=SAVE_FORMAT):CloudSaveEntry=>({
  slot,format,bytes:100,updatedAt:1,
  summary:{classId:'dark-knight',className:'黑暗骑士',portrait:'portrait.png',level:1,mapId:'map',mapName:'营地'},
});
interface CloudStubOptions {
  loggedIn?:boolean;
  account?:string;
  expiresAt?:number;
  absoluteExpiresAt?:number;
  entries?:CloudSaveEntry[];
  login?:CloudSavePort['login'];
  changePassword?:CloudSavePort['changePassword'];
  refresh?:CloudSavePort['refresh'];
  list?:CloudSavePort['list'];
  upload?:CloudSavePort['upload'];
  download?:CloudSavePort['download'];
}
interface CloudHarness {port:CloudSavePort;calls:string[];uploads:{slot:SaveSlotRef;game:unknown}[];downloads:SaveSlotRef[]}
function cloudStub(options:CloudStubOptions={}):CloudHarness {
  const state={
    loggedIn:options.loggedIn??false,
    account:options.account??(options.loggedIn?'hero':undefined),
    expiresAt:options.expiresAt,
    absoluteExpiresAt:options.absoluteExpiresAt,
  };
  let entries=options.entries??[];
  const calls:string[]=[],uploads:{slot:SaveSlotRef;game:unknown}[]=[],downloads:SaveSlotRef[]=[];
  const port:CloudSavePort={
    get loggedIn(){return state.loggedIn;},
    get account(){return state.account;},
    get expiresAt(){return state.expiresAt;},
    get absoluteExpiresAt(){return state.absoluteExpiresAt;},
    login:async(account,password)=>{
      calls.push('login');
      if(options.login)return options.login(account,password);
      state.loggedIn=true;state.account=account;
      const session:CloudSession={account,token:`token-${account}`,expiresAt:1};
      return {ok:true,value:session};
    },
    register:async(account)=>{
      calls.push('register');
      state.loggedIn=true;state.account=account;
      const session:CloudSession={account,token:`token-${account}`,expiresAt:1};
      return {ok:true,value:session};
    },
    changePassword:async(currentPassword,newPassword)=>{
      calls.push('change-password');
      if(options.changePassword)return options.changePassword(currentPassword,newPassword);
      state.loggedIn=true;
      const session:CloudSession={account:state.account??'hero',token:'new-token',expiresAt:2};
      return {ok:true,value:session};
    },
    refresh:async()=>{
      calls.push('refresh');
      if(options.refresh)return options.refresh();
      const expiresAt=Date.now()+30*24*60*60*1000;
      const absoluteExpiresAt=Date.now()+90*24*60*60*1000;
      state.expiresAt=expiresAt;state.absoluteExpiresAt=absoluteExpiresAt;
      const session:CloudSession={account:state.account??'hero',token:'renewed-token',expiresAt,absoluteExpiresAt};
      return {ok:true,value:session};
    },
    logout:async()=>{calls.push('logout');state.loggedIn=false;state.account=undefined;return {ok:true,value:undefined};},
    list:async()=>{calls.push('list');if(options.list)return options.list();return {ok:true,value:entries};},
    upload:async(slot,game)=>{
      calls.push(`upload:${slot}`);uploads.push({slot,game});
      if(options.upload)return options.upload(slot,game);
      return {ok:true,value:cloudEntry(slot)};
    },
    download:async(slot)=>{
      calls.push(`download:${slot}`);downloads.push(slot);
      if(options.download)return options.download(slot);
      return {ok:true,value:JSON.parse(saved())};
    },
    forget(){state.loggedIn=false;state.account=undefined;},
  };
  return {port,calls,uploads,downloads};
}

test('the cloud entry sits on the slots page and a logged-out page sends no cloud request',async()=>{
  const cloud=cloudStub();
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');
  assert(f.view.buttons.some(button=>button.getData('label')==='云存档'));
  assert.deepEqual(cloud.calls,[],'打开存档页不触发云请求');
  f.click('云存档');await settle();
  assert.deepEqual(cloud.calls,[],'未登录时进入云页也不请求服务器');
  assert(f.view.buttons.some(button=>button.getData('label')==='登录'));
  assert(f.view.buttons.some(button=>button.getData('label')==='返回存档'));
});

test('the cloud page keeps labels, inputs and notes inside the framed panel',async()=>{
  const cloud=cloudStub();
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  const panel=CLOUD_PAGE.panel;
  const inner={left:panel.x+40,top:panel.y+60,right:panel.x+panel.width-40,bottom:panel.y+panel.height-40};
  const inside=(left:number,top:number,width:number,height:number)=>left>=inner.left&&top>=inner.top&&left+width<=inner.right&&top+height<=inner.bottom;
  for(const text of ['账号','密码']){
    const label=f.domLabels.find(item=>!item.removed&&item.visible&&item.text===text);
    assert.ok(label,text);
    assert(label.x>inner.left&&label.y>inner.top,`${text} 贴到了图框`);
  }
  for(const label of ['登录','注册']){
    const button=f.view.buttons.find(button=>button.getData('label')===label);
    assert.ok(button,label);
    assert(inside(button.x,button.y,button.width,button.height),`${label} 超出图框`);
  }
  for(const rect of [CLOUD_PAGE.accountInput,CLOUD_PAGE.passwordInput]){
    assert(inside(rect.x,rect.y,rect.width,rect.height),'账号/密码输入框超出图框');
  }
  const note=f.view.scrolls.at(-1);
  assert.ok(note,'说明和状态应放进滚动区');
  assert(inside(note.x,note.y,note.width,note.height),'滚动区超出图框');
});

test('cloud button labels stay centered in their buttons before and after login',async()=>{
  for(const loggedIn of [false,true]){
    const cloud=cloudStub({loggedIn});const f=await fixture(undefined,cloud.port);
    const scale=loggedIn ? .55 : 1.2,offsetX=37,offsetY=19;
    f.view.root.getWorldTransformMatrix=()=>({tx:offsetX,ty:offsetY,scaleX:scale,scaleY:scale,
      transformPoint:(x:number,y:number)=>({x:offsetX+x*scale,y:offsetY+y*scale})});
    f.click('开始游戏');f.click('云存档');await settle();
    const labels=loggedIn?['修改密码','上传云存档','下载云存档','退出登录']:['登录','注册'];
    for(const text of labels){
      const button=f.view.buttons.find(item=>item.getData('label')===text)!;
      assert.ok(button,text);
      const label=f.domLabels.slice().reverse().find(item=>!item.removed&&item.text===text)!;
      assert.ok(label,text);
      assert.ok(Math.abs(label.x-(offsetX+(button.x+button.width/2)*scale))<1e-6,`${text} 的横向中心`);
      assert.ok(Math.abs(label.y-(offsetY+(button.y+button.height/2)*scale))<1e-6,`${text} 的纵向中心`);
      assert.deepEqual(label.anchor,[.5,.5]);
    }
  }
});

test('cloud login switches to the signed-in actions',async()=>{
  const cloud=cloudStub();
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  f.setCredentials('hero','secret1');
  f.click('登录');await settle();
  assert.deepEqual(cloud.calls,['login','list']);
  assert(f.domTexts().some(text=>text.includes('已登录：hero')));
  assert(f.view.buttons.some(button=>button.getData('label')==='上传云存档'));
  assert(f.view.buttons.some(button=>button.getData('label')==='下载云存档'));
  assert(f.view.buttons.some(button=>button.getData('label')==='退出登录'));
});

test('a locked cloud login shows the lock message without entering the signed-in page',async()=>{
  const cloud=cloudStub({login:async()=>({
    ok:false,
    error:{code:'locked',message:'密码连续输错 3 次，账号已锁定，请 15 分钟后再试。',retryAfterSeconds:900},
  })});
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  f.setCredentials('hero','secret1');
  const login=f.view.buttons.find(button=>button.getData('label')==='登录')!,scroll=f.view.scrolls.at(-1);
  f.click('登录');await settle();
  assert.equal(f.view.buttons.find(button=>button.getData('label')==='登录'),login);assert.equal(f.view.scrolls.at(-1),scroll);
  assert(f.domTexts().some(text=>text.includes('15 分钟')));
  assert(f.view.buttons.some(button=>button.getData('label')==='登录'));
});

test('an unreachable cloud page does not block local saves',async()=>{
  const cloud=cloudStub({loggedIn:true,list:async()=>({
    ok:false,error:{code:'network',message:'无法连接云存档服务，请检查网络。'},
  })});
  const f=await fixture(undefined,cloud.port);
  f.entries.set('inotia4.story.v1.slot0',saved());
  f.click('开始游戏');f.click('云存档');await settle();
  assert(f.domTexts().some(text=>text.includes('无法连接云存档服务')));
  f.click('返回存档');
  assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 1'));
  f.click('存档槽 1');
  assert.deepEqual(f.events,['load:0'],'本机读档不受云服务影响');
});

test('cloud backup uploads valid local slots and skips damaged ones',async()=>{
  const cloud=cloudStub({loggedIn:true});
  const f=await fixture(undefined,cloud.port);
  f.entries.set('inotia4.story.v1.slot0',saved());
  f.entries.set('inotia4.story.v1.slot1','{broken');
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('上传云存档');await settle();
  assert.deepEqual(cloud.uploads.map(item=>item.slot),[0]);
  assert(f.domTexts().some(text=>text.includes('上传成功 1 个')));
  assert(f.domTexts().some(text=>text.includes('存档槽 2')));
});

test('cloud download writes local slots and returns to the save list',async()=>{
  const cloud=cloudStub({loggedIn:true,entries:[cloudEntry(0)]});
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('下载云存档');await settle();
  assert.deepEqual(cloud.downloads,[0]);
  assert.equal(f.saves.inspect(0).kind,'ok');
  assert(f.view.buttons.some(button=>button.getData('label')==='存档槽 1'));
});

test('cloud download restores every slot written in the current development format',async()=>{
  const slots:SaveSlotRef[]=[AUTO_SAVE_SLOT,...Array.from({length:MANUAL_SAVE_SLOT_COUNT},(_,slot)=>slot)];
  const cloud=cloudStub({loggedIn:true,entries:slots.map(slot=>cloudEntry(slot))});
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('下载云存档');await settle();
  assert.deepEqual(cloud.downloads,slots);
  for(const slot of slots)assert.equal(f.saves.inspect(slot).kind,'ok',`${slot} 应写入本机`);
});

test('an obsolete cloud format produces one compressed and readable status row',async()=>{
  const slots:SaveSlotRef[]=[AUTO_SAVE_SLOT,...Array.from({length:MANUAL_SAVE_SLOT_COUNT},(_,slot)=>slot)];
  const cloud=cloudStub({loggedIn:true,entries:slots.map(slot=>cloudEntry(slot,SAVE_FORMAT-1))});
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('下载云存档');await settle();
  assert.deepEqual(cloud.downloads,[],'过旧版本不发起下载');
  const texts=f.domTexts();
  assert(texts.some(text=>text.includes('自动存档、存档槽 1–10：云端存档版本过旧，无法恢复')));
  const occurrences=(texts.filter(text=>text.includes('云端存档版本过旧')).join('').match(/云端存档版本过旧/g)??[]);
  assert.equal(occurrences.length,1,'同一原因只出现一次');
  const note=f.view.scrolls.at(-1);
  assert.ok(note);
  assert.equal(note.extent,note.height,'短摘要不需要额外滚动范围');
  assert.equal(note.scrollTop,0);
});

test('cloud backup asks before overwriting and does not upload when cancelled',async()=>{
  const cloud=cloudStub({loggedIn:true,entries:[cloudEntry(0)]});
  const f=await fixture(undefined,cloud.port);
  f.entries.set('inotia4.story.v1.slot0',saved());
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('上传云存档');await settle();
  assert(f.domTexts().some(text=>text.includes('覆盖')));
  assert.equal(cloud.uploads.length,0,'确认前不上传');
  f.clickModal('是');await settle();
  assert.deepEqual(cloud.uploads.map(item=>item.slot),[0]);
});

test('resizing the title view recreates the cloud overwrite confirmation',async()=>{
  const cloud=cloudStub({loggedIn:true,entries:[cloudEntry(0)]});
  const f=await fixture(undefined,cloud.port);
  f.entries.set('inotia4.story.v1.slot0',saved());
  f.click('开始游戏');f.click('云存档');await settle();
  f.click('上传云存档');await settle();
  assert(f.domTexts().some(text=>text.includes('覆盖')));
  const modalLabels=()=>f.domLabels.filter(label=>label.style.zIndex==='2'&&!label.removed);
  const before=modalLabels();
  assert.ok(before.length>0,'确认框文字已创建');
  menuFrame.width=900;
  try{
    f.controller.resize();
    assert.ok(before.every(label=>label.removed),'尺寸变化后重建确认框文字');
    const recreated=modalLabels();
    assert.ok(recreated.length>0);
    assert.notEqual(recreated[0],before[0]);
  }finally{menuFrame.width=1200;}
});

test('cloud password change uses the password form hook and keeps the player signed in',async()=>{
  const cloud=cloudStub({loggedIn:true});
  const f=await fixture(undefined,cloud.port);
  let asked=0;
  f.app.promptPasswordChange=async()=>{asked+=1;return {currentPassword:'secret1',newPassword:'secret2'};};
  f.click('开始游戏');f.click('云存档');await settle();
  assert(f.view.buttons.some(button=>button.getData('label')==='修改密码'));
  f.click('修改密码');await settle();
  assert.equal(asked,1);
  assert.ok(cloud.calls.includes('change-password'));
  assert(f.domTexts().some(text=>text.includes('密码已修改')));
  assert(f.view.buttons.some(button=>button.getData('label')==='上传云存档'));
});

test('a near-expiry cloud session renews before listing',async()=>{
  const now=Date.now();
  const cloud=cloudStub({
    loggedIn:true,
    expiresAt:now+24*60*60*1000,
    absoluteExpiresAt:now+60*24*60*60*1000,
  });
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  assert.ok(cloud.calls.includes('refresh'));
  assert.ok(cloud.calls.indexOf('refresh')<cloud.calls.indexOf('list'));
});

test('a session far from expiry lists without renewal',async()=>{
  const now=Date.now();
  const cloud=cloudStub({
    loggedIn:true,
    expiresAt:now+30*24*60*60*1000,
    absoluteExpiresAt:now+90*24*60*60*1000,
  });
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  assert.ok(!cloud.calls.includes('refresh'));
  assert.ok(cloud.calls.includes('list'));
});

test('a network error during renewal still lets the list run',async()=>{
  const now=Date.now();
  const cloud=cloudStub({
    loggedIn:true,
    expiresAt:now+24*60*60*1000,
    absoluteExpiresAt:now+60*24*60*60*1000,
    refresh:async()=>({ok:false,error:{code:'network',message:'无法连接云存档服务，请检查网络。'}}),
  });
  const f=await fixture(undefined,cloud.port);
  f.click('开始游戏');f.click('云存档');await settle();
  assert.ok(cloud.calls.includes('refresh'));
  assert.ok(cloud.calls.includes('list'));
  assert(f.view.buttons.some(button=>button.getData('label')==='上传云存档'));
});


test('disposed title UI ignores resident assets arriving after shutdown',async()=>{
  const f=await fixture();
  let finish!:()=>void,loaded=0;
  f.app.ui.menuLoaded=()=>{loaded++;};
  const events=new EventEmitter(),scale=Object.assign(new EventEmitter(),{width:1200,height:640});
  const runtime={events,scale,sys:{isActive:()=>true}};
  const assets={preloadResident:()=>new Promise<void>(resolve=>{finish=resolve;})};
  const page=new TitleMenuController(runtime as never,f.app,assets as never);
  void page.open();
  page.dispose();page.dispose();
  finish();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(loaded,0,'迟到素材不能重新创建已经关闭的标题页');
});

test('upload mid-batch 401 keeps the precise uploaded/failed summary',async()=>{
  let harness:CloudHarness|undefined,kicked=false;
  const cloud=cloudStub({
    loggedIn:true,
    list:async()=>kicked
      ?{ok:false,error:{code:'unauthorized',message:'登录已失效。'}}
      :{ok:true,value:[]},
    upload:async slot=>{
      if(slot===0)return {ok:true,value:cloudEntry(0)};
      kicked=true;harness!.port.forget();
      return {ok:false,error:{code:'unauthorized',message:'登录已失效。'}};
    },
  });
  harness=cloud;
  const f=await fixture(undefined,cloud.port);
  f.entries.set('inotia4.story.v1.slot0',saved());
  f.entries.set('inotia4.story.v1.slot1',saved());
  f.click('开始游戏');f.click('云存档');await settle();
  const listsBefore=cloud.calls.filter(call=>call==='list').length;
  f.click('上传云存档');await settle();
  assert.deepEqual(cloud.uploads.map(item=>item.slot),[0,1]);
  assert.equal(cloud.calls.filter(call=>call==='list').length,listsBefore+1,'掉线后不再补发无令牌查询');
  assert(f.domTexts().some(text=>text.includes('上传成功 1 个，1 个失败')),'保留已完成与失败的精确汇总');
});
