import assert from 'node:assert/strict';
import test from 'node:test';
import { COURT_CAPACITY, courtCapacity, courtCheckIn, courtPlayerIds, queueEntries } from '../js/court-queues.js';
import { availablePairMatchPlayers, clearableOpenEntries, dispatch, eligible, emptyState, nextCourtGroup, nextGroup, openCourtTarget, openPlayRules, openPlayUsesCourt, openReplacementPlayers, retireLegacyModes, tournamentUsesCourt } from '../js/engine.js';

function roster(count) {
  let state = emptyState();
  for (let i = 0; i < count; i++) {
    state = dispatch(state, 'add-player', { name: `Player ${i + 1}`, skill: 'Intermediate' });
  }
  return state;
}

function checkIn(state, mode, courtId, ids) {
  return dispatch(state, 'join', { mode, courtId, playerIds: ids });
}

test('court count can grow past eight while preserving existing courts and reservation safeguards', () => {
  let state = roster(4);
  const firstCourt = state.courts[0].id;
  state = dispatch(state, 'open-court-scoring', { courtId: firstCourt, target: 15 });
  const existing = structuredClone(state.courts);
  for (const courts of [0, -1, 1.5, 'invalid', Infinity]) {
    assert.throws(() => dispatch(state, 'settings', { courts }), /whole number/);
  }

  state = dispatch(state, 'settings', { courts: '12' });
  assert.deepEqual(state.courts.slice(0, existing.length), existing);
  assert.equal(state.courts.length, 12);
  assert.equal(new Set(state.courts.map(court => court.id)).size, 12);
  const last = state.courts.at(-1);
  assert.equal(last.name, 'Court 12');
  assert.equal(last.status, 'available');
  const reserved = state.courts.slice(0, 10).map(court => court.id);
  state = dispatch(state, 'new-tournament', { courtIds: reserved });
  assert.deepEqual(state.tournament.courtIds, reserved);
  assert(tournamentUsesCourt(state, reserved.at(-1)));
  assert.throws(() => dispatch(state, 'settings', { courts: 9 }), /reserved court/);

  for (const person of state.players) state = checkIn(state, 'open', last.id, [person.id]);
  assert.throws(() => dispatch(state, 'settings', { courts: 11 }), /checked-in players/);
  state = dispatch(state, 'call-next', { courtId: last.id, scopeOnly: true });
  const match = state.matches.at(-1);
  assert.equal(match.courtId, last.id);
  assert.throws(() => dispatch(state, 'settings', { courts: 11 }), /active games/);
  state = dispatch(state, 'start-score', { matchId: match.id });
  state = dispatch(state, 'save-result', { matchId: match.id, result: [11, 0], requeue: false });
  state = dispatch(state, 'settings', { courts: 11 });
  assert.equal(state.courts.length, 11);
  assert.equal(state.matches.at(-1).playedCourtId, last.id);
});

test('sixteen is a distinct player limit per court and mode, including paused and active players', () => {
  let state = roster(19);
  const [first, second] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  for (let i = 0; i < COURT_CAPACITY; i += 2) state = checkIn(state, 'open', first, ids.slice(i, i + 2));
  state = dispatch(state, 'queue-action', { mode: 'open', id: state.open.at(-1).id, action: 'pause' });
  assert.throws(() => checkIn(state, 'open', first, ids.slice(16, 17)), /full/);
  state = checkIn(state, 'open', second, ids.slice(16, 18));
  state = dispatch(state, 'new-tournament', { division: 'Open doubles' });
  state = checkIn(state, 'tournament', first, ids.slice(16, 18));
  assert.throws(() => checkIn(state, 'open', second, ids.slice(0, 1)), /already checked in/);
  state = dispatch(state, 'call-next', { courtId: first, scopeOnly: true });
  assert.equal(courtPlayerIds(state, 'open', first).size, 16);
  assert.equal(courtPlayerIds(state, 'open', second).size, 2);
  assert.equal(courtPlayerIds(state, 'tournament', first).size, 2);
  assert.throws(() => checkIn(state, 'tournament', second, ids.slice(0, 1)), /another court/);
  const activeEntry = courtCheckIn(state, 'open', first, ids[0]);
  assert.throws(() => dispatch(state, 'queue-action', { mode: 'open', id: activeEntry.id, action: 'move-court', courtId: second }), /release the active call/i);
  state = dispatch(state, 'save-result', { matchId: state.matches.at(-1).id, result: [11, 0], requeue: false });
  assert.equal(courtPlayerIds(state, 'open', first).size, 12);
  state = dispatch(state, 'register-and-join', { name: 'Walk-in', skill: 'Beginner', mode: 'open', courtId: first });
  assert.equal(courtPlayerIds(state, 'open', first).size, 13);
});

