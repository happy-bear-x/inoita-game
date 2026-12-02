import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { skillClips } from '../src/domain/skill-action.ts';
import { choosePartyAction } from '../src/domain/party-tactics.ts';
import type { PartyPort } from '../src/domain/party-ai.ts';
import { CombatCooldownStore } from '../src/domain/combat-cooldowns.ts';
import { CombatController, type Combatant } from '../src/domain/combat.ts';
import type { BattleCatalog } from '../src/domain/battle.ts';
import type { CompanionCatalog } from '../src/domain/party.ts';

const read=(name:string)=>JSON.parse(readFileSync(new URL('../public/content/'+name+'.json',import.meta.url),'utf8'));
const battle:BattleCatalog=read('battle'), companions:CompanionCatalog=read('companions');
const character=(id:string,team:string,x:number):Combatant=>({id,team,position:{x,y:80},bounds:{x:-8,y:-8,width:16,height:16}});
function fixture(...ids:string[]){
  const actor=character('mercenary','party',0), ally=character('leader','party',56);
  const enemy=character('enemy','enemy',48), second=character('second','enemy',780);
  const people=[actor,ally,enemy,second], vitals=new Map<string,{health:number;maxHealth:number;mana:number;maxMana:number}>();
  for(const person of [actor,ally])vitals.set(person.id,{health:100,maxHealth:100,mana:1000,maxMana:1000});
  const attackers=new Map<string,string>(),buffs=new Set<string>(), bosses=new Set<string>(),summons:Combatant[]=[];
  const skills=ids.map(id=>({id,name:id,clips:skillClips(id),level:1,frequency:1,manaCost:battle.skills[id].ranks[0].manaCost,action:battle.skills[id].action!}));
  const slots=()=>[actor,ally].map(actor=>({actor,hasDisplay:true,active:(vitals.get(actor.id)?.health??0)>0}));
  const port={
    skills:()=>skills,skillUses:(id:string)=>companions.autoSkills[id].uses,actor:(id:string)=>people.find(p=>p.id===id),
    targetOf:(id:string)=>attackers.get(id),attacking:(id:string)=>attackers.has(id),
    candidates:()=>people,attackRange:()=>11,partySlots:slots,
    healCandidates:()=>slots().map(slot=>({...slot,score:vitals.get(slot.actor.id)!.health})),
    isBoss:(id:string)=>bosses.has(id),ownedSummons:()=>summons,hasBuff:(id:string,buff:string)=>buffs.has(id+':'+buff),
    canSpendMana:(cost:number)=>vitals.get(actor.id)!.mana>=cost,vitals:(id:string)=>vitals.get(id)
  } satisfies Parameters<typeof choosePartyAction>[2];
  const choose=()=>choosePartyAction(actor,enemy,port,{skillReady:()=>true,canSelectSkill:()=>true});
  const skill=()=>{const action=choose();return action&&'skill' in action?action.skill.id:undefined;};
  return {actor,ally,enemy,second,vitals,attackers,buffs,bosses,summons,skills,port,choose,skill};
}

test('one ordinary target, a pack and an isolated boss favour different hunter actions',()=>{
  const h=fixture('rampage','multiple-shot');
  assert.equal(h.skill(),undefined);
  h.second.position.x=64;h.attackers.set('second','leader');
  assert.equal(h.skill(),'rampage');
  h.second.position.x=780;h.bosses.add('enemy');
  assert.equal(h.skill(),'multiple-shot');
  h.bosses.clear();h.skills[1].frequency=2;
  assert.equal(h.skill(),'multiple-shot');
  h.skills[1].frequency=0;
  assert.equal(h.skill(),undefined);
});

test('a warrior disarms an attacker at full party health; self block protects only its caster',()=>{
  const h=fixture('weapon-hitback','blade-deflection');
  h.enemy.position.x=32;h.attackers.set('enemy','leader');
  assert.equal(h.skill(),'weapon-hitback');
  h.attackers.set('enemy','mercenary');
  assert.equal(h.skill(),'blade-deflection');
  h.buffs.add('mercenary:blade-deflection');
  assert.equal(h.skill(),'weapon-hitback');
  h.buffs.add('enemy:weapon-hitback');
  assert.equal(h.skill(),undefined);
});

test('holy flash heals a group in one action; recovery plans a short rescue just outside true healing reach',()=>{
  const h=fixture('prayer-of-recovery','blinding-flash');
  h.vitals.get('leader')!.health=15;h.vitals.get('mercenary')!.health=25;
  assert.equal(h.skill(),'blinding-flash');
  h.vitals.get('mercenary')!.health=100;
  h.skills[1].frequency=0;h.ally.position.x=112;
  const action=h.choose();assert.ok(action&&'rescue' in action);
  assert.equal(action.rescue.id,'leader');assert.equal(action.range,11);
  // 正式治疗候选的取整边界；加成作用在选择治疗对象的范围上。
  const bonus:Pick<PartyPort,'rangeBonusUnits'>={rangeBonusUnits:()=>4};
  Object.assign(h.port,bonus);
  assert.equal(h.skill(),'prayer-of-recovery');
});

