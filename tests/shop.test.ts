import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Session } from '../src/domain/session.ts';
import { Storefront, itemValue, saleValue } from '../src/domain/shop.ts';
import type { ItemCatalog } from '../src/domain/items.ts';
import { equipmentPower, calculateCharacter, type CharacterStatsCatalog } from '../src/domain/character-stats.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import { parseShops } from '../src/application/content-validation.ts';

const read = <T>(name:string):T => JSON.parse(readFileSync(new URL(`../public/content/${name}.json`,import.meta.url),'utf8')) as T;
const items=read<ItemCatalog>('items'),stats=read<CharacterStatsCatalog>('character-stats'),shops=parseShops(read('shops'));
const campaign=read<Campaign>('campaign');
const general='merchandise-dealer-b09d9585',weapon='weapons-dealer-f31d78ce',armor='armor-trader-70af4958';
const black='crooked-street-vendor-582a688d',rare='rare-items-dealer-2d609a7f';
const session=()=>new Session(campaign,undefined,undefined,items);
const open=(s:Session,id=general,catalog=shops,random=()=>0.1)=>new Storefront(catalog,items,stats,s,id,s.shops.mapId??'shadow-camp',random);
const offer=(store:Storefront,item:string)=>store.offers.find(offer=>!offer.sold&&offer.instance.item===item)!;

test('ordinary merchant validates quantities and publishes one complete transaction',()=>{
  const s=session(),store=open(s),id=offer(store,'healing-potion-s').id;
  assert.equal(store.buyPrice(id),15);assert.equal(store.buyLimit(id),0,'没有金币时买不了');
  assert.throws(()=>store.buy(id,1),/金币不足/);
  assert.equal(s.bag.count('healing-potion-s'),5);
  s.gainMoney(50);assert.equal(store.buyLimit(id),3,'50 铜最多买 3 件');const snapshots:number[][]=[];
  s.subscribe(()=>snapshots.push([s.money,s.bag.count('healing-potion-s')]));
  assert.equal(store.buy(id,2),30);assert.equal(store.buyLimit(id),1,'花掉 30 铜后只剩 20 铜');assert.deepEqual(snapshots,[[20,7]]);
  const entry=s.bag.entries.find(item=>item.item==='healing-potion-s')!;
  assert.equal(store.sell(entry.id,3),9);assert.deepEqual(snapshots.at(-1),[29,4]);assert.equal(snapshots.length,2);
  for(const count of [0,-1,1.5,100])assert.throws(()=>store.buy(id,count),/数量无效/);
  assert.throws(()=>store.sell(entry.id,99),/数量无效/);assert.equal(s.money,29);
 });

test('bulk sale validates the whole batch before mutating and settles with one notification',()=>{
  const s=session(),store=open(s),id=offer(store,'healing-potion-s').id;
  s.gainMoney(100);store.buy(id,2);
  const potion=s.bag.entries.find(value=>value.item==='healing-potion-s')!;
  s.bag.add('shadow-mercenary-emblem');
  const quest=s.bag.entries.find(value=>value.item==='shadow-mercenary-emblem')!;
  const money=s.money,count=s.bag.count('healing-potion-s');
  assert.throws(()=>store.sellMany([{id:potion.id,quantity:1},{id:quest.id,quantity:1}]),/无法出售/);
  assert.equal(s.money,money);assert.equal(s.bag.count('healing-potion-s'),count);
  assert.throws(()=>store.sellMany([]),/请选择/);
  assert.throws(()=>store.sellMany([{id:potion.id,quantity:1},{id:potion.id,quantity:1}]),/数量无效/);
  const price=store.sellPrice(potion),snapshots:number[]=[];
  s.subscribe(()=>snapshots.push(s.money));
  assert.equal(store.sellMany([{id:potion.id,quantity:1}]),price);
  assert.deepEqual(snapshots,[money+price],'整批只通知一次');
  assert.equal(s.bag.count('healing-potion-s'),count-1);assert.equal(s.money,money+price);
});