test('a single physical court accepts more than sixteen players and safely restores the limit when expanded', () => {
  let state = dispatch(roster(22), 'settings', { courts: 1 });
  const courtId = state.courts[0].id;
  const ids = state.players.map(player => player.id);
  state = dispatch(state, 'new-tournament', { division: 'Open singles' });
  for (const id of ids.slice(0, 17)) {
    state = checkIn(state, 'open', courtId, [id]);
    state = checkIn(state, 'tournament', courtId, [id]);
  }
  assert.equal(courtCapacity(state), null);
  assert.equal(courtPlayerIds(state, 'open', courtId).size, 17);
  assert.equal(courtPlayerIds(state, 'tournament', courtId).size, 17);

  state = dispatch(state, 'book-pair-match', { courtId, sides: [ids.slice(17, 19), ids.slice(19, 21)] });
  const game = state.matches.at(-1);
  assert(openReplacementPlayers(state, game.id, ids[17]).some(player => player.id === ids[21]));
  state = dispatch(state, 'open-player-left', { matchId: game.id, playerId: ids[17], replacementId: ids[21] });
  assert.equal(courtPlayerIds(state, 'open', courtId).size, 21);
  const before = structuredClone(state);
  assert.throws(() => dispatch(state, 'settings', { courts: 2 }), /Court 1 has 21 Open Play players.*16 before adding courts/);
  assert.deepEqual(state, before);

  state = dispatch(state, 'save-result', { matchId: game.id, result: [11, 0] });
  state = dispatch(state, 'queue-action', { mode: 'open', id: state.open.at(-1).id, action: 'remove' });
  assert.throws(() => dispatch(state, 'settings', { courts: 2 }), /Court 1 has 17 Tournament players.*16 before adding courts/);
  state = dispatch(state, 'queue-action', { mode: 'tournament', id: state.courtCheckIns.at(-1).id, action: 'remove' });
  state = dispatch(state, 'settings', { courts: 2 });
  state = dispatch(state, 'court-status', { id: state.courts[1].id, status: 'closed' });
  assert.equal(courtCapacity(state), 16);
  assert.throws(() => checkIn(state, 'open', courtId, [ids[16]]), /maximum 16 players/);
  assert.throws(() => checkIn(state, 'tournament', courtId, [ids[16]]), /maximum 16 players/);
  assert.equal(state.matches.at(-1).status, 'final');
});