test('ordinary attacks preserve enough mana for recovery and release that reserve against a boss',()=>{
  const h=fixture('prayer-of-recovery','multiple-shot');
  h.skills[1].frequency=2;
  h.vitals.get('mercenary')!.mana=h.skills[1].manaCost;
  assert.equal(h.skill(),undefined);
  h.bosses.add('enemy');assert.equal(h.skill(),'multiple-shot');
  h.vitals.get('mercenary')!.mana=0;
  assert.equal(h.skill(),undefined);
});

test('self buffs and summons start only in usable range, even on high frequency with a focused boss',()=>{
  for(const id of ['molten-armor','beast-companion']){
    const h=fixture(id);h.skills[0].frequency=2;h.bosses.add('enemy');
    h.enemy.position.x=400;
    assert.equal(h.skill(),undefined);
    h.enemy.position.x=48;h.attackers.set('enemy','mercenary');
    assert.equal(h.skill(),id);
    h.summons.push(character('hound','party',32));h.buffs.add('mercenary:molten-armor');
    assert.equal(h.skill(),undefined);
  }
});

test('recovering mana by spending health and refreshing regeneration have observable beneficiaries',()=>{
  const mana=fixture('pain-overture');mana.skills[0].frequency=2;
  assert.equal(mana.skill(),undefined);
  mana.vitals.get('mercenary')!.mana=100;assert.equal(mana.skill(),'pain-overture');
  mana.vitals.get('mercenary')!.health=20;assert.equal(mana.skill(),undefined);
  const hot=fixture('light-command');
  hot.vitals.get('leader')!.health=40;assert.equal(hot.skill(),'light-command');
  hot.enemy.position.x=400;hot.skills[0].frequency=2;hot.vitals.get('leader')!.health=20;
  assert.equal(hot.skill(),undefined,'持续增益即使在高频档也等交战进入有效距离');
  hot.enemy.position.x=48;assert.equal(hot.skill(),'light-command');
  hot.buffs.add('leader:light-command');assert.equal(hot.skill(),undefined);
});

test('light command evaluates engagement within its own healing radius',()=>{
  const h=fixture('light-command');
  h.port.attackRange=()=>4;
  h.attackers.set(h.enemy.id,h.ally.id);
  h.vitals.get(h.ally.id)!.health=30;
  h.enemy.position.x=48;
  assert.equal(h.skill(),'light-command');
  h.enemy.position.x=96;
  assert.equal(h.skill(),undefined);
});

test('ambush waits for a basic shot even when rampage reaches the enemy',()=>{
  const h=fixture('ambush','rampage');
  h.port.attackRange=()=>12;
  h.skills[0].frequency=2;
  h.enemy.position.x=112;
  h.attackers.set('enemy','leader');
  assert.equal(h.skill(),undefined);
  h.enemy.position.x=96;
  assert.equal(h.skill(),'ambush');
});

for(const id of ['shield-bash','dark-attack']){
  test(id+' rates enemies from the reachable landing point',()=>{
    const h=fixture(id);
    h.skills[0].action=battle.skills[id].companion!.action!;
    h.skills[0].frequency=2;
    h.actor.position.x=320;
    h.enemy.position.x=392;
    h.enemy.facing='west';
    h.bosses.add(h.enemy.id);
    let open=true;
    Object.assign(h.port,{canPlaceBody:()=>open});
    assert.equal(h.skill(),id);
    open=false;
    assert.equal(h.skill(),undefined);
  });
}

test('close shield bash rates the enemies actually hit after returning from its lunge',()=>{
  for(const extraX of [368,360]){
    const h=fixture('shield-bash');
    h.skills[0].action=battle.skills['shield-bash'].companion!.action!;
    h.actor.position.x=320; h.enemy.position.x=336; h.second.position.x=extraX;
    const third=character('third','enemy',extraX+4);
    h.port.candidates().push(third);
    for(const enemy of [h.second,third])h.attackers.set(enemy.id,h.ally.id);
    Object.assign(h.port,{canPlaceBody:()=>true});
    const choice=h.skill();
    const hits:string[]=[];
    let advance: (index:number)=>void = ()=>assert.fail('missing playback');
    const combat=new CombatController(h.actor.id,null,{
      ...h.port,canPlaceBody:()=>true,canStand:()=>true,canSelectSkill:()=>true,
      cooldowns:new CombatCooldownStore(()=>0).forActor(h.actor.id),facing:()=>'east',
      moveToward(){},stop(){},clearEffects(){},relocate:position=>{h.actor.position=position;},
      play:(_action,frame)=>{advance=frame;return ()=>{};},
      frame:(action,index,_contact,ready)=>{
        for(const event of action.skill!.action.events)
          if(event.kind==='units'&&event.frame===index)ready({event,selectedTargetId:h.enemy.id});
      },
      unit:hit=>{if(hit.cueIndex===0)hits.push(hit.targetId);return 'success';}
    });
    assert.equal(combat.request(h.skills[0],h.enemy.id),'started');
    advance(3);
    assert.deepEqual(hits,extraX===368?[h.enemy.id]:[h.enemy.id,h.second.id,third.id]);
    assert.equal(choice,hits.length===1?undefined:'shield-bash');
  }
});

