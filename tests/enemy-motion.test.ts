import {CombatCooldownStore} from '../src/domain/combat-cooldowns.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type Phaser from 'phaser';
import fs from 'node:fs';
import { movementBodyClass } from '../src/rendering/arcade-movement.ts';
import { NavigationWorld, type NavigationActor } from '../src/domain/navigation-world.ts';
import { EnemyController } from '../src/domain/enemy-ai.ts';
import { resolveBasicAttack } from '../src/domain/basic-attack.ts';
import { enemySkills, type BattleCatalog } from '../src/domain/battle.ts';
import type { CollisionMap, Point } from '../src/domain/navigation.ts';

const require=createRequire(import.meta.url);
const World=require('../node_modules/phaser/src/physics/arcade/World.js') as typeof Phaser.Physics.Arcade.World;
const Body=movementBodyClass(require('../node_modules/phaser/src/physics/arcade/Body.js'));
const catalog:BattleCatalog=JSON.parse(fs.readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8'));

test('native wolf chase crosses path points without zero-motion steps at 30, 60 and 120 Hz',()=>{
  const wolf=catalog.enemies.find(e=>e.name==='狼'&&e.basicAttack)!;
  assert.ok(wolf);
  for(const hz of [30,60,120]){
    const scene={sys:{scale:{width:2000,height:500}}} as unknown as Phaser.Scene;
    const world=new World(scene,{gravity:{x:0,y:0},debug:false});
    const navigation=new NavigationWorld({name:'arena',bounds:{x:0,y:0,width:2000,height:500}});
    const object={x:80,y:160,scaleX:1,scaleY:1,angle:0,rotation:0,displayOriginX:0,displayOriginY:0,active:true,
      setPosition(this:Point,x:number,y:number){this.x=x;this.y=y;return this;}} as unknown as Phaser.GameObjects.GameObject&Point;
    const body=new Body(world,object);
    const navActor:NavigationActor={position:()=>body.footPosition(),shape:()=>wolf.actor,enabled:()=>true};
    body.initialize(navigation,navActor);body.setSize(8,8,false).setOffset(-4,-4);body.updateFromGameObject();body.shape(wolf.actor);
    object.body=body;world.add(body);navigation.register(navActor);
    const monster=()=>({id:'enemy',team:'enemy',position:body.footPosition(),bounds:wolf.actor.collision!});
    const player={id:'player',team:'party',position:{x:1500,y:160},bounds:{x:-8,y:-8,width:16,height:16}};
    const speed=wolf.behavior.moveSpeedPxPerSecond;
    const ai=new EnemyController('enemy',{...wolf.behavior,awarenessRangeUnits:1000},resolveBasicAttack(catalog,wolf),{
      cooldowns:new CombatCooldownStore(()=>0).forActor('enemy'),
      actor:id=>id==='enemy'?monster():id==='player'?player:undefined,candidates:()=>[monster(),player],facing:()=> 'east',
      home:()=>({x:80,y:160}),navigationBounds:()=>navigation.bounds,canStand:p=>navigation.canStand(navActor,p),
      followPath:next=>body.walk({next},speed),moveToward:p=>body.toward(p,speed),stop:()=>{body.halt();},
      relocate:()=>{},play:()=>()=>{},frame:()=>{},clearEffects:()=>{},
    });
    let steps=0,zeroSteps=0,previous=body.footPosition().x;
    world.on('worldstep',()=>{body.settleStep();const x=body.footPosition().x;if(ai.snapshot().state==='chasing'){
      steps++;if(Math.abs(x-previous)<.001)zeroSteps++;
    }previous=x;});
    ai.onContact({casterId:'player',targetId:'enemy'});ai.update(60);
    for(let i=1;i<=hz*2;i++){
      world.update(i*1000/hz,1000/hz);world.postUpdate();ai.update(1000/hz);
    }
    assert.ok(steps>=119,`${hz} Hz: ${steps} physics steps`);
    assert.equal(zeroSteps,0,`${hz} Hz: path handoffs must not stop walking`);
    assert.ok(body.footPosition().x-80>speed*1.8,`${hz} Hz: unexpected chase slowdown`);
    ai.dispose();world.destroy();
  }
});

test('berkel dispatch knight boss and black wolf attack in real maps below their skill HP thresholds',()=>{
  for(const scenario of [
    {mapFile:'../public/content/maps/leiden-s-house-42b05b3c.json',enemyId:'enemy-berkel-dispatch-soldier-2',hpRatio:0.49,enemyStart:{x:200,y:200},playerStart:{x:200,y:296}},
    {mapFile:'../public/content/maps/hanun-forest-3-3a1017a4.json',enemyId:'enemy-black-wolf-1',hpRatio:0.65,enemyStart:{x:184,y:312},playerStart:{x:232,y:312}},
  ] as const){
    const map=JSON.parse(fs.readFileSync(new URL(scenario.mapFile,import.meta.url),'utf8')) as CollisionMap;
    const def=catalog.enemies.find(enemy=>enemy.id===scenario.enemyId)!;
    assert.ok(def);
    const scene={sys:{scale:{width:map.columns*map.tileSize,height:map.rows*map.tileSize}}} as unknown as Phaser.Scene;
    const world=new World(scene,{gravity:{x:0,y:0},debug:false});
    const navigation=new NavigationWorld(map);
    const enemyObj={x:scenario.enemyStart.x,y:scenario.enemyStart.y,scaleX:1,scaleY:1,angle:0,rotation:0,displayOriginX:0,displayOriginY:0,active:true,
      setPosition(this:Point,x:number,y:number){this.x=x;this.y=y;return this;}} as unknown as Phaser.GameObjects.GameObject&Point;
    const playerObj={x:scenario.playerStart.x,y:scenario.playerStart.y,scaleX:1,scaleY:1,angle:0,rotation:0,displayOriginX:0,displayOriginY:0,active:true,
      setPosition(this:Point,x:number,y:number){this.x=x;this.y=y;return this;}} as unknown as Phaser.GameObjects.GameObject&Point;
    const enemyBody=new Body(world,enemyObj),playerBody=new Body(world,playerObj);
    const playerShape={collision:{x:-8,y:-8,width:16,height:16}};
    const enemyNav:NavigationActor={position:()=>enemyBody.footPosition(),shape:()=>def.actor,enabled:()=>true,faction:()=>'hostile'};
    const playerNav:NavigationActor={position:()=>playerBody.footPosition(),shape:()=>playerShape,enabled:()=>true,faction:()=>'party'};
    enemyBody.initialize(navigation,enemyNav);enemyBody.setSize(8,8,false).setOffset(-4,-4);enemyBody.updateFromGameObject();enemyBody.shape(def.actor);
    playerBody.initialize(navigation,playerNav);playerBody.setSize(8,8,false).setOffset(-4,-4);playerBody.updateFromGameObject();playerBody.shape(playerShape);
    playerBody.setImmovable(true);
    enemyObj.body=enemyBody;playerObj.body=playerBody;
    world.add(enemyBody);world.add(playerBody);world.addCollider(enemyBody,playerBody);
    navigation.register(enemyNav);navigation.register(playerNav);
    const monster=()=>({id:'enemy',team:'enemy',position:enemyBody.footPosition(),bounds:def.actor.collision!});
    const player=()=>({id:'player',team:'party',position:playerBody.footPosition(),bounds:playerShape.collision});
    const scores=new Map<string,number>([['player',10]]);
    let plays=0,clears=0,pendingComplete:(()=>void)|undefined,finishStep=-1;
    const speed=def.behavior.moveSpeedPxPerSecond;
    const ai=new EnemyController('enemy',def.behavior,resolveBasicAttack(catalog,def),{
      cooldowns:new CombatCooldownStore(()=>0).forActor('enemy'),
      actor:id=>id==='enemy'?monster():id==='player'?player():undefined,
      candidates:()=>[monster(),player()],facing:()=>'south',home:()=>({...scenario.enemyStart}),
      navigationBounds:()=>navigation.bounds,
      canStand:point=>navigation.canStand(enemyNav,point),
      navigationSnapshot:()=>navigation.captureStandability(enemyNav),
      followPath:next=>enemyBody.walk({next},speed),
      moveToward:point=>enemyBody.toward(point,speed),
      stop:()=>{enemyBody.halt();},
      relocate:()=>{},
      play:(action,_frame,complete)=>{
        plays++;pendingComplete=complete;
        finishStep=currentStep+(action.basicAttack?.effectiveCycleFrames??4)*4;
        return ()=>{pendingComplete=undefined;finishStep=-1;};
      },
      frame:()=>{},clearEffects:()=>{},
      health:()=>({current:Math.round(def.maxHealth*scenario.hpRatio),maximum:def.maxHealth}),
      threat:{select:()=>scores.has('player')?'player':undefined,notice:id=>{scores.set(id,10);},has:id=>scores.has(id),clear:()=>{clears++;scores.clear();}},
    },enemySkills(def),()=>0);
    world.on('worldstep',()=>{enemyBody.settleStep();playerBody.settleStep();});
    let currentStep=0;
    for(let i=1;i<=240;i++){
      currentStep=i;
      if(pendingComplete&&i>=finishStep){const done=pendingComplete;pendingComplete=undefined;finishStep=-1;done();}
      world.update(i*1000/60,1000/60);world.postUpdate();ai.update(1000/60);
    }
    assert.ok(plays>=2,`${scenario.enemyId} 追上玩家后必须稳定连续出刀，实际 plays=${plays}`);
    assert.equal(clears,0,`${scenario.enemyId} 追击过程中不应清仇恨`);
    assert.notEqual(ai.snapshot().state,'returning');
    ai.dispose();world.destroy();
  }
});
