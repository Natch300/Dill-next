import {config} from '../config.js';
import {tournamentStatus} from './tournament.js';

export const HISTORY_DRAFT='dill-next-history-draft';
export function stageHistory(state, mode='open', eventId=state.tournament?.id){
  if (mode === 'tournament') {
    const tournament = state.tournament?.id === eventId
      ? state.tournament
      : state.events?.find(event => event.id === eventId);
    if (!tournament) throw new Error('Choose a tournament to save.');
    const matches = state.matches.filter(match => match.eventId === tournament.id).map(match => {
      if (!match.scoring) return match;
      const {history, ...scoring} = match.scoring;
      return {...match, scoring};
    });
    const playerIds = new Set([
      ...tournament.entrants.flatMap(entrant => entrant.playerIds),
      ...matches.flatMap(match => match.sides.flatMap(side => side?.playerIds ?? []))
    ]);
    const courtIds = new Set([
      ...(tournament.courtIds ?? []),
      ...matches.flatMap(match => [match.courtId, match.playedCourtId])
    ]);
    const snapshot = {
      tournament: {...tournament, status:tournamentStatus(tournament, matches)},
      matches,
      players: state.players.filter(player => playerIds.has(player.id))
        .map(({id, name, skill}) => ({id, name, skill})),
      courts: state.courts.filter(court => courtIds.has(court.id)).map(({id, name}) => ({id, name})),
    };
    localStorage.setItem(HISTORY_DRAFT, JSON.stringify({kind:'tournament', title:tournament.name, snapshot}));
    return;
  }
  localStorage.setItem(HISTORY_DRAFT, JSON.stringify({kind:'open', title:state.session.title||'Open Play', snapshot:state}));
}
export class EventHistory{
  async init(){
    const {createClient}=await import('../vendor/supabase.js');
    // History accounts never replace the anonymous identity controlling a shared play session.
    this.client=createClient(config.supabaseUrl,config.supabaseKey,{auth:{storageKey:'dill-next-history-auth'}});
    this.client.auth.onAuthStateChange((_event,session)=>{this.user=session?.user||null;});
    const {data,error}=await this.client.auth.getSession();if(error)throw error;this.user=data.session?.user||null;return this;
  }
  async signIn({email,password,name,signup}){
    const {data,error}=signup?await this.client.auth.signUp({email,password,options:{data:{display_name:name},emailRedirectTo:new URL('./#history',location.href).href}}):await this.client.auth.signInWithPassword({email,password});
    if(error)throw error;this.user=data.session?.user||null;return {confirmation:!data.session};
  }
  async signOut(){const {error}=await this.client.auth.signOut();if(error)throw error;this.user=null;}
  async list(){
    if(!this.user)return[];
    const {data,error}=await this.client.from('event_history').select('event_id,title,saved_at,summary').eq('user_id',this.user.id).order('saved_at',{ascending:false});
    if(error)throw error;return data;
  }
  async get(id){const {data,error}=await this.client.from('event_history').select('*').eq('user_id',this.user.id).eq('event_id',id).single();if(error)throw error;return data;}
  async save(draft){
    if(!this.user)throw new Error('Sign in to save this event to your history.');
    const s=draft.snapshot;
    const kind = draft.kind === 'tournament' ? 'tournament' : 'open';
    const eventId = kind === 'tournament' ? s.tournament?.id : s.session?.id;
    if (!eventId) throw new Error('Choose an event to save.');
    const title = draft.title.trim().slice(0, 100) || (kind === 'tournament' ? s.tournament.name : 'Open Play');
    const {error} = await this.client.from('event_history').upsert({
      user_id:this.user.id,
      event_id:eventId,
      title,
      snapshot:s,
      summary:{kind, players:s.players.length, games:s.matches.filter(match => match.status === 'final').length},
      saved_at:new Date().toISOString(),
    }, {onConflict:'user_id,event_id'});
    if(error)throw error;
  }
}
