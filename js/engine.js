import { startScore, rally, undo, validResult } from './scoring.js';
import { uid, generateTournament, correctTournament, tournamentRules, validateTournamentRules, hasPlayoffs, seedPlayoffs, resolveMatches, supportsThirdPlace, tournamentStatus } from './tournament.js';
import { COURT_CAPACITY, courtCapacity, courtCheckIn, courtPlayerIds, entryPlayers, queueEntries } from './court-queues.js';
export const modes = { open: 'Open Play', tournament: 'Tournament' };
export const skills = ['Beginner', 'Intermediate', 'Advanced'];
export const openPlayTargets = [11, 15, 21];
const defaultOpenTarget = openPlayTargets[0];
const fail = message => { throw new Error(message); };
function setThirdPlace(tournament, enabled) {
  if (typeof enabled !== 'boolean') fail('Choose whether to play a third-place match.');
  if (enabled && !supportsThirdPlace(tournament)) fail('Third-place matches are available in single elimination and pool playoffs.');
  if (tournament.status !== 'registration' && enabled !== (tournament.playForThird === true)) {
    fail('Set the third-place match option before generating matches.');
  }
  tournament.playForThird = enabled;
}
export function emptyState() {
  return { schema: 1, settings: { name: 'Dill Next', accent: '#d5f36b', openSize: 4, matching: 'mixed' },
    session: { id: uid(), title: 'Open Play', created: new Date().toISOString() },
    courts: Array.from({ length: 3 }, (_, i) => ({ id: uid(), name: `Court ${i + 1}`, status: 'available', matchId: null })),
    players: [], open: [], mixer: [], challenge: [], courtCheckIns: [], tournament: null, matches: [], events: [], round: 0 };
}
const retiredModes = ['mixer', 'challenge'];
export function retireLegacyModes(state) {
  // Keep the legacy fields for older Supabase schemas and preserve match history.
  for (const mode of retiredModes) state[mode] = [];
  for (const match of state.matches) {
    if (!retiredModes.includes(match.mode)) continue;
    if (!match.courtId && ['final', 'cancelled'].includes(match.status)) continue;
    const court = state.courts.find(item => item.matchId === match.id);
    if (court) {
      court.matchId = null;
      court.status = 'available';
    }
    match.courtId = null;
    if (match.status !== 'final') match.status = 'cancelled';
  }
  return state;
}
export function normalizeTournamentStatus(state) {
  if (state.tournament) state.tournament.status = tournamentStatus(state.tournament, state.matches);
  return state;
}
export const player = (s, id) => s.players.find(p => p.id === id);
export const activeMatch = (s, court) => s.matches.find(m => m.id === court.matchId);
const tournamentOngoing = tournament => ['registration', 'active'].includes(tournament?.status);
export function tournamentUsesCourt(s, courtId) {
  return tournamentOngoing(s.tournament) && (s.tournament.courtIds?.includes(courtId) ?? true);
}
export function openPlayUsesCourt(s, courtId) {
  return !(tournamentOngoing(s.tournament) && s.tournament.courtIds?.includes(courtId));
}
export const openCourtTarget = court => court?.openTarget ?? defaultOpenTarget;
export function openPlayRules(s, match) {
  const court = s.courts.find(item => item.id === match.courtId);
  // An old in-progress game's scoring state already contains its original target.
  const target = match.rules?.target ?? match.scoring?.target ?? openCourtTarget(court);
  return { target, margin: 2 };
}
const active = s => s.matches.filter(m => m.courtId && !['final', 'cancelled'].includes(m.status));
export const busyPlayers = s => new Set(active(s).flatMap(m => m.sides.flatMap(e => e?.playerIds ?? [])));
function courtEligibleFor(s, mode, courtId) {
  return mode === 'tournament' ? tournamentUsesCourt(s, courtId) : openPlayUsesCourt(s, courtId);
}
function checkCourtUse(s, mode, court) {
  if (courtEligibleFor(s, mode, court.id)) return;
  if (mode === 'open') fail(`${court.name} is reserved for the tournament. Choose another Open Play court.`);
  if (!tournamentOngoing(s.tournament)) fail('This tournament is no longer active.');
  fail(`${court.name} is outside this tournament’s selected courts.`);
}
function setTournamentCourts(s, courtIds) {
  if (courtIds === null) {
    delete s.tournament.courtIds;
    return;
  }
  if (!Array.isArray(courtIds) || !courtIds.length || new Set(courtIds).size !== courtIds.length ||
      courtIds.some(id => !s.courts.some(court => court.id === id))) {
    fail('Choose one or more different courts for the tournament.');
  }
  s.tournament.courtIds = [...courtIds];
}
function updateTournamentResult(s, match, result) {
  const tournament = s.tournament;
  if (!tournament || tournament.id !== match.eventId) fail('Choose a match from the current tournament.');
  correctTournament(tournament, s.matches, match, result);
  const status = tournamentStatus({ ...tournament, status: 'active' }, s.matches);
  if (status === 'active' && tournament.status === 'completed' && tournament.courtIds) {
    // A court may have been removed after the event. Keep whichever reserved courts still exist.
    tournament.courtIds = tournament.courtIds.filter(id => s.courts.some(court => court.id === id));
    if (!tournament.courtIds.length) delete tournament.courtIds;
  }
  tournament.status = status;
}
export function eligible(s, mode = 'open', courtId) {
  const busy = busyPlayers(s);
  return queueEntries(s, mode, courtId)
    .filter(e => (e.status === 'waiting' || !e.status) && !e.paused && entryPlayers(e).every(id => !busy.has(id)))
    .sort((a, b) => (a.arrived ?? 0) - (b.arrived ?? 0));
}
export function clearableOpenEntries(s, courtId) {
  const busy = busyPlayers(s);
  return queueEntries(s, 'open', courtId).filter(entry =>
    ['waiting', 'paused'].includes(entry.status) && entryPlayers(entry).every(id => !busy.has(id)));
}
export function canClearTournamentEntrants(tournament, matches) {
  return Boolean(tournamentOngoing(tournament) && (tournament.entrants.length || tournament.pairingPlayerIds?.length) && !matches.some(match =>
    match.eventId === tournament.id && (match.courtId || match.started || match.finished || match.scoring ||
      match.result || ['assigned', 'playing', 'final'].includes(match.status))));
}
function removeTournamentPairingPlayers(tournament, playerIds) {
  if (!tournament?.pairingPlayerIds) return;
  const remaining = tournament.pairingPlayerIds.filter(id => !playerIds.includes(id));
  if (remaining.length) tournament.pairingPlayerIds = remaining;
  else delete tournament.pairingPlayerIds;
}
function openEntriesByPlayer(s) {
  return new Map(s.open.flatMap(entry => entry.playerIds.map(id => [id, entry])));
}
function removeQueuePlayers(s, list, entry, playerIds) {
  const remaining = entryPlayers(entry).filter(id => !playerIds.includes(id));
  if (!remaining.length) {
    list.splice(list.indexOf(entry), 1);
    return;
  }
  entry.playerIds = remaining;
  entry.name = remaining.map(id => player(s, id).name).join(' & ');
  if (entry.readyIds) entry.readyIds = entry.readyIds.filter(id => remaining.includes(id));
}
export function availablePairMatchPlayers(s, courtId) {
  const busy = busyPlayers(s);
  const entries = openEntriesByPlayer(s);
  return s.players.filter(({id}) => {
    if (busy.has(id)) return false;
    const entry = entries.get(id);
    return !entry || ((entry.courtId == null || entry.courtId === courtId) &&
      (entry.status === 'waiting' || !entry.status) && !entry.paused &&
      entry.playerIds.every(partnerId => !busy.has(partnerId)));
  });
}
export function openReplacementPlayers(s, matchId, playerId) {
  const match = s.matches.find(game => game.id === matchId);
  if (match?.mode !== 'open' || match.status !== 'called' || !match.courtId || match.scoring ||
      !match.sides.some(side => side.playerIds.includes(playerId))) return [];

  const entries = openEntriesByPlayer(s);
  if (!match.directPairing) {
    // Auto and manually called groups come from one queue, which can be Unassigned.
    const originalEntry = entries.get(playerId) ?? match.sides.flatMap(entryPlayers).map(id => entries.get(id)).find(Boolean);
    if (!originalEntry) return [];
    return eligible(s, 'open', originalEntry.courtId ?? null)
      .filter(entry => entry.playerIds.length === 1).map(entry => player(s, entry.playerIds[0])).filter(Boolean);
  }

  // A direct booking can include walk-ins. Remove the departing player's spot before testing capacity.
  const capacity = courtCapacity(s);
  const courtPlayers = courtPlayerIds(s, 'open', match.courtId);
  courtPlayers.delete(playerId);
  return availablePairMatchPlayers(s, match.courtId).filter(({id}) =>
    (!entries.has(id) || entries.get(id).playerIds.length === 1) &&
    (capacity === null || courtPlayers.has(id) || courtPlayers.size < capacity));
}
export function nextGroup(s, courtId) {
  const size = s.settings.openSize;
  const sameSkill = s.settings.matching === 'same';
  const levels = sameSkill ? new Map(s.players.map(({ id, skill }) => [id, skill])) : null;
  const remainingByQueue = new Map();
  const candidates = [];
  for (const entry of eligible(s, 'open', courtId)) {
    const players = entry.playerIds.length;
    if (players < 1 || players > size / 2 || !openPlayUsesCourt(s, entry.courtId)) continue;
    const level = levels?.get(entry.playerIds[0]);
    if (sameSkill && entry.playerIds.some(id => levels.get(id) !== level)) continue;
    const key = `${entry.courtId ?? ''}:${level ?? ''}`;
    const counts = remainingByQueue.get(key) ?? [0, 0, 0];
    counts[players]++;
    remainingByQueue.set(key, counts);
    candidates.push({ entry, players, counts });
  }

  const group = [];
  let remaining = size;
  let selectedQueue;
  for (const { entry, players, counts } of candidates) {
    if (selectedQueue && counts !== selectedQueue) continue;
    counts[players]--;
    if (players > remaining) continue;
    const need = remaining - players;
    // Take the oldest entry that still leaves enough whole pairs and solos to fill the court.
    const pairs = Math.min(counts[2], Math.floor(need / 2));
    if (need - 2 * pairs > counts[1]) continue;
    selectedQueue = counts;
    group.push(entry);
    remaining = need;
    if (remaining === 0) return group;
  }
  return [];
}
export function estimateWait(s, index = 0, courtId) {
  const games = s.matches.filter(m => m.mode === 'open' && m.status === 'final' && m.started && m.finished
    && (courtId == null || m.playedCourtId === courtId));
  if (games.length < 3) return null;
  const average = games.reduce((sum, m) => sum + (new Date(m.finished) - new Date(m.started)), 0) / games.length / 60000;
  const courts = courtId == null ? s.courts.filter(c => c.status !== 'closed' && openPlayUsesCourt(s, c.id)).length || 1 : 1;
  return Math.max(1, Math.round(average * (1 + Math.floor(index / s.settings.openSize)) / courts));
}
function entrySide(s, entries) {
  return openSide(s, entries.flatMap(e => e.playerIds), entries);
}
function openSide(s, playerIds, entries) {
  return { id: uid(), name: playerIds.map(id => player(s, id).name).join(' & '), playerIds, entryIds: entries.map(e => e.id) };
}
function updateOpenSide(s, side, playerIds) {
  return {
    ...side,
    name: playerIds.map(id => player(s, id).name).join(' & '),
    playerIds: [...playerIds],
    entryIds: s.open.filter(entry => entry.playerIds.some(id => playerIds.includes(id))).map(entry => entry.id),
  };
}
function getCourt(s, id, mode) {
  const c = id ? s.courts.find(c => c.id === id) : s.courts.find(c => c.status === 'available' && courtEligibleFor(s, mode, c.id));
  if (c) checkCourtUse(s, mode, c);
  if (!c || c.status !== 'available' || c.matchId) fail('That court is unavailable. Choose a free court.');
  return c;
}
function checkCapacity(s, mode, court, playerIds) {
  const capacity = courtCapacity(s);
  if (capacity === null) return;
  const players = courtPlayerIds(s, mode, court.id);
  for (const id of playerIds) players.add(id);
  if (players.size > capacity) fail(`${court.name} is full for ${modes[mode]} (maximum ${capacity} players).`);
}
function checkInCourt(s, mode, courtId, playerIds) {
  if (courtId == null) return null;
  const court = s.courts.find(item => item.id === courtId);
  if (!court || court.status === 'closed') fail('This court is closed or unavailable for check-in.');
  checkCourtUse(s, mode, court);
  const onAnotherCourt = active(s).some(match => match.courtId !== court.id
    && match.sides.some(side => side.playerIds.some(id => playerIds.includes(id))));
  if (onAnotherCourt) fail('A player is already playing on another court.');
  checkCapacity(s, mode, court, playerIds);
  return court;
}
export function nextCourtGroup(s, courtId, scopeOnly = false) {
  const courts = s.courts.filter(court => (!courtId || court.id === courtId) && court.status === 'available' && !court.matchId && openPlayUsesCourt(s, court.id));
  if (courtId === null) {
    const court = courts.find(item => courtPlayerIds(s, 'open', item.id).size === 0);
    return court ? { court, group: nextGroup(s, null) } : {};
  }
  // Real-time calls use a full scoped group wherever one is ready.
  const availableGroups = [];
  for (const court of courts) {
    const group = nextGroup(s, court.id);
    if (group.length) availableGroups.push({ court, group });
  }
  if (availableGroups.length) return availableGroups.sort((a, b) => a.group[0].arrived - b.group[0].arrived)[0];
  // General check-in from earlier sessions can supply an empty scoped queue.
  if (scopeOnly) return {};
  const court = courts.find(item => courtPlayerIds(s, 'open', item.id).size === 0);
  if (!court) return {};
  return { court, group: nextGroup(s, null) };
}
function assign(s, m, courtId, called = false) {
  if (m.mode === 'tournament' && m.eventId !== s.tournament?.id) fail('Choose a match from the current tournament.');
  const c = getCourt(s, courtId, m.mode), busy = busyPlayers(s);
  if (m.sides.some(e => !e)) fail('Both sides must be known before assigning a court.');
  const ids = m.sides.flatMap(entryPlayers);
  if (ids.some(id => busy.has(id))) fail('A player is already assigned to another court.');
  checkCapacity(s, m.mode, c, ids);
  c.matchId = m.id; c.status = called ? 'called' : 'reserved';
  m.courtId = c.id; m.status = called ? 'called' : 'assigned'; m.called = new Date().toISOString();
}
function callOpenGame(s, sides, courtId, directPairing = false) {
  const m = { id: uid(), mode: 'open', sides, status: 'ready', courtId: null, result: null, scoring: null, started: null };
  if (directPairing) m.directPairing = true;
  assign(s, m, courtId, true);
  s.matches.push(m);
}
function release(s, m) {
  const c = s.courts.find(c => c.id === m.courtId);
  if (c) { c.matchId = null; c.status = 'available'; }
  m.courtId = null;
}
function addPlayer(s, {id, name, skill, demo}) {
  const displayName = String(name ?? '').trim();
  if (!displayName || displayName.length > 60) fail('Enter a display name of 1–60 characters.');
  if (!skills.includes(skill)) fail('Choose a skill level.');
  const newPlayer = { id: id || uid(), name: displayName, skill, demo: !!demo };
  s.players.push(newPlayer);
  return newPlayer.id;
}
export function dispatch(input, command, payload = {}) {
  const s = normalizeTournamentStatus(retireLegacyModes(structuredClone(input))), p = payload;
  const m = p.matchId ? s.matches.find(m => m.id === p.matchId) : null;
  if (p.matchId && !m) fail('Match not found. Refresh and try again.');
  if (m && !Object.hasOwn(modes, m.mode)) fail('This play mode has been retired.');
  switch (command) {
    case 'register-and-join': {
      const mode = p.mode ?? 'open';
      if (!Object.hasOwn(modes, mode)) fail('Choose a play mode.');
      const ids = [uid()];
      let next = dispatch(s, 'add-player', { id: ids[0], name: p.name, skill: p.skill });
      if (p.partner) { ids.push(uid()); next = dispatch(next, 'add-player', { id: ids[1], name: p.partner, skill: p.skill }); }
      if (mode === 'tournament' && p.courtId == null) {
        if (!p.eventId) return next;
        const tournament = next.tournament;
        if (tournament?.id !== p.eventId || tournament.status !== 'registration') {
          fail('Open the current tournament registration to add a player to the pairing board.');
        }
        tournament.pairingPlayerIds = [...(tournament.pairingPlayerIds ?? []), ...ids];
        return next;
      }
      return dispatch(next, 'join', { mode, courtId: p.courtId, eventId: p.eventId, playerIds: ids, name: p.team });
    }
    case 'add-player': {
      addPlayer(s, p);
      break;
    }
    case 'join': {
      const ids = p.playerIds, mode = p.mode ?? 'open';
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length || ids.some(id => !player(s, id))) fail('Choose distinct registered players.');
      if (!Object.hasOwn(modes, mode)) fail('Choose a play mode.');
      if (mode === 'tournament') {
        if (!tournamentOngoing(s.tournament) || (p.eventId && p.eventId !== s.tournament.id)) fail('This tournament is no longer active.');
        if (!p.courtId) fail('Choose a court for tournament check-in.');
      }
      const singles = mode === 'open' ? s.settings.openSize === 2 : mode === 'tournament' && s.tournament.division.includes('singles');
      if (singles && ids.length !== 1) fail('Singles accepts one player per entry.');
      if (ids.some(id => courtCheckIn(s, mode, undefined, id))) fail('A player is already checked in.');
      const court = checkInCourt(s, mode, p.courtId, ids);
      const scope = court ? { courtId: court.id } : {};
      const entry = { id: uid(), name: p.name || ids.map(id => player(s, id).name).join(' & '), playerIds: ids, arrived: Date.now(), status: 'waiting', ...scope };
      if (mode === 'tournament') {
        (s.courtCheckIns ??= []).push({ ...entry, mode, eventId: s.tournament.id });
      } else {
        s[mode].push({ ...entry, readyIds: [], streak: 0 });
      }
      break;
    }
    case 'queue-action': {
      const mode = p.mode;
      if (!Object.hasOwn(modes, mode)) fail('Invalid queue.');
      const list = mode === 'tournament' ? s.courtCheckIns || [] : s[mode];
      const e = list.find(entry => entry.id === p.id);
      if (!e || (mode === 'tournament' && e.eventId !== s.tournament?.id)) fail('Entry not found.');
      const busy = busyPlayers(s);
      const ids = entryPlayers(e);
      if (['called', 'playing'].includes(e.status) || ids.some(id => busy.has(id))) fail('Release the active call before changing this entry.');
      if (p.action === 'remove') {
        if (p.playerIds) {
          if (!Array.isArray(p.playerIds) || !p.playerIds.length || p.playerIds.some(id => !ids.includes(id))) fail('Choose players in this entry.');
          removeQueuePlayers(s, list, e, p.playerIds);
        } else {
          list.splice(list.indexOf(e), 1);
        }
      }
      else if (p.action === 'move-court') {
        if (mode === 'tournament' && !p.courtId) fail('Choose a court for tournament check-in.');
        const court = checkInCourt(s, mode, p.courtId, entryPlayers(e));
        if (court) e.courtId = court.id;
        else delete e.courtId;
        e.arrived = Date.now();
      }
      else if (mode === 'tournament') fail('Tournament check-ins can only be moved or removed.');
      else if (p.action === 'pause' || p.action === 'resume') {
        e.status = p.action === 'pause' ? 'paused' : 'waiting';
      }
      else if (p.action === 'back') e.arrived = Date.now();
      else fail('Unknown queue action.'); break;
    }
    case 'clear-open-queue': {
      if (p.courtId !== null && !s.courts.some(court => court.id === p.courtId)) fail('Choose a court queue to clear.');
      if (p.entryIds !== undefined && (!Array.isArray(p.entryIds) || p.entryIds.some(id => typeof id !== 'string'))) fail('Choose queue entries to clear.');
      const clearedIds = new Set(clearableOpenEntries(s, p.courtId)
        .filter(entry => p.entryIds === undefined || p.entryIds.includes(entry.id)).map(entry => entry.id));
      s.open = s.open.filter(entry => !clearedIds.has(entry.id));
      break;
    }
    case 'pair-entries': {
      const entries=p.entryIds?.map(id=>s.open.find(e=>e.id===id));
      if(!entries||entries.length!==2||entries[0]===entries[1]||entries.some(e=>!e||e.status!=='waiting'||e.playerIds.length!==1))fail('Choose two waiting solo entries to pair.');
      if(s.settings.openSize!==4)fail('Partners are available in doubles.');
      const courtId = entries[0].courtId ?? null;
      if ((entries[1].courtId ?? null) !== courtId) fail('Choose players from the same court queue.');
      s.open=s.open.filter(e=>!entries.some(x=>x.id===e.id));const ids=entries.flatMap(e=>e.playerIds);
      s.open.push({id:uid(),name:ids.map(id=>player(s,id).name).join(' & '),playerIds:ids,arrived:Math.max(...entries.map(e=>e.arrived)),status:'waiting',readyIds:[],streak:0,...(courtId?{courtId}:{})});break;
    }
    case 'save-open-pairings': {
      const rows=p.rows,size=s.settings.openSize/2;
      if(!Array.isArray(rows)||!rows.length||rows.length>128||rows.some(row=>!Array.isArray(row.playerIds)||row.playerIds.length<1||row.playerIds.length>size))fail('Fill at least one partner row. Singles accepts one player per row.');
      const ids=rows.flatMap(row=>row.playerIds),selected=new Set(ids),busy=busyPlayers(s);
      if(selected.size!==ids.length||ids.some(id=>!player(s,id)))fail('Use each registered player only once.');
      if(ids.some(id=>busy.has(id))||s.open.some(e=>e.status!=='waiting'&&e.playerIds.some(id=>selected.has(id))))fail('Release active games or resume paused players before changing partners.');
      const original=new Map(s.open.flatMap(e=>e.playerIds.map(id=>[id,e])));
      const rowCourts = rows.map(row => {
        const scopes = new Set(row.playerIds.filter(id => original.has(id)).map(id => original.get(id).courtId ?? null));
        if (p.courtId !== undefined) scopes.add(p.courtId);
        if (scopes.size > 1) fail('Choose players from the same court queue.');
        return [...scopes][0] ?? null;
      });
      for (const courtId of new Set(rowCourts)) {
        checkInCourt(s, 'open', courtId, rows.flatMap((row, index) => rowCourts[index] === courtId ? row.playerIds : []));
      }
      s.open=s.open.flatMap(e=>{
        const remaining=e.playerIds.filter(id=>!selected.has(id));
        if(remaining.length===e.playerIds.length)return[e];
        return remaining.length?[{...e,playerIds:remaining,name:remaining.map(id=>player(s,id).name).join(' & '),readyIds:[]}]:[];
      });
      for(const [index,row] of rows.entries()){
        const old=original.get(row.playerIds[0]);
        const unchanged=old&&old.playerIds.length===row.playerIds.length&&old.playerIds.every(id=>row.playerIds.includes(id));
        const courtId = rowCourts[index];
        s.open.push({id:unchanged?old.id:uid(),name:String(row.name||row.playerIds.map(id=>player(s,id).name).join(' & ')).slice(0,80),playerIds:[...row.playerIds],arrived:Math.max(...row.playerIds.map(id=>original.get(id)?.arrived??Date.now())),status:'waiting',readyIds:[],streak:unchanged?old.streak:0,...(courtId?{courtId}:{})});
      }
      break;
    }
    case 'unpair-entry': {
      const e=s.open.find(e=>e.id===p.id);if(!e||!['waiting','paused'].includes(e.status)||e.playerIds.length!==2)fail('Choose an unassigned partner entry.');
      s.open=s.open.filter(x=>x!==e);for(const id of e.playerIds)s.open.push({...e,id:uid(),name:player(s,id).name,playerIds:[id],readyIds:[]});break;
    }
    case 'book-pair-match': {
      if (!Array.isArray(p.sides) || p.sides.length !== 2 ||
          p.sides.some(side => !Array.isArray(side) || side.length !== 2)) fail('Choose two players for each pair.');
      if (!p.courtId) fail('Choose a free Open Play court for the match.');
      const court = getCourt(s, p.courtId, 'open');
      const sides = p.sides.map(side => side.map(selection => {
        if (typeof selection === 'string') return selection;
        if (!selection || typeof selection.name !== 'string') fail('Choose a player or enter a walk-in’s name.');
        return addPlayer(s, {name: selection.name, skill: selection.skill});
      }));
      const ids = sides.flat();
      if (new Set(ids).size !== 4 || ids.some(id => !player(s, id))) fail('Choose four different players.');
      const available = new Set(availablePairMatchPlayers(s, court.id).map(({id}) => id));
      if (ids.some(id => !available.has(id))) fail('Choose players who are available and waiting on this court or Unassigned, or who have no queue place.');

      const entries = openEntriesByPlayer(s);
      const matchSides = sides.map(side => {
        const sideEntries = [...new Set(side.map(id => entries.get(id)).filter(Boolean))];
        if (sideEntries.some(entry => entry.playerIds.some(id => !side.includes(id)))) {
          fail('Keep checked-in partners on the same side.');
        }
        return openSide(s, [...side], sideEntries);
      });
      callOpenGame(s, matchSides, court.id, true);
      for (const id of ids) {
        const entry = entries.get(id);
        if (entry) { entry.status = 'called'; entry.readyIds = []; }
      }
      break;
    }
    case 'call-selected':
    case 'call-next': {
      if (p.courtId) getCourt(s, p.courtId, 'open');
      let court, group;
      if (command === 'call-selected') {
        const waiting = eligible(s);
        group = (p.entryIds || []).map(id => waiting.find(e => e.id === id));
        const scopes = new Set(group.filter(Boolean).map(entry => entry.courtId ?? null));
        const scope = [...scopes][0];
        if (scopes.size > 1 || (p.courtId && scope && scope !== p.courtId) || (p.scopeOnly && p.courtId !== scope)) {
          fail('Choose entries from the same court queue.');
        }
        const sharedCourt = scope === null && !p.courtId
          ? s.courts.find(c => c.status === 'available' && !c.matchId && openPlayUsesCourt(s, c.id) && !courtPlayerIds(s, 'open', c.id).size)?.id
          : undefined;
        court = getCourt(s, p.courtId || scope || sharedCourt, 'open');
        if (scope === null && courtPlayerIds(s, 'open', court.id).size) fail('Choose a court without a court-specific queue for a shared group.');
      } else {
        ({ court, group } = nextCourtGroup(s, p.courtId, p.scopeOnly));
      }
      if(!court||!group?.length||group.some(e=>!e)||new Set(group.map(e=>e.id)).size!==group.length||group.reduce((n,e)=>n+e.playerIds.length,0)!==s.settings.openSize)fail(`Choose eligible entries totaling ${s.settings.openSize} players for an available court. Partners stay together.`);
      const size = s.settings.openSize / 2, sides = [[], []];
      // Put intact partner entries first, then fill the remaining side with solo entries.
      for (const e of [...group].sort((a, b) => b.playerIds.length - a.playerIds.length)) {
        const i = sides[0].reduce((n, e) => n + e.playerIds.length, 0) + e.playerIds.length <= size ? 0 : 1; sides[i].push(e);
      }
      callOpenGame(s, sides.map(e => entrySide(s, e)), court.id);
      group.forEach(e => { e.status = 'called'; e.readyIds = []; }); break;
    }
    case 'edit-open-lineup': {
      if (m?.mode !== 'open' || m.status !== 'called' || !m.courtId || m.scoring) {
        fail('Edit teams while the Open Play group is called and before scoring starts.');
      }
      const calledIds = new Set(m.sides.flatMap(entryPlayers));
      const sides = p.sides;
      if (!Array.isArray(sides) || sides.length !== m.sides.length ||
          sides.some((side, index) => !Array.isArray(side) || side.length !== m.sides[index].playerIds.length)) {
        fail('Fill each side with the right number of players.');
      }
      const ids = sides.flat();
      if (new Set(ids).size !== calledIds.size || ids.some(id => !calledIds.has(id))) fail('Choose each called player exactly once.');
      if (p.serving !== undefined && ![0, 1].includes(p.serving)) fail('Choose which side serves first.');
      // This match uses the toss lineup. Queue entries and individual readiness stay as checked in.
      m.sides = sides.map((playerIds, index) => updateOpenSide(s, m.sides[index], playerIds));
      if (p.serving !== undefined) m.firstServingSide = p.serving;
      break;
    }
    case 'open-player-left': {
      if (p.expectedStatus !== undefined && m?.status !== p.expectedStatus) {
        fail('This game changed. Open Player left again to review the current score.');
      }
      if (m?.mode !== 'open' || !m.courtId || !['called', 'playing'].includes(m.status)) {
        fail('Choose an active Open Play game.');
      }
      if (m.scoring?.winner != null) fail('Save the completed game result before removing a player.');
      const playerIds = m.sides.flatMap(entryPlayers);
      if (!playerIds.includes(p.playerId)) fail('Choose a player in this game.');

      const replacementId = p.replacementId;
      if (replacementId != null) {
        if (m.status !== 'called' || m.scoring) fail('Replace players before scoring starts.');
        if (!openReplacementPlayers(s, m.id, p.playerId).some(person => person.id === replacementId)) {
          fail('Choose an available replacement from the list.');
        }
      }
      const departing = courtCheckIn(s, 'open', undefined, p.playerId);
      if (departing) {
        removeQueuePlayers(s, s.open, departing, [p.playerId]);
        departing.readyIds = [];
      }

      if (replacementId != null) {
        m.sides = m.sides.map(side => updateOpenSide(s, side,
          side.playerIds.map(id => id === p.playerId ? replacementId : id)));
        playerIds.push(replacementId);
      } else {
        release(s, m);
        m.status = 'cancelled';
        m.scoring = null;
      }
      for (const entry of s.open) {
        if (!entry.playerIds.some(id => playerIds.includes(id))) continue;
        entry.status = replacementId != null ? 'called' : 'waiting';
        if (replacementId == null || entry.playerIds.includes(replacementId)) entry.readyIds = [];
      }
      break;
    }
    case 'ready': {
      const e = s.open.find(e => e.id === p.id); if (!e || e.status !== 'called' || !e.playerIds.includes(p.playerId)) fail('No active call for this player.');
      e.readyIds = [...new Set([...e.readyIds, p.playerId])]; break;
    }
    case 'cancel-match': {
      release(s, m); m.status = m.mode === 'tournament' ? 'ready' : 'cancelled'; m.scoring = null;
      if (m.mode === 'open') {
        const ids = m.sides.flatMap(e => e.playerIds);
        s.open.filter(e => e.playerIds.some(id => ids.includes(id))).forEach(e => {
          e.status = !m.directPairing && e.playerIds.includes(p.absentId) ? 'paused' : 'waiting'; e.readyIds = [];
        });
      }
      break;
    }
    case 'start-score': {
      if(m.mode==='tournament'&&m.status==='ready'&&!m.courtId&&p.courtId)assign(s,m,p.courtId);
      if (!m.courtId || !['called', 'assigned', 'playing'].includes(m.status)) fail('Assign a court first.');
      if (m.scoring) fail('Scoring has already started.');
      const rules=m.mode==='tournament'?tournamentRules(s.tournament,m,s.matches):openPlayRules(s,m);
      m.rules=rules;
      const serving = Number(p.serving ?? m.firstServingSide ?? 0);
      if (![0, 1].includes(serving)) fail('Choose which side serves first.');
      m.scoring = startScore({ doubles: m.sides[0].playerIds.length === 2, serving, right: p.right || [0, 0], ...rules });
      m.started = new Date().toISOString(); m.status = 'playing'; s.courts.find(c => c.id === m.courtId).status = 'playing';
      if (m.mode === 'open') s.open.filter(e => m.sides.some(side => side.playerIds.some(id => e.playerIds.includes(id)))).forEach(e => e.status = 'playing');
      break;
    }
    case 'rally': if (!m.scoring || m.status !== 'playing') fail('Start scoring first.'); m.scoring = rally(m.scoring, Number(p.side)); break;
    case 'undo': if (!m.scoring || m.status !== 'playing') fail('Start scoring first.'); m.scoring = undo(m.scoring); break;
    case 'save-result': {
      if (m.status === 'final' || m.status === 'cancelled' || m.status === 'bye') fail('This game is no longer active.');
      const result = p.withoutScore ? null : p.result || m.scoring?.points;
      if (!result && m.mode === 'tournament') fail('This mode requires a final score.');
      const rules=m.mode==='tournament'?tournamentRules(s.tournament,m,s.matches):openPlayRules(s,m);
      if (result && (!Array.isArray(result) || result.length !== 2 || !validResult(...result,rules.target,rules.margin))) fail(`Enter a valid final score: to ${rules.target}, win by ${rules.margin}.`);
      m.finished = new Date().toISOString();
      const playedCourtId = m.courtId;
      if (playedCourtId) m.playedCourtId = playedCourtId;
      release(s, m);
      if (m.mode === 'tournament') { updateTournamentResult(s, m, result); break; }
      m.rules = rules;
      m.result = result; m.status = 'final'; m.winner = result ? m.sides[result[0] > result[1] ? 0 : 1].id : null;
      if (m.mode === 'open') {
        const ids = new Set(m.sides.flatMap(entryPlayers));
        const played = entry => entry.playerIds.some(id => ids.has(id));
        if (m.directPairing) {
          for (const entry of s.open.filter(played)) {
            entry.status = 'waiting';
            entry.readyIds = [];
          }
        } else if (p.requeue === false) {
          s.open = s.open.filter(entry => !played(entry));
        } else {
          const returning = s.open.filter(played);
          if (returning.length) {
            // QR arrivals use the server clock. Place this group behind the line already on record.
            const line = queueEntries(s, 'open', returning[0].courtId ?? null);
            let arrived = line.reduce((tail, entry) => Math.max(tail, (entry.arrived ?? 0) + 1), Date.now());
            for (const entry of returning) {
              entry.arrived = arrived++;
              entry.status = 'waiting';
              entry.readyIds = [];
            }
          }
        }
      }
      break;
    }
    case 'edit-result': {
      if (m.mode !== 'tournament' || m.status !== 'final') fail('Only completed tournament scores can be corrected here.');
      updateTournamentResult(s, m, p.result); break;
    }
    case 'settings': {
      if(p.sessionTitle!==undefined){const title=String(p.sessionTitle).trim();if(!title||title.length>100)fail('Use a session name from 1 to 100 characters.');s.session.title=title;}
      const count = Number(p.courts ?? s.courts.length);
      if (!Number.isInteger(count) || count < 1) fail('Enter a whole number of courts greater than zero.');
      if (count > 0xffffffff) fail('This device cannot represent that many courts.');
      if (count > 1 && courtCapacity(s) === null) {
        const [court] = s.courts;
        for (const mode of Object.keys(modes)) {
          const players = courtPlayerIds(s, mode, court.id).size;
          if (players > COURT_CAPACITY) {
            fail(`${court.name} has ${players} ${modes[mode]} players. Reduce that count to ${COURT_CAPACITY} before adding courts.`);
          }
        }
      }
      const removed = s.courts.slice(count);
      if (removed.some(c => c.matchId)) fail('Finish or release active games before removing their courts.');
      if (removed.some(court => !openPlayUsesCourt(s, court.id))) {
        fail('Change the tournament’s selected courts before removing a reserved court.');
      }
      if (removed.some(court => Object.keys(modes).some(mode => queueEntries(s, mode, court.id).length))) {
        fail('Move or remove checked-in players before removing their courts.');
      }
      while (s.courts.length < count) s.courts.push({ id: uid(), name: `Court ${s.courts.length + 1}`, status: 'available', matchId: null });
      s.courts.length = count;
      if (p.accent && !/^#[\da-f]{6}$/i.test(p.accent)) fail('Use a six-digit hex color.');
      if (p.openSize && ![2, 4].includes(Number(p.openSize))) fail('Choose singles or doubles.');
      if (Number(p.openSize) === 2 && s.open.some(e => e.playerIds.length > 1)) fail('Remove partner entries before switching to singles.');
      for (const key of ['accent', 'matching']) if (p[key]) s.settings[key] = p[key];
      if (p.openSize) s.settings.openSize = Number(p.openSize);
      break;
    }
    case 'court-status': {
      const c = s.courts.find(c => c.id === p.id); if (!c || c.matchId) fail('Finish or release this court first.');
      if (!['closed', 'available'].includes(p.status)) fail('Invalid court status.'); c.status = p.status; break;
    }
    case 'open-court-scoring': {
      const court = s.courts.find(item => item.id === p.courtId);
      if (!court) fail('Choose a court.');
      const target = Number(p.target);
      if (!openPlayTargets.includes(target)) fail('Choose a target of 11, 15, or 21 points.');
      court.openTarget = target;
      break;
    }
    case 'new-tournament': {
      if (active(s).some(m => m.mode === 'tournament')) fail('Release all tournament courts before starting a new event.');
      if (s.tournament && !p.confirm) fail('Confirm before replacing the active event.');
      if (s.tournament) s.events.push(structuredClone(s.tournament));
      s.courtCheckIns = [];
      s.tournament = { id: uid(), name: String(p.name || 'Dill Next Cup').slice(0, 80), format: p.format || 'single', division: p.division || 'Open doubles', target: Number(p.target || 11), margin: Number(p.margin || 2), start: p.start || '', end: p.end || '', pools: Number(p.pools || 2), qualify: Number(p.qualify || 2), entrants: [], status: 'registration', qualifiers: [] };
      if (p.courtIds !== undefined) setTournamentCourts(s, p.courtIds);
      setThirdPlace(s.tournament,p.playForThird===undefined?false:p.playForThird);
      s.tournament.roundTargets={early:Number(p.earlyTarget??s.tournament.target),semifinal:Number(p.semifinalTarget??s.tournament.target),final:Number(p.finalTarget??s.tournament.target)};
      if(p.thirdPlaceTarget!==undefined)s.tournament.roundTargets.thirdPlace=Number(p.thirdPlaceTarget);
      validateTournamentRules(s.tournament.roundTargets,s.tournament.margin);
      if (s.tournament.start && s.tournament.end && new Date(s.tournament.end) < new Date(s.tournament.start)) fail('End must be on or after start.'); break;
    }
    case 'tournament-courts': {
      const t = s.tournament;
      if (!tournamentOngoing(t) || t.id !== p.eventId) fail('Open the current tournament to change its courts.');
      setTournamentCourts(s, p.courtIds);
      break;
    }
    case 'tournament-scoring': {
      const t=s.tournament;if(!t||p.eventId!==t.id)fail('Open the current tournament scoring settings.');
      if(p.playForThird!==undefined)setThirdPlace(t,p.playForThird);
      const targets={early:Number(p.earlyTarget),semifinal:Number(p.semifinalTarget),final:Number(p.finalTarget)},margin=Number(p.margin);
      if(p.thirdPlaceTarget!==undefined)targets.thirdPlace=Number(p.thirdPlaceTarget);
      else if(t.roundTargets?.thirdPlace!==undefined)targets.thirdPlace=t.roundTargets.thirdPlace;
      validateTournamentRules(targets,margin);
      // A changed schedule applies only before the first serve; retain historical game rules.
      for(const game of s.matches.filter(g=>g.eventId===t.id&&(g.started||g.scoring||g.result)))game.rules=tournamentRules(t,game,s.matches);
      t.roundTargets=targets;t.margin=margin;break;
    }
    case 'stage-tournament-player': {
      const tournament = s.tournament;
      if (tournament?.id !== p.eventId || tournament?.status !== 'registration') {
        fail('Open the current tournament registration to add a player to the pairing board.');
      }
      if (!player(s, p.playerId)) fail('Choose a saved player.');
      const staged = tournament.pairingPlayerIds ?? [];
      if (!staged.includes(p.playerId) && !tournament.entrants.some(entrant => entrant.playerIds.includes(p.playerId))) {
        tournament.pairingPlayerIds = [...staged, p.playerId];
      }
      break;
    }
    case 'register-entrant': {
      const t = s.tournament; if (!t || t.status !== 'registration') fail('Registration is closed.');
      const size = t.division.includes('doubles') ? 2 : 1;
      if (p.playerIds.length !== size || new Set(p.playerIds).size !== size || p.playerIds.some(id => !player(s, id))) fail(`Select ${size} distinct registered player${size > 1 ? 's' : ''}.`);
      if (t.entrants.some(e => e.playerIds.some(id => p.playerIds.includes(id)))) fail('A player is already registered in this tournament.');
      if (t.entrants.length >= 24) fail('The tournament is limited to 24 entrants.');
      t.entrants.push({ id: uid(), name: String(p.name || p.playerIds.map(id => player(s, id).name).join(' & ')).slice(0, 80), playerIds: p.playerIds });
      removeTournamentPairingPlayers(t, p.playerIds);
      break;
    }
    case 'advance-playoffs': {
      const t=s.tournament;
      if(!t||t.id!==p.eventId||t.status!=='active'||!hasPlayoffs(t))fail('Open an active pool tournament.');
      const pools=s.matches.filter(g=>g.eventId===t.id&&g.section==='Pool play');
      if(!pools.length||pools.some(g=>g.status!=='final'))fail('Finish every pool game before creating playoffs.');
      if(!s.matches.some(g=>g.eventId===t.id&&g.section==='Playoffs')){
        if(p.qualify!==undefined)t.qualify=Number(p.qualify);
        s.matches.push(...seedPlayoffs(t,s.matches));
      }
      break;
    }
    case 'substitute-player': {
      const mode=p.mode,t=s.tournament;
      if(!Object.hasOwn(modes,mode))fail('Choose a play mode.');
      if(mode==='tournament'&&(!t||t.id!==p.eventId))fail('Open the current tournament lineup.');
      const entry=(mode==='tournament'?t.entrants:s.open).find(e=>e.id===p.entryId);
      const ids=entry?.playerIds;
      if(!entry||!ids.includes(p.outgoingId))fail('This player is no longer in the selected team. Reload the lineup.');
      const busy=busyPlayers(s);
      if(ids.some(id=>busy.has(id))||(mode==='open'&&!['waiting','paused'].includes(entry.status)))fail('Finish or release the active game before replacing a player.');
      let replacement=player(s,p.replacementId);
      if(p.replacementId==='new'){
        const name=String(p.name||'').trim();
        if(!name||name.length>60||!skills.includes(p.skill))fail('Enter the substitute name and a valid skill level.');
        replacement={id:uid(),name,skill:p.skill};s.players.push(replacement);
      }
      if(!replacement||replacement.id===p.outgoingId)fail('Choose a different registered player or add a substitute.');
      if(busy.has(replacement.id))fail('The substitute is already on a court. Finish their game first.');
      const used=(mode==='tournament'?t.entrants:s.open).flatMap(e=>e.playerIds);
      if(used.includes(replacement.id))fail('The substitute is already in this lineup or queue.');
      const originalName=entry.name,autoName=ids.map(id=>player(s,id).name).join(' & ');
      entry.playerIds=ids.map(id=>id===p.outgoingId?replacement.id:id);
      if(entry.name===autoName)entry.name=entry.playerIds.map(id=>player(s,id).name).join(' & ');
      if(mode==='tournament'){
        removeTournamentPairingPlayers(t, [replacement.id]);
        const arrival = courtCheckIn(s, mode, undefined, p.outgoingId);
        if (arrival) {
          const replacementArrived = courtCheckIn(s, mode, undefined, replacement.id);
          const namesBefore = entryPlayers(arrival).map(id => player(s,id).name).join(' & ');
          arrival.playerIds = arrival.playerIds.flatMap(id => id === p.outgoingId ? replacementArrived ? [] : [replacement.id] : [id]);
          if (!arrival.playerIds.length) s.courtCheckIns = s.courtCheckIns.filter(item => item !== arrival);
          else if (arrival.name === namesBefore) arrival.name = arrival.playerIds.map(id => player(s,id).name).join(' & ');
        }
        // Resolved future sides use the current entrant; final and active sides remain snapshots.
        resolveMatches(t,s.matches);
      }else{entry.arrived=Date.now();entry.readyIds=[];entry.streak=0;}
      const audit={id:uid(),at:new Date().toISOString(),mode,entryId:p.entryId||p.outgoingId,outgoingId:p.outgoingId,incomingId:replacement.id,previousName:originalName||player(s,p.outgoingId).name};
      const owner=mode==='tournament'?t:s;owner.substitutions=[...(owner.substitutions||[]),audit];
      break;
    }
    case 'set-tournament-lineup': {
      const t=s.tournament;
      if(!t||t.id!==p.eventId||t.status!=='registration')fail('Pairings can only be changed during this tournament\'s registration.');
      const rows=p.rows,size=t.division.includes('doubles')?2:1;
      if(!Array.isArray(rows)||rows.length<1||rows.length>24||rows.some(row=>!Array.isArray(row.playerIds)||row.playerIds.length!==size))fail(`Complete every entrant with ${size} player${size===1?'':'s'} (up to 24 entrants).`);
      const ids=rows.flatMap(row=>row.playerIds);
      if(new Set(ids).size!==ids.length||ids.some(id=>!player(s,id)))fail('Use each registered player only once.');
      const oldIds=new Set(t.entrants.map(e=>e.id));
      t.entrants=rows.map(row=>({id:oldIds.has(row.id)?row.id:uid(),name:String(row.name||row.playerIds.map(id=>player(s,id).name).join(' & ')).slice(0,80),playerIds:[...row.playerIds]}));
      if(new Set(t.entrants.map(e=>e.id)).size!==t.entrants.length)fail('Each team needs its own position.');
      removeTournamentPairingPlayers(t, ids);
      break;
    }
    case 'remove-entrant': if (s.tournament?.status !== 'registration') fail('Registration is closed.'); s.tournament.entrants = s.tournament.entrants.filter(e => e.id !== p.id); break;
    case 'clear-entrants': {
      const t = s.tournament;
      if (!t || t.id !== p.eventId) fail('Open the current tournament to clear its entrants.');
      const staged = t.pairingPlayerIds ?? [];
      if (!t.entrants.length && !staged.length) fail('There are no tournament entrants to clear.');
      if (!canClearTournamentEntrants(t, s.matches)) fail('Entrants can only be cleared before assigning courts or playing matches.');
      if (!Array.isArray(p.entryIds) || p.entryIds.length !== t.entrants.length ||
          t.entrants.some((entrant, i) => entrant.id !== p.entryIds[i])) {
        fail('The entrant list changed. Review it before clearing.');
      }
      const confirmedStaged = p.pairingPlayerIds ?? [];
      if (!Array.isArray(confirmedStaged) || confirmedStaged.length !== staged.length ||
          staged.some((id, i) => id !== confirmedStaged[i])) {
        fail('The pairing board player list changed. Review it before clearing.');
      }
      const hasDraw = s.matches.some(match => match.eventId === t.id);
      if (p.discardDraw !== hasDraw) fail('The tournament draw changed. Review it before clearing entrants.');
      if (hasDraw) s.matches = s.matches.filter(match => match.eventId !== t.id);
      t.entrants = [];
      delete t.pairingPlayerIds;
      t.qualifiers = [];
      t.status = 'registration';
      break;
    }
    case 'generate-tournament': if (s.tournament?.status !== 'registration') fail('Create a tournament first.'); s.matches.push(...generateTournament(s.tournament)); s.tournament.status = 'active'; break;
    case 'assign-match': if (m.status !== 'ready') fail('This match is not ready.'); assign(s, m, p.courtId); break;
    case 'clean-demo': {
      const ids = new Set(s.players.filter(p => p.demo).map(p => p.id));
      if (active(s).some(m => m.sides.some(side => side.playerIds.some(id => ids.has(id))))) fail('Release active demo games first.');
      if (s.tournament?.entrants.some(e => e.playerIds.some(id => ids.has(id)))) { s.events.push(s.tournament); s.tournament = null; }
      removeTournamentPairingPlayers(s.tournament, [...ids]);
      s.players = s.players.filter(p => !p.demo); s.open = s.open.filter(e => !e.playerIds.some(id => ids.has(id)));
      s.courtCheckIns = queueEntries(s, 'tournament').filter(entry => !entry.playerIds.some(id => ids.has(id)));
      s.matches = s.matches.filter(m => !m.sides.some(side => side?.playerIds.some(id => ids.has(id))));
      s.events = s.events.filter(t => !t.entrants.some(e => e.playerIds.some(id => ids.has(id)))); break;
    }
    default: fail('Unknown operation.');
  }
  validateState(s); return s;
}
export function validateState(s) {
  const ids = s.players.map(p => p.id); if (new Set(ids).size !== ids.length) fail('Duplicate player identity.');
  const occupied = new Set(), participants = new Set();
  for (const m of active(s)) {
    if (occupied.has(m.courtId)) fail('Court already booked.'); occupied.add(m.courtId);
    const c = s.courts.find(c => c.id === m.courtId); if (!c || c.matchId !== m.id || ['closed','available'].includes(c.status)) fail('Court assignment is inconsistent.');
    for (const id of m.sides.flatMap(side => side.playerIds)) { if (participants.has(id)) fail('Player is already on a court.'); participants.add(id); }
  }
  const courts = new Set(s.courts.map(court => court.id));
  if (tournamentOngoing(s.tournament) && s.tournament.courtIds !== undefined) {
    const selection = s.tournament.courtIds;
    if (!Array.isArray(selection) || !selection.length || new Set(selection).size !== selection.length ||
        selection.some(id => !courts.has(id))) fail('Choose one or more different courts for the tournament.');
    for (const court of s.courts) {
      const match = activeMatch(s, court);
      if (match && !courtEligibleFor(s, match.mode, court.id)) {
        fail(`Finish or release the active ${modes[match.mode]} game on ${court.name} before changing the tournament courts.`);
      }
      for (const mode of Object.keys(modes)) {
        if (!courtEligibleFor(s, mode, court.id) && queueEntries(s, mode, court.id).length) {
          fail(`Move or remove ${modes[mode]} check-ins on ${court.name} before changing the tournament courts.`);
        }
      }
    }
  }
  for (const mode of Object.keys(modes)) {
    const checkedIn = new Set();
    for (const entry of queueEntries(s, mode)) {
      if (entry.courtId != null && !courts.has(entry.courtId)) fail('A player is checked in to an unknown court.');
      for (const id of entryPlayers(entry)) {
        if (checkedIn.has(id)) fail('A player is already checked in.');
        checkedIn.add(id);
      }
    }
    for (const court of s.courts) checkCapacity(s, mode, court, []);
  }
  return true;
}
