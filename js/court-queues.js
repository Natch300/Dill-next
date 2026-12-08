export const COURT_CAPACITY = 16;

export function courtCapacity(state) {
  return state.courts.length === 1 ? null : COURT_CAPACITY;
}

export function queueEntries(state, mode, courtId) {
  const entries = mode === 'tournament'
    ? (state.courtCheckIns || []).filter(entry => entry.mode === mode && entry.eventId === state.tournament?.id)
    : state[mode] || [];
  return courtId === undefined ? entries : entries.filter(entry => (entry.courtId ?? null) === courtId);
}

export function entryPlayers(entry) {
  return entry.playerIds ?? [entry.playerId];
}

export function courtCheckIn(state, mode, courtId, playerId) {
  return queueEntries(state, mode, courtId).find(entry => entryPlayers(entry).includes(playerId));
}

export function courtPlayerIds(state, mode, courtId) {
  const ids = new Set(queueEntries(state, mode, courtId).flatMap(entryPlayers));
  if (courtId == null) return ids;
  for (const match of state.matches) {
    if (match.mode !== mode || match.courtId !== courtId || ['final', 'cancelled'].includes(match.status)) continue;
    for (const side of match.sides) {
      for (const id of side?.playerIds || []) ids.add(id);
    }
  }
  return ids;
}