test('native weapon and armor categories are exact, independent of equipment slots',()=>{
  const s=session(),weapons=open(s,weapon),armors=open(s,armor);
  assert.equal(weapons.shop.categories.length,9);assert.equal(armors.shop.categories.length,9);
  assert.deepEqual(armors.shop.categories,['cloth','leather','plate','hat','helmet','gloves','boots','shield','circlet']);
  for(const store of [weapons,armors])for(const category of store.shop.categories){
    store.selectCategory(category);assert.ok(store.offers.length<=48);
    assert.ok(store.offers.every(offer=>{
      const kind=items.items[offer.instance.item].kind;
      return kind===category||(category==='two-handed'&&kind==='spear');
    }));
  }
  weapons.selectCategory('two-handed');
  assert.ok(weapons.offers.some(offer=>items.items[offer.instance.item].kind==='spear'),'双手武器页签应包含长枪');
  assert.ok(weapons.offers.length>16,'双手武器页签超过 16 条时仍全部保留');
  for(const id of ['armor-piercer-spear','moonlight-spear','dragon-blood-spear'])
    assert.ok(weapons.offers.some(offer=>offer.instance.item===id),`货架应包含 ${id}`);
  assert.equal(open(s).shop.categories.length,0);assert.throws(()=>weapons.selectCategory('necklace'));
  assert.equal(Object.keys(shops.shops).length,18);
});

test('unlimited equipment copies keep the displayed grade and attributes, with separate identities',()=>{
  const s=session(),store=open(s,weapon),preview=store.offers[0];s.gainMoney(100000);
  const numbers=structuredClone(preview.instance.numbers),price=store.buyPrice(preview.id);
  assert.equal(numbers!.grade,2);assert.equal(numbers!.sockets,0);
  store.buy(preview.id,1);store.buy(preview.id,1);
  const bought=s.bag.entries.filter(entry=>entry.item===preview.instance.item).slice(-2);
  assert.equal(bought.length,2);assert.notEqual(bought[0].id,bought[1].id);
  for(const entry of bought){assert.deepEqual(entry.numbers,numbers);assert.equal(itemValue(items,stats,entry.item,entry),price);}
  assert.equal(preview.sold,false);assert.throws(()=>store.buy(preview.id,2),/数量无效/);
});

test('limited stock allows duplicates, retains sold holes on reopen, and rerolls only after a map change',()=>{
  const s=session(),store=open(s,black),limited=store.offers.filter(offer=>offer.limited);
  assert.equal(limited.length,8);assert.equal(new Set(limited.map(offer=>offer.instance.item)).size,1);
  const picked=limited[0],numbers=structuredClone(picked.instance.numbers);s.gainMoney(100000);
  store.buy(picked.id,1);assert.equal(picked.sold,true);
  assert.deepEqual(s.bag.entries.filter(entry=>entry.item===picked.instance.item).at(-1)!.numbers,numbers);
  assert.throws(()=>store.buy(picked.id,1),/货架/);
  const reopened=open(s,black,shops,()=>{throw new Error('random stock rerolled');});
  assert.deepEqual(reopened.offers.filter(offer=>offer.limited),limited);
  s.enterMap('shadow-camp');assert.deepEqual(open(s,black).offers.filter(offer=>offer.limited),limited);
  s.enterMap('shadow-forest-east');s.enterMap('shadow-camp');
  assert.notEqual(open(s,black).offers.find(offer=>offer.limited)!.id,picked.id);
});

test('sixteen limited slots are shared across merchants and sold slots remain occupied',()=>{
  const s=session();assert.equal(open(s,black).offers.filter(offer=>offer.limited).length,8);
  assert.equal(open(s,shops.lampShop).offers.filter(offer=>offer.limited).length,8);
  assert.equal(open(s,rare).offers.length,0);
});

test('black market uses map level and group eight, lamp uses main character level and group nine',()=>{
  const catalog=structuredClone(shops),s=session();catalog.mapShopLevels['shadow-camp']=80;
  const market=open(s,black,catalog),lamp=open(s,catalog.lampShop,catalog);
  for(const value of market.offers.filter(offer=>offer.limited)){
    const level=catalog.equipment[value.instance.item].dropLevel;assert.ok(level>=75&&level<=85);
  }
  for(const value of lamp.offers.filter(offer=>offer.limited)){
    const level=catalog.equipment[value.instance.item].dropLevel;assert.ok(level>=1&&level<=6);
  }
  assert.equal(market.buyPrice(offer(market,'healing-potion-s').id),45);
  assert.equal(lamp.buyPrice(offer(lamp,'healing-potion-s').id),30);
});

