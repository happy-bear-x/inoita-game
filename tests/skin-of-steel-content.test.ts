import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BattleCatalog} from '../src/domain/battle.ts';

const battle=JSON.parse(readFileSync(new URL('../public/content/battle.json',import.meta.url),'utf8')) as BattleCatalog;
const resistances=[45,65,85,115,125,135,145,155];

test('Skin of Steel already exports all eight unconditional physical-bonus and magic-resistance writes',()=>{
  const skill=battle.skills['skin-of-steel'];
  assert.deepEqual(skill.passiveUnits,['physicalResistanceBonus','magicResistance'].map(attribute=>({
    attribute,condition:'always',ranks:resistances.map(amount=>({kind:'add',amount})),
  })));
});
