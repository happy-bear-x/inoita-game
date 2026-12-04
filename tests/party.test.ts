import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BattleCharacter, type CharacterStatsCatalog } from '../src/domain/character-stats.ts';
import { adjacentLivingMember, PartyRoster, type CompanionCatalog } from '../src/domain/party.ts';
import type { ItemCatalog, ItemInstance } from '../src/domain/items.ts';
import type { Campaign } from '../src/domain/campaign.ts';
import type { WorldMap } from '../src/domain/content.ts';
import { Session } from '../src/domain/session.ts';
import { WorldEnemyRoster } from '../src/domain/world-enemies.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';

const read=<T>(name:string):T=>JSON.parse(readFileSync(new URL(`../public/content/${name}.json`,import.meta.url),'utf8')) as T;

const items=read<ItemCatalog>('items'),stats=read<CharacterStatsCatalog>('character-stats'),catalog=read<CompanionCatalog>('companions');

test('original mercenary emblems recruit owned members, deploy two, and expel with their equipment',()=>{
  const hero=new BattleCharacter('dark-knight',stats,items);
  const party=new PartyRoster(hero,stats,items,catalog,()=>{});
  hero.bag.add('mercenary-emblem-assassin');
  const badge=hero.bag.entries.find(entry=>entry.item==='mercenary-emblem-assassin')!;
  const first=party.recruit(badge.id,()=>0).member;
  assert.equal(first.classId,'assassin');
  assert.equal(hero.bag.count('mercenary-emblem-assassin'),0);
  assert.deepEqual(party.activeIds,['player']);
  assert.equal(party.snapshot().rosterSlots.length,18);
  party.deployFirstAvailable(first.id);
  assert.deepEqual(party.activeIds,['player',first.id]);
  assert.ok(hero.bag.equipmentItems(hero.bag.equipmentFor(first.id))['main-hand']);
  hero.bag.add('hero-emblem',2);
  const second=party.recruit(hero.bag.entries.find(entry=>entry.item==='hero-emblem')!.id,()=>0).member;
  assert.equal(second.definition.elite,true);
  party.deployFirstAvailable(second.id);
  assert.equal(items.items['divine-mercenary-emblem'].use?.elite,true);
  const third=party.recruit(hero.bag.entries.find(entry=>entry.item==='hero-emblem')!.id,()=>.2).member;
  assert.deepEqual(party.activeIds,['player',first.id,second.id]);
  assert.deepEqual(party.snapshot().reserves,[third.id]);
  party.reserve(first.id);party.deployFirstAvailable(third.id);
  assert.deepEqual(party.activeIds,['player',third.id,second.id]);
  assert.equal(party.switchControl(second.id),true);
  assert.throws(()=>party.dismiss(second.id),/移出队伍/);
  party.reserve(second.id);party.dismiss(second.id);
  assert.equal(party.controlledId,'player');
  assert.deepEqual(hero.bag.equipmentFor(second.id),{});
  assert.equal(party.get(second.id),undefined);
});

test('activeMembers lists deployed resources player first and excludes reserves',()=>{
  const {hero,party}=setup(),first=recruit(party),second=recruit(party),reserve=recruit(party);
  party.deployFirstAvailable(second.id);party.deployFirstAvailable(first.id);
  const active=party.activeMembers;
  assert.deepEqual(active.map(member=>member.id),['player',second.id,first.id]);
  assert.deepEqual(active.map(member=>member.id),party.activeIds,'顺序与上阵槽一致');
  assert.equal(active.some(member=>member.id===reserve.id),false,'候补不在上阵资源里');
  assert.equal(typeof active[0]!.grantSkillPoint,'function','主角有技能点');
  assert.equal(active[1]!.grantSkillPoint,undefined,'泉水的额外技能点仍只发给主角');
  active[1]!.setHealth(1);active[1]!.setMana(1);
  assert.deepEqual([second.player.health,second.player.mana],[1,1]);
  active[0]!.setMana(1);
  assert.equal(hero.player.mana,1);
  active[0]!.grantSkillPoint!();
  assert.equal(hero.skillPoints,1);
});

