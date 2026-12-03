import {generateTournament} from './tournament.js';

export const newPairingRow=size=>({id:crypto.randomUUID(),name:'',playerIds:Array(size).fill(null)});

export function placePlayer(rows,playerId,rowId,slot){
  const next=structuredClone(rows),target=next.find(row=>row.id===rowId);
  if(!target||slot<0||slot>=target.playerIds.length)throw new Error('Choose a player slot.');
  const source=next.find(row=>row.playerIds.includes(playerId)),sourceSlot=source?.playerIds.indexOf(playerId);
  if(source===target&&sourceSlot===slot)return next;
  const displaced=target.playerIds[slot];
  if(source)source.playerIds[sourceSlot]=displaced;
  target.playerIds[slot]=playerId;
  return next;
}

export function swapTeams(rows,from,to){
  const next=structuredClone(rows),a=next.find(row=>row.id===from),b=next.find(row=>row.id===to);
  if(!a||!b)throw new Error('Choose two team positions.');
  [a.playerIds,b.playerIds]=[b.playerIds,a.playerIds];[a.name,b.name]=[b.name,a.name];return next;
}

export function previewPairingBracket(t,rows,players){
  const draft=structuredClone(t);
  draft.entrants=rows.map((row,i)=>({id:row.id,name:row.name||row.playerIds.map(id=>players.find(p=>p.id===id)?.name).filter(Boolean).join(' & ')||`Team ${i+1}`,playerIds:row.playerIds.map((id,slot)=>id||`empty-${row.id}-${slot}`)}));
  return {event:draft,matches:generateTournament(draft)};
}
