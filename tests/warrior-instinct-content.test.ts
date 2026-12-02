import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BattleCatalog} from '../src/domain/battle.ts';

const battle=JSON.parse(readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8')) as BattleCatalog;
const chance=[10,20,30,40,50,50,60,60];

test('Warriors Instinct exports the stepwise-rounded chance at all eight ranks',()=>{
  const skill=battle.skills['warrior-s-instinct'];
  assert.deepEqual(skill.passiveUnits,[{attribute:'cooldownResetChance',condition:'always',
    ranks:chance.map(amount=>({kind:'add',amount}))}]);
});