test('living deployed members receive experience and a scroll restores ten percent of both resources',()=>{
  const hero=new BattleCharacter('dark-knight',stats,items);
  const party=new PartyRoster(hero,stats,items,catalog,()=>{});
  hero.bag.add('mercenary-emblem-priest');
  const member=party.recruit(hero.bag.entries.find(entry=>entry.item==='mercenary-emblem-priest')!.id,()=>0).member;
  party.deployFirstAvailable(member.id);
  member.setHealth(0);
  assert.equal(party.switchControl(member.id),false);
  const before=member.player.experience;
  party.addExperience(25);
  assert.equal(member.player.experience,before);
  hero.bag.add('resurrection-scroll');
  const scroll=hero.bag.entries.find(entry=>entry.item==='resurrection-scroll')!;
  assert.equal(party.revive(member.id,scroll.id).kind,'revive');
  assert.equal(member.player.health,Math.floor(member.player.maxHealth*.1));
  assert.equal(member.player.mana,Math.floor(member.player.maxMana*.1));
  assert.equal(hero.bag.count('resurrection-scroll'),0);
  party.addExperience(25);
  assert.ok(member.player.experience>before);
});

test('story companions use authored join and leave without inventing an event in the current campaign',()=>{
  const campaign=read<Campaign>('campaign');
  // 剧情入队／离队引用的是 `companions.json` 里定义过的伙伴：原版 `0x12`/`0x20` 带的是 NPCINFOBASE 号，
  // 生成时按 companion-sources 换成复刻的伙伴键（findings 130），不能凭空写一个不存在的键。
  const referenced=new Set<string>();
  for(const script of Object.values(campaign.scripts))
    for(const node of script.nodes)
      for(const command of node.commands)
        if(command.type==='party-join'||command.type==='party-leave') referenced.add(command.companion);
  for(const id of referenced) assert.ok(catalog.definitions[id],`剧情引用了未定义的伙伴 ${id}`);
  const original=Object.values(catalog.definitions)[0];
  const story:CompanionCatalog={...catalog,definitions:{...catalog.definitions,
    'story-example':{...original,id:'story-example',source:'story'}}};
  const hero=new BattleCharacter('dark-knight',stats,items);
  const party=new PartyRoster(hero,stats,items,story,()=>{});
  const member=party.joinStory('story-example');
  assert.equal(party.joinStory('story-example'),member);
  assert.ok(party.activeIds.includes(member.id));
  const startingItems=Object.values(items.startingEquipment[member.definition.classId]!),
    looseAtJoin=startingItems.map(item=>party.bag.count(item)),
    wornBeforeLeave=party.bag.equipmentFor(member.id);
  assert.equal(party.leaveStory('story-example'),true);
  assert.equal(party.get(member.id),undefined);
  party.joinStory('story-example');
  assert.deepEqual(startingItems.map(item=>party.bag.count(item)),looseAtJoin,'归队后背包里不额外留一套初始装备');
  assert.deepEqual(party.bag.equipmentFor(member.id),wornBeforeLeave,'归队穿回同一批装备实例，没有重新生成');
  assert.equal(party.leaveStory('story-example'),true);
  const checkpoint=party.bag.captureState(),
    hero2=new BattleCharacter('dark-knight',stats,items),party2=new PartyRoster(hero2,stats,items,story,()=>{});
  party2.bag.restoreState(checkpoint);
  const rejoined=party2.joinStory('story-example');
  assert.deepEqual(party2.bag.equipmentFor(rejoined.id),wornBeforeLeave,'读档后归队仍复用原装备实例');
});

test('story companions join the roster as reserves when both active slots are full',()=>{
  const {party}=setup();
  party.bag.add('mercenary-emblem-black-knight');
  const first=party.recruit(party.bag.entries.find(entry=>entry.item==='mercenary-emblem-black-knight')!.id,()=>0).member;
  party.deployFirstAvailable(first.id);
  party.bag.add('mercenary-emblem-black-knight');
  const second=party.recruit(party.bag.entries.find(entry=>entry.item==='mercenary-emblem-black-knight')!.id,()=>0).member;
  party.deployFirstAvailable(second.id);
  assert.deepEqual(party.activeIds,['player',first.id,second.id]);
  const story=party.joinStory('mercenary-portia');
  assert.deepEqual(party.activeIds,['player',first.id,second.id],'剧情伙伴不挤掉已上阵的佣兵');
  assert.equal(party.get(story.id),story);
  assert.ok(party.snapshot().reserves.includes(story.id),'剧情伙伴留在候补名册');
  assert.equal(party.joinStory('mercenary-portia'),story,'重复加入返回同一个伙伴');
  assert.equal(party.leaveStory('mercenary-portia'),true);
});

