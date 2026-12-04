import assert from 'node:assert/strict';
import test from 'node:test';
import { COURT_CAPACITY, courtCheckIn, courtPlayerIds, queueEntries } from '../js/court-queues.js';
import { clearableOpenEntries, dispatch, eligible, emptyState, nextCourtGroup, nextGroup, openCourtTarget, openPlayRules, openPlayUsesCourt, retireLegacyModes, tournamentUsesCourt } from '../js/engine.js';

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
