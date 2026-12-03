import {config} from '../config.js';

export const HISTORY_DRAFT='dill-next-history-draft';
export function stageHistory(state){
  localStorage.setItem(HISTORY_DRAFT,JSON.stringify({title:state.session.title||'Open Play',snapshot:structuredClone(state)}));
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
    const {error}=await this.client.from('event_history').upsert({user_id:this.user.id,event_id:s.session.id,title:draft.title.trim().slice(0,100)||'Open Play',snapshot:s,summary:{players:s.players.length,games:s.matches.filter(m=>m.status==='final').length},saved_at:new Date().toISOString()},{onConflict:'user_id,event_id'});
    if(error)throw error;
  }
}