test('enemy health scales with deployed party size and survives a map reload',()=>{
  const campaign=read<Campaign>('campaign'),map=JSON.parse(readFileSync(new URL('../public/content/maps/shadow-forest-west.json',import.meta.url),'utf8')) as WorldMap;
  const battle=read<BattleCatalog>('battle'),hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battle,stats,catalog);
  const roster=new WorldEnemyRoster(session,map,[]),placed=roster.enemies[0];
  const definition=battle.enemies.find(enemy=>enemy.id===placed.enemyId)!;
  const original=roster.enemySnapshot(placed.key,definition,hero.level)!;
  roster.setEnemyHealth(placed.key,Math.floor(original.maxHealth/2),definition);
  session.bag.add('mercenary-emblem-priest');
  const recruit=session.party!.recruit(session.bag.entries.find(entry=>entry.item==='mercenary-emblem-priest')!.id,()=>0).member;
  session.party!.deployFirstAvailable(recruit.id);
  roster.setPartySize(session.party!.activeSize,battle.enemies);
  const scaled=roster.enemySnapshot(placed.key,definition,hero.level)!;
  assert.equal(scaled.partySize,2);
  assert.ok(Math.abs(scaled.health/scaled.maxHealth-.5)<.02);
  const revisited=new WorldEnemyRoster(session,map,[]).enemySnapshot(placed.key,definition,hero.level)!;
  assert.equal(revisited.health,scaled.health);
  assert.equal(revisited.maxHealth,scaled.maxHealth);
});

test('active revision follows deployed ids and order while activeIds stays frozen and cached',()=>{
  const {party}=setup(),first=recruit(party),second=recruit(party);
  const initial=party.activeRevision,deployed=party.activeIds;
  assert.deepEqual(deployed,['player']);
  assert.equal(party.activeIds,deployed,'版本不变时复用同一份数组');
  assert.ok(Object.isFrozen(deployed),'共享数组只读');
  party.deployFirstAvailable(first.id);
  assert.ok(party.activeRevision>initial,'上阵推进版本');
  assert.notEqual(party.activeIds,deployed);
  assert.deepEqual(party.activeIds,['player',first.id]);
  const afterFirstDeploy=party.activeRevision;
  party.deployFirstAvailable(second.id);
  assert.ok(party.activeRevision>afterFirstDeploy);
  assert.deepEqual(party.activeIds,['player',first.id,second.id]);
  const beforeSwap=party.activeRevision;
  party.deploy(second.id,1);
  assert.ok(party.activeRevision>beforeSwap,'交换上阵顺序也推进版本');
  assert.deepEqual(party.activeIds,['player',second.id,first.id]);
  const beforeReserve=party.activeRevision;
  party.reserve(second.id);
  assert.ok(party.activeRevision>beforeReserve,'退到候补推进版本');
  assert.deepEqual(party.activeIds,['player',first.id]);
  party.deployFirstAvailable(second.id);
  const beforeRemove=party.activeRevision;
  party.reserve(second.id);party.dismiss(second.id);
  assert.ok(party.activeRevision>beforeRemove,'离队推进版本');
  const state=party.captureState();const beforeRestore=party.activeRevision;
  party.restoreState(state);
  assert.ok(party.activeRevision>beforeRestore,'读档整份恢复推进版本');
  assert.deepEqual(party.activeIds,['player',first.id]);
});

function setup(){const hero=new BattleCharacter('dark-knight',stats,items);return {hero,party:new PartyRoster(hero,stats,items,catalog,()=>{})};}
function recruit(party:PartyRoster,item='mercenary-emblem-black-knight',random=()=>0){
  party.bag.add(item);return party.recruit(party.bag.entries.find(entry=>entry.item===item)!.id,random).member;
}
test('a companion panel is reused until the bag revision or level changes',()=>{
  const {party}=setup(),member=recruit(party);
  const first=member.panel;
  assert.equal(member.panel,first,'同一背包版本直接复用');
  party.bag.add('healing-potion-s');
  assert.notEqual(member.panel,first,'背包变化后重新计算');
});

