import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyState,dispatch,normalizeTournamentStatus} from '../js/engine.js';
import {tournamentRules,tournamentStage} from '../js/tournament.js';

function event(format='single',count=8){
  let s=emptyState();
  for(let i=0;i<count;i++)s=dispatch(s,'add-player',{name:'Player '+(i+1),skill:'Intermediate'});
  s=dispatch(s,'new-tournament',{format,division:'Open singles',earlyTarget:11,semifinalTarget:15,finalTarget:21,pools:2,qualify:2});
  s=dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows:s.players.map(p=>({playerIds:[p.id]}))});
  return dispatch(s,'generate-tournament');
}
test('each stage uses its target, including byes, lower finals and playoff seeding',()=>{
  for(const format of ['single','double','round','pool','playoffs']){
    let s=event(format,format==='single'?7:8),seen=new Set(),count=0;
    while(s.matches.some(m=>m.status==='ready')){
      const m=s.matches.find(m=>m.status==='ready'),rules=tournamentRules(s.tournament,m,s.matches),stage=tournamentStage(s.tournament,m,s.matches);seen.add(stage);
      assert.equal(rules.target,{early:11,semifinal:15,final:21}[stage]);
      if(stage==='final')assert.throws(()=>dispatch(s,'save-result',{matchId:m.id,result:[11,0]}),/21/);
      // Lower-bracket winner forces the double-elimination reset final.
      s=dispatch(s,'save-result',{matchId:m.id,result:m.section==='Finals'&&!m.resetOf?[0,rules.target]:[rules.target,0]});
      assert(++count<100);assert.equal(s.matches.find(g=>g.id===m.id).rules.target,rules.target);
    }
    assert.deepEqual([...seen].sort(),format==='round'?['early']:['early','final','semifinal']);
    if(format==='double')assert.equal(s.matches.find(m=>m.resetOf).result[0],21);
    assert.equal(s.tournament.status,'completed',format);
  }
});
test('full legacy states recognize completed events without closing unfinished pool draws',()=>{
  let finished=event('double',2);
  for(const match of finished.matches.slice(0,-1)){
    const {target}=tournamentRules(finished.tournament,match,finished.matches);
    finished=dispatch(finished,'save-result',{matchId:match.id,result:[target,0]});
  }
  assert.equal(finished.matches.at(-1).status,'void');
  finished.tournament.status='active';
  assert.equal(normalizeTournamentStatus(finished).tournament.status,'completed');
  assert.equal(dispatch(finished,'edit-result',{matchId:finished.matches.at(-2).id,result:null}).tournament.status,'active');

  let oldPool=event('pool',6);
  const pools=oldPool.matches;
  for(const game of pools)oldPool=dispatch(oldPool,'save-result',{matchId:game.id,result:[11,0]});
  oldPool.matches=oldPool.matches.filter(game=>game.section==='Pool play');
  assert.equal(normalizeTournamentStatus(oldPool).tournament.status,'active');
  oldPool=dispatch(oldPool,'advance-playoffs',{eventId:oldPool.tournament.id});
  assert(oldPool.matches.some(game=>game.section==='Playoffs'));
  assert.equal(oldPool.tournament.status,'active');
});
test('live scoring assigns the selected court atomically and keeps started rules after settings change',()=>{
  let s=event(),first=s.matches.find(m=>m.status==='ready');
  assert.throws(()=>dispatch(s,'start-score',{matchId:first.id,courtId:'missing'}));
  assert.equal(s.matches.find(m=>m.id===first.id).courtId,null);
  s=dispatch(s,'start-score',{matchId:first.id,courtId:s.courts[0].id});
  assert.equal(s.matches.find(m=>m.id===first.id).scoring.target,11);
  s=dispatch(s,'tournament-scoring',{eventId:s.tournament.id,earlyTarget:13,semifinalTarget:17,finalTarget:25,margin:3});
  assert.deepEqual(tournamentRules(s.tournament,s.matches.find(m=>m.id===first.id),s.matches),{target:11,margin:2});
  const next=s.matches.find(m=>m.status==='ready');assert.equal(tournamentRules(s.tournament,next,s.matches).target,13);
  for(let i=0;i<11;i++)s=dispatch(s,'rally',{matchId:first.id,side:0});
  s=dispatch(s,'undo',{matchId:first.id});assert.equal(s.matches.find(m=>m.id===first.id).scoring.winner,null);
  s=dispatch(s,'rally',{matchId:first.id,side:0});s=dispatch(s,'save-result',{matchId:first.id});
  assert.deepEqual(s.matches.find(m=>m.id===first.id).result,[11,0]);
  s=dispatch(s,'edit-result',{matchId:first.id,result:[12,10]});assert.deepEqual(s.matches.find(m=>m.id===first.id).rules,{target:11,margin:2});
});
test('legacy events keep their original targets and invalid stage changes are rejected',()=>{
  let s=event();delete s.tournament.roundTargets;s.tournament.target=15;
  for(const m of s.matches)assert.equal(tournamentRules(s.tournament,m,s.matches).target,15);
  const payload={eventId:s.tournament.id,earlyTarget:11,semifinalTarget:15,finalTarget:21,margin:2};
  for(const value of [0,-1,100,1.5,'bad'])assert.throws(()=>dispatch(s,'tournament-scoring',{...payload,finalTarget:value}),/targets/);
  assert.throws(()=>dispatch(s,'tournament-scoring',{...payload,eventId:crypto.randomUUID()}),/current tournament/);
});