test('empty random candidates stay empty without inventing substitute equipment',()=>{
  const catalog=structuredClone(shops),s=session();
  for(const value of Object.values(catalog.equipment)){value.randomListed=false;value.uniqueListed=false;}
  const profile=catalog.profiles['black-market'];
  profile.chances={generic:0,equipment:10000,consumable:0,upgrade:0,crafting:0,misc:0};
  assert.equal(open(s,black,catalog).offers.filter(offer=>offer.limited).length,0);
  assert.equal(open(s,rare,catalog).offers.length,0);
});

test('rare merchant conceals attributes and uses level-based quotation without a second multiplier',()=>{
  const s=session(),store=open(s,rare,shops,()=>0.2),entry=store.offers[0];assert.ok(entry);
  assert.equal(entry.concealed,true);assert.equal(entry.limited,true);
  const price=shops.equipment[entry.instance.item].concealedPrices[1];assert.ok(price>0);
  assert.equal(store.buyPrice(entry.id),price);
  const numbers=structuredClone(entry.instance.numbers);s.gainMoney(100000);store.buy(entry.id,1);
  assert.deepEqual(s.bag.entries.filter(value=>value.item===entry.instance.item).at(-1)!.numbers,numbers);
  assert.equal(open(s,rare).offers[0].sold,true);
});

test('rolled grades drive both weapon prices and equipped combat power',()=>{
  const s=session(),store=open(s,black,shops,()=>0.1),entry=store.offers.find(offer=>offer.limited)!.instance;
  const d=stats.equipment[entry.item],variant=shops.equipment[entry.item].variants[entry.numbers!.grade!];
  assert.equal(entry.numbers!.grade,0);assert.equal(equipmentPower(d,entry).attack,variant.attack);
  const zero={strength:0,dexterity:0,vitality:0,intelligence:0,mentality:0};
  const bare=calculateCharacter(stats,items,'dark-knight',1,zero,{}),equipped=calculateCharacter(stats,items,'dark-knight',1,zero,{'main-hand':entry});
  assert.equal(equipped.physicalAttack-bare.physicalAttack,variant.attack);
  assert.equal(itemValue(items,stats,entry.item,entry),Math.trunc(variant.attack*(items.items[entry.item].level+140)/10));
});

test('sellability is separate from discardability, and premium prices use the native formula',()=>{
  const catalog=structuredClone(items),s=new Session(campaign,undefined,undefined,catalog);
  catalog.items['healing-potion-s'].discardable=false;
  const store=new Storefront(shops,catalog,stats,s,general,'shadow-camp');
  const potion=s.bag.entries.find(entry=>entry.item==='healing-potion-s')!;assert.equal(store.sellPrice(potion),3);
  catalog.items['healing-potion-s'].sellable=false;assert.equal(store.sellPrice(potion),0);assert.throws(()=>store.sell(potion.id,1),/无法出售/);
  const premium=Object.keys(catalog.items).find(id=>catalog.items[id].pricePremium&&catalog.items[id].equipment)!;
  const price=itemValue(catalog,stats,premium);catalog.items[premium].pricePremium=false;
  assert.equal(price,itemValue(catalog,stats,premium)*8+30000);assert.equal(saleValue(15),3);
});

test('limited consumables sell once and cannot be bought as unlimited stacks',()=>{
  const catalog=structuredClone(shops),s=session(),profile=catalog.profiles['black-market'];
  profile.chances={generic:10000,equipment:0,consumable:0,upgrade:0,crafting:0,misc:0};
  profile.pools.generic=[{weight:10000,item:'healing-potion-s'}];
  const store=open(s,black,catalog),entry=store.offers.find(offer=>offer.limited)!;s.gainMoney(1000);
  assert.equal(store.buyLimit(entry.id),1,'限量商品最多 1 件');
  assert.throws(()=>store.buy(entry.id,2),/数量无效/);store.buy(entry.id,1);assert.equal(entry.sold,true);
});