test('companion previewGemChange recalculates the equipped panel without mutating the bag',()=>{
  const {hero,party}=setup(),member=recruit(party);
  const weaponId=hero.bag.equipmentFor(member.id)['main-hand']!;
  assert.ok(weaponId,'伙伴有初始武器');
  const before=member.panel,revision=party.bag.revision;
  const preview=member.previewGemChange(weaponId,[{stat:'strength',value:10}]);
  assert.ok(preview);
  assert.equal(preview!.attributes.strength,before.attributes.strength+10);
  assert.equal(party.bag.revision,revision,'预览不写背包');
  assert.deepEqual(member.panel,before,'预览不改变当前面板');
});
test('all eighteen roster slots open and capacity failures preserve the emblem',()=>{
  const {party}=setup();const members=Array.from({length:18},()=>recruit(party));
  assert.deepEqual(party.snapshot().rosterSlots,members.map(member=>member.id));
  party.bag.add('mercenary-emblem-black-knight');const emblem=party.bag.entries.find(entry=>entry.item==='mercenary-emblem-black-knight')!;
  assert.throws(()=>party.recruit(emblem.id,()=>0),/名册已满/);
  assert.equal(party.bag.count('mercenary-emblem-black-knight'),1);
  party.dismiss(members[4].id);const replacement=party.recruit(emblem.id,()=>0).member;
  assert.equal(party.snapshot().rosterSlots[4],replacement.id);
});
test('recruitment keeps native quality and generated differences while skills start unallocated',()=>{
  const {party}=setup();const common=recruit(party),trained=recruit(party,'mercenary-emblem-black-knight',()=>.99),rare=recruit(party,'hero-emblem');
  assert.equal(common.definition.quality,0);assert.equal(trained.definition.quality,1);assert.equal(rare.definition.quality,2);
  assert.equal(common.generated.baseAttributes.strength,10);assert.notDeepEqual(common.generated.baseAttributes,stats.classes['dark-knight']);
  assert.equal(common.snapshot().skillLevels['dark-strike'],0);assert.equal(common.snapshot().skillLevels['firestorm']??0,0);
  assert.ok(Object.keys(common.generated.skillCaps).length<15);assert.equal(rare.generated.groupSkills.length,2);
  common.skills.updateLevel(32);assert.equal(common.skills.skillLevels()['dark-strike'],0);assert.equal(common.skills.points(),31);
  common.skills.updateLevel(33);assert.equal(common.skills.skillLevels()['dark-strike'],0);assert.equal(common.skills.points(),32);
  common.skills.updateLevel(105);assert.equal(common.skills.skillLevels()['dark-strike'],0);assert.equal(common.skills.points(),104);
  const battle=read<BattleCatalog>('battle'),draft=common.skills.draft(battle,common.classId);
  draft.levels['firestorm']=9;assert.throws(()=>common.skills.save(battle,common.classId,draft),/等级/);
});
test('reserve experience and group skills apply without deployment, duplicates do not stack',()=>{
  const {party}=setup();const first=recruit(party),second=recruit(party);
  assert.equal(party.groupModifiers()['low-health-resistance'],100);
  party.addExperience(25);assert.equal(first.player.experience,25);assert.equal(second.player.experience,25);
  party.dismiss(first.id);assert.equal(party.groupModifiers()['low-health-resistance'],100);
  party.dismiss(second.id);assert.equal(party.groupModifiers()['low-health-resistance'],undefined);
});
test('倒地的后备佣兵分到经验并升级后，生命仍然为零',()=>{
  const {party}=setup();
  const member=recruit(party);
  const level=member.level;
  member.setHealth(0);
  assert.equal(party.activeIds.includes(member.id),false);
  party.addExperience(stats.experience[level-1]!);
  assert.equal(member.level,level+1);
  assert.equal(member.player.experience,0);
  assert.equal(member.player.health,0);
});
test('follow slots are reranked around the controlled member',()=>{
  const {party}=setup(),first=recruit(party),second=recruit(party);
  party.deployFirstAvailable(first.id);party.deployFirstAvailable(second.id);
  assert.deepEqual(party.activeIds,['player',first.id,second.id]);
  const sides=(leader:string)=>{
    const result:Record<string,0|1|undefined>={};
    for(const member of party.activeIds)if(member!==leader)result[member]=party.followSlotOf(leader,member);
    return result;
  };
  assert.deepEqual(sides('player'),{[first.id]:0,[second.id]:1});
  assert.deepEqual(sides(first.id),{player:0,[second.id]:1});
  assert.deepEqual(sides(second.id),{player:0,[first.id]:1});
  assert.equal(party.followSlotOf('player','player'),undefined);
});
test('deployment refuses implicit replacement and death selects the next living slot cyclically',()=>{
  const {hero,party}=setup();const first=recruit(party),second=recruit(party),third=recruit(party);
  party.deployFirstAvailable(first.id);party.deployFirstAvailable(second.id);
  assert.throws(()=>party.deployFirstAvailable(third.id),/已满/);assert.throws(()=>party.deploy(third.id,1),/已占用/);
  party.switchControl(first.id);first.setHealth(0);assert.equal(party.onDefeat(first.id),false);assert.equal(party.controlledId,second.id);
  assert.throws(()=>party.reserve(first.id),/阵亡/);second.setHealth(0);party.onDefeat(second.id);assert.equal(party.controlledId,'player');
  assert.deepEqual(party.snapshot().living,['player']);
  hero.setHealth(0);assert.equal(party.onDefeat('player'),true);assert.deepEqual(party.snapshot().living,[]);
});
test('revive scrolls need a living member and restore one fallen companion',()=>{
  const {hero,party}=setup();const first=recruit(party);party.deployFirstAvailable(first.id);
  party.bag.add('improved-resurrection-scroll',2);
  const scroll=()=>party.bag.entries.find(entry=>entry.item==='improved-resurrection-scroll')!;
  first.setHealth(0);
  party.revive(first.id,scroll().id);
  assert.equal(first.player.health,first.player.maxHealth);
  assert.equal(first.player.mana,first.player.maxMana);
  assert.equal(party.bag.count('improved-resurrection-scroll'),1);
  hero.setHealth(0);first.setHealth(0);
  assert.throws(()=>party.revive('player',scroll().id),/返回检查点/);
  assert.equal(party.bag.count('improved-resurrection-scroll'),1,'全灭时复活卷轴不消耗');
});

