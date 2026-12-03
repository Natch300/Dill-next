import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyOfflineState,migrateOfflineState} from '../js/offline-state.js';
import {dispatch,validateState} from '../js/engine.js';
import {demoState} from '../js/demo.js';

test('offline clubhouse starts with three empty courts and no seeded records',()=>{
  const s=emptyOfflineState();
  for(const key of ['players','open','mixer','challenge','matches','events'])assert.deepEqual(s[key],[]);
  assert.equal(s.tournament,null);assert.equal(s.courts.length,3);
  assert(s.courts.every(c=>c.status==='available'&&!c.matchId));
  assert.equal(s.session.title,'Open Play');
});

test('legacy sample cleanup frees sample courts and retains original backup unchanged',()=>{
  const previous=demoState(),backup=JSON.stringify(previous),s=migrateOfflineState(previous);
  assert.equal(JSON.stringify(previous),backup);
  for(const key of ['players','open','mixer','challenge','matches','events'])assert.equal(s[key].length,0);
  assert.equal(s.tournament,null);assert(s.courts.every(c=>c.status==='available'&&!c.matchId));
  assert(validateState(s));
});

test('migration keeps added players, their queue time, custom settings and real games',()=>{
  let s=demoState();s.settings.accent='#9ad5f9';
  s=dispatch(s,'register-and-join',{name:'My partner',skill:'Intermediate',mode:'open'});
  const real=s.open.at(-1),sample=s.open.find(e=>e.status==='waiting');
  s=dispatch(s,'pair-entries',{entryIds:[sample.id,real.id]});const mixed=s.open.at(-1);
  const ids=[];
  for(let i=0;i<4;i++){s=dispatch(s,'register-and-join',{name:'My player '+i,skill:'Intermediate',mode:'open'});ids.push(s.open.at(-1).id);}
  s=dispatch(s,'call-selected',{entryIds:ids});const realMatch=s.matches.at(-1);
  const result=migrateOfflineState(s);
  assert.equal(result.players.length,5);assert(result.players.every(p=>!p.demo));
  const retained=result.open.find(e=>e.id===mixed.id);assert.deepEqual(retained.playerIds,real.playerIds);assert.equal(retained.arrived,mixed.arrived);assert.equal(retained.name,'My partner');
  assert.deepEqual(result.matches,[realMatch]);assert.equal(result.settings.accent,'#9ad5f9');
  assert.equal(result.courts.find(c=>c.id===realMatch.courtId).matchId,realMatch.id);assert(validateState(result));
  assert.deepEqual(migrateOfflineState(result),result);
});
