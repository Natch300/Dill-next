import {config} from '../config.js';
import {isConnectionError,isLiveMode,isLocalhost} from './runtime-mode.js';
import {OFFLINE_KEY,LEGACY_KEY,emptyOfflineState,migrateOfflineState} from './offline-state.js';
import {emptyState,dispatch,modes,retireLegacyModes,normalizeTournamentStatus,openPlayUsesCourt,tournamentUsesCourt} from './engine.js';
import {courtCheckIn} from './court-queues.js';
import {PLATFORM_KEY,SESSION_KEY,clubStorageKey,memberRole} from './platform-domain.js';
const INVITES='jn-day-invites';
const LIVE='Live · connected';
const scoringCommands=new Set(['start-score','rally','undo','save-result']);

function inviteScope(record){
  if(!record.court_id)return null;
  if(!Object.hasOwn(modes,record.play_mode))throw new Error('This check-in link has expired.');
  return {courtId:record.court_id,mode:record.play_mode,eventId:record.event_id??null};
}

function verifyLocalInvite(state,scope,sessionId){
  if(sessionId&&sessionId!==state.session.id)throw new Error('This check-in link has expired. Ask the organizer for a current code.');
  if(!scope)return;
  if(!state.courts.some(court=>court.id===scope.courtId))throw new Error('This court check-in link has expired. The court is no longer in this session.');
  const allowed=scope.mode==='tournament'
    ?scope.eventId===state.tournament?.id&&tournamentUsesCourt(state,scope.courtId)
    :openPlayUsesCourt(state,scope.courtId);
  if(!allowed)throw new Error('This court check-in link has expired. Ask the organizer for a current code.');
}