test('a restored combat maximum does not grant its resource increase twice',()=>{
  const {party}=setup(),member=recruit(party);const maxHealth=member.player.maxHealth+500;
  member.setCombatResourceLimits(maxHealth,400);member.setHealth(maxHealth-20);
  const state=party.captureState();party.restoreState(state);
  const restored=party.get(member.id)!;restored.setCombatResourceLimits(maxHealth,400);
  assert.equal(restored.player.health,maxHealth-20);assert.equal(restored.player.maxHealth,maxHealth);
});
test('skill usage frequency survives a checkpoint',()=>{
  const {party}=setup(),member=recruit(party);
  party.setAiFrequency('player','dark-strike',0);party.setAiFrequency(member.id,'dark-strike',2);
  const state=party.captureState();party.restoreState(state);
  assert.equal(party.aiFrequency('player').get('dark-strike'),0);
  assert.equal(party.aiFrequency(member.id).get('dark-strike'),2);
  assert.throws(()=>party.setAiFrequency(member.id,'dark-strike',3),/技能频率/);
});
test('companion resource projections and single-capacity reads preserve the other resource',()=>{
  const {party}=setup(),member=recruit(party),base=member.player;
  member.setHealth(base.maxHealth-100);member.spendMana(-40);
  member.setCombatResourceLimits(base.maxHealth+300,base.maxMana);
  assert.deepEqual([member.player.health,member.player.mana],[base.maxHealth-100,base.maxMana+40]);
  member.setHealth(base.maxHealth+300);member.setCombatResourceLimits(base.maxHealth,base.maxMana);
  assert.equal(member.player.health,base.maxHealth+300);
  member.setMana(20);assert.equal(member.player.health,base.maxHealth+300);
  member.spendMana(-300);member.setCombatResourceCapacity('maxHealth',base.maxHealth);
  assert.deepEqual([member.player.health,member.player.mana],[base.maxHealth,320]);
  member.setCombatResourceCapacity('maxMana',base.maxMana);assert.equal(member.player.mana,base.maxMana);
  member.setCombatResourceCapacity('maxHealth',0);
  assert.deepEqual([member.player.maxHealth,member.player.health],[0,0]);
  member.setCombatResourceLimits(base.maxHealth,base.maxMana);assert.equal(member.player.health,0);
  member.setHealth(25);assert.equal(member.player.health,25);
});
test('an invalid random source leaves recruitment inventory and roster untouched',()=>{
  const {party}=setup();party.bag.add('hero-emblem');const id=party.bag.entries.find(entry=>entry.item==='hero-emblem')!.id;
  assert.throws(()=>party.recruit(id,()=>1),/随机值/);
  assert.equal(party.bag.count('hero-emblem'),1);assert.equal(party.snapshot().members.length,0);
});

