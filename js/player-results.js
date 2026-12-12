import {config} from '../config.js';

const localResultKey = 'dill-next-player-result-preview';
const tokenPattern = /^[a-f0-9]{64}$/;
const resultsLifetime = 7 * 24 * 60 * 60 * 1000;

function completedMatch(match) {
  return match.status === 'final' && ['open', 'tournament'].includes(match.mode);
}

export function playersWithResults(state) {
  const participants = new Set(state.matches.filter(completedMatch)
    .flatMap(match => match.sides.flatMap(side => side?.playerIds ?? [])));
  return state.players.filter(player => participants.has(player.id));
}

export function previewPlayerResults(state, playerId) {
  const player = state.players.find(person => person.id === playerId);
  const matches = state.matches.filter(match => completedMatch(match) &&
    match.sides.some(side => side?.playerIds.includes(playerId)));
  if (!player || !matches.length) throw new Error('Choose a player with a completed game.');

  const report = {
    player_name: player.name,
    session_title: state.session.title,
    matches: matches.reverse().sort((a, b) => (b.finished ?? '').localeCompare(a.finished ?? '')).map(match => {
      const [sideA, sideB] = match.sides;
      const score = match.result ?? null;
      return {
        id: match.id, label: match.label, mode: match.mode,
        side_a: sideA.name, side_b: sideB.name, score, finished: match.finished,
        outcome: score ? ((score[0] > score[1]) === sideA.playerIds.includes(playerId) ? 'Win' : 'Loss') : 'Unscored',
        court_name: state.courts.find(court => court.id === match.playedCourtId)?.name ?? null,
      };
    }),
  };
  const token = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
  localStorage.setItem(localResultKey, JSON.stringify({token, report, expires: Date.now() + resultsLifetime}));
  return token;
}

export async function readPlayerResults(token, {local = false} = {}) {
  if (!tokenPattern.test(token)) return null;
  if (local) {
    const saved = JSON.parse(localStorage.getItem(localResultKey) || 'null');
    return saved?.token === token && saved.expires > Date.now() ? saved.report : null;
  }

  const {createClient} = await import('../vendor/supabase.js');
  const client = createClient(config.supabaseUrl, config.supabaseKey, {
    auth: {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false},
  });
  const {data, error} = await client.rpc('read_player_results', {p_token: token});
  if (error) throw error;
  return data;
}
