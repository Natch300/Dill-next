import assert from 'node:assert/strict';
import test from 'node:test';
import {dispatch, emptyState} from '../js/engine.js';
import {EventHistory, HISTORY_DRAFT, stageHistory} from '../js/event-history.js';
import {tournamentPodium} from '../js/tournament.js';

test('a previous tournament saves separately from Open Play and keeps just its own results', async t => {
  const storage = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {setItem: (key, value) => storage.set(key, value)},
    configurable: true,
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  let state = emptyState();
  for (const name of ['Ari', 'Bea', 'Court regular']) {
    state = dispatch(state, 'add-player', {name, skill:'Beginner'});
  }
  state = dispatch(state, 'join', {playerIds:[state.players[2].id]});
  state = dispatch(state, 'new-tournament', {name:'Sunday Cup', division:'Open singles'});
  for (const player of state.players.slice(0, 2)) {
    state = dispatch(state, 'register-entrant', {playerIds:[player.id]});
  }
  state = dispatch(state, 'generate-tournament');
  const eventId = state.tournament.id;
  const matchId = state.matches[0].id;
  state = dispatch(state, 'start-score', {matchId, courtId:state.courts[0].id});
  for (let i = 0; i < 11; i++) state = dispatch(state, 'rally', {matchId, side:0});
  stageHistory(state, 'tournament');
  const stagedScore = JSON.parse(storage.get(HISTORY_DRAFT)).snapshot.matches[0].scoring;
  assert.deepEqual(stagedScore.points, [11, 0]);
  assert.equal(stagedScore.history, undefined);
  state = dispatch(state, 'save-result', {matchId});
  state = dispatch(state, 'new-tournament', {name:'Monday Cup', confirm:true});

  stageHistory(state, 'tournament', eventId);
  const tournamentDraft = JSON.parse(storage.get(HISTORY_DRAFT));
  assert.equal(tournamentDraft.kind, 'tournament');
  assert.equal(tournamentDraft.title, 'Sunday Cup');
  assert.equal(tournamentDraft.snapshot.tournament.id, eventId);
  assert.deepEqual(tournamentDraft.snapshot.players.map(player => player.name), ['Ari', 'Bea']);
  assert.deepEqual(tournamentDraft.snapshot.matches.map(match => match.id), [matchId]);
  assert.deepEqual(tournamentDraft.snapshot.matches[0].result, [11, 0]);
  assert.deepEqual(tournamentPodium(tournamentDraft.snapshot.tournament, tournamentDraft.snapshot.matches)
    .map(place => place.name), ['Ari', 'Bea']);
  assert.equal(tournamentDraft.snapshot.open, undefined);

  stageHistory(state);
  const openDraft = JSON.parse(storage.get(HISTORY_DRAFT));
  const history = new EventHistory();
  const saved = new Map();
  history.user = {id:'example-user'};
  history.client = {from: table => {
    assert.equal(table, 'event_history');
    return {upsert(row) { saved.set(row.event_id, row); return {error:null}; }};
  }};
  delete openDraft.kind; // Compatibility with pending Open Play drafts made before tournament history.
  await history.save(openDraft);
  await history.save(tournamentDraft);
  assert.equal(saved.size, 2);
  assert.equal(saved.get(state.session.id).summary.kind, 'open');
  assert.deepEqual(saved.get(eventId).summary, {kind:'tournament', players:2, games:1});
});