test('adjacentLivingMember cycles forward and backward, wraps, and tolerates a missing current',()=>{
  const ids=['player','a','b'];
  assert.equal(adjacentLivingMember(ids,'player',1),'a');
  assert.equal(adjacentLivingMember(ids,'b',1),'player');
  assert.equal(adjacentLivingMember(ids,'player',-1),'b');
  assert.equal(adjacentLivingMember(ids,'a',-1),'player');
  assert.equal(adjacentLivingMember(['player'],'player',1),'player');
  assert.equal(adjacentLivingMember([],'player',1),undefined);
  assert.equal(adjacentLivingMember(ids,'dead',1),'player');
  assert.equal(adjacentLivingMember(ids,'dead',-1),'b');
});

test('a failed recruitment rolls the roster, emblem and quest fact back in one step',()=>{
  const campaign=read<Campaign>('campaign'),battle=read<BattleCatalog>('battle');
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battle,stats,catalog);
  hero.bag.add('mercenary-emblem-priest');
  const emblem=hero.bag.entries.find(entry=>entry.item==='mercenary-emblem-priest')!;
  const before=session.captureState();
  let updates=0;session.subscribe(()=>updates++);
  const record=session.recordQuestFact;
  session.recordQuestFact=()=>{throw new Error('注入失败');};
  try{assert.throws(()=>session.party!.recruit(emblem.id,()=>0),/注入失败/);}
  finally{session.recordQuestFact=record;}
  assert.deepEqual(session.captureState(),before,'名册、徽章和任务事实全部回滚');
  assert.equal(updates,0,'中间状态不通知界面');
});

test('mercenary earns five points per level, saves allocation and resets old growth',()=>{
  const {party}=setup(),member=recruit(party);
  const initial=member.panel.attributes.strength;
  member.addExperience(stats.experience[member.level-1]!);
  assert.equal(member.statPoints,5);
  member.commitAllocation({strength:3,dexterity:0,vitality:0,intelligence:0,mentality:0});
  assert.equal(member.statPoints,2);
  assert.equal(member.panel.attributes.strength,initial+3);
  const state=party.captureState();party.restoreState(state);
  const restored=party.get(member.id)!;
  assert.equal(restored.statPoints,2);
  assert.equal(restored.panel.attributes.strength,initial+3);
  restored.resetAttributes();assert.equal(restored.statPoints,(restored.level-1)*5);
  assert.equal(restored.panel.attributes.strength,initial);
});

test('legacy mercenary keeps automatic growth until reset and earns points on later levels',()=>{
  const {party}=setup(),member=recruit(party);member.addExperience(stats.experience[member.level-1]!);
  const state=party.captureState(),entry=state.members.find(value=>value.id===member.id)!;
  delete entry.allocationBaseLevel;delete entry.allocation;
  party.restoreState(state);const restored=party.get(member.id)!;
  const oldLevel=restored.level,oldAttributes={...restored.panel.attributes};
  assert.equal(restored.statPoints,0);
  restored.addExperience(stats.experience[oldLevel-1]!);
  assert.deepEqual(restored.panel.attributes,oldAttributes);assert.equal(restored.statPoints,5);
  restored.resetAttributes();assert.equal(restored.statPoints,(restored.level-1)*5);
});


