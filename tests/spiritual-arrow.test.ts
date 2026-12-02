import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BattleCatalog} from '../src/domain/battle.ts';

const catalog=JSON.parse(readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8')) as BattleCatalog;
const action=(growth:'action'|'companion')=>(growth==='action'?catalog.skills['spiritual-arrow'].action:catalog.skills['spiritual-arrow'].companion!.action)!;
const cues=(growth:'action'|'companion')=>{
  const event=action(growth).events.find(entry=>entry.kind==='units')!;
  if(event.kind!=='units')throw new Error('units missing');
  return event;
};

test('追踪箭保留伤害、吸蓝与施法者自身的第三表现单元',()=>{
  for(const growth of ['action','companion'] as const){
    assert.deepEqual(action(growth).combatUnits!.map(unit=>unit.effect),['physical','drain','visual']);
    const cues0=cues(growth).cues;
    assert.equal(cues(growth).frame,10);
    assert.deepEqual(cues0.map(cue=>cue.target),['current','current','self']);
    assert.deepEqual(cues0.map(cue=>cue.targetSelection),['search','reuse-previous','search']);
    assert.deepEqual(cues0[2].effects,[{effect:'orb-blue',recipient:'target',placement:'attached'}]);
  }
});
