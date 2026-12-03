import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyState,dispatch} from '../js/engine.js';
import {tournamentRules,standings,generateTournament,correctTournament} from '../js/tournament.js';

function setup(format='pool'){
  let s=emptyState();for(let i=1;i<=14;i++)s=dispatch(s,'add-player',{name:'Player '+i,skill:'Intermediate'});
  s=dispatch(s,'new-tournament',{format,division:'Open doubles',earlyTarget:11,semifinalTarget:15,finalTarget:21,pools:2,qualify:2});
  s=dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows:Array.from({length:6},(_,i)=>({playerIds:s.players.slice(i*2,i*2+2).map(p=>p.id)}))});
  return dispatch(s,'generate-tournament');
}
function finish(s,m){return dispatch(s,'save-result',{matchId:m.id,result:[tournamentRules(s.tournament,m,s.matches).target,0]});}
test('different pool counts and qualifier counts produce a complete draw with automatic byes',()=>{
  for(const [pools,qualify] of [[2,1],[2,3],[3,2],[4,2],[5,3],[6,3]]){
    const t={id:crypto.randomUUID(),format:'pool',division:'Open singles',target:11,margin:2,pools,qualify,entrants:Array.from({length:pools*3},(_,i)=>({id:crypto.randomUUID(),name:'Seed '+i,playerIds:[crypto.randomUUID()]}))};
    const matches=generateTournament(t);let turns=0;
    while(matches.some(m=>m.status==='ready')){const m=matches.find(m=>m.status==='ready');correctTournament(t,matches,m,[11,0]);assert(++turns<100);}
    assert.equal(t.qualifiers.length,pools*qualify);assert.equal(matches.filter(m=>m.section==='Playoffs'&&m.status==='final').length,pools*qualify-1);
    assert(matches.filter(m=>m.section==='Playoffs').every(m=>['final','bye'].includes(m.status)));
  }
});
test('plain pool format automatically creates seeded semifinals and final; old completed pools can be repaired once',()=>{
  let s=setup();for(const m of [...s.matches])s=finish(s,m);
  const playoff=s.matches.filter(m=>m.section==='Playoffs');assert.equal(playoff.length,3);
  for(const m of playoff.filter(m=>m.round===1)){assert.notEqual(m.sides[0].pool,m.sides[1].pool);assert.equal(tournamentRules(s.tournament,m,s.matches).target,15);}
  const poolResults=structuredClone(s.matches.filter(m=>m.section==='Pool play'));
  s.matches=s.matches.filter(m=>m.section!=='Playoffs');s.tournament.qualifiers=[];
  s=dispatch(s,'advance-playoffs',{eventId:s.tournament.id,qualify:2});const ids=s.matches.map(m=>m.id);
  s=dispatch(s,'advance-playoffs',{eventId:s.tournament.id,qualify:3});assert.deepEqual(s.matches.map(m=>m.id),ids);assert.equal(s.tournament.qualify,2);assert.deepEqual(s.matches.filter(m=>m.section==='Pool play'),poolResults);
  while(s.matches.some(m=>m.status==='ready'))s=finish(s,s.matches.find(m=>m.status==='ready'));
  assert.equal(s.matches.find(m=>m.section==='Playoffs'&&m.round===2).result[0],21);
  assert.throws(()=>dispatch(setup(),'advance-playoffs',{eventId:s.tournament.id}),/active pool|Finish/);
});
test('substitution retains finished player snapshots, team identity, seeds and pool standings while updating future games',()=>{
  let s=setup(),team=s.tournament.entrants[0],outgoing=team.playerIds[0];
  const played=s.matches.find(m=>m.sides.some(side=>side.id===team.id));s=finish(s,played);
  const snapshot=structuredClone(s.matches.find(m=>m.id===played.id)),before=standings(s.tournament,s.matches).map(r=>[r.id,r.wins,r.pf,r.pa]);
  s=dispatch(s,'substitute-player',{mode:'tournament',eventId:s.tournament.id,entryId:team.id,outgoingId:outgoing,replacementId:'new',name:'Substitute Sam',skill:'Advanced'});
  const updated=s.tournament.entrants.find(e=>e.id===team.id),incoming=updated.playerIds[0];assert.notEqual(incoming,outgoing);assert.equal(updated.pool,team.pool);
  assert.deepEqual(s.matches.find(m=>m.id===played.id),snapshot);assert.deepEqual(standings(s.tournament,s.matches).map(r=>[r.id,r.wins,r.pf,r.pa]),before);
  for(const m of s.matches.filter(m=>m.status==='ready'))for(const side of m.sides.filter(side=>side.id===team.id)){assert(side.playerIds.includes(incoming));assert(!side.playerIds.includes(outgoing));}
  assert.equal(s.tournament.substitutions[0].outgoingId,outgoing);
  for(const m of [...s.matches.filter(m=>m.status==='ready')])s=finish(s,m);
  for(const m of s.matches.filter(m=>m.section==='Playoffs'))for(const side of m.sides.filter(side=>side?.id===team.id))assert(side.playerIds.includes(incoming));
});
test('substitutions reject duplicate entrants and busy players; release permits replacing a no-show',()=>{
  let s=setup(),team=s.tournament.entrants[0],payload={mode:'tournament',eventId:s.tournament.id,entryId:team.id,outgoingId:team.playerIds[0],replacementId:s.players[12].id};
  assert.throws(()=>dispatch(s,'substitute-player',{...payload,replacementId:s.tournament.entrants[1].playerIds[0]}),/already in/);
  const m=s.matches.find(m=>m.sides.some(side=>side.id===team.id));s=dispatch(s,'assign-match',{matchId:m.id});assert.throws(()=>dispatch(s,'substitute-player',payload),/Finish or release/);
  s=dispatch(s,'cancel-match',{matchId:m.id});s=dispatch(s,'substitute-player',payload);assert(s.tournament.entrants[0].playerIds.includes(payload.replacementId));
  assert.throws(()=>dispatch(s,'substitute-player',payload),/no longer/);
});
test('Open Play substitutions keep the partner and preserve past results',()=>{
  let s=setup(),a=s.players[12].id,b=s.players[13].id;
  s=dispatch(s,'join',{playerIds:[a,b]});
  const entry=s.open[0],oldMatches=structuredClone(s.matches);
  s=dispatch(s,'substitute-player',{mode:'open',entryId:entry.id,outgoingId:a,replacementId:'new',name:'New arrival',skill:'Beginner'});
  const replacement=s.players.find(p=>p.name==='New arrival');
  assert.deepEqual(s.matches,oldMatches);
  assert.equal(s.open.length,1);
  assert.deepEqual(s.open[0].playerIds,[replacement.id,b]);
  assert.deepEqual(s.open[0].readyIds,[]);
});