test('monster scream needs an engaged enemy in the summoned creature’s actual shout',()=>{
  const tanks=new Set<string>();
  const h=fixture('monster-s-scream');
  Object.assign(h.port,{isTank:(id:string)=>tanks.has(id)});
  h.skills[0].action=battle.skills['monster-s-scream'].companion!.action!;
  const command=battle.enemies.find(enemy=>enemy.id==='enemy-hell-s-pawn-1')!.commandAction!;
  const pawn={...character('pawn','party',136),commandAction:command.companionAction!};
  h.summons.push(pawn);
  assert.equal(h.skill(),undefined,'88px from the pawn is outside its shout');
  pawn.position.x=120;
  assert.equal(h.skill(),'monster-s-scream','the focused unengaged enemy is within 72px even with isTank wired');

  pawn.position.x=560;
  h.second.position.x=600;
  Object.assign(h.port,{nearbyCandidates:(circles:readonly {x:number;radius:number}[])=>
    h.port.candidates().filter(actor=>circles.some(circle=>Math.abs(circle.x-actor.position.x)<=circle.radius))});
  assert.equal(h.skill(),undefined,'an idle bystander alone does not justify a shout');
  h.attackers.set('second','leader');
  assert.equal(h.skill(),'monster-s-scream','another engaged enemy attacking a non-tank ally triggers a rescue shout');
  tanks.add('leader');
  assert.equal(h.skill(),undefined,'summon shout does not steal an enemy already held by a tank ally');
});

test('AI taunt discipline: non-tanks skip direct taunts, main tank AI uses hybrid skills on bosses/packs, and off-tank AI never steals from tank player',()=>{
  const tanks=new Set<string>();
  const buffs=new Set<string>();
  const h=fixture('shouts-of-threat');
  Object.assign(h.port,{
    isTank:(id:string)=>tanks.has(id),
    hasBuff:(id:string,buff:string)=>buffs.has(`${id}:${buff}`),
  });
  h.enemy.position.x=32;
  h.attackers.set('enemy','leader');

  // 1) 佣兵自身不是坦克职责 -> 不释放自带嘲讽技能
  assert.equal(h.skill(),undefined);

  // 2) 佣兵是副坦，玩家（leader）是主坦且正在扛怪 -> 不抢玩家主坦仇恨
  tanks.add('mercenary');
  tanks.add('leader');
  assert.equal(h.skill(),undefined);

  // 3) 佣兵是主坦，怪正在追击非坦克脆皮玩家（leader） -> 立即交出紧急嘲讽救援
  tanks.delete('leader');
  const chosen=h.choose();
  assert.ok(chosen&&'skill' in chosen);
  assert.equal(chosen.skill.id,'shouts-of-threat');
  assert.equal(chosen.urgent,true);

  // 4) AI 主坦自己已拉稳单个普通小怪且小怪身上已有减速减益 -> 留住嘲讽冷却不空放
  h.attackers.set('enemy','mercenary');
  buffs.add('enemy:shouts-of-threat');
  assert.equal(h.skill(),undefined);

  // 5) AI 黑暗骑士作为全队主坦扛住 Boss（或先手开 Boss） -> 正常释放幻影之剑、诅咒之呐喊与地狱之剑
  for(const skillId of ['phantom-clash','curse-of-screams','sword-of-hell'] as const){
    const dk=fixture(skillId);
    dk.enemy.position.x=32;
    Object.assign(dk.port,{isTank:(id:string)=>id==='mercenary',isBoss:()=>true});
    assert.equal(dk.skill(),skillId,`${skillId} 在主坦先手开 Boss 时正常释放`);
    dk.attackers.set('enemy','mercenary');
    assert.equal(dk.skill(),skillId,`${skillId} 在主坦稳住 Boss 仇恨期间正常释放`);
    Object.assign(dk.port,{isTank:()=>true});
    dk.attackers.set('enemy','leader');
    assert.equal(dk.skill(),undefined,`${skillId} 在玩家主坦扛 Boss 时绝不抢仇恨`);
  }
});
