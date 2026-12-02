import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BattleCatalog} from '../src/domain/battle.ts';

const battle=JSON.parse(readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8')) as BattleCatalog;
const chance=[61,101,161,241,261,281,301,321],damage=[30,50,80,120,130,140,150,160];

test('Weapon Specializing exports both independent native attribute writes at every rank',()=>{
  const skill=battle.skills['weapon-specializing'];
  assert.deepEqual(skill.passiveUnits,[
    {attribute:'offhandAttackChance',condition:'always',ranks:chance.map(amount=>({kind:'add',amount}))},
    {attribute:'physicalDamageRate',condition:'weapon-two-handed',ranks:damage.map(amount=>({kind:'add',amount}))},
  ]);
});