export class ClubStore extends EventTarget{
  constructor(){
    super();
    const p=new URLSearchParams(location.search);
    this.staffToken=p.get('score');
    this.live=p.has('score')||p.has('session')||(p.has('invite')&&p.get('live')==='1')||(p.has('club')&&isLiveMode(p));
    this.token=p.get('invite');
    this.clubId=p.get('session')||p.get('club')||config.clubId;
    this.platformClub=p.has('club');
    this.preferLocal=p.has('offline')||isLocalhost(location.hostname)||!navigator.onLine;
    this.storageKey=this.platformClub?clubStorageKey(this.clubId):OFFLINE_KEY;
    this.role=p.has('score')?'scorer':'visitor';
    this.state=emptyState();
    this.version=0;
    this.status='Loading';
    this.pending=false;
    this.userId=null;
    this.courtScope=null;
    this.scopedCourtCount=null;
    this.staffBoard=null;
    this.staffError='';
  }
  notify(){this.dispatchEvent(new Event('change'));}
  async rpc(name,args){const{data,error}=await this.client.rpc(name,args);if(error)throw new Error(error.message);return data;}
  localAccess(){
    if(this.token){
      const invite=JSON.parse(localStorage.getItem(INVITES)||'[]').find(i=>i.token===this.token&&!i.revoked&&i.expires_at>Date.now());
      if(!invite)throw new Error('This day-play or display link has expired or been revoked.');
      if(invite.club_id!==this.clubId)throw new Error('This link belongs to a different club.');
      this.role=invite.role;
      this.courtScope=inviteScope(invite);
      this.inviteSessionId=invite.session_id;
      const key=this.courtScope?'dill-next-court-guest-'+invite.session_id:'jn-day-user-'+this.token;
      this.userId=sessionStorage.getItem(key)||crypto.randomUUID();
      sessionStorage.setItem(key,this.userId);
      return;
    }
    if(!this.platformClub){this.role='organizer';return;}
    const db=JSON.parse(localStorage.getItem(PLATFORM_KEY)||'{}'),user=JSON.parse(sessionStorage.getItem(SESSION_KEY)||'null');this.userId=user?.id;this.clubRole=db.members?memberRole(db,this.clubId,this.userId):null;this.role=['owner','vice'].includes(this.clubRole)?'organizer':this.clubRole==='member'?'member':'visitor';
  }
  async init(){
    if(this.role==='scorer'){await this.initStaffScoring();return;}
    if(!this.live){this.localAccess();if(!this.platformClub){const prepare=()=>{if(localStorage.getItem(OFFLINE_KEY))return;const legacy=JSON.parse(localStorage.getItem(LEGACY_KEY)||'null');localStorage.setItem(OFFLINE_KEY,JSON.stringify({state:legacy?migrateOfflineState(legacy.state):emptyOfflineState(),version:1}));};if(navigator.locks)await navigator.locks.request(OFFLINE_KEY,prepare);else prepare();}await this.refresh();window.addEventListener('storage',e=>{if([this.storageKey,PLATFORM_KEY,INVITES,'dill-next-active-play'].includes(e.key))this.refresh().catch(e=>this.offline(e));});document.addEventListener('visibilitychange',()=>{if(!document.hidden)this.refresh().catch(e=>this.offline(e));});return;}
    const{createClient}=await import('../vendor/supabase.js');this.client=createClient(config.supabaseUrl,config.supabaseKey,{auth:{storageKey:'dill-next-play-auth'}});
    const{data:{session}}=await this.client.auth.getSession();this.userId=session?.user.id||null;
    if(this.token){
      if(!session){
        const{data,error}=await this.client.auth.signInAnonymously();
        if(error)throw error;
        this.userId=data.user.id;
      }
      const access=await this.rpc('accept_invite',{p_token:this.token});
      this.role=access.role;
      this.clubId=access.club_id;
      this.courtScope=inviteScope(access);
    }
    else if(session){await this.refreshRole();}
    await this.refresh();
    this.channel=this.client.channel(`club-${this.clubId}`).on('postgres_changes',{event:'UPDATE',schema:'public',table:'club_revisions',filter:`club_id=eq.${this.clubId}`},()=>this.refresh().catch(e=>this.offline(e))).subscribe(status=>{if(status==='SUBSCRIBED')this.refresh().catch(e=>this.offline(e));if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)){this.status='Reconnecting · changes paused';this.notify();}});
    window.addEventListener('online',()=>this.refresh().catch(e=>this.offline(e)));window.addEventListener('offline',()=>this.offline(new Error('Offline')));document.addEventListener('visibilitychange',()=>{if(!document.hidden)this.refresh().catch(e=>this.offline(e));});this.poll=setInterval(()=>{if(!document.hidden)this.refresh().catch(e=>this.offline(e));},15000);
  }
  async refreshRole(){const{data,error}=await this.client.from('club_members').select('role').eq('club_id',this.clubId).eq('user_id',this.userId).maybeSingle();if(error)throw error;this.clubRole=data?.role;this.role=['organizer','owner','vice'].includes(this.clubRole)?'organizer':this.clubRole==='member'?'member':'visitor';}
  offline(error){this.status='Offline · changes paused';this.lastError=error.message;if(/expired|revoked|membership|access/i.test(error.message)){this.role='visitor';this.state=emptyState();this.courtScope=null;}this.notify();}
  async refresh(){
    if(!this.live){
      this.localAccess();
      if(this.role==='visitor'){this.state=emptyState();this.status='Approved membership required';this.notify();return;}
      const saved=JSON.parse(localStorage.getItem(this.storageKey)||'null');
      if(!saved)throw new Error('Club not found in this browser.');
      const state=normalizeTournamentStatus(retireLegacyModes(saved.state));
      verifyLocalInvite(state,this.courtScope,this.inviteSessionId);
      this.state=state;
      const shared=!this.preferLocal&&this.sharedSessionUrl(state);
      if(shared){location.replace(shared);return;}
      if(this.state.session.title==='Offline Open Play')this.state.session.title='Open Play';
      this.version=saved.version;this.status='Saved in this browser';this.notify();return;
    }
    if(!this.token&&this.userId)await this.refreshRole();if(this.role==='visitor'){this.state=emptyState();this.status="Open the session on the organizer's original browser";this.notify();return;}
    let result;if(this.role==='organizer'){const{data,error}=await this.client.from('club_state').select('payload,version').eq('club_id',this.clubId).single();if(error)throw error;result=data;}else if(this.role==='member')result=await this.rpc('read_member_board',{p_club:this.clubId});else result=await this.rpc('read_board',{p_token:this.token});
    if(result.version>=this.version){
      if(this.token&&'court_id' in result){
        this.courtScope=inviteScope(result);
        this.scopedCourtCount=result.court_count??null;
      }
      this.state=retireLegacyModes(result.payload);
      if(this.role==='organizer')normalizeTournamentStatus(this.state);
      this.version=result.version;
    }
    this.status='Live · connected';this.notify();
  }
  sharedSessionUrl(state){
    return this.platformClub||this.token ? null : localStorage.getItem('dill-next-shared-'+state.session.id);
  }
  async localWrite(transform){
    const save=()=>{
      const saved=JSON.parse(localStorage.getItem(this.storageKey));
      const shared=this.sharedSessionUrl(saved.state);
      if(shared&&!this.preferLocal)throw new Error('This session now uses phone check-in. Reopen Open Play to continue.');
      const next=transform(saved);
      // Give edited local data its own ID so sharing it later won't reopen the old online copy.
      if(shared&&next.state.session.id===saved.state.session.id)next.state.session.id=crypto.randomUUID();
      localStorage.setItem(this.storageKey,JSON.stringify(next));
      this.state=next.state;
      this.version=next.version;
    };
    if(navigator.locks)await navigator.locks.request(this.storageKey,save);else save();
    this.notify();
  }
  async initStaffScoring(){
    if(!this.staffToken){this.staffUnavailable();return;}
    const {createClient}=await import('../vendor/supabase.js');
    this.client=createClient(config.supabaseUrl,config.supabaseKey,{auth:{storageKey:'dill-next-play-auth'}});
    const {data:{session},error}=await this.client.auth.getSession();
    if(error)throw error;
    if(!session){
      const {error:signInError}=await this.client.auth.signInAnonymously();
      if(signInError)throw signInError;
    }
    await this.refreshStaffScoring();
    if(this.staffError)return;
    const refresh=()=>{if(!document.hidden)void this.refreshStaffScoring();};
    window.addEventListener('online',refresh);
    document.addEventListener('visibilitychange',refresh);
    this.poll=setInterval(refresh,2500);
  }
  staffUnavailable(){
    this.staffBoard=null;
    this.staffError='Scoring link unavailable';
    this.status='Scoring link unavailable';
    clearInterval(this.poll);
    this.notify();
  }
  setStaffBoard(board){
    const updated=this.staffBoard?.revision!==board.revision||this.status!==LIVE;
    this.staffBoard=board;
    this.state.courts=[board.court];
    this.state.matches=[board.match];
    this.state.players=board.players;
    this.status=LIVE;
    if(board.match.status==='final')clearInterval(this.poll);
    if(updated)this.notify();
  }
  async refreshStaffScoring(){
    if(this.pending||this.staffReading||this.staffError||this.staffBoard?.match.status==='final')return;
    const sequence=this.staffSequence;
    this.staffReading=(async()=>{
      try {
        const board=await this.rpc('read_open_score',{p_token:this.staffToken});
        if(sequence===this.staffSequence)this.setStaffBoard(board);
      }catch(error){
        if(sequence!==this.staffSequence)return;
        if(/expired|no longer active|revoked/i.test(error.message))this.staffUnavailable();
        else if(this.status!=='Reconnecting · changes paused'){
          this.status='Reconnecting · changes paused';
          this.notify();
        }
      }
    })();
    try{await this.staffReading;}finally{this.staffReading=null;}
  }
  async scoreForStaff(command,payload){
    if(!scoringCommands.has(command)||payload.matchId!==this.staffBoard?.match.id)throw new Error('This link only scores its assigned game.');
    if(this.pending)throw new Error('Wait for the previous rally to save.');
    if(this.status!==LIVE)throw new Error('Reconnect before making changes.');
    const revision=this.staffBoard.revision;
    const data=command==='start-score'?{serving:payload.serving,right:payload.right}:command==='rally'?{side:payload.side}:{};
    this.pending=true;
    this.staffSequence=(this.staffSequence||0)+1;
    let retry=false;
    try{
      this.setStaffBoard(await this.rpc('score_open_match',{p_token:this.staffToken,p_expected:revision,p_action:command,p_data:data}));
    }catch(error){
      if(/expired|no longer active|revoked/i.test(error.message))this.staffUnavailable();
      else if(/stale/i.test(error.message))retry=true;
      else throw error;
    }finally{this.pending=false;}
    if(retry){
      await this.staffReading;
      await this.refreshStaffScoring();
      throw new Error('Someone else updated this game. Review the score before trying again.');
    }
  }
  async staffScoringInvite(matchId,revoke=false){
    if(!this.live||this.role!=='organizer')throw new Error('Enable phone check-in to share staff scoring.');
    return this.rpc(revoke?'revoke_open_score_invite':'create_open_score_invite',{p_club:this.clubId,p_match:matchId});
  }
  async run(command,payload={}){
    if(this.role==='scorer')return this.scoreForStaff(command,payload);
    if(!this.live)this.localAccess();if(this.role!=='organizer')throw new Error('Organizer access is required.');if(this.pending)throw new Error('Wait for the previous action to save.');if(this.live&&this.status!=='Live · connected')throw new Error('Reconnect before making changes.');this.pending=true;
    try{
      const expected=this.version,next=dispatch(this.state,command,payload);
      if(this.live)await this.commitLive(command,payload,expected,next);
      else await this.localWrite(saved=>{if(saved.version!==expected)throw new Error('STALE');return{state:next,version:expected+1};});
      return this.state;
    }catch(error){
      if(/stale/i.test(error.message)){
        await this.refresh();
        throw new Error('Another scorer or organizer updated this session. Review the current score and try again.');
      }
      throw error;
    }finally{this.pending=false;}
  }
  async commitLive(command,payload,expected,next){
    const original=this.state.matches.find(match=>match.id===payload.matchId);
    const court=this.state.courts.find(item=>item.id===original?.courtId);
    const commit=(version,state)=>this.rpc('commit_club',{p_club:this.clubId,p_expected:version,p_payload:state,p_action:command});
    let result;
    try{result=await commit(expected,next);}
    catch(error){
      if(!/stale/i.test(error.message)||!original?.courtId||!scoringCommands.has(command))throw error;
      // A change on another court must not interrupt a rally on this court.
      await this.refresh();
      const current=this.state.matches.find(match=>match.id===payload.matchId);
      const currentCourt=this.state.courts.find(item=>item.id===current?.courtId);
      if(JSON.stringify(current)!==JSON.stringify(original)||JSON.stringify(currentCourt)!==JSON.stringify(court))throw error;
      result=await commit(this.version,dispatch(this.state,command,payload));
    }
    if(result.version>=this.version){
      this.state=result.payload;
      this.version=result.version;
      this.notify();
    }
  }
  async signIn(){location.href=`./${this.live?'?live=1':'?live=0'}#signin`;}
  async signOut(){if(this.client)await this.client.auth.signOut();else sessionStorage.removeItem(SESSION_KEY);location.href=`./${this.live?'?live=1':'?live=0'}`;}
  async guest(action,payload={}){
    if(this.live){await this.rpc(this.role==='member'?'member_play_action':'guest_action',this.role==='member'?{p_club:this.clubId,p_action:action,p_data:payload}:{p_token:this.token,p_action:action,p_data:payload});await this.refresh();return;}
    this.localAccess();if(!['guest','member'].includes(this.role))throw new Error('Player or visitor access required.');
    await this.localWrite(saved=>{
      // Recheck the token and session inside the same lock as the write.
      this.localAccess();
      let state=normalizeTournamentStatus(retireLegacyModes(saved.state));
      const scope=this.courtScope;
      const mode=scope?.mode??'open';
      verifyLocalInvite(state,scope,this.inviteSessionId);
      const entry=scope
        ?courtCheckIn(state,mode,scope.courtId,this.userId)
        :state.open.find(row=>row.playerIds.includes(this.userId));
      if(action==='join'){
        if(entry)throw new Error('You are already checked in.');
        const db=JSON.parse(localStorage.getItem(PLATFORM_KEY)||'{}');
        const profile=db.profiles?.find(p=>p.id===this.userId);
        if(!state.players.some(p=>p.id===this.userId)){
          state=dispatch(state,'add-player',{id:this.userId,name:this.role==='member'?profile?.display_name:payload.name,skill:payload.skill});
          state.players.find(p=>p.id===this.userId).source=this.role==='member'?'member':'visitor';
        }
        const ids=[this.userId];
        const partner=String(payload.partner??'').trim();
        if(partner){
          const id=crypto.randomUUID();
          state=dispatch(state,'add-player',{id,name:partner,skill:payload.skill});
          Object.assign(state.players.find(p=>p.id===id),{source:'visitor',managedBy:this.userId});
          ids.push(id);
        }
        state=dispatch(state,'join',{...scope,mode,playerIds:ids});
      }else if(!entry){
        throw new Error('No check-in found.');
      }else if(action==='ready'&&mode==='open'){
        for(const id of this.guestPlayerIds(state,entry)){
          state=dispatch(state,'ready',{id:entry.id,playerId:id});
        }
      }else if(action==='leave'||(action==='toggle-pause'&&mode!=='tournament')){
        const paused=entry.status==='paused';
        const leaving=action==='leave';
        const playerIds=scope&&leaving?this.guestPlayerIds(state,entry):undefined;
        state=dispatch(state,'queue-action',{id:entry.id,mode,action:leaving?'remove':paused?'resume':'pause',playerIds});
      }else{
        throw new Error('This action is not allowed.');
      }
      return {state,version:saved.version+1};
    });
  }
  guestPlayerIds(state,entry){
    return entry.playerIds.filter(id=>id===this.userId||state.players.find(player=>player.id===id)?.managedBy===this.userId);
  }
  async invite(role,scope){
    if(this.role!=='organizer')throw new Error('Club management access required.');
    const hours=12;
    if(scope&&(role!=='guest'||!Object.hasOwn(modes,scope.mode)||!scope.courtId))throw new Error('Choose a court and play mode for check-in.');
    if(this.live){
      return scope
        ?this.rpc('create_court_invite',{p_club:this.clubId,p_court:scope.courtId,p_mode:scope.mode,p_hours:hours})
        :this.rpc('create_invite',{p_club:this.clubId,p_role:role,p_hours:hours});
    }
    const book=JSON.parse(localStorage.getItem(this.storageKey)||'null')?.state;
    if(!book)throw new Error('Club not found in this browser.');
    const invite={token:crypto.randomUUID()+crypto.randomUUID(),club_id:this.clubId,role,expires_at:Date.now()+hours*3600000,revoked:false,session_id:book.session.id};
    if(scope){
      const court=book.courts.find(item=>item.id===scope.courtId);
      if(!court||court.status==='closed')throw new Error('Open this court before creating a check-in code.');
      const eventId=scope.mode==='tournament'?book.tournament?.id:null;
      if(scope.mode==='tournament'&&!eventId)throw new Error('Create a tournament before creating its check-in code.');
      verifyLocalInvite(normalizeTournamentStatus(book),{...scope,eventId});
      Object.assign(invite,{court_id:scope.courtId,play_mode:scope.mode,event_id:eventId});
    }
    const save=()=>{
      const all=JSON.parse(localStorage.getItem(INVITES)||'[]');
      all.push(invite);
      localStorage.setItem(INVITES,JSON.stringify(all));
    };
    if(navigator.locks)await navigator.locks.request(INVITES,save);else save();
    const {token,court_id,play_mode,event_id}=invite;
    return {token,expires_at:new Date(invite.expires_at).toISOString(),court_id,play_mode,event_id};
  }
  async revokeInvites(){if(this.role!=='organizer')throw new Error('Club management access required.');if(this.live)return this.rpc('revoke_invites',{p_club:this.clubId});const save=()=>{const all=JSON.parse(localStorage.getItem(INVITES)||'[]');all.filter(i=>i.club_id===this.clubId).forEach(i=>i.revoked=true);localStorage.setItem(INVITES,JSON.stringify(all));};if(navigator.locks)await navigator.locks.request(INVITES,save);else save();}
  async createPlayerResultsLink(playerId){
    if(!this.live||this.role!=='organizer')throw new Error('Open the shared session as its organizer to generate a results QR.');
    try{
      return await this.rpc('create_player_results_link',{p_club:this.clubId,p_player:playerId});
    }catch(error){
      if(/could not find the function/i.test(error.message))throw new Error('Player results QR needs migration 013 in Supabase.');
      throw error;
    }
  }
  async enableSharing(scope){
    if(this.live)return;
    if(!navigator.onLine)throw new Error('Connect to the internet to enable phone check-in.');
    if(this.pending)throw new Error('Wait for the current save to finish.');
    const {createClient}=await import('../vendor/supabase.js');
    const client=createClient(config.supabaseUrl,config.supabaseKey,{auth:{storageKey:'dill-next-play-auth'}});
    const {data:{session},error:sessionError}=await client.auth.getSession();if(sessionError)throw sessionError;
    if(!session){
      const {error}=await client.auth.signInAnonymously();
      if(error?.code==='anonymous_provider_disabled')throw new Error('Phone check-in is not available yet. The site administrator needs to enable anonymous sessions in Supabase. You can still add players on this device.');
      if(error)throw error;
    }
    // Serialize local writes while copying: a second tab cannot join halfway through this snapshot.
    const share=async()=>{
      const saved=JSON.parse(localStorage.getItem(this.storageKey));
      const shareKey='dill-next-shared-'+saved.state.session.id;
      let url=localStorage.getItem(shareKey);
      if(!url){
        const {data,error}=await client.rpc('start_open_play',{p_payload:normalizeTournamentStatus(retireLegacyModes(saved.state))});
        if(isConnectionError(error))throw error;
        if(error)throw new Error('Could not enable phone check-in: '+error.message);
        url=`club.html?session=${data.club_id}&live=1#open/queue`;
        localStorage.setItem(shareKey,url);
        localStorage.setItem('dill-next-active-play',url);
      }
      const redirect=new URL(url,location.href);
      if(scope?.scoreMatchId){
        redirect.searchParams.set('shareScore',scope.scoreMatchId);
        redirect.hash='open/courts';
      }else if(scope?.results){
        redirect.searchParams.set('shareResults','1');
        redirect.hash=location.hash==='#tournament/winners'?'tournament/winners':'open/history';
      }else{
        redirect.searchParams.set('share','1');
      }
      if(scope?.courtId){
        redirect.searchParams.set('court',scope.courtId);
        redirect.searchParams.set('playMode',scope.mode);
        redirect.hash=scope.mode+'/courts';
      }
      location.href=redirect.href;
    };
    if(navigator.locks)await navigator.locks.request(this.storageKey,share);else await share();
  }
  async newSession(){
    if(this.role!=='organizer')throw new Error('Organizer access is required.');
    if(this.state.matches.some(m=>m.courtId))throw new Error('Finish or release active games before starting a new session.');
    if(this.live)await this.revokeInvites();
    const state=emptyOfflineState();state.settings={...this.state.settings};state.courts=this.state.courts.map(c=>({...c,status:'available',matchId:null}));
    const expected=this.version;
    const save=()=>{const previous=JSON.parse(localStorage.getItem(OFFLINE_KEY)||'null');if(!this.live&&previous?.version!==expected)throw new Error('The session changed. Review it before starting a new one.');localStorage.setItem(OFFLINE_KEY,JSON.stringify({state,version:(previous?.version||0)+1}));};
    if(navigator.locks)await navigator.locks.request(OFFLINE_KEY,save);else save();
    if(this.live&&localStorage.getItem('dill-next-active-play')===`club.html?session=${this.clubId}&live=1#open/queue`){
      localStorage.removeItem('dill-next-active-play');
    }
    location.href='club.html?play=1#open/queue';
  }
  async resetOffline(){if(this.live||this.platformClub)throw new Error('Start a new session from the organizer controls.');await this.localWrite(saved=>({state:emptyOfflineState(),version:saved.version+1}));}
}