test('Open Play calls and visual pairing never mix court queues, with shared queue fallback only on an empty court', () => {
  let state = roster(11);
  const [first, second, third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  state = checkIn(state, 'open', first, ids.slice(0, 2));
  state = checkIn(state, 'open', second, ids.slice(2, 4));
  for (let i = 4; i < 8; i++) state = checkIn(state, 'open', undefined, [ids[i]]);
  assert.deepEqual(nextGroup(state, first), []);
  assert.equal(eligible(state, 'open', second).length, 1);
  assert.equal(eligible(state, 'open', null).length, 4);
  assert.throws(() => dispatch(state, 'call-selected', { entryIds: state.open.slice(0, 2).map(entry => entry.id) }), /same court/);
  assert.throws(() => dispatch(state, 'save-open-pairings', { courtId: first, rows: [{ playerIds: [ids[0], ids[2]] }] }), /same court/);
  assert.throws(() => dispatch(state, 'call-next', { courtId: first }), /eligible/);
  assert.throws(() => dispatch(state, 'call-next', { courtId: third, scopeOnly: true }), /eligible/);
  assert.equal(nextCourtGroup(state).court.id, third);
  state = dispatch(state, 'save-open-pairings', { courtId: first, rows: [{ playerIds: [ids[0], ids[8]] }] });
  assert.equal(courtCheckIn(state, 'open', first, ids[8]).courtId, first);
  state = checkIn(state, 'open', second, ids.slice(9, 11));
  assert.equal(nextCourtGroup(state).court.id, second);
  assert.equal(nextCourtGroup(state, null, true).court.id, third);
  state = dispatch(state, 'call-next', { courtId: null, scopeOnly: true });
  assert.equal(state.matches.at(-1).courtId, third);
  state = dispatch(state, 'cancel-match', { matchId: state.matches.at(-1).id });
  assert.equal(eligible(state, 'open', null).length, 4);
  const pair = courtCheckIn(state, 'open', first, ids[0]);
  state = dispatch(state, 'queue-action', { mode: 'open', id: pair.id, action: 'remove', playerIds: [ids[8]] });
  assert.equal(courtCheckIn(state, 'open', first, ids[8]), undefined);
  assert.deepEqual(courtCheckIn(state, 'open', first, ids[0]).playerIds, [ids[0]]);
});

test('Open Play calls whole pairs when the oldest solo has no compatible group', () => {
  let state = roster(6);
  const [courtId, otherCourt] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  for (const entry of [[ids[0]], ids.slice(1, 3), ids.slice(3, 5)]) {
    state = checkIn(state, 'open', courtId, entry);
  }
  state = checkIn(state, 'open', otherCourt, [ids[5]]);
  const [solo, firstPair, secondPair, otherSolo] = state.open;
  assert.deepEqual(nextGroup(state, courtId).map(entry => entry.id), [firstPair.id, secondPair.id]);
  assert.deepEqual(nextGroup(state).map(entry => entry.id), [firstPair.id, secondPair.id]);

  const sameSkill = dispatch(state, 'settings', { matching: 'same' });
  assert.deepEqual(nextGroup(sameSkill, courtId).map(entry => entry.id), [firstPair.id, secondPair.id]);
  sameSkill.players[4].skill = 'Advanced';
  assert.deepEqual(nextGroup(sameSkill, courtId), []);

  const called = dispatch(state, 'call-next', { courtId });
  assert.deepEqual(called.matches[0].sides.map(side => side.playerIds), [firstPair.playerIds, secondPair.playerIds]);
  assert.deepEqual(eligible(called).map(entry => entry.id), [solo.id, otherSolo.id]);

  state = dispatch(state, 'queue-action', { mode: 'open', id: otherSolo.id, action: 'move-court', courtId });
  assert.deepEqual(nextGroup(state, courtId).map(entry => entry.id), [solo.id, firstPair.id, otherSolo.id]);
});

test('a newly checked-in pair waits for opponents and gets the next call ahead of returning players', () => {
  let state = roster(10);
  const [first, second, third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  for (const playerId of ids.slice(0, 8)) state = checkIn(state, 'open', null, [playerId]);
  state = dispatch(state, 'call-next', { courtId: first });
  state = dispatch(state, 'call-next', { courtId: second });
  state = checkIn(state, 'open', null, ids.slice(8));
  const newPair = state.open.at(-1);
  assert.deepEqual(eligible(state, 'open', null), [newPair]);
  assert.deepEqual(nextCourtGroup(state, third).group, []);

  state = dispatch(state, 'save-result', { matchId: state.matches[0].id, result: [11, 0] });
  assert.deepEqual(nextCourtGroup(state, first).group.map(entry => entry.playerIds), [newPair.playerIds, [ids[0]], [ids[1]]]);
  state = dispatch(state, 'call-next', { courtId: first });
  assert.deepEqual(state.matches.at(-1).sides.map(side => side.playerIds), [newPair.playerIds, ids.slice(0, 2)]);
  assert.equal(state.matches[1].courtId, second);
});

test('court closure rejects new check-ins, while reopening keeps the lineup and permits moves', () => {
  let state = roster(2);
  const [first, , third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  state = checkIn(state, 'open', third, [ids[0]]);
  assert.throws(() => dispatch(state, 'settings', { courts: 2 }), /move or remove/i);
  state = dispatch(state, 'court-status', { id: third, status: 'closed' });
  assert.throws(() => checkIn(state, 'open', third, [ids[1]]), /closed/);
  assert.equal(queueEntries(state, 'open', third).length, 1);
  state = dispatch(state, 'queue-action', { mode: 'open', id: state.open[0].id, action: 'move-court', courtId: first });
  assert.equal(queueEntries(state, 'open', first).length, 1);
  state = dispatch(state, 'court-status', { id: third, status: 'available' });
  state = checkIn(state, 'open', third, [ids[1]]);
  assert.deepEqual(courtCheckIn(state, 'open', third, ids[1]).playerIds, [ids[1]]);
});

test('the toss lineup changes only the called game and keeps check-ins and readiness', () => {
  let state = roster(5);
  const courtId = state.courts[0].id;
  const [a, b, c, d, outsider] = state.players.map(player => player.id);
  state = checkIn(state, 'open', courtId, [a, b]);
  state = checkIn(state, 'open', courtId, [c, d]);
  state = dispatch(state, 'call-next', { courtId, scopeOnly: true });
  const [entryA, entryB] = state.open.map(entry => entry.id);
  state = dispatch(state, 'ready', { id: entryA, playerId: a });
  const matchId = state.courts[0].matchId;
  const before = state.open;
  const sides = [[a, c], [d, b]];
  const edit = (current, lineup = sides, serving = 1) => dispatch(current, 'edit-open-lineup', { matchId, sides: lineup, serving });
  assert.throws(() => edit(state, [[a, c], [d, a]]), /exactly once/);
  assert.throws(() => edit(state, [[a, c], [outsider, b]]), /exactly once/);
  assert.throws(() => edit(state, [[a], [c, d, b]]), /right number/);
  assert.throws(() => edit(state, sides, 2), /serves first/);

  state = edit(state);
  const game = state.matches.find(match => match.id === matchId);
  assert.deepEqual(game.sides.map(side => side.playerIds), sides);
  assert.deepEqual(game.sides.map(side => side.entryIds), [[entryA, entryB], [entryA, entryB]]);
  assert.deepEqual(game.sides.map(side => side.name), ['Player 1 & Player 3', 'Player 4 & Player 2']);
  assert.equal(game.firstServingSide, 1);
  assert.deepEqual(state.open, before);
  assert.equal(courtPlayerIds(state, 'open', courtId).size, 4);

  const noShow = dispatch(state, 'cancel-match', { matchId, absentId: c });
  assert.deepEqual(noShow.open.map(entry => [entry.playerIds, entry.status, entry.readyIds]), [
    [[a, b], 'waiting', []], [[c, d], 'paused', []]
  ]);
  const ready = dispatch(state, 'ready', { id: entryA, playerId: b });
  assert.deepEqual(ready.open[0].readyIds, [a, b]);
  state = dispatch(state, 'start-score', { matchId });
  const scored = state.matches.find(match => match.id === matchId);
  assert.equal(scored.scoring.serving, 1);
  assert.equal(scored.sides[1].playerIds[scored.scoring.serverIndex], d);
  assert.throws(() => edit(state), /before scoring/);
  state = dispatch(state, 'save-result', { matchId, result: [11, 0], requeue: true });
  assert.deepEqual(state.open.map(entry => [entry.id, entry.playerIds, entry.courtId, entry.status]), [
    [entryA, [a, b], courtId, 'waiting'], [entryB, [c, d], courtId, 'waiting']
  ]);
  assert.deepEqual(state.matches.find(match => match.id === matchId).sides.map(side => side.playerIds), sides);
});

test('a called singles match can swap ends and set first serve', () => {
  let state = dispatch(roster(2), 'settings', { openSize: 2 });
  const [a, b] = state.players.map(player => player.id);
  state = checkIn(state, 'open', null, [a]);
  state = checkIn(state, 'open', null, [b]);
  state = dispatch(state, 'call-next');
  const matchId = state.courts[0].matchId;
  state = dispatch(state, 'edit-open-lineup', { matchId, sides: [[b], [a]], serving: 1 });
  state = dispatch(state, 'start-score', { matchId, serving: 0 });
  const game = state.matches.find(match => match.id === matchId);
  assert.deepEqual(game.sides.map(side => side.playerIds), [[b], [a]]);
  assert.equal(game.scoring.serving, 0);
});

test('an Open Play departure swaps only the selected spot and keeps queue order and unrelated readiness', () => {
  let state = roster(12);
  const [first, second] = state.courts.map(court => court.id);
  const [a,b,c,d,sub,paired,partner,paused,other,unassigned,unqueued] = state.players.map(person => person.id);
  for (const [courtId, ids] of [
    [first,[a,b]],[first,[c,d]],[first,[sub]],[first,[paired,partner]],[first,[paused]],[second,[other]],[null,[unassigned]]
  ]) state = checkIn(state, 'open', courtId, ids);
  state.open.forEach((entry,index) => entry.arrived=index+1);
  const original = structuredClone(state.open);
  state = dispatch(state, 'queue-action', { mode: 'open', id: original[4].id, action: 'pause' });
  state = dispatch(state, 'call-next', { courtId: first });
  const match=state.matches[0];
  for (const [entry, id] of [[original[0],a],[original[0],b],[original[1],c]]) {
    state = dispatch(state, 'ready', {id: entry.id, playerId: id});
  }

  assert.deepEqual(openReplacementPlayers(state, match.id, b).map(person => person.id), [sub]);
  const depart = (current, playerId, replacementId) => dispatch(current, 'open-player-left', {matchId: match.id, playerId, replacementId});
  for (const excluded of [a, paired, partner, paused, other, unassigned, unqueued]) {
    assert.throws(() => depart(state,b,excluded), /available replacement/);
  }
  assert.throws(() => depart(state,other), /player in this game/);

  state = depart(state,b,sub);
  assert.deepEqual(state.matches[0].sides.map(side => side.playerIds), [[a,sub],[c,d]]);
  assert.deepEqual(state.matches[0].sides.map(side => side.entryIds), [[original[0].id,original[2].id],[original[1].id]]);
  assert.deepEqual(state.matches[0].sides.map(side => side.id), match.sides.map(side => side.id));
  assert.equal(state.courts[0].matchId, match.id);
  assert.deepEqual(state.open.map(entry => entry.arrived), original.map(entry => entry.arrived));
  assert.equal(courtCheckIn(state,'open',undefined,b),undefined);
  assert.deepEqual(courtCheckIn(state,'open',first,a).readyIds,[]);
  assert.deepEqual(courtCheckIn(state,'open',first,c).readyIds,[c]);
  assert.equal(courtCheckIn(state,'open',first,sub).status,'called');

  state = dispatch(state, 'start-score', {matchId: match.id});
  assert.throws(() => depart(state,a,sub), /before scoring/);
  assert.throws(() => dispatch(state,'open-player-left',{matchId:match.id,playerId:a,expectedStatus:'called'}), /game changed/i);
  let finished=state;
  for (let point=0; point<11; point++) finished=dispatch(finished,'rally',{matchId:match.id,side:0});
  assert.throws(() => depart(finished,a), /save the completed game result/i);

  state=dispatch(state,'rally',{matchId:match.id,side:0});
  state=depart(state,c);
  assert.equal(state.matches[0].status,'cancelled');
  assert.equal(state.matches[0].scoring,null);
  assert.equal(state.courts[0].status,'available');
  assert.equal(courtCheckIn(state,'open',undefined,c),undefined);
  assert.deepEqual(courtCheckIn(state,'open',first,d).playerIds,[d]);
  assert.deepEqual(state.open.map(entry => entry.arrived), original.map(entry => entry.arrived));
  assert.deepEqual(state.open.slice(0,3).map(entry => entry.status), ['waiting','waiting','waiting']);
});

test('shared calls use their original Unassigned queue and direct games can use roster players', () => {
  let state = roster(9);
  const [court] = state.courts;
  const [a,b,c,d,sub,scoped,rosterPlayer] = state.players.map(person => person.id);
  for(const id of [a,b,c,d,sub])state=checkIn(state,'open',null,[id]);
  state=dispatch(state,'call-next',{courtId:court.id});
  const called=state.matches[0];
  state=checkIn(state,'open',court.id,[scoped]);
  assert.deepEqual(openReplacementPlayers(state,called.id,b).map(person=>person.id),[sub]);
  state=dispatch(state,'open-player-left',{matchId:called.id,playerId:b});
  assert.equal(state.matches[0].status,'cancelled');
  assert.deepEqual(eligible(state,'open',null).map(entry=>entry.playerIds[0]),[a,c,d,sub]);

  state=dispatch(state,'book-pair-match',{courtId:court.id,sides:[[a,c],[d,scoped]]});
  const booked=state.matches.at(-1);
  assert(openReplacementPlayers(state,booked.id,c).some(person=>person.id===rosterPlayer));
  state=dispatch(state,'open-player-left',{matchId:booked.id,playerId:c,replacementId:rosterPlayer});
  assert.deepEqual(state.matches.at(-1).sides[0].playerIds,[a,rosterPlayer]);
  assert.equal(courtCheckIn(state,'open',undefined,rosterPlayer),undefined);
});

test('Open Play targets are court-specific and match rules freeze when scoring starts', () => {
  let state = dispatch(roster(4), 'settings', { openSize: 2 });
  const [first, second] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  const configure = (current, courtId, target) => dispatch(current, 'open-court-scoring', { courtId, target });
  assert.throws(() => configure(state, first, 13), /target/);
  assert.throws(() => configure(state, 'missing', 15), /court/);
  assert.deepEqual(state.courts.map(openCourtTarget), [11, 11, 11]);
  for (const [court, players] of [[first, ids.slice(0, 2)], [second, ids.slice(2)]]) {
    for (const id of players) state = checkIn(state, 'open', court, [id]);
    state = dispatch(state, 'call-next', { courtId: court });
  }
  state = configure(state, first, '15');
  state = configure(state, second, 21);
  const [firstGame, secondGame] = state.matches;
  assert.deepEqual(openPlayRules(state, firstGame), { target: 15, margin: 2 });
  assert.deepEqual(openPlayRules(state, secondGame), { target: 21, margin: 2 });
  state = dispatch(state, 'start-score', { matchId: firstGame.id });
  state = configure(state, first, 11);
  assert.deepEqual(state.matches[0].rules, { target: 15, margin: 2 });
  assert.equal(state.matches[0].scoring.target, 15);
  assert.throws(() => dispatch(state, 'save-result', { matchId: firstGame.id, result: [11, 9] }), /to 15/);
  state = dispatch(state, 'save-result', { matchId: firstGame.id, result: [16, 14] });
  assert.deepEqual(openPlayRules(state, state.matches[0]), { target: 15, margin: 2 });
  assert.throws(() => dispatch(state, 'save-result', { matchId: secondGame.id, result: [21, 20] }), /win by 2/);
  state = dispatch(state, 'save-result', { matchId: secondGame.id, result: [22, 20] });
  assert.deepEqual(state.matches[1].rules, { target: 21, margin: 2 });
  state = dispatch(state, 'call-next', { courtId: first });
  assert.deepEqual(openPlayRules(state, state.matches.at(-1)), { target: 11, margin: 2 });
});

test('existing Open Play scoring plays on from 10–10 until a side leads by two', () => {
  let state = dispatch(roster(2), 'settings', { openSize: 2 });
  const courtId = state.courts[0].id;
  for (const player of state.players) state = checkIn(state, 'open', courtId, [player.id]);
  state = dispatch(state, 'call-next', { courtId });
  const matchId = state.matches[0].id;
  state = dispatch(state, 'start-score', { matchId });
  delete state.matches[0].rules; // Old sessions stored the target on the live scorer only.
  state = dispatch(state, 'open-court-scoring', { courtId, target: 21 });
  const award = side => { state = dispatch(state, 'rally', { matchId, side }); };
  for (let i = 0; i < 10; i++) award(0);
  award(1); // Take over service.
  for (let i = 0; i < 10; i++) award(1);
  assert.deepEqual(state.matches[0].scoring.points, [10, 10]);
  assert.equal(state.matches[0].scoring.winner, null);
  award(1);
  assert.equal(state.matches[0].scoring.winner, null);
  assert.throws(() => dispatch(state, 'save-result', { matchId }), /win by 2/);
  award(1);
  assert.equal(state.matches[0].scoring.winner, 1);
  state = dispatch(state, 'save-result', { matchId });
  assert.deepEqual(state.matches[0].result, [10, 12]);
  assert.deepEqual(state.matches[0].rules, { target: 11, margin: 2 });
});

test('finishing without a score puts the returning pairs behind waiters in their own queue', () => {
  let state = roster(8);
  const [first, second] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  for (let i = 0; i < 6; i += 2) state = checkIn(state, 'open', null, ids.slice(i, i + 2));
  state = checkIn(state, 'open', second, ids.slice(6));
  const [playedFirst, playedSecond, waiting, otherCourt] = state.open;
  waiting.arrived = Date.now() + 60_000;
  otherCourt.arrived = waiting.arrived + 60_000;

  state = dispatch(state, 'call-next', { courtId: null, scopeOnly: true });
  const matchId = state.courts[0].matchId;
  state = dispatch(state, 'ready', { id: playedFirst.id, playerId: ids[0] });
  state = dispatch(state, 'save-result', { matchId, withoutScore: true });
  assert.equal(state.courts[0].status, 'available');
  assert.deepEqual(eligible(state, 'open', null).map(entry => entry.id), [waiting.id, playedFirst.id, playedSecond.id]);
  assert.deepEqual(state.open[0].readyIds, []);
  assert.deepEqual(state.open.at(-1), otherCourt);
  assert(state.open[0].arrived < otherCourt.arrived);

  state = dispatch(state, 'call-next', { courtId: null, scopeOnly: true });
  assert.equal(state.matches.at(-1).courtId, first);
  assert.deepEqual(state.matches.at(-1).sides.map(side => side.playerIds), [ids.slice(4, 6), ids.slice(0, 2)]);
});

test('a pair match books and scores doubles while preserving queue places and keeping walk-ins off the queue', () => {
  let state = roster(7);
  const [first, second] = state.courts.map(court => court.id);
  const [a, b, c, waitingA, waitingB, other, optional] = state.players.map(player => player.id);
  state = checkIn(state, 'open', first, [waitingA, waitingB]);
  state = checkIn(state, 'open', first, [a, b]);
  state = checkIn(state, 'open', null, [c]);
  state = checkIn(state, 'open', second, [other]);
  state = dispatch(state, 'open-court-scoring', {courtId: first, target: 15});
  const baselineQueue = structuredClone(state.open);
  const walkIn = {name: 'Walk-in player', skill: 'Intermediate'};
  const options = {courtId: first, sides: [[b, a], [c, walkIn]]};
  assert.throws(() => dispatch(state, 'book-pair-match', {...options, sides: [[b, a], [c, {name: '', skill: 'Beginner'}]]}), /display name/);
  assert.throws(() => dispatch(state, 'book-pair-match', {...options, sides: [[b, a], [c, other]]}), /available/);
  assert.throws(() => dispatch(state, 'book-pair-match', {...options, sides: [[b, a], [b, walkIn]]}), /different players/);
  assert.throws(() => dispatch(state, 'book-pair-match', {...options, sides: [[b, optional], [a, c]]}), /same side/);
  assert.deepEqual(state.open, baselineQueue);
  assert.equal(state.players.length, 7);
  assert.deepEqual(availablePairMatchPlayers(state, first).map(player => player.id), [a, b, c, waitingA, waitingB, optional]);

  state = dispatch(state, 'book-pair-match', options);
  const match = state.matches.at(-1);
  const walkInId = state.players.at(-1).id;
  assert.equal(match.directPairing, true);
  assert.equal(match.mode, 'open');
  assert.deepEqual(match.sides.map(side => side.playerIds), [[b, a], [c, walkInId]]);
  assert.deepEqual(match.sides.map(side => side.entryIds), [[baselineQueue[1].id], [baselineQueue[2].id]]);
  assert.deepEqual(state.open.map(entry => entry.status), ['waiting', 'called', 'called', 'waiting']);
  assert.deepEqual(availablePairMatchPlayers(state, first).map(player => player.id), [waitingA, waitingB, optional]);
  assert.equal(courtPlayerIds(state, 'open', first).size, 6);
  const cancelled = dispatch(state, 'cancel-match', {matchId: match.id, absentId: b});
  assert.deepEqual(cancelled.open, baselineQueue);

  state = dispatch(state, 'start-score', {matchId: match.id});
  assert.deepEqual(state.matches.at(-1).rules, {target: 15, margin: 2});
  assert.equal(state.matches.at(-1).scoring.doubles, true);
  assert.deepEqual(state.open.map(entry => entry.status), ['waiting', 'playing', 'playing', 'waiting']);
  for (let i = 0; i < 15; i++) state = dispatch(state, 'rally', {matchId: match.id, side: 0});
  state = dispatch(state, 'save-result', {matchId: match.id, requeue: false});
  assert.deepEqual(state.open, baselineQueue);
  assert.deepEqual(state.matches.at(-1).result, [15, 0]);
  assert.equal(state.courts[0].status, 'available');
  assert.equal(courtCheckIn(state, 'open', undefined, walkInId), undefined);
});

test('pair matches reject reserved, occupied and full courts independently of the Open Play singles setting', () => {
  let state = dispatch(roster(20), 'settings', {openSize: 2});
  const [first, second, third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  const matchup = {courtId: first, sides: [ids.slice(0, 2), ids.slice(2, 4)]};
  assert.throws(() => dispatch(state, 'book-pair-match', {...matchup, courtId: null}), /free Open Play court/);
  state = dispatch(state, 'new-tournament', {courtIds: [third]});
  assert.throws(() => dispatch(state, 'book-pair-match', {...matchup, courtId: third}), /reserved/);
  for (const id of ids.slice(4, 20)) state = checkIn(state, 'open', first, [id]);
  assert.throws(() => dispatch(state, 'book-pair-match', matchup), /full/);
  state = dispatch(state, 'queue-action', {mode: 'open', action: 'pause', id: state.open[0].id});
  assert.throws(() => dispatch(state, 'book-pair-match', {...matchup, sides: [ids.slice(4, 6), ids.slice(6, 8)]}), /available/);
  const available = {...matchup, sides: [ids.slice(5, 7), ids.slice(7, 9)]};
  state = dispatch(state, 'book-pair-match', available);
  assert.equal(state.matches.at(-1).sides[0].playerIds.length, 2);
  assert.equal(state.settings.openSize, 2);
  assert.throws(() => dispatch(state, 'book-pair-match', available), /unavailable/);
  assert.throws(() => dispatch(state, 'book-pair-match', {...available, courtId: second}), /available/);

  const names = ['Pia', 'Ana', 'Dani', 'Kim'];
  const walkIns = names.map(name => ({name, skill: 'Beginner'}));
  state = dispatch(state, 'book-pair-match', {courtId: second, sides:[walkIns.slice(0, 2), walkIns.slice(2)]});
  assert.deepEqual(state.players.slice(-4).map(player => player.name), names);
  assert.deepEqual(queueEntries(state, 'open', second), []);
});

test('bulk clear removes only selected waiting or paused entries in the current Open Play queue', () => {
  let state = roster(10);
  const [first, second, third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  for (const id of ids.slice(0, 6)) state = checkIn(state, 'open', first, [id]);
  state = checkIn(state, 'open', second, [ids[6]]);
  state = checkIn(state, 'open', null, [ids[7]]);
  state = dispatch(state, 'call-next', { courtId: first, scopeOnly: true });
  const matchId = state.courts[0].matchId;
  const active = state.open.filter(entry => entry.status === 'called');
  const paused = state.open.find(entry => entry.playerIds[0] === ids[4]);
  state = dispatch(state, 'queue-action', { mode: 'open', id: paused.id, action: 'pause' });
  // Active in another mode while still marked waiting in this queue.
  state = dispatch(state, 'new-tournament', { division: 'Open singles' });
  for (const id of [ids[5], ids[8]]) state = dispatch(state, 'register-entrant', { playerIds: [id] });
  state = dispatch(state, 'generate-tournament');
  state = dispatch(state, 'assign-match', { matchId: state.matches.at(-1).id, courtId: third });
  assert.deepEqual(clearableOpenEntries(state, first).map(entry => entry.id), [paused.id]);
  const selection = [paused.id, ...active.map(entry => entry.id)];
  state = checkIn(state, 'open', first, [ids[9]]);
  assert.throws(() => dispatch(state, 'clear-open-queue'), /court queue/);

  const cleared = dispatch(state, 'clear-open-queue', { courtId: first, entryIds: selection });
  assert.deepEqual(queueEntries(cleared, 'open', first).map(entry => entry.playerIds[0]),
    [...active.map(entry => entry.playerIds[0]), ids[5], ids[9]]);
  assert.equal(queueEntries(cleared, 'open', second).length, 1);
  assert.equal(queueEntries(cleared, 'open', null).length, 1);
  assert.equal(cleared.courts[0].matchId, matchId);
  assert.deepEqual(cleared.players, state.players);
  assert.deepEqual(cleared.matches, state.matches);
  const afterScoring = dispatch(cleared, 'start-score', { matchId });
  const afterClear = dispatch(afterScoring, 'clear-open-queue', { courtId: first });
  assert.equal(queueEntries(afterClear, 'open', first).filter(entry => entry.status === 'playing').length, 4);
  assert.equal(queueEntries(afterClear, 'open', first).length, 5);
});

test('legacy modes release courts and players while preserving their completed results', () => {
  let state = roster(8);
  const [first, second] = state.courts;
  const ids = state.players.map(player => player.id);
  for (const id of ids.slice(4)) state = checkIn(state, 'open', second.id, [id]);
  state = dispatch(state, 'call-next', { courtId: second.id });
  const existing = structuredClone(state.matches[0]);
  for (const id of ids.slice(0, 4)) state = checkIn(state, 'open', first.id, [id]);
  const retiredGame = { ...existing, id: 'old-mixer', mode: 'mixer', status: 'playing', courtId: first.id };
  retiredGame.sides = existing.sides.map((side, i) => ({ ...side, playerIds: ids.slice(i * 2, i * 2 + 2) }));
  const history = { ...retiredGame, id: 'old-challenge', mode: 'challenge', status: 'final', courtId: null, result: [11, 8] };
  state.matches.push(retiredGame, structuredClone(history));
  Object.assign(state.courts[0], { status: 'playing', matchId: retiredGame.id });
  state.mixer.push({ playerId: ids[0], courtId: first.id });
  state.challenge.push({ playerIds: ids.slice(0, 2), courtId: first.id });
  for (const mode of ['mixer', 'challenge']) {
    assert.throws(() => checkIn(state, mode, first.id, [ids[0]]), /choose a play mode/i);
  }
  assert.throws(() => dispatch(state, 'start-score', { matchId: retiredGame.id }), /retired/);
  const upgraded = retireLegacyModes(structuredClone(state));
  assert.deepEqual(upgraded.mixer, []);
  assert.deepEqual(upgraded.challenge, []);
  assert.equal(upgraded.matches[1].status, 'cancelled');
  assert.equal(upgraded.matches[1].courtId, null);
  assert.equal(upgraded.players.length, 8);
  assert.deepEqual(upgraded.matches[2], history);
  assert.deepEqual(upgraded.matches[0], existing);
  assert.equal(upgraded.courts[0].status, 'available');
  const called = dispatch(upgraded, 'call-next', { courtId: first.id });
  assert.equal(called.matches.at(-1).courtId, first.id);
});

test('tournament arrivals stay separate from registration and expire with the event', () => {
  let state = roster(18);
  const [first, second] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  assert.throws(() => checkIn(state, 'tournament', first, [ids[0]]), /tournament/);
  state = dispatch(state, 'new-tournament', { division: 'Open singles' });
  const event = state.tournament.id;
  for (const id of ids.slice(0, 16)) state = checkIn(state, 'tournament', first, [id]);
  assert.throws(() => checkIn(state, 'tournament', first, [ids[16]]), /full/);
  assert.throws(() => checkIn(state, 'tournament', second, [ids[0]]), /already checked in/);
  state = checkIn(state, 'tournament', second, [ids[16]]);
  assert.equal(state.tournament.entrants.length, 0);
  for (const id of [ids[0], ids[17]]) state = dispatch(state, 'register-entrant', { playerIds: [id] });
  state = dispatch(state, 'generate-tournament');
  const match = state.matches.at(-1);
  assert.throws(() => dispatch(state, 'assign-match', { matchId: match.id, courtId: first }), /full/);
  state = dispatch(state, 'assign-match', { matchId: match.id, courtId: second });
  assert.equal(courtPlayerIds(state, 'tournament', second).size, 3);
  state = dispatch(state, 'cancel-match', { matchId: match.id });
  state = dispatch(state, 'new-tournament', { confirm: true });
  assert.deepEqual(state.courtCheckIns, []);
  assert.throws(() => dispatch(state, 'join', { mode: 'tournament', courtId: first, eventId: event, playerIds: [ids[0]] }), /no longer active/);
});

test('a reserved tournament court keeps its check-ins and matches separate from Open Play', () => {
  let state = roster(7);
  const [first, second] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  state = dispatch(state, 'new-tournament', { division: 'Open singles', courtIds: [first] });
  const eventId = state.tournament.id;
  assert.equal(tournamentUsesCourt(state, first), true);
  assert.equal(tournamentUsesCourt(state, second), false);
  assert.equal(openPlayUsesCourt(state, first), false);
  assert.equal(openPlayUsesCourt(state, second), true);
  assert.throws(() => checkIn(state, 'open', first, [ids[0]]), /reserved for the tournament/i);
  assert.throws(() => checkIn(state, 'tournament', second, [ids[0]]), /selected courts/i);
  state = checkIn(state, 'tournament', first, [ids[0]]);
  const [arrival] = state.courtCheckIns;
  assert.throws(() => dispatch(state, 'queue-action', { mode: 'tournament', id: arrival.id, action: 'move-court', courtId: second }), /selected courts/i);
  for (const id of ids.slice(2, 6)) state = checkIn(state, 'open', null, [id]);
  const [waiting] = state.open;
  assert.throws(() => dispatch(state, 'queue-action', { mode: 'open', id: waiting.id, action: 'move-court', courtId: first }), /reserved for the tournament/i);
  assert.throws(() => dispatch(state, 'call-next', { courtId: first }), /reserved for the tournament/i);
  assert.deepEqual(nextCourtGroup(state, first), {});
  assert.equal(nextCourtGroup(state).court.id, second);
  state = dispatch(state, 'call-selected', { entryIds: state.open.map(entry => entry.id) });
  assert.equal(state.matches.at(-1).courtId, second);

  for (const id of ids.slice(0, 2)) state = dispatch(state, 'register-entrant', { playerIds: [id] });
  state = dispatch(state, 'generate-tournament');
  const { id: matchId } = state.matches.at(-1);
  assert.throws(() => dispatch(state, 'assign-match', { matchId, courtId: second }), /selected courts/i);
  assert.throws(() => dispatch(state, 'start-score', { matchId, courtId: second }), /selected courts/i);
  state = dispatch(state, 'start-score', { matchId, courtId: first });
  assert.equal(state.matches.at(-1).courtId, first);
  assert.equal(state.tournament.id, eventId);
});

test('tournament court changes protect check-ins, games and valid court selection', () => {
  let state = roster(5);
  const [first, second, third] = state.courts.map(court => court.id);
  const ids = state.players.map(player => player.id);
  state = checkIn(state, 'open', third, [ids[0]]);
  state = dispatch(state, 'new-tournament', { division: 'Open singles' });
  const eventId = state.tournament.id;
  const select = (current, courtIds) => dispatch(current, 'tournament-courts', { eventId, courtIds });
  for (const courtIds of [[], ['missing'], [first, first]]) {
    assert.throws(() => select(state, courtIds), /choose one or more different courts/i);
  }
  assert.throws(() => select(state, [third]), /move or remove Open Play check-ins/i);
  state = checkIn(state, 'tournament', second, [ids[0]]);
  assert.throws(() => select(state, [first]), /move or remove Tournament check-ins/i);
  state = select(state, [first, second]);
  assert.throws(() => dispatch(state, 'settings', { courts: 1 }), /selected courts/i);
  for (const id of ids.slice(1)) state = checkIn(state, 'open', null, [id]);
  // Court 3 has its own scoped queue, and Courts 1 and 2 are reserved.
  assert.throws(() => dispatch(state, 'call-next', { courtId: null, scopeOnly: true }), /eligible/i);
  state = dispatch(state, 'queue-action', { mode: 'open', id: state.open[0].id, action: 'remove' });
  state = dispatch(state, 'call-next', { courtId: null, scopeOnly: true });
  assert.equal(state.matches.at(-1).courtId, third);
  assert.throws(() => select(state, [first, second, third]), /finish or release the active Open Play game/i);
  state = select(state, null);
  assert.equal(state.tournament.courtIds, undefined);
  assert.equal(openPlayUsesCourt(state, second), true);
  assert.equal(tournamentUsesCourt(state, third), true);
});

test('the last tournament result releases the reserved courts and allows a safe reopen', () => {
  let state = roster(3);
  const courtId = state.courts[0].id;
  const ids = state.players.map(player => player.id);
  state = dispatch(state, 'new-tournament', { division: 'Open singles', courtIds: [courtId] });
  state = checkIn(state, 'tournament', courtId, [ids[0]]);
  for (const id of ids.slice(0, 2)) state = dispatch(state, 'register-entrant', { playerIds: [id] });
  state = dispatch(state, 'generate-tournament');
  const { id: matchId } = state.matches.at(-1);
  state = dispatch(state, 'assign-match', { matchId });
  assert.equal(state.matches.at(-1).courtId, courtId);
  state = dispatch(state, 'save-result', { matchId, result: [11, 0] });
  assert.equal(state.tournament.status, 'completed');
  assert.deepEqual(state.tournament.courtIds, [courtId]);
  assert.equal(openPlayUsesCourt(state, courtId), true);
  assert.equal(tournamentUsesCourt(state, courtId), false);
  assert.throws(() => checkIn(state, 'tournament', courtId, [ids[2]]), /no longer active/i);
  state = checkIn(state, 'open', courtId, [ids[2]]);
  assert.throws(() => dispatch(state, 'edit-result', { matchId, result: null }), /move or remove Open Play check-ins/i);
  assert.deepEqual(state.matches.at(-1).result, [11, 0]);

  state = dispatch(state, 'queue-action', { mode: 'open', id: state.open[0].id, action: 'remove' });
  state = dispatch(state, 'edit-result', { matchId, result: null });
  assert.equal(state.tournament.status, 'active');
  assert.equal(openPlayUsesCourt(state, courtId), false);
  assert.equal(state.matches.at(-1).status, 'ready');
});

test('pool games keep their courts reserved until the playoff final is saved', () => {
  let state = roster(6);
  const courtId = state.courts[0].id;
  state = dispatch(state, 'new-tournament', { division: 'Open singles', format: 'pool', courtIds: [courtId] });
  for (const { id } of state.players) state = dispatch(state, 'register-entrant', { playerIds: [id] });
  state = dispatch(state, 'generate-tournament');
  for (const match of state.matches) state = dispatch(state, 'save-result', { matchId: match.id, result: [11, 0] });
  assert.equal(state.tournament.status, 'active');
  assert.equal(openPlayUsesCourt(state, courtId), false);
  for (const match of state.matches.filter(game => game.section === 'Playoffs')) {
    state = dispatch(state, 'save-result', { matchId: match.id, result: [11, 0] });
  }
  assert.equal(state.tournament.status, 'completed');
  assert.equal(openPlayUsesCourt(state, courtId), true);
});
