import test from 'node:test';
import assert from 'node:assert/strict';
import { correctTournament, generateTournament, tournamentPodium, uid } from '../js/tournament.js';

function event(format, count, options = {}) {
  return {
    id: uid(), format, status: 'active', division: 'Open singles', target: 11, margin: 2, pools: 2, qualify: 2,
    entrants: Array.from({length: count}, (_, index) => ({id: uid(), name: `Seed ${index + 1}`, playerIds: [uid()]})),
    ...options
  };
}

function podiumPlace(place, entrant) {
  return {place, name: entrant.name, playerIds: entrant.playerIds};
}

function finish(tournament, matches, section) {
  let next;
  while ((next = matches.find(match => match.status === 'ready' && (!section || match.section === section)))) {
    correctTournament(tournament, matches, next, [11, 0]);
  }
}

test('a single-elimination podium uses final snapshots and the scored third-place match', () => {
  const tournament = event('single', 4, {playForThird: true});
  const matches = generateTournament(tournament);
  const [first, second, title, third] = matches;
  for (const match of [first, second, title]) correctTournament(tournament, matches, match, [11, 0]);
  assert.deepEqual(tournamentPodium(tournament, matches), []);
  correctTournament(tournament, matches, third, [0, 11]);
  const champion = title.sides[0];
  Object.assign(tournament.entrants.find(entrant => entrant.id === champion.id), {name: 'Changed after the final', playerIds: [uid()]});
  const unrelated = {...title, eventId: uid(), status: 'ready'};
  const expected = [podiumPlace(1, champion), podiumPlace(2, title.sides[1]), podiumPlace(3, third.sides[1])];
  assert.deepEqual(tournamentPodium(tournament, [...matches, unrelated]), expected);
  correctTournament(tournament, matches, third, null);
  assert.deepEqual(tournamentPodium(tournament, matches), []);
});

test('a double-elimination podium uses the last required final', () => {
  for (const forceReset of [false, true]) {
    const tournament = event('double', 4);
    const matches = generateTournament(tournament);
    finish(tournament, matches, 'Winners');
    finish(tournament, matches, 'Lower');
    const [grandFinal, reset] = matches.filter(match => match.section === 'Finals');
    correctTournament(tournament, matches, grandFinal, forceReset ? [0, 11] : [11, 0]);
    if (forceReset) {
      assert.deepEqual(tournamentPodium(tournament, matches), []);
      correctTournament(tournament, matches, reset, [0, 11]);
    } else assert.equal(reset.status, 'void');
    const decidingGame = forceReset ? reset : grandFinal;
    const champion = decidingGame.sides.find(side => side.id === decidingGame.winner);
    const runnerUp = decidingGame.sides.find(side => side.id === decidingGame.loser);
    assert.deepEqual(tournamentPodium(tournament, matches), [podiumPlace(1, champion), podiumPlace(2, runnerUp)]);
  }
});

test('pool events award places from the playoff final without assigning an unplayed bronze', () => {
  for (const format of ['pool', 'playoffs']) {
    const tournament = event(format, 6);
    const matches = generateTournament(tournament);
    finish(tournament, matches, 'Pool play');
    assert.deepEqual(tournamentPodium(tournament, matches), []);
    finish(tournament, matches, 'Playoffs');
    const title = matches.filter(match => match.section === 'Playoffs').at(-1);
    assert.deepEqual(tournamentPodium(tournament, matches), [podiumPlace(1, title.sides[0]), podiumPlace(2, title.sides[1])]);
  }
});

test('a Round Robin podium follows the standings tiebreaks and retains the played lineup', () => {
  const tournament = event('round', 3);
  const matches = generateTournament(tournament);
  const [first, second, third] = tournament.entrants;
  const results = [ [first, second, 9], [second, third, 0], [third, first, 0] ];
  for (const [winner, loser, losingPoints] of results) {
    const match = matches.find(game => game.sides.some(side => side.id === winner.id) && game.sides.some(side => side.id === loser.id));
    correctTournament(tournament, matches, match, match.sides[0].id === winner.id ? [11, losingPoints] : [losingPoints, 11]);
  }
  const expected = [podiumPlace(1, second), podiumPlace(2, third), podiumPlace(3, first)];
  second.name = 'Changed after last match';
  second.playerIds = [uid()];
  assert.deepEqual(tournamentPodium(tournament, matches), expected);
});
