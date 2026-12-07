import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyState, dispatch, canClearTournamentEntrants} from '../js/engine.js';
import {placePlayer,swapTeams,previewPairingBracket} from '../js/pairing-model.js';

function roster(count=8){let s=emptyState();for(let i=0;i<count;i++)s=dispatch(s,'add-player',{name:`Player ${i+1}`,skill:'Intermediate'});return s;}
const rowsFor=s=>Array.from({length:s.players.length/2},(_,i)=>({id:crypto.randomUUID(),name:'',playerIds:s.players.slice(i*2,i*2+2).map(p=>p.id)}));

test('placing a player swaps occupied slots and never duplicates identities',()=>{
  const rows=[{id:'a',name:'',playerIds:['one','two']},{id:'b',name:'',playerIds:['three',null]}];
  const moved=placePlayer(rows,'one','b',0);assert.deepEqual(moved.map(r=>r.playerIds),[['three','two'],['one',null]]);assert.deepEqual(rows[0].playerIds,['one','two']);
  assert.deepEqual(placePlayer(moved,'four','a',1)[0].playerIds,['three','four']);
  assert.deepEqual(swapTeams(rows,'a','b').map(r=>r.playerIds),[['three',null],['one','two']]);
});

test('saving visual Open Play pairs preserves arrival time and unselected partners',()=>{
  let s=roster(4),ids=s.players.map(p=>p.id);
  s=dispatch(s,'join',{mode:'open',playerIds:[ids[0],ids[1]]});s.open[0].arrived=100;
  s=dispatch(s,'join',{mode:'open',playerIds:[ids[2]]});s.open[1].arrived=200;
  s=dispatch(s,'save-open-pairings',{rows:[{playerIds:[ids[0],ids[2]]}]});
  assert.equal(s.open.find(e=>e.playerIds.includes(ids[0])).arrived,200);
  assert.deepEqual(s.open.find(e=>e.playerIds.includes(ids[1])).playerIds,[ids[1]]);assert.equal(s.open.find(e=>e.playerIds.includes(ids[1])).arrived,100);
  assert.equal(s.open.flatMap(e=>e.playerIds).length,3);
});

test('visual pairing rejects duplicate, unknown, paused and active players',()=>{
  let s=roster(4),ids=s.players.map(p=>p.id);
  assert.throws(()=>dispatch(s,'save-open-pairings',{rows:[{playerIds:[ids[0],ids[0]]}]}),/once/);
  assert.throws(()=>dispatch(s,'save-open-pairings',{rows:[{playerIds:['missing']}]}),/registered/);
  s=dispatch(s,'join',{mode:'open',playerIds:[ids[0]]});s=dispatch(s,'queue-action',{mode:'open',id:s.open[0].id,action:'pause'});
  assert.throws(()=>dispatch(s,'save-open-pairings',{rows:[{playerIds:[ids[0],ids[1]]}]}),/paused/);
  s=dispatch(s,'queue-action',{mode:'open',id:s.open[0].id,action:'resume'});s=dispatch(s,'save-open-pairings',{rows:rowsFor(s)});s=dispatch(s,'call-next');
  assert.throws(()=>dispatch(s,'save-open-pairings',{rows:rowsFor(s)}),/active/);
});

test('each tournament preview matches generated games after saving the lineup',()=>{
  for(const format of ['single','double','round','pool','playoffs']){
    let s=roster(12);s=dispatch(s,'new-tournament',{format,division:'Open doubles',pools:2,qualify:2});
    let rows=rowsFor(s);rows=swapTeams(rows,rows[0].id,rows[5].id);
    const preview=previewPairingBracket(s.tournament,rows,s.players);
    const signature=matches=>matches.map(m=>({label:m.label,round:m.round,section:m.section,pool:m.pool,sides:m.sides.map(side=>side?.playerIds||null)}));
    s=dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows});s=dispatch(s,'generate-tournament');
    assert.deepEqual(signature(s.matches),signature(preview.matches),format);
    assert.throws(()=>dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows}),/registration/);
  }
});