test('a failed purchase or sale restores the bag and money without notifying',()=>{
  const s=session(),store=open(s),id=offer(store,'healing-potion-s').id;
  s.gainMoney(50);let updates=0;s.subscribe(()=>updates++);
  const buyBefore=s.captureState(),spend=s.spendMoney;
  s.spendMoney=()=>{throw new Error('注入失败');};
  try{assert.throws(()=>store.buy(id,2),/注入失败/);}finally{s.spendMoney=spend;}
  assert.deepEqual(s.captureState(),buyBefore,'买入失败后背包和金币回滚');
  assert.equal(updates,0);

  const entry=s.bag.entries.find(item=>item.item==='healing-potion-s')!;
  const sellBefore=s.captureState(),gain=s.gainMoney;
  s.gainMoney=()=>{throw new Error('注入失败');};
  try{
    assert.throws(()=>store.sell(entry.id,1),/注入失败/);
    assert.throws(()=>store.sellMany([{id:entry.id,quantity:1}]),/注入失败/);
  }finally{s.gainMoney=gain;}
  assert.deepEqual(s.captureState(),sellBefore,'卖出失败后背包和金币回滚');
  assert.equal(updates,0,'失败的事务不通知界面');
});

function cleanupEquipment(s:Session,grade=2){
  const id=Object.keys(items.items).find(id=>items.items[id].equipment&&!items.items[id].equipment!.locked&&items.items[id].discardable&&stats.equipment[id]&&items.items[id].level>0)!;
  const before=new Set(s.bag.entries.map(e=>e.id));s.bag.add(id);
  const state=s.bag.captureState(),entry=state.instances.find(e=>!before.has(e.id))!;entry.numbers={modifiers:[],gemModifiers:[],magicPercent:0,sockets:0,enhancementUses:0,...entry.numbers,grade};s.bag.restoreState(state);return entry;
}
test('cleanup selects independent qualities and level bounds, protecting invested and worn equipment',()=>{
  const s=session(),store=open(s),entries=[2,4,7,10,11].map(grade=>cleanupEquipment(s,grade));
  const level=items.items[entries[0].item].level;
  const ids=(maximumLevel:number,rarities:number[])=>store.previewCleanup({maximumLevel,rarities}).entries.map(v=>v.entry.id);
  assert.deepEqual(ids(level-1,[0,1,2,3,4]),[]);
  assert.deepEqual(ids(level,[0,2]),[entries[0].id,entries[2].id]);
  assert.deepEqual(ids(level,[]),[]);
  assert.equal(ids(level,[0,1,2,3,4]).length,5);
  entries[0].enhancement=1;entries[1].gems=['healing-potion-s'];entries[2].numbers!.chaos={} as never;
  const state=s.bag.captureState();state.instances=state.instances.map(e=>entries.find(value=>value.id===e.id)??e);s.bag.restoreState(state);s.bag.setLocked(entries[3].id,true);
  assert.deepEqual(ids(level,[0,1,2,3,4]),[entries[4].id]);
});
test('manual equipment lock blocks sale and discard and survives bag restore',()=>{
  const s=session(),store=open(s),entry=cleanupEquipment(s),before=s.money;
  s.bag.setLocked(entry.id,true);const state=s.bag.captureState();s.bag.restoreState(state);
  assert.equal(s.bag.get(entry.id)!.locked,true);
  assert.throws(()=>store.sell(entry.id,1),/锁定/);
  assert.throws(()=>store.sellMany([{id:entry.id,quantity:1}]),/锁定/);
  assert.throws(()=>s.bag.discard(entry.id,1),/锁定/);assert.equal(s.money,before);
  assert.throws(()=>s.bag.setLocked(s.bag.entries.find(e=>!items.items[e.item].equipment)!.id,true),/装备/);
  const invalid=s.bag.captureState();invalid.instances.find(e=>e.id===entry.id)!.locked='yes' as never;
  assert.throws(()=>s.bag.restoreState(invalid),/锁定/);
  s.bag.setLocked(entry.id,false);assert.ok(store.sell(entry.id,1)>0);
});
test('cleanup revalidates preview before committing the entire sale',()=>{
  const s=session(),store=open(s),a=cleanupEquipment(s),b=cleanupEquipment(s),settings={maximumLevel:10000,rarities:[0]};
  const quote=store.previewCleanup(settings),money=s.money;s.bag.setLocked(b.id,true);
  assert.throws(()=>store.sellCleanup(quote,settings),/变化/);assert.ok(s.bag.get(a.id));assert.equal(s.money,money);
  const fresh=store.previewCleanup(settings);assert.equal(store.sellCleanup(fresh,settings),fresh.total);
  assert.equal(s.bag.get(a.id),undefined);assert.ok(s.bag.get(b.id));
});
