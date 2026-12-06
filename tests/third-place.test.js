import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, dispatch } from '../js/engine.js';
import { tournamentRules, tournamentStage } from '../js/tournament.js';

function registration(count, options = {}) {
  let state = emptyState();
  for (let i = 0; i < count; i++) {
    state = dispatch(state, 'add-player', { name: `Player ${i + 1}`, skill: 'Intermediate' });
  }
  state = dispatch(state, 'new-tournament', {
    format: 'single', division: 'Open singles', earlyTarget: 11, semifinalTarget: 15, finalTarget: 21,
    ...options
  });
  return dispatch(state, 'set-tournament-lineup', {
    eventId: state.tournament.id,
    rows: state.players.map(player => ({ playerIds: [player.id] }))
  });
}

const thirdPlace = state => state.matches.find(match => match.thirdPlace);

function finish(state, match, winner = 0) {
  const { target } = tournamentRules(state.tournament, match, state.matches);
  return dispatch(state, 'save-result', { matchId: match.id, result: winner === 0 ? [target, 0] : [0, target] });
}

test('third place is opt-in and may be changed before generating matches', () => {
  const initial = registration(4);
  const scoring = { eventId: initial.tournament.id, earlyTarget: 11, semifinalTarget: 15, finalTarget: 21, margin: 2 };
  assert.equal(thirdPlace(dispatch(initial, 'generate-tournament')), undefined);
  let state = dispatch(initial, 'tournament-scoring', { ...scoring, playForThird: true });
  state = dispatch(state, 'tournament-scoring', scoring);
  assert.equal(state.tournament.playForThird, true);
  assert.equal(thirdPlace(dispatch(dispatch(state, 'tournament-scoring', {
    ...scoring, playForThird: false
  }), 'generate-tournament')), undefined);
  state = dispatch(state, 'generate-tournament');
  assert.equal(thirdPlace(state).status, 'waiting');
  assert.throws(() => dispatch(state, 'tournament-scoring', { ...scoring, playForThird: false }), /before generating/);
  assert.throws(() => registration(4, { format: 'round', playForThird: true }), /available in single elimination/);
  assert.throws(() => registration(4, { format: 'double', playForThird: true }), /available in single elimination/);
  assert.throws(() => registration(4, { playForThird: 'false' }), /whether to play/);
});

test('single-elimination bronze uses the semifinal losers and inherits the final target in legacy events', () => {
  for (const count of [2, 3, 4, 5, 9]) {
    let state = dispatch(registration(count, { playForThird: true }), 'generate-tournament');
    const bronze = thirdPlace(state);
    if (count < 4) {
      assert.equal(bronze, undefined);
      continue;
    }
    const semifinalIds = bronze.sources.map(source => source.match);
    const final = state.matches.find(match => !match.thirdPlace && match.round === bronze.round);
    assert.deepEqual(bronze.sources.map(source => source.outcome), ['loser', 'loser']);
    assert.equal(bronze.section, final.section);
    assert.throws(() => dispatch(state, 'assign-match', { matchId: bronze.id }), /not ready/);
    while (thirdPlace(state).status !== 'ready') {
      const next = state.matches.find(match => match.status === 'ready' && match.round < bronze.round);
      assert(next, 'Both semifinals have two players');
      state = finish(state, next);
    }
    const semifinals = semifinalIds.map(id => state.matches.find(match => match.id === id));
    assert.deepEqual(thirdPlace(state).sides.map(side => side.id), semifinals.map(match => match.loser));
    assert.deepEqual(state.matches.find(match => match.id === final.id).sides.map(side => side.id), semifinals.map(match => match.winner));
    assert.equal(tournamentStage(state.tournament, thirdPlace(state), state.matches), 'thirdPlace');
    state = dispatch(state, 'start-score', { matchId: bronze.id, courtId: state.courts[0].id });
    assert.equal(thirdPlace(state).scoring.target, 21);
    assert.throws(() => dispatch(state, 'edit-result', { matchId: semifinalIds[0], result: [0, 15] }), /downstream courts/);
    state = finish(state, thirdPlace(state));
    assert.equal(thirdPlace(state).winner, semifinals[0].loser);
    assert.equal(state.matches.find(match => match.id === final.id).status, 'ready');
    assert.throws(() => dispatch(state, 'edit-result', { matchId: semifinalIds[0], result: [0, 15] }), /later results/);
  }
});