test('tournament drafts reject incomplete teams, duplicate players and obsolete event IDs',()=>{
  let s=roster(4);s=dispatch(s,'new-tournament',{division:'Open doubles'});const rows=rowsFor(s);
  assert.throws(()=>dispatch(s,'set-tournament-lineup',{eventId:'old',rows}),/registration/);
  assert.throws(()=>dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows:[{playerIds:[s.players[0].id]}]}),/Complete/);
  assert.throws(()=>dispatch(s,'set-tournament-lineup',{eventId:s.tournament.id,rows:[rows[0],rows[0]]}),/once/);
  const before=JSON.stringify(s);previewPairingBracket(s.tournament,rows,s.players);assert.equal(JSON.stringify(s),before);
});

test('clearing a tournament lineup preserves players, court check-ins and past events', () => {
  let state = roster(4);
  const [aria, bea, cal, dev] = state.players.map(player => player.id);
  state = dispatch(state, 'new-tournament', {division:'Open singles'});
  for (const playerId of [aria, bea]) state = dispatch(state, 'register-entrant', {playerIds:[playerId]});
  state = dispatch(state, 'generate-tournament');
  state = dispatch(state, 'save-result', {matchId:state.matches[0].id, result:[11, 3]});
  const oldGames = state.matches;
  const courtId = state.courts[0].id;
  state = dispatch(state, 'new-tournament', {division:'Open singles', courtIds:[courtId], confirm:true});
  state = dispatch(state, 'join', {mode:'open', playerIds:[dev]});
  state = dispatch(state, 'join', {mode:'tournament', courtId, playerIds:[aria]});
  for (const playerId of [aria, bea, cal]) state = dispatch(state, 'register-entrant', {playerIds:[playerId]});
  const clear = {eventId:state.tournament.id, entryIds:state.tournament.entrants.map(entry => entry.id), discardDraw:false};

  assert.throws(() => dispatch(state, 'clear-entrants', {...clear, eventId:'other'}), /current tournament/);
  assert.throws(() => dispatch(state, 'clear-entrants', {...clear, entryIds:clear.entryIds.slice(0, 2)}), /entrant list changed/);
  assert.throws(() => dispatch(state, 'clear-entrants', {...clear, entryIds:[...clear.entryIds].reverse()}), /entrant list changed/);
  const registration = dispatch(state, 'clear-entrants', clear);
  const draw = dispatch(state, 'generate-tournament');
  assert(draw.matches.some(game => game.eventId === clear.eventId && game.status === 'bye'));
  assert(canClearTournamentEntrants(draw.tournament, draw.matches));
  assert.throws(() => dispatch(draw, 'clear-entrants', clear), /draw changed/);
  const reopened = dispatch(draw, 'clear-entrants', {...clear, discardDraw:true});

  for (const result of [registration, reopened]) {
    assert.deepEqual(result.tournament, {...state.tournament, entrants:[]});
    assert.deepEqual(result.players, state.players);
    assert.deepEqual(result.courtCheckIns, state.courtCheckIns);
    assert.deepEqual(result.open, state.open);
    assert.deepEqual(result.courts, state.courts);
    assert.deepEqual(result.events, state.events);
    assert.deepEqual(result.matches, oldGames);
    assert.equal(dispatch(result, 'register-entrant', {playerIds:[aria]}).tournament.entrants.length, 1);
  }
});

test('clearing entrants refuses assigned, started or completed tournament matches', () => {
  let state = roster(2);
  state = dispatch(state, 'new-tournament', {division:'Open singles'});
  for (const {id} of state.players) state = dispatch(state, 'register-entrant', {playerIds:[id]});
  const clear = {eventId:state.tournament.id, entryIds:state.tournament.entrants.map(entry => entry.id), discardDraw:true};
  state = dispatch(state, 'generate-tournament');
  const matchId = state.matches[0].id;
  const assigned = dispatch(state, 'assign-match', {matchId, courtId:state.courts[0].id});
  const started = dispatch(assigned, 'start-score', {matchId});
  const released = dispatch(started, 'cancel-match', {matchId});
  const completed = dispatch(state, 'save-result', {matchId, result:[11, 8]});

  for (const protectedState of [assigned, started, released, completed]) {
    assert.equal(canClearTournamentEntrants(protectedState.tournament, protectedState.matches), false);
    assert.throws(() => dispatch(protectedState, 'clear-entrants', clear), /before assigning courts or playing matches/);
  }
});