test('mercenary skill books affect only the selected member and survive level recalculation and restore',()=>{
  const campaign=read<Campaign>('campaign'),battle=read<BattleCatalog>('battle');
  const hero=new BattleCharacter('dark-knight',stats,items);
  const session=new Session(campaign,undefined,undefined,items,hero,battle,stats,catalog),party=session.party!;
  const member=recruit(party,'mercenary-emblem-assassin'),other=recruit(party,'mercenary-emblem-assassin');
  const skill=Object.keys(member.generated.skillCaps)[0]!,cap=member.generated.skillCaps[skill];
  hero.bag.add('skillbook',9);
  const book=hero.bag.entries.find(entry=>entry.item==='skillbook')!;
  assert.throws(()=>hero.bag.use(book.id,undefined,skill,Math.random,member.id),/技能达到/);
  assert.equal(hero.bag.count('skillbook'),9);
  member.addExperience(Number.MAX_SAFE_INTEGER);
  while(member.skills.level(skill)<cap)member.skills.learn(skill);
  assert.equal(member.skills.skillLevels()[skill],cap);
  const otherBefore=other.skills.skillLevels()[skill]??0,heroBefore=session.skills.draft(battle,hero.classId);
  for(let rank=cap;rank<8;rank++){
    hero.bag.use(book.id,undefined,skill,Math.random,member.id);
    assert.equal(member.skills.skillLevels()[skill],rank+1);
  }
  assert.throws(()=>hero.bag.use(book.id,undefined,skill,Math.random,member.id),/最高等级/);
  assert.equal(other.skills.skillLevels()[skill]??0,otherBefore);
  assert.deepEqual(session.skills.draft(battle,hero.classId),heroBefore);
  member.skills.updateLevel(member.level);
  assert.equal(member.skills.skillLevels()[skill],8);
  const saved=party.captureState();party.restoreState(saved);
  assert.equal(party.get(member.id)!.skills.skillLevels()[skill],8);
});

test('rejoining a story companion keeps a retired weapon that another owner is wearing',()=>{
  const hero=new BattleCharacter('dark-knight',stats,items),party=new PartyRoster(hero,stats,items,catalog,()=>{});
  const member=party.joinStory('mercenary-portia'),retiredId=party.bag.equipmentFor(member.id)['main-hand']!;
  assert.ok(retiredId);
  assert.equal(party.leaveStory('mercenary-portia'),true);
  party.bag.equip(retiredId,'main-hand','companion-elsewhere','warlock',1);
  const rejoined=party.joinStory('mercenary-portia');
  assert.equal(party.bag.equipmentFor('companion-elsewhere')['main-hand'],retiredId,'旧武器仍穿在别人身上');
  assert.notEqual(party.bag.equipmentFor(rejoined.id)['main-hand'],retiredId,'波蒂亚不抢别人身上的旧武器');
  assert.equal(party.bag.equipmentItems(party.bag.equipmentFor(rejoined.id))['main-hand'],'basic-staff','波蒂亚拿本职业初始装备');
  assert.ok(party.activeIds.includes(rejoined.id),'重逢入队成功');
});

test('rejoining a story companion never destroys an over-level locked weapon left in the bag',()=>{
  const hero=new BattleCharacter('dark-knight',stats,items),party=new PartyRoster(hero,stats,items,catalog,()=>{});
  const member=party.joinStory('mercenary-portia');
  party.bag.add('crystal-orb');
  const orb=party.bag.entries.find(entry=>entry.item==='crystal-orb')!;
  party.bag.applyChaos(orb.id,{tier:'chaos',valuePercent:100,levelOffset:-3},party.bag.revision);
  party.bag.equip(orb.id,'main-hand',member.id,'warlock',member.level);
  assert.equal(party.bag.equipmentFor(member.id)['main-hand'],orb.id);
  assert.equal(party.leaveStory('mercenary-portia'),true);
  const purifier=Object.entries(items.items).find(([,item])=>item.use?.kind==='purify')![0];
  party.bag.add(purifier);
  party.bag.use(party.bag.entries.find(entry=>entry.item===purifier)!.id,orb.id);
  party.bag.setLocked(orb.id,true);
  const before=party.bag.get(orb.id)!;
  assert.match(party.bag.equipProblem(orb.id,'main-hand',member.id,'warlock',member.level)??'',/需要等级/,'旧武器已超等级');
  const rejoined=party.joinStory('mercenary-portia'),after=party.bag.get(orb.id);
  assert.ok(after,'上锁旧武器仍保留');
  assert.equal(after!.locked,true);
  assert.equal(after!.enhancement,before.enhancement);
  assert.ok(after!.numbers,'装备数值未被清空');
  assert.equal(party.bag.equipmentItems(party.bag.equipmentFor(rejoined.id))['main-hand'],'basic-staff');
});