test('third-place scoring has an independent target and a started game keeps its rules', () => {
  let state = dispatch(registration(4, { playForThird: true, thirdPlaceTarget: 9 }), 'generate-tournament');
  const bronzeId = thirdPlace(state).id;
  for (const game of state.matches.filter(game => game.status === 'ready')) state = finish(state, game);
  const final = state.matches.find(game => game.id !== bronzeId && game.round === thirdPlace(state).round);
  assert.equal(tournamentRules(state.tournament, final, state.matches).target, 21);
  assert.equal(tournamentRules(state.tournament, thirdPlace(state), state.matches).target, 9);
  state = finish(state, final);
  assert.equal(state.tournament.status, 'active');

  const settings = {eventId:state.tournament.id, earlyTarget:11, semifinalTarget:15, finalTarget:21, margin:2};
  assert.throws(() => dispatch(state, 'tournament-scoring', { ...settings, thirdPlaceTarget: 0 }), /targets/);
  state = dispatch(state, 'tournament-scoring', { ...settings, thirdPlaceTarget: 7 });
  state = dispatch(state, 'start-score', { matchId: bronzeId, courtId: state.courts[0].id });
  state = dispatch(state, 'tournament-scoring', { ...settings, thirdPlaceTarget: 13 });
  assert.equal(thirdPlace(state).scoring.target, 7);
  assert.equal(tournamentRules(state.tournament, thirdPlace(state), state.matches).target, 7);
  assert.throws(() => dispatch(state, 'save-result', { matchId: bronzeId, result: [6, 0] }), /to 7/);
  for (let i = 0; i < 7; i++) state = dispatch(state, 'rally', { matchId: bronzeId, side: 0 });
  state = dispatch(state, 'save-result', { matchId: bronzeId });
  assert.deepEqual(thirdPlace(state).result, [7, 0]);
  assert.equal(state.tournament.status, 'completed');
  state = dispatch(state, 'edit-result', { matchId: bronzeId, result: [7, 4] });
  assert.equal(state.tournament.status, 'completed');
  assert.equal(thirdPlace(state).rules.target, 7);
  state = dispatch(state, 'edit-result', { matchId: bronzeId, result: null });
  assert.equal(state.tournament.status, 'active');
});

test('pool playoffs seed and reseed one third-place match using the qualified bracket', () => {
  for (const [format, qualify] of [['pool', 1], ['pool', 2], ['playoffs', 3]]) {
    let state = dispatch(registration(6, { format, qualify, playForThird: true, thirdPlaceTarget: 9 }), 'generate-tournament');
    assert.equal(thirdPlace(state), undefined);
    for (const game of state.matches) state = finish(state, game);
    if (qualify === 1) {
      assert.equal(thirdPlace(state), undefined);
      continue;
    }
    const poolGame = state.matches[0];
    const originalBronze = thirdPlace(state);
    assert.equal(originalBronze.section, 'Playoffs');
    state = dispatch(state, 'edit-result', { matchId: poolGame.id, result: [0, 11] });
    assert.equal(state.matches.filter(match => match.thirdPlace).length, 1);
    assert.notEqual(thirdPlace(state).id, originalBronze.id);
    let count = 0;
    while (thirdPlace(state).status !== 'ready') {
      const next = state.matches.find(match => match.section === 'Playoffs' && match.status === 'ready');
      assert(next);
      assert(++count < 8);
      state = finish(state, next);
    }
    state = finish(state, thirdPlace(state), 1);
    assert.deepEqual(thirdPlace(state).result, [0, 9]);
    assert.equal(thirdPlace(state).winner, thirdPlace(state).sides[1].id);
    assert.throws(() => dispatch(state, 'edit-result', { matchId: poolGame.id, result: [11, 0] }), /later results/);
  }
});
