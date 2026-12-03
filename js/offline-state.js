import {emptyState,retireLegacyModes,validateState} from './engine.js';

export const OFFLINE_KEY='dill-next-offline-v1';
export const LEGACY_KEY='jn-courtyard-demo-v1';

export function emptyOfflineState(){
  const state=emptyState();
  state.session.title='Open Play';
  return state;
}

// Import real records from the old clubhouse. Its original storage is retained
// as a backup, including any mixed sample/real match history removed here.
export function migrateOfflineState(previous){
  const s=retireLegacyModes(structuredClone(previous));
  const sampleIds=new Set(s.players.filter(p=>p.demo).map(p=>p.id));
  const hasSample=entry=>entry?.playerIds?.some(id=>sampleIds.has(id));
  const removedEvents=new Set([s.tournament,...s.events].filter(t=>t?.entrants.some(hasSample)).map(t=>t.id));
  const removedMatches=new Set(s.matches.filter(m=>m.sides.some(hasSample)||removedEvents.has(m.eventId)).map(m=>m.id));
  const releasedPlayers=new Set(s.matches.filter(m=>removedMatches.has(m.id)&&m.courtId).flatMap(m=>m.sides.flatMap(side=>side?.playerIds||[])));
  s.players=s.players.filter(p=>!sampleIds.has(p.id));
  s.open=s.open.map(entry=>{
    const playerIds=entry.playerIds.filter(id=>!sampleIds.has(id));
    const changed=playerIds.length!==entry.playerIds.length;
    const released=entry.playerIds.some(id=>releasedPlayers.has(id));
    return {...entry,playerIds,
      name:changed?playerIds.map(id=>s.players.find(p=>p.id===id)?.name||'Player').join(' & '):entry.name,
      status:released?'waiting':entry.status,
      readyIds:released?[]:entry.readyIds.filter(id=>playerIds.includes(id))};
  }).filter(entry=>entry.playerIds.length);
  s.matches=s.matches.filter(m=>!removedMatches.has(m.id));
  s.courts=s.courts.map(c=>removedMatches.has(c.matchId)?{...c,matchId:null,status:'available'}:c);
  if(removedEvents.has(s.tournament?.id))s.tournament=null;
  s.events=s.events.filter(t=>!removedEvents.has(t.id));
  if(s.settings.name==='JN Courtyard')s.settings.name='Dill Next';
  if(['Saturday on court','Saturday at the courtyard','Dill Next club session','Courtyard club session','JN Courtyard club session'].includes(s.session.title))s.session.title='Open Play';
  validateState(s);
  return s;
}