test('reserving a deployed companion clears the combat resource snapshot before allocation changes',()=>{
  const {party}=setup(),member=recruit(party);
  party.deployFirstAvailable(member.id);
  member.setCombatResourceLimits(member.panel.maxHealth+800,member.panel.maxMana+400);
  assert.equal(member.player.maxHealth,member.panel.maxHealth+800);
  party.reserve(member.id);
  assert.equal(member.player.maxHealth,member.panel.maxHealth,'候补上限不再读战斗快照');
  assert.equal(member.player.maxMana,member.panel.maxMana);
  assert.equal(member.captureState().combatResourceLimits,null,'临时 Buff 上限不写进候补存档');
  member.addExperience(Number.MAX_SAFE_INTEGER);
  const before=member.player.maxHealth;
  member.commitAllocation({strength:0,dexterity:0,vitality:10,intelligence:0,mentality:0});
  assert.ok(member.player.maxHealth>before,'候补加点后血上限立即更新');
  const saved=party.captureState();party.restoreState(saved);
  assert.equal(party.get(member.id)!.captureState().combatResourceLimits,null,'读档后仍是干净面板');
});

test('unsocketing a vitality gem trims a reserve companion current health to the new maximum',()=>{
  const {party}=setup(),member=recruit(party),weapon=party.bag.equipmentFor(member.id)['main-hand']!;
  party.bag.add('novice-jewel');
  const gem=party.bag.entries.find(entry=>entry.item==='novice-jewel')!;
  const state=party.bag.captureState();
  state.instances.find(entry=>entry.id===gem.id)!.numbers!.modifiers=[{stat:'vitality',value:100}];
  state.instances.find(entry=>entry.id===weapon)!.numbers!.sockets=1;
  party.bag.restoreState(state);
  party.bag.use(gem.id,weapon);
  member.recover();
  const boosted=member.player.maxHealth;
  assert.equal(member.player.health,boosted);
  party.bag.unsocket(weapon,0);
  assert.ok(member.player.maxHealth<boosted,'拆掉体力宝石后上限下降');
  assert.ok(member.player.health<=member.player.maxHealth,'拆宝石后当前血不超过上限');
  assert.equal(member.player.health,member.player.maxHealth,'满血状态裁到新上限');
});

function purifiedChaosSword(party:PartyRoster):ItemInstance{
  party.bag.add('longsword');
  const sword=party.bag.entries.find(entry=>entry.item==='longsword')!;
  party.bag.applyChaos(sword.id,{tier:'chaos',valuePercent:100,levelOffset:-2},party.bag.revision);
  return sword;
}
function purifyStone(party:PartyRoster):ItemInstance{
  const item=Object.entries(items.items).find(([,definition])=>definition.use?.kind==='purify')![0];
  party.bag.add(item);
  return party.bag.entries.find(entry=>entry.item===item)!;
}

test('purifying an equipped chaos item is refused when it would exceed the wearer level',()=>{
  const {party}=setup(),sword=purifiedChaosSword(party);
  party.bag.equip(sword.id,'main-hand');
  const stone=purifyStone(party);
  assert.equal(party.bag.applicationProblem(stone.id,sword.id),'purify-equipped-level');
  assert.throws(()=>party.bag.use(stone.id,sword.id),/请先卸下装备/);
  assert.equal(party.bag.count(stone.item),1,'净化石不扣');
  assert.ok(party.bag.get(sword.id)!.numbers!.chaos,'混沌属性保留');
});

test('purifying an equipped locked chaos item is refused for a reserve companion',()=>{
  const {party}=setup(),member=recruit(party),sword=purifiedChaosSword(party);
  party.bag.setLocked(sword.id,true);
  party.bag.equip(sword.id,'main-hand',member.id,member.classId,member.level);
  const stone=purifyStone(party);
  assert.equal(party.bag.applicationProblem(stone.id,sword.id),'purify-equipped-level');
  assert.throws(()=>party.bag.use(stone.id,sword.id),/请先卸下装备/);
  assert.equal(party.bag.count(stone.item),1);
  assert.ok(party.bag.get(sword.id)!.numbers!.chaos);
});

test('purifying an equipped chaos item succeeds when the wearer level meets the purified requirement',()=>{
  const {hero,party}=setup();
  hero.addExperience(29055);
  assert.equal(hero.level,3);
  const sword=purifiedChaosSword(party),stone=purifyStone(party);
  party.bag.equip(sword.id,'main-hand');
  assert.equal(party.bag.applicationProblem(stone.id,sword.id),undefined);
  party.bag.use(stone.id,sword.id);
  assert.equal(party.bag.count(stone.item),0);
  assert.equal(party.bag.get(sword.id)!.numbers!.chaos,undefined,'混沌属性已净化');
});
