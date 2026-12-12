import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { emptyState, dispatch } from '../js/engine.js';
import { rally, startScore, undo } from '../js/scoring.js';
import { tournamentRules } from '../js/tournament.js';
import { config } from '../config.js';
const db = new PGlite();
// Emulate Supabase's Auth SQL contract and roles. No remote project is modified.
await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon; create publication supabase_realtime;`);
await db.exec(await readFile('supabase/migrations/001_club.sql','utf8'));
const club=config.clubId, otherClub='b1111111-1111-4111-8111-111111111111';
const org='11111111-1111-4111-8111-111111111111',guest='22222222-2222-4222-8222-222222222222',stranger='33333333-3333-4333-8333-333333333333',viewer='44444444-4444-4444-8444-444444444444';
await db.query('insert into auth.users values ($1),($2),($3),($4)',[org,guest,stranger,viewer]);
await db.query('insert into public.clubs values($1,$2),($3,$4)',[club,'Test club',otherClub,'Other club']);
await db.query('insert into public.club_state(club_id,payload) values($1,$2),($3,$4)',[club,JSON.stringify(emptyState()),otherClub,JSON.stringify(emptyState())]);
await db.query('insert into public.club_members values($1,$2,$3)',[club,org,'organizer']);
const as=async(id,role='authenticated')=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);await db.exec(`set role ${role}`);};
const rpc=async(name,args=[]) => (await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args)).rows[0]?.result;
process.on('uncaughtException',error=>{console.error('Database verification failed:',error.message,error.where||'');process.exit(1);});
let passed=0;
async function check(name,fn){await fn();console.log('PASS '+name);passed++;}
await check('anonymous direct reads and organizer RPC are denied',async()=>{await as(null,'anon');await assert.rejects(db.query('select * from public.club_state'),/permission denied/);await assert.rejects(rpc('commit_club',[club,0,emptyState(),'attack']),/permission denied/);});
await check('organizer RLS can read own club, cannot read or mutate another club',async()=>{await as(org);assert.equal((await db.query('select * from public.club_state')).rows.length,1);await assert.rejects(rpc('commit_club',[otherClub,0,emptyState(),'attack']),/Organizer/);await assert.rejects(db.query("update public.club_state set version=9"),/permission denied/);});
let payload;
await check('atomic commit accepts valid aggregate and rejects stale revision',async()=>{payload=(await db.query('select payload from public.club_state where club_id=$1',[club])).rows[0].payload;payload=dispatch(payload,'register-and-join',{name:'Test organizer entry',skill:'Intermediate',mode:'open'});const result=await rpc('commit_club',[club,0,payload,'check-in']);assert.equal(result.version,1);await assert.rejects(rpc('commit_club',[club,0,payload,'stale']),/STALE/);});
let token,displayToken;
await check('organizer creates scoped guest and spectator invitations',async()=>{token=(await rpc('create_invite',[club,'guest',12])).token;displayToken=(await rpc('create_invite',[club,'display',12])).token;assert(token.length>=64);});
await check('outsider cannot read club state, invite table, or call organizer mutations',async()=>{await as(stranger);assert.equal((await db.query('select * from public.club_state')).rows.length,0);await assert.rejects(db.query('select * from public.club_invites'),/permission denied/);await assert.rejects(rpc('create_invite',[club,'guest',12]),/Organizer/);await assert.rejects(rpc('commit_club',[club,1,payload,'attack']),/Organizer/);});
await check('guest accepts valid invite; invalid invite denied',async()=>{await as(guest);await assert.rejects(rpc('accept_invite',['bad-token']),/expired/);assert.equal((await rpc('accept_invite',[token])).role,'guest');});
await check('guest can check in with partner; spoofed player identity is ignored',async()=>{await rpc('guest_action',[token,'join',{name:'Guest player',skill:'Beginner',partner:'Partner player',user_id:org,playerIds:[org]}]);const board=await rpc('read_board',[token]);const entry=board.payload.open.find(e=>e.playerIds.includes(guest));assert(entry);assert.equal(entry.playerIds.length,2);assert(!entry.playerIds.includes(org));assert.equal((await db.query('select * from public.club_state')).rows.length,0);assert.equal((await db.query('select * from public.club_revisions')).rows.length,1);});
await check('guest duplicate join, other-player action and organizer actions rejected',async()=>{await assert.rejects(rpc('guest_action',[token,'join',{name:'Again',skill:'Beginner'}]),/already checked/);await assert.rejects(rpc('guest_action',[token,'score',{playerId:org}]),/not permitted/);await assert.rejects(rpc('commit_club',[club,2,payload,'attack']),/Organizer/);const before=await rpc('read_board',[token]);await rpc('guest_action',[token,'toggle-pause',{playerId:org}]);const after=await rpc('read_board',[token]);assert.equal(after.payload.open.find(e=>e.playerIds.includes(guest)).status,'paused');assert.equal(after.payload.open.find(e=>!e.playerIds.includes(guest)).status,before.payload.open.find(e=>!e.playerIds.includes(guest)).status);});
await check('display role receives limited board and cannot check in or mutate',async()=>{await as(viewer);assert.equal((await rpc('accept_invite',[displayToken])).role,'display');const board=await rpc('read_board',[displayToken]);assert(!('events'in board.payload));assert(!JSON.stringify(board).includes('token_hash'));await assert.rejects(rpc('guest_action',[displayToken,'join',{name:'Bad',skill:'Beginner'}]),/Guest check-in/);await assert.rejects(rpc('commit_club',[club,3,payload,'attack']),/Organizer/);});
await check('database rejects double-booked courts and player duplication atomically',async()=>{
  await as(org);
  const st=(await db.query('select * from public.club_state where club_id=$1',[club])).rows[0];
  let next=emptyState();
  next.session=st.payload.session;
  for(let i=0;i<8;i++){
    next=dispatch(next,'register-and-join',{name:'Player '+i,skill:'Intermediate',mode:'open'});
  }
  next=dispatch(next,'call-next',{courtId:next.courts[0].id});
  next=dispatch(next,'call-next',{courtId:next.courts[1].id});
  const good=await rpc('commit_club',[club,st.version,next,'two-calls']);
  const bad=structuredClone(next);
  bad.matches[1].courtId=bad.matches[0].courtId;
  await assert.rejects(rpc('commit_club',[club,good.version,bad,'bad-booking']),/booked/);
  assert.equal((await db.query('select version from public.club_state where club_id=$1',[club])).rows[0].version,good.version);
  const duplicate=structuredClone(next);
  duplicate.matches[1].sides[0].playerIds[0]=duplicate.matches[0].sides[0].playerIds[0];
  await assert.rejects(rpc('commit_club',[club,good.version,duplicate,'bad-player']),/already on court/);
});
await check('revoked invites deny existing sessions and realtime revision access',async()=>{await as(org);await rpc('revoke_invites',[club]);await as(guest);await assert.rejects(rpc('read_board',[token]),/expired/);await assert.rejects(rpc('guest_action',[token,'leave',{}]),/expired/);assert.equal((await db.query('select * from public.club_revisions')).rows.length,0);});
await check('expired invitations are rejected',async()=>{await as(org);const fresh=(await rpc('create_invite',[club,'guest',1])).token;await db.exec('reset role');await db.query('update public.club_invites set expires_at=now()-interval \'1 second\' where club_id=$1',[club]);await as(guest);await assert.rejects(rpc('accept_invite',[fresh]),/expired/);});
await db.exec('reset role; alter table auth.users add column is_anonymous boolean default false;');
await db.exec(await readFile('supabase/migrations/002_player_platform.sql','utf8'));
let ownedClub, secondClub, membershipToken, requestId;
await check('player platform purchases are simulated, idempotent, and single-use',async()=>{
  await as(org);await rpc('save_player_profile',['Owner',{source:'A friend or teammate',level:'Intermediate'}]);
  const pass=(await rpc('platform_action',['purchase-pass',{}])).pass;assert.equal(pass.amount,0);assert.equal(pass.kind,'prototype');assert.equal((await rpc('platform_action',['purchase-pass',{}])).pass.id,pass.id);
  const created=await rpc('platform_action',['create-club',{pass_id:pass.id,name:'First Club',tagline:'Together',courts:3,logo:''}]);ownedClub=created.club.id;
  assert.equal((await rpc('platform_snapshot')).members.find(m=>m.club_id===ownedClub).role,'owner');
  await assert.rejects(rpc('platform_action',['create-club',{pass_id:pass.id,name:'Again',courts:2}]),/unused/);
});
await check('another player cannot steal a pass or gain another owner’s club permissions',async()=>{
  const pass=(await rpc('platform_action',['purchase-pass',{}])).pass;await as(stranger);await rpc('save_player_profile',['Other owner',{}]);
  await assert.rejects(rpc('platform_action',['create-club',{pass_id:pass.id,name:'Stolen',courts:2}]),/unused/);
  const ownPass=(await rpc('platform_action',['purchase-pass',{}])).pass;secondClub=(await rpc('platform_action',['create-club',{pass_id:ownPass.id,name:'Second Club',courts:2}])).club.id;
  await assert.rejects(rpc('platform_action',['membership-invite',{club_id:ownedClub}]),/management/);
  await assert.rejects(rpc('read_member_board',[ownedClub]),/membership/);
  assert.equal((await db.query('select * from public.club_state where club_id=$1',[ownedClub])).rows.length,0);
});
await check('membership links reveal only club preview and never auto-join players',async()=>{
  await as(org);membershipToken=(await rpc('platform_action',['membership-invite',{club_id:ownedClub}])).invite.token;
  await as(null,'anon');const preview=await rpc('preview_membership_invite',[membershipToken]);assert.equal(preview.id,ownedClub);assert(!preview.owner_id);await assert.rejects(rpc('platform_snapshot'),/permission denied/);
  await as(guest);await rpc('save_player_profile',['Applicant',{}]);requestId=(await rpc('platform_action',['request-membership',{token:membershipToken,note:'Membership arranged in person'}])).request.id;
  const snap=await rpc('platform_snapshot');assert.equal(snap.requests.find(r=>r.id===requestId).status,'pending');assert.equal(snap.members.length,0);await assert.rejects(rpc('read_member_board',[ownedClub]),/membership/);
  await assert.rejects(rpc('platform_action',['review-request',{club_id:ownedClub,request_id:requestId,decision:'accepted'}]),/Only/);
});
await check('only the owner can approve; accepted player gets read/check-in but no management',async()=>{
  await as(org);await rpc('platform_action',['review-request',{club_id:ownedClub,request_id:requestId,decision:'accepted'}]);
  await as(guest);const board=await rpc('read_member_board',[ownedClub]);assert.equal(board.payload.settings.name,'First Club');assert.equal(board.payload.courts.length,3);
  await assert.rejects(rpc('commit_club',[ownedClub,board.version,board.payload,'attack']),/Organizer/);
  await rpc('member_play_action',[ownedClub,'join',{name:'Spoofed name',skill:'Intermediate'}]);const now=await rpc('read_member_board',[ownedClub]);assert.equal(now.payload.players[0].name,'Applicant');assert.equal(now.payload.players[0].source,'member');
});
await check('vice owners can manage their own club, but cannot approve or appoint',async()=>{
  await as(org);await rpc('platform_action',['member-role',{club_id:ownedClub,user_id:guest,role:'vice'}]);await as(guest);
  const st=(await db.query('select * from public.club_state where club_id=$1',[ownedClub])).rows[0];assert(st);await rpc('commit_club',[ownedClub,st.version,st.payload,'vice-check']);assert((await rpc('platform_action',['membership-invite',{club_id:ownedClub}])).invite.token);
  await assert.rejects(rpc('platform_action',['member-role',{club_id:ownedClub,user_id:stranger,role:'vice'}]),/Only/);
  await assert.rejects(rpc('platform_action',['review-request',{club_id:ownedClub,request_id:requestId,decision:'accepted'}]),/Only/);
  await assert.rejects(rpc('read_member_board',[secondClub]),/membership/);
});
await check('day visitors need no regular account, stay out of membership, and retain their partner',async()=>{
  await as(org);const day=(await rpc('create_invite',[ownedClub,'guest',12])).token;
  await db.exec('reset role');await db.query('update auth.users set is_anonymous=true where id=$1',[viewer]);await as(viewer);
  await assert.rejects(rpc('platform_action',['purchase-pass',{}]),/regular player/);
  await rpc('accept_invite',[day]);await rpc('guest_action',[day,'join',{name:'Day Visitor',skill:'Beginner',partner:'Visitor Partner'}]);
  const board=await rpc('read_board',[day]),entry=board.payload.open.find(e=>e.playerIds.includes(viewer));assert.equal(entry.playerIds.length,2);assert.equal(board.payload.players.find(p=>p.id===viewer).source,'visitor');assert.equal((await db.query('select * from public.club_members')).rows.length,0);
  await assert.rejects(rpc('accept_invite',[membershipToken]),/expired/);await assert.rejects(rpc('preview_membership_invite',[day]),/expired/);
});
await check('demotion and removal immediately revoke club management and read access',async()=>{
  await as(org);await rpc('platform_action',['member-role',{club_id:ownedClub,user_id:guest,role:'member'}]);await as(guest);assert.equal((await db.query('select * from public.club_state where club_id=$1',[ownedClub])).rows.length,0);
  await as(org);await rpc('platform_action',['member-role',{club_id:ownedClub,user_id:guest,role:'remove'}]);await as(guest);await assert.rejects(rpc('read_member_board',[ownedClub]),/membership/);await assert.rejects(rpc('member_play_action',[ownedClub,'join',{skill:'Beginner'}]),/membership/);
});
await check('manually paired independent visitors confirm only their own readiness',async()=>{
  await as(stranger);const day=(await rpc('create_invite',[secondClub,'guest',12])).token;
  for(const [id,name] of [[viewer,'Visitor A'],[guest,'Visitor B']]){await as(id);await rpc('accept_invite',[day]);await rpc('guest_action',[day,'join',{name,skill:'Intermediate'}]);}
  await as(stranger);let st=(await db.query('select * from public.club_state where club_id=$1',[secondClub])).rows[0];let next=dispatch(st.payload,'pair-entries',{entryIds:st.payload.open.map(e=>e.id)});
  for(const name of ['Opponent A','Opponent B'])next=dispatch(next,'register-and-join',{name,skill:'Intermediate',mode:'open'});
  next=dispatch(next,'call-next');await rpc('commit_club',[secondClub,st.version,next,'test-ready']);
  await as(viewer);await rpc('guest_action',[day,'ready',{}]);let board=await rpc('read_board',[day]);let entry=board.payload.open.find(e=>e.playerIds.includes(viewer));assert.deepEqual(entry.readyIds,[viewer]);
  await as(guest);await rpc('guest_action',[day,'ready',{}]);board=await rpc('read_board',[day]);entry=board.payload.open.find(e=>e.playerIds.includes(viewer));assert.equal(entry.readyIds.length,2);
});
await check('visual pairings and tournament lineups persist through the existing authorized club RPC',async()=>{
  await as(org);let st=(await db.query('select * from public.club_state where club_id=$1',[ownedClub])).rows[0],next=st.payload;
  for(const name of ['Board One','Board Two','Board Three','Board Four'])next=dispatch(next,'add-player',{name,skill:'Intermediate'});
  const players=next.players.slice(-4),rows=[{playerIds:players.slice(0,2).map(p=>p.id)},{playerIds:players.slice(2).map(p=>p.id)}];
  next=dispatch(next,'save-open-pairings',{rows});let committed=await rpc('commit_club',[ownedClub,st.version,next,'save-open-pairings']);
  assert(committed.payload.open.some(e=>e.playerIds.includes(players[0].id)&&e.playerIds.includes(players[1].id)));
  next=dispatch(committed.payload,'new-tournament',{format:'double',division:'Open doubles'});next=dispatch(next,'set-tournament-lineup',{eventId:next.tournament.id,rows});
  committed=await rpc('commit_club',[ownedClub,committed.version,next,'set-tournament-lineup']);assert.equal(committed.payload.tournament.entrants.length,2);
  await as(viewer);await assert.rejects(rpc('commit_club',[ownedClub,committed.version,committed.payload,'save-open-pairings']),/Organizer/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/003_open_play.sql','utf8'));
let shared;
await check('anonymous organizer can create a shared session without profile, pass or membership approval',async()=>{
  await db.query('update auth.users set is_anonymous=true where id=$1',[viewer]);await as(viewer);
  let state=dispatch(emptyState(),'register-and-join',{name:'No account player',skill:'Beginner',mode:'open'});
  shared=await rpc('start_open_play',[state]);assert.equal(shared.payload.players.length,1);
  const retry=await rpc('start_open_play',[state]);assert.equal(retry.club_id,shared.club_id);
  shared=await rpc('commit_club',[shared.club_id,1,dispatch(shared.payload,'settings',{sessionTitle:'Friday games'}),'settings']).then(value=>({...value,club_id:shared.club_id}));
  assert.equal(shared.payload.session.title,'Friday games');
  await as(org);await assert.rejects(rpc('start_open_play',[state]),/another organizer/);
  await as(null,'anon');await assert.rejects(rpc('start_open_play',[state]),/permission denied/);
});
await check('shared session QR guests join without membership and cannot manage games',async()=>{
  await as(viewer);const invite=await rpc('create_invite',[shared.club_id,'guest',12]);await as(guest);await rpc('accept_invite',[invite.token]);
  await rpc('guest_action',[invite.token,'join',{name:'QR player',skill:'Intermediate',partner:'QR partner'}]);
  const board=await rpc('read_board',[invite.token]);assert.equal(board.payload.open.find(e=>e.playerIds.includes(guest)).playerIds.length,2);
  await assert.rejects(rpc('commit_club',[shared.club_id,board.version,board.payload,'attack']),/Organizer/);
  await as(viewer);await rpc('revoke_invites',[shared.club_id]);await as(guest);await assert.rejects(rpc('read_board',[invite.token]),/expired/);
});
await check('history is private, can be updated by its account, and denies anonymous play identities',async()=>{
  await as(org);const eventId=shared.payload.session.id;
  const insert='insert into public.event_history(user_id,event_id,title,summary,snapshot) values($1,$2,$3,$4,$5)';
  await db.query(insert,[org,eventId,'Friday games',{players:1,games:0},shared.payload]);
  assert.equal((await db.query('select * from public.event_history')).rows.length,1);
  await db.query('update public.event_history set title=$1 where event_id=$2',['Friday games updated',eventId]);
  await as(stranger);assert.equal((await db.query('select * from public.event_history')).rows.length,0);
  await assert.rejects(db.query(insert,[org,crypto.randomUUID(),'Other',{},shared.payload]),/row-level security/);
  await as(viewer);await assert.rejects(db.query(insert,[viewer,eventId,'Anonymous',{},shared.payload]),/row-level security/);
  await as(null,'anon');await assert.rejects(db.query('select * from public.event_history'),/permission denied/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/004_tournament_scoring.sql','utf8'));
await check('stage targets persist online and validate live, reported, corrected and archived results',async()=>{
  await as(viewer);let state=emptyState();for(let i=0;i<8;i++)state=dispatch(state,'add-player',{name:'Stage '+i,skill:'Intermediate'});
  state=dispatch(state,'new-tournament',{division:'Open singles',earlyTarget:11,semifinalTarget:15,finalTarget:21,playForThird:true});
  delete state.tournament.roundTargets.thirdPlace;
  state=dispatch(state,'set-tournament-lineup',{eventId:state.tournament.id,rows:state.players.map(p=>({playerIds:[p.id]}))});state=dispatch(state,'generate-tournament');
  const session=await rpc('start_open_play',[state]);let version=session.version;
  const save=async()=>{const result=await rpc('commit_club',[session.club_id,version,state,'stage-scoring']);version=result.version;state=result.payload;};
  const first=state.matches.find(m=>m.status==='ready');state=dispatch(state,'start-score',{matchId:first.id,courtId:state.courts[0].id});await save();
  const invalid=structuredClone(state);invalid.matches.find(m=>m.id===first.id).rules.target=15;
  await assert.rejects(rpc('commit_club',[session.club_id,version,invalid,'mismatch']),/rules do not match/);
  for(let i=0;i<11;i++)state=dispatch(state,'rally',{matchId:first.id,side:0});state=dispatch(state,'save-result',{matchId:first.id});await save();
  while(state.matches.some(m=>m.status==='ready')){const m=state.matches.find(m=>m.status==='ready'),rules=tournamentRules(state.tournament,m,state.matches);state=dispatch(state,'save-result',{matchId:m.id,result:[rules.target,0]});await save();}
  const final=state.matches.find(m=>m.round===3&&!m.thirdPlace);assert.equal(final.rules.target,21);
  const bronze=state.matches.find(m=>m.thirdPlace);
  assert.equal(state.tournament.playForThird,true);
  assert.equal(bronze.rules.target,21);
  assert.equal(bronze.status,'final');
  assert.deepEqual(bronze.sides.map(side=>side.id),bronze.sources.map(source=>state.matches.find(m=>m.id===source.match).loser));
  const bad=structuredClone(state);bad.matches.find(m=>m.id===final.id).result=[11,0];await assert.rejects(rpc('commit_club',[session.club_id,version,bad,'short-final']),/Invalid final score/);
  state=dispatch(state,'edit-result',{matchId:final.id,result:[22,20]});await save();
  state=dispatch(state,'edit-result',{matchId:bronze.id,result:[22,20]});await save();
  assert.equal(state.matches.find(m=>m.id===bronze.id).rules.target,21);
  assert.equal(state.tournament.status,'completed');
  state=dispatch(state,'new-tournament',{confirm:true});await save();assert.equal(state.events.length,1);assert.equal(state.events[0].playForThird,true);
});
await check('pool playoffs and substitutions persist online without changing historical participants',async()=>{
  await as(viewer);let state=emptyState();for(let i=0;i<12;i++)state=dispatch(state,'add-player',{name:'Pool player '+i,skill:'Intermediate'});
  state=dispatch(state,'new-tournament',{format:'pool',division:'Open doubles',pools:2,qualify:2,earlyTarget:11,semifinalTarget:15,finalTarget:21});
  state=dispatch(state,'set-tournament-lineup',{eventId:state.tournament.id,rows:Array.from({length:6},(_,i)=>({playerIds:state.players.slice(2*i,2*i+2).map(p=>p.id)}))});state=dispatch(state,'generate-tournament');
  const session=await rpc('start_open_play',[state]);let version=session.version;
  for(const m of [...state.matches])state=dispatch(state,'save-result',{matchId:m.id,result:[11,0]});
  let result=await rpc('commit_club',[session.club_id,version,state,'pool-finish']);state=result.payload;version=result.version;assert.equal(state.matches.filter(m=>m.section==='Playoffs').length,3);
  const original=structuredClone(state.matches.filter(m=>m.status==='final')),team=state.matches.find(m=>m.section==='Playoffs'&&m.status==='ready').sides[0];
  state=dispatch(state,'substitute-player',{mode:'tournament',eventId:state.tournament.id,entryId:team.id,outgoingId:team.playerIds[0],replacementId:'new',name:'Online substitute',skill:'Advanced'});
  result=await rpc('commit_club',[session.club_id,version,state,'substitute-player']);assert.deepEqual(result.payload.matches.filter(m=>m.status==='final'),original);assert(result.payload.players.some(p=>p.name==='Online substitute'));
  await as(guest);await assert.rejects(rpc('commit_club',[session.club_id,result.version,result.payload,'substitute-player']),/Organizer/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/005_court_queues.sql','utf8'));
await check('court QR binds guests to its court and mode, enforces capacity, and rolls back a rejected pair',async()=>{
  const state=emptyState();
  const [first,second]=state.courts.map(court=>court.id);
  for(let i=0;i<15;i++){
    const id=crypto.randomUUID();
    state.players.push({id,name:`Court player ${i+1}`,skill:'Intermediate'});
    state.open.push({id:crypto.randomUUID(),courtId:first,playerIds:[id],name:`Court player ${i+1}`,
      arrived:i,status:i===14?'paused':'waiting',readyIds:[],streak:0});
  }
  await as(org);
  const session=await rpc('start_open_play',[state]);
  const [firstInvite,secondInvite]=await Promise.all([
    rpc('create_court_invite',[session.club_id,first,'open',12]),
    rpc('create_court_invite',[session.club_id,second,'open',12]),
  ]);
  const genericInvite=await rpc('create_invite',[session.club_id,'guest',12]);
  await as(guest);
  await assert.rejects(rpc('create_court_invite',[session.club_id,second,'open',12]),/Organizer/);
  await assert.rejects(rpc('guest_action',[firstInvite.token,'join',{name:'QR player',skill:'Intermediate'}]),/access required/);
  const access=await rpc('accept_invite',[firstInvite.token]);
  assert.equal(access.court_id,first);
  assert.equal(access.play_mode,'open');
  await assert.rejects(rpc('guest_action',[firstInvite.token,'join',{name:'QR player',skill:'Intermediate',partner:'Partner',
    courtId:second,mode:'mixer',playerIds:[org]}]),/limit is 16/);
  assert.equal((await rpc('read_board',[firstInvite.token])).version,session.version);
  await rpc('guest_action',[firstInvite.token,'join',{name:'QR player',skill:'Intermediate',courtId:second,mode:'mixer'}]);
  const board=await rpc('read_board',[firstInvite.token]);
  assert.deepEqual(board.payload.courts.map(c=>c.id),[first]);
  assert.equal(board.payload.open.length,16);
  assert.equal(board.payload.open.find(e=>e.playerIds.includes(guest)).courtId,first);
  assert.equal(board.payload.mixer.length,0);
  assert.equal(board.payload.players.length,16);
  assert(!JSON.stringify(board).includes('token_hash'));
  await rpc('accept_invite',[secondInvite.token]);
  await assert.rejects(rpc('guest_action',[secondInvite.token,'join',{name:'QR player',skill:'Intermediate'}]),/already checked in/);
  await assert.rejects(rpc('guest_action',[secondInvite.token,'leave',{}]),/No check-in/);
  await rpc('accept_invite',[genericInvite.token]);
  await assert.rejects(rpc('guest_action',[genericInvite.token,'leave',{}]),/QR link for your court/);
  await as(stranger);
  await rpc('accept_invite',[secondInvite.token]);
  await rpc('guest_action',[secondInvite.token,'join',{name:'Other court player',skill:'Advanced'}]);
  const secondBoard=await rpc('read_board',[secondInvite.token]);
  assert.equal(secondBoard.payload.open.length,1);
  assert.deepEqual(secondBoard.payload.players.map(p=>p.id),[stranger]);
  await as(guest);
  await rpc('guest_action',[firstInvite.token,'leave',{}]);
  assert.equal((await rpc('read_board',[firstInvite.token])).payload.open.length,15);
  await as(org);
  const saved=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const overLimit=structuredClone(saved.payload);
  overLimit.open.find(e=>e.playerIds.includes(stranger)).courtId=first;
  overLimit.open.push({id:crypto.randomUUID(),courtId:first,playerIds:[guest],name:'QR player',
    arrived:100,status:'waiting',readyIds:[],streak:0});
  await assert.rejects(rpc('commit_club',[session.club_id,saved.version,overLimit,'cap-check']),/limit is 16/);
});
await check('court capacity counts active match players once and stays independent per play mode',async()=>{
  let state=emptyState();
  for(let i=1;i<=4;i++){
    state=dispatch(state,'register-and-join',{name:`On court ${i}`,skill:'Advanced',mode:'open'});
  }
  const first=state.courts[0].id;
  state=dispatch(state,'call-next',{courtId:first});
  for(let i=1;i<=12;i++){
    const id=crypto.randomUUID();
    state.players.push({id,name:`Waiting ${i}`,skill:'Intermediate'});
    state.open.push({id:crypto.randomUUID(),courtId:first,playerIds:[id],name:`Waiting ${i}`,
      arrived:i,status:'waiting',readyIds:[],streak:0});
  }
  // Two players appear in both the waiting/called state and current match.
  for(const entry of state.open.slice(0,2))entry.courtId=first;
  await as(org);
  const session=await rpc('start_open_play',[state]);
  const open=await rpc('create_court_invite',[session.club_id,first,'open',12]);
  const mixer=await rpc('create_court_invite',[session.club_id,first,'mixer',12]);
  await as(guest);
  await rpc('accept_invite',[open.token]);
  await rpc('accept_invite',[mixer.token]);
  const checkIn={name:'QR player',skill:'Intermediate'};
  await assert.rejects(rpc('guest_action',[open.token,'join',checkIn]),/limit is 16/);
  await rpc('guest_action',[mixer.token,'join',checkIn]);
  const board=await rpc('read_board',[mixer.token]);
  assert.equal(board.payload.mixer.length,1);
  assert.equal(board.payload.matches.length,0);
});
await check('court invitations work in other play modes and expire when their court or event is removed',async()=>{
  await as(org);
  const state=dispatch(emptyState(),'new-tournament',{division:'Open doubles'});
  const first=state.courts[0].id, last=state.courts.at(-1).id;
  const session=await rpc('start_open_play',[state]);
  const tournament=await rpc('create_court_invite',[session.club_id,first,'tournament',12]);
  const mixer=await rpc('create_court_invite',[session.club_id,first,'mixer',12]);
  const challenge=await rpc('create_court_invite',[session.club_id,first,'challenge',12]);
  const removed=await rpc('create_court_invite',[session.club_id,last,'open',12]);
  await as(guest);
  for(const invite of [tournament,mixer,challenge])await rpc('accept_invite',[invite.token]);
  assert.equal((await rpc('read_board',[tournament.token])).event_id,state.tournament.id);
  const nameAndSkill={name:'QR player',skill:'Intermediate'};
  await rpc('guest_action',[tournament.token,'join',{...nameAndSkill,partner:'Tournament partner'}]);
  const tournamentBoard=await rpc('read_board',[tournament.token]);
  assert.equal(tournamentBoard.payload.courtCheckIns[0].playerIds.length,2);
  assert.equal(tournamentBoard.payload.tournament.entrants.length,0);
  await rpc('guest_action',[mixer.token,'join',nameAndSkill]);
  await rpc('guest_action',[mixer.token,'toggle-pause',{}]);
  assert.equal((await rpc('read_board',[mixer.token])).payload.mixer[0].paused,true);
  await assert.rejects(rpc('guest_action',[challenge.token,'join',nameAndSkill]),/both players/);
  await rpc('guest_action',[challenge.token,'join',{...nameAndSkill,partner:'Challenge partner'}]);
  assert.equal((await rpc('read_board',[challenge.token])).payload.challenge[0].playerIds.length,2);
  await as(org);
  const saved=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const changed=structuredClone(saved.payload);
  changed.courts.pop();
  changed.tournament.id=crypto.randomUUID();
  changed.courtCheckIns=[];
  await rpc('commit_club',[session.club_id,saved.version,changed,'replace-event-and-remove-court']);
  await as(guest);
  await assert.rejects(rpc('read_board',[tournament.token]),/expired/);
  await assert.rejects(rpc('accept_invite',[removed.token]),/expired/);
  await rpc('guest_action',[challenge.token,'leave',{}]);
  assert.equal((await rpc('read_board',[challenge.token])).payload.challenge.length,0);
  await as(org);
  const current=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  current.payload.courts[0].status='closed';
  await rpc('commit_club',[session.club_id,current.version,current.payload,'close-court']);
  await assert.rejects(rpc('create_court_invite',[session.club_id,first,'challenge',12]),/open court/);
  await as(guest);
  await assert.rejects(rpc('guest_action',[challenge.token,'join',{...nameAndSkill,partner:'Partner'}]),/court is closed/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/006_called_open_play.sql','utf8'));
await check('Open Play can change a called lineup online while preserving court QR readiness and independent queues',async()=>{
  let state=emptyState();
  const [courtId,otherCourtId]=state.courts.map(court=>court.id);
  for(const [name,scope] of [['Waiting visitor',courtId],['Paused visitor',courtId],['Other court visitor',otherCourtId],['Unassigned visitor',null]]){
    state=dispatch(state,'register-and-join',{name,courtId:scope,skill:'Intermediate',mode:'open'});
  }
  const waiting=state.open[0], paused=state.open[1];
  state=dispatch(state,'queue-action',{mode:'open',id:paused.id,action:'pause'});
  await as(org);
  const session=await rpc('start_open_play',[state]);
  const invite=await rpc('create_court_invite',[session.club_id,courtId,'open',12]);
  const read=async()=>(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const save=(snapshot,next,action)=>rpc('commit_club',[session.club_id,snapshot.version,next,action]);

  for(const [id,name,partner] of [[guest,'Ari','Bea'],[stranger,'Cora','Dani']]){
    await as(id);
    await rpc('accept_invite',[invite.token]);
    await rpc('guest_action',[invite.token,'join',{name,partner,skill:'Intermediate'}]);
  }
  await as(org);
  let snapshot=await read();
  const entries=[guest,stranger].map(id=>snapshot.payload.open.find(entry=>entry.playerIds.includes(id)));
  snapshot=await save(snapshot,dispatch(snapshot.payload,'call-selected',{
    courtId,entryIds:entries.map(entry=>entry.id)
  }),'call-selected');
  const matchId=snapshot.payload.courts[0].matchId;
  const sides=[[guest,entries[1].playerIds[1]],[stranger,entries[0].playerIds[1]]];
  snapshot=await save(snapshot,dispatch(snapshot.payload,'edit-open-lineup',{matchId,sides,serving:1}),'edit-open-lineup');
  assert.deepEqual(snapshot.payload.matches.find(match=>match.id===matchId).sides.map(side=>side.playerIds),sides);
  assert.deepEqual(snapshot.payload.open.filter(entry=>entry.status==='called').map(entry=>entry.id),entries.map(entry=>entry.id));

  await as(guest);
  await rpc('guest_action',[invite.token,'ready',{}]);
  const board=await rpc('read_board',[invite.token]);
  assert.deepEqual(board.payload.matches[0].sides.map(side=>side.playerIds),sides);
  assert.equal(board.payload.matches[0].scoring,null);
  assert.equal(board.payload.matches[0].firstServingSide,1);
  assert.deepEqual(board.payload.open.find(entry=>entry.playerIds.includes(guest)).readyIds.sort(),entries[0].playerIds.slice().sort());
  assert.deepEqual(board.payload.open.find(entry=>entry.playerIds.includes(stranger)).readyIds,[]);
  await as(viewer);
  await rpc('accept_invite',[invite.token]);
  await rpc('guest_action',[invite.token,'join',{name:'New arrival',skill:'Intermediate'}]);

  await as(org);
  const clear={courtId,entryIds:[waiting.id,paused.id]};
  await assert.rejects(save(snapshot,dispatch(snapshot.payload,'clear-open-queue',clear),'clear-open-queue'),/STALE/);
  snapshot=await read();
  snapshot=await save(snapshot,dispatch(snapshot.payload,'clear-open-queue',clear),'clear-open-queue');
  assert.deepEqual(snapshot.payload.open.filter(entry=>entry.courtId===courtId).map(entry=>entry.status),['called','called','waiting']);
  assert(snapshot.payload.open.some(entry=>entry.name==='New arrival'));
  assert.deepEqual(snapshot.payload.open.filter(entry=>entry.courtId!==courtId).map(entry=>entry.name),['Other court visitor','Unassigned visitor']);
  assert(snapshot.payload.players.some(player=>player.name==='Waiting visitor'));

  snapshot=await save(snapshot,dispatch(snapshot.payload,'start-score',{matchId}),'start-score');
  const started=snapshot.payload.matches.find(match=>match.id===matchId);
  assert.equal(started.status,'playing');
  assert.equal(started.scoring.serving,1);
  assert.deepEqual(started.sides.map(side=>side.playerIds),sides);
  await as(guest);
  const live=await rpc('read_board',[invite.token]);
  assert.deepEqual(live.payload.matches[0].scoring.points,[0,0]);
  assert(!Object.hasOwn(live.payload.matches[0].scoring,'history'));
});

await as(org);
let retiredState=dispatch(emptyState(),'new-tournament',{division:'Open doubles'});
for(let i=0;i<12;i++){
  retiredState=dispatch(retiredState,'add-player',{name:'Player '+i,skill:'Intermediate'});
}
const openCourtId=retiredState.courts[2].id;
for(const player of retiredState.players.slice(8)){
  retiredState=dispatch(retiredState,'join',{mode:'open',courtId:openCourtId,playerIds:[player.id]});
}
retiredState=dispatch(retiredState,'call-next',{courtId:openCourtId,scopeOnly:true});
const [mixerCourt,challengeCourt,openCourt]=retiredState.courts;
const openMatch=retiredState.matches[0];
const sidesFor=(start)=>[0,2].map(offset=>{
  const players=retiredState.players.slice(start+offset,start+offset+2);
  return {id:crypto.randomUUID(),name:players.map(player=>player.name).join(' & '),playerIds:players.map(player=>player.id)};
});
const makeLegacyMatch=(mode,court,start)=>{
  const id=crypto.randomUUID();
  Object.assign(court,{matchId:id,status:'playing'});
  return {id,mode,courtId:court.id,sides:sidesFor(start),status:'playing',scoring:null,result:null};
};
const activeMixer=makeLegacyMatch('mixer',mixerCourt,0);
const activeChallenge=makeLegacyMatch('challenge',challengeCourt,4);
const completedMixer={...activeMixer,id:crypto.randomUUID(),courtId:null,playedCourtId:mixerCourt.id,
  status:'final',result:[11,0],winner:activeMixer.sides[0].id};
retiredState.matches=[completedMixer,activeMixer,activeChallenge,openMatch];
retiredState.mixer=retiredState.players.slice(0,4).map(player=>({playerId:player.id,courtId:mixerCourt.id,paused:false,lastSat:0}));
retiredState.challenge=activeChallenge.sides.map(side=>({...side,courtId:challengeCourt.id,arrived:0,status:'playing',readyIds:[],streak:0}));
const retiringSession=await rpc('start_open_play',[retiredState]);
const legacyInvites=await Promise.all([
  rpc('create_court_invite',[retiringSession.club_id,mixerCourt.id,'mixer',12]),
  rpc('create_court_invite',[retiringSession.club_id,challengeCourt.id,'challenge',12])
]);
const remainingInvites=await Promise.all([
  rpc('create_court_invite',[retiringSession.club_id,openCourt.id,'open',12]),
  rpc('create_court_invite',[retiringSession.club_id,mixerCourt.id,'tournament',12])
]);
await as(stranger);
for(const invite of legacyInvites)await rpc('accept_invite',[invite.token]);
const canReadRevision=async()=>Boolean((await db.query('select 1 from public.club_revisions where club_id=$1',[retiringSession.club_id])).rows.length);
assert(await canReadRevision());

await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/007_retire_extra_modes.sql','utf8'));
await check('retiring extra modes frees courts, preserves completed results, and blocks old queue requests',async()=>{
  await assert.rejects(db.query("update public.club_invites set revoked=false where club_id=$1 and play_mode='mixer'",[retiringSession.club_id]),/retired/);
  await as(stranger);
  for(const invite of legacyInvites){
    await assert.rejects(rpc('accept_invite',[invite.token]),/expired or been revoked/);
    await assert.rejects(rpc('read_board',[invite.token]),/expired or been revoked/);
    await assert.rejects(rpc('guest_action',[invite.token,'join',{name:'Former guest',skill:'Intermediate'}]),/expired or been revoked/);
  }
  assert.equal(await canReadRevision(),false);
  await as(org);
  const {payload,version}=(await db.query('select payload,version from public.club_state where club_id=$1',[retiringSession.club_id])).rows[0];
  assert.equal(Number(version),retiringSession.version+1);
  assert.deepEqual(payload.mixer,[]);
  assert.deepEqual(payload.challenge,[]);
  assert.deepEqual(payload.matches[0],completedMixer);
  assert.deepEqual(payload.matches.slice(1,3),[activeMixer,activeChallenge].map(match=>({...match,courtId:null,status:'cancelled'})));
  assert.deepEqual(payload.courts.slice(0,2),[mixerCourt,challengeCourt].map(court=>({...court,matchId:null,status:'available'})));
  assert.deepEqual(payload.matches.at(-1),openMatch);
  assert.deepEqual(payload.open,retiredState.open);
  assert.deepEqual(payload.players,retiredState.players);
  assert.deepEqual(payload.tournament,retiredState.tournament);
  const retiredWrites=structuredClone(payload);
  retiredWrites.mixer=[...retiredState.mixer];
  await assert.rejects(rpc('commit_club',[retiringSession.club_id,version,retiredWrites,'old-client']),/retired/);
  const retiredMatchWrites=structuredClone(payload);
  retiredMatchWrites.matches[1]=activeMixer;
  retiredMatchWrites.courts[0]={...mixerCourt};
  await assert.rejects(rpc('commit_club',[retiringSession.club_id,version,retiredMatchWrites,'old-client']),/retired/);
  for(const invite of legacyInvites){
    await assert.rejects(rpc('create_court_invite',[retiringSession.club_id,invite.court_id,invite.play_mode,12]),/retired/);
  }
  await as(guest);
  for(const invite of remainingInvites)await rpc('accept_invite',[invite.token]);
  assert(await canReadRevision());
  const openBoard=await rpc('read_board',[remainingInvites[0].token]);
  assert.equal(openBoard.payload.matches[0].id,openMatch.id);
  await rpc('guest_action',[remainingInvites[1].token,'join',{name:'Tournament guest',skill:'Intermediate'}]);
  const tournamentBoard=await rpc('read_board',[remainingInvites[1].token]);
  assert.equal(tournamentBoard.payload.courts[0].status,'available');
  assert.equal(tournamentBoard.payload.courtCheckIns.length,1);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/008_open_court_scoring.sql','utf8'));
await check('staff links score only one Open Play court and preserve win-by-two, queue order, and other games',async()=>{
  let seed=emptyState();
  const [first,second]=seed.courts;
  seed=dispatch(seed,'open-court-scoring',{courtId:first.id,target:21});
  seed=dispatch(seed,'open-court-scoring',{courtId:second.id,target:15});
  for(let n=0;n<12;n++){
    seed=dispatch(seed,'register-and-join',{name:`Scoring player ${n+1}`,skill:'Intermediate',courtId:n<4?first.id:second.id});
  }
  seed=dispatch(seed,'call-next',{courtId:first.id});
  seed=dispatch(seed,'call-next',{courtId:second.id});
  const [firstGame,secondGame]=seed.matches;
  seed=dispatch(seed,'start-score',{matchId:firstGame.id});
  seed=dispatch(seed,'edit-open-lineup',{matchId:secondGame.id,sides:secondGame.sides.map(side=>side.playerIds),serving:1});
  const playedIds=seed.open.filter(e=>e.status==='called').map(e=>e.id);
  const waitingIds=seed.open.filter(e=>e.status==='waiting').map(e=>e.id);
  await as(org);
  let organizer=await rpc('start_open_play',[seed]);
  const clubId=organizer.club_id;
  const create=matchId=>rpc('create_open_score_invite',[clubId,matchId]);
  const invite=await create(secondGame.id);
  assert.equal(invite.court_id,second.id);
  assert.equal(invite.match_id,secondGame.id);
  const read=(key=invite.token)=>rpc('read_open_score',[key]);
  await as(null,'anon');
  await assert.rejects(read(),/permission denied/);
  await as(stranger);
  await assert.rejects(create(firstGame.id),/Organizer/);
  await assert.rejects(db.query('select * from public.open_score_invites'),/permission denied/);
  assert.equal((await db.query('select 1 from public.club_state where club_id=$1',[clubId])).rows.length,0);
  assert.equal((await db.query('select 1 from public.club_revisions where club_id=$1',[clubId])).rows.length,0);
  let room=await read();
  assert.deepEqual(Object.keys(room).sort(),['court','match','players','revision']);
  assert.equal(room.court.id,second.id);
  assert.equal(room.match.id,secondGame.id);
  assert.deepEqual(room.players.map(p=>p.name),[5,6,7,8].map(n=>`Scoring player ${n}`));
  let expectedScoring;
  const move=async(action,data={},revision=room.revision)=>{
    room=await rpc('score_open_match',[invite.token,revision,action,data]);
    if(action==='start-score')expectedScoring=startScore({serving:1,right:[1,1],target:15});
    if(action==='rally')expectedScoring=rally(expectedScoring,data.side);
    if(action==='undo')expectedScoring=undo(expectedScoring);
    assert.deepEqual(room.match.scoring,expectedScoring);
    return room;
  };
  await assert.rejects(move('cancel-match',{matchId:firstGame.id}),/unavailable from a scoring link/);
  await assert.rejects(move('start-score',{serving:5}),/serves first/);
  await move('start-score',{right:[1,1],target:11,matchId:firstGame.id});
  assert.equal(room.match.scoring.target,15);
  assert.equal(room.match.scoring.serving,1);
  assert.equal(room.match.scoring.serverIndex,1);
  await assert.rejects(move('save-result',{result:[15,0]}),/Finish scoring/);
  const initial=room.match.scoring;
  const stale=room.revision;

  // Updating a different court does not invalidate the staff scorer's revision.
  const readClub=async()=>((await db.query('select payload,version from public.club_state where club_id=$1',[clubId])).rows[0]);
  await as(org);
  organizer=await readClub();
  const scoreFirst=dispatch(organizer.payload,'rally',{matchId:firstGame.id,side:0});
  organizer=await rpc('commit_club',[clubId,organizer.version,scoreFirst,'rally']);
  await as(stranger);
  await move('rally',{side:1},stale);
  assert.deepEqual(room.match.scoring.points,[0,1]);
  await assert.rejects(move('rally',{side:1},stale),/STALE_SCORE/);
  await move('undo');
  assert.deepEqual(room.match.scoring,initial);
  await assert.rejects(move('undo'),/no rallies/);

  const addPoints=async(side,count)=>{
    while(room.match.scoring.serving!==side)await move('rally',{side});
    for(let n=0;n<count;n++)await move('rally',{side});
  };
  await addPoints(1,14);
  await addPoints(0,14);
  assert.deepEqual(room.match.scoring.points,[14,14]);
  assert.equal(room.match.scoring.winner,null);
  await addPoints(0,1);
  assert.deepEqual(room.match.scoring.points,[15,14]);
  assert.equal(room.match.scoring.winner,null);
  await addPoints(0,1);
  assert.equal(room.match.scoring.winner,0);
  await move('save-result',{result:[0,15]});
  assert.deepEqual(room.match.result,[16,14]);
  assert.equal(room.court.status,'available');
  await assert.rejects(read(),/Scoring link has expired/);

  await as(org);
  const finished=await readClub();
  assert.deepEqual(finished.payload.matches[0],organizer.payload.matches[0]);
  assert.deepEqual(finished.payload.matches[1].result,[16,14]);
  assert.deepEqual(finished.payload.matches[1].rules,{target:15,margin:2});
  assert.equal(finished.payload.matches[1].playedCourtId,second.id);
  const restarted=dispatch(finished.payload,'call-next',{courtId:second.id});
  const calledIds=new Set(restarted.matches.at(-1).sides.flatMap(side=>side.entryIds));
  assert.deepEqual(calledIds,new Set(waitingIds));
  assert(playedIds.every(id=>finished.payload.open.find(e=>e.id===id).arrived>Math.max(
    ...finished.payload.open.filter(e=>waitingIds.includes(e.id)).map(e=>e.arrived))));
  await assert.rejects(rpc('commit_club',[clubId,organizer.version,organizer.payload,'stale-organizer']),/STALE/);
  const invalid=structuredClone(finished.payload);
  invalid.courts[1].openTarget=13;
  await assert.rejects(rpc('commit_club',[clubId,finished.version,invalid,'bad-court-target']),/court target/);
  const invalidRules=structuredClone(finished.payload);
  invalidRules.matches[1].rules.margin=1;
  await assert.rejects(rpc('commit_club',[clubId,finished.version,invalidRules,'bad-game-margin']),/win by two/);
  await assert.rejects(create(secondGame.id),/Call an Open Play game/);
  const replaced=await create(firstGame.id);
  const active=await create(firstGame.id);
  await as(stranger);
  await assert.rejects(read(replaced.token),/Scoring link has expired/);
  await assert.rejects(rpc('revoke_open_score_invite',[clubId,firstGame.id]),/Organizer/);
  assert.equal((await read(active.token)).match.id,firstGame.id);
  await as(org);
  await rpc('revoke_open_score_invite',[clubId,firstGame.id]);
  const released=await create(firstGame.id);
  await rpc('commit_club',[clubId,finished.version,dispatch(finished.payload,'cancel-match',{matchId:firstGame.id}),'release']);
  await as(stranger);
  await assert.rejects(read(active.token),/Scoring link has expired/);
  await assert.rejects(read(released.token),/Scoring link has expired/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/009_tournament_courts.sql','utf8'));
await check('tournament reservations keep Open Play and tournament bookings, check-ins, and links scoped to their courts',async()=>{
  let seed=emptyState();
  const [tournamentCourt,openCourt,thirdCourt]=seed.courts;
  for(let i=0;i<4;i++){
    seed=dispatch(seed,'register-and-join',{name:`Court 2 player ${i+1}`,skill:'Intermediate',courtId:openCourt.id});
  }
  seed=dispatch(seed,'new-tournament',{name:'Reserved court cup',division:'Open singles'});
  for(const name of ['Tournament Ari','Tournament Bea']){
    seed=dispatch(seed,'add-player',{name,skill:'Intermediate'});
    seed=dispatch(seed,'register-entrant',{playerIds:[seed.players.at(-1).id]});
  }
  seed=dispatch(seed,'generate-tournament');
  const matchId=seed.matches[0].id;
  await as(org);
  const session=await rpc('start_open_play',[seed]);
  const clubId=session.club_id;
  const invite=(courtId,mode)=>rpc('create_court_invite',[clubId,courtId,mode,12]);
  const readClub=async()=>((await db.query('select payload,version from public.club_state where club_id=$1',[clubId])).rows[0]);
  const commit=(before,next,action)=>rpc('commit_club',[clubId,before.version,next,action]);
  const oldOpenLink=await invite(tournamentCourt.id,'open');
  const availableOpenLink=await invite(openCourt.id,'open');
  const wrongTournamentLink=await invite(openCourt.id,'tournament');
  const tournamentLink=await invite(tournamentCourt.id,'tournament');

  // The same guest had both links before the organizer separated the courts.
  await as(stranger);
  for(const link of [oldOpenLink,wrongTournamentLink])await rpc('accept_invite',[link.token]);
  const canReadRevision=async()=>Boolean((await db.query('select 1 from public.club_revisions where club_id=$1',[clubId])).rows.length);
  assert(await canReadRevision());
  await as(org);
  const pending=await readClub();
  const selected=structuredClone(pending.payload);
  selected.tournament.courtIds=[tournamentCourt.id];
  const malformed=structuredClone(selected);
  malformed.tournament.courtIds=[];
  await assert.rejects(commit(pending,malformed,'empty-court-selection'),/Choose 1–8 tournament courts/);
  malformed.tournament.courtIds=[tournamentCourt.id,tournamentCourt.id];
  await assert.rejects(commit(pending,malformed,'duplicate-court-selection'),/only once/);
  malformed.tournament.courtIds=[crypto.randomUUID()];
  await assert.rejects(commit(pending,malformed,'unknown-court-selection'),/Keep the reserved courts/);
  malformed.tournament.courtIds=[openCourt.id];
  await assert.rejects(commit(pending,malformed,'occupied-open-queue'),/Move Open Play check-ins/);
  const saved=await commit(pending,selected,'tournament-courts');
  assert.deepEqual(saved.payload.tournament.courtIds,[tournamentCourt.id]);
  await assert.rejects(invite(tournamentCourt.id,'open'),/reserved for the tournament/);
  await assert.rejects(invite(openCourt.id,'tournament'),/assigned to the current tournament/);

  await as(stranger);
  for(const link of [oldOpenLink,wrongTournamentLink]){
    await assert.rejects(rpc('accept_invite',[link.token]),/expired or been revoked/);
    await assert.rejects(rpc('read_board',[link.token]),/expired or been revoked/);
    await assert.rejects(rpc('guest_action',[link.token,'join',{name:'Wrong court',skill:'Intermediate'}]),/expired or been revoked/);
  }
  assert.equal(await canReadRevision(),false);
  await rpc('accept_invite',[availableOpenLink.token]);
  await rpc('guest_action',[availableOpenLink.token,'join',{name:'Open Play walk-in',skill:'Intermediate'}]);
  assert.equal((await rpc('read_board',[availableOpenLink.token])).payload.open.length,5);
  await as(guest);
  await rpc('accept_invite',[tournamentLink.token]);
  await rpc('guest_action',[tournamentLink.token,'join',{name:'Tournament walk-in',skill:'Intermediate'}]);
  assert.equal((await rpc('read_board',[tournamentLink.token])).payload.courtCheckIns.length,1);

  await as(org);
  const bothQueues=await readClub();
  const moved=structuredClone(bothQueues.payload);
  moved.tournament.courtIds=[thirdCourt.id];
  await assert.rejects(commit(bothQueues,moved,'stranded-tournament-check-in'),/Move tournament check-ins/);
  const outOfScopeArrival=structuredClone(bothQueues.payload);
  outOfScopeArrival.courtCheckIns[0].courtId=thirdCourt.id;
  await assert.rejects(commit(bothQueues,outOfScopeArrival,'out-of-scope-check-in'),/Move tournament check-ins/);

  // Exercise the database guards with snapshots an older client could send.
  const unrouted=structuredClone(bothQueues.payload);
  delete unrouted.tournament.courtIds;
  const badTournament=dispatch(unrouted,'assign-match',{matchId,courtId:thirdCourt.id});
  badTournament.tournament.courtIds=[tournamentCourt.id];
  await assert.rejects(commit(bothQueues,badTournament,'misrouted-tournament-game'),/Move tournament check-ins/);
  for(const entry of unrouted.open)delete entry.courtId;
  const badOpen=dispatch(unrouted,'call-next',{courtId:tournamentCourt.id});
  badOpen.tournament.courtIds=[tournamentCourt.id];
  await assert.rejects(commit(bothQueues,badOpen,'misrouted-open-game'),/Move Open Play check-ins/);

  let inPlay=dispatch(bothQueues.payload,'assign-match',{matchId,courtId:tournamentCourt.id});
  inPlay=dispatch(inPlay,'call-next',{courtId:openCourt.id});
  const concurrent=await commit(bothQueues,inPlay,'separate-court-games');
  assert.equal(concurrent.payload.courts[0].matchId,matchId);
  assert.equal(concurrent.payload.matches.find(m=>m.courtId===openCourt.id).mode,'open');
  const finished=dispatch(concurrent.payload,'save-result',{matchId,result:[11,1]});
  assert.equal(finished.tournament.status,'completed');
  await commit(concurrent,finished,'complete-tournament');
  await assert.rejects(invite(tournamentCourt.id,'tournament'),/assigned to the current tournament/);
  const releasedLink=await invite(tournamentCourt.id,'open');
  await as(guest);
  await assert.rejects(rpc('read_board',[tournamentLink.token]),/expired or been revoked/);
  await rpc('accept_invite',[releasedLink.token]);
  await rpc('guest_action',[releasedLink.token,'join',{name:'Open Play now',skill:'Intermediate'}]);
  assert.equal((await rpc('read_board',[releasedLink.token])).payload.open.length,1);
  await assert.rejects(rpc('accept_invite',[oldOpenLink.token]),/expired or been revoked/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/010_direct_pair_matches.sql','utf8'));
await check('staff finishes a pair booking without moving or adding Open Play queue entries',async()=>{
  let seed=emptyState();
  const [bookedCourt,otherCourt]=seed.courts;
  for(const name of ['Ari','Bea','Cal','Dee','Eli','Fay','Gia']){
    seed=dispatch(seed,'add-player',{name,skill:'Intermediate'});
  }
  const [ari,bea,cal,dee,eli,fay,gia]=seed.players.map(player=>player.id);
  for(const [courtId,playerIds] of [
    [bookedCourt.id,[ari,bea]],[bookedCourt.id,[eli,fay]],[bookedCourt.id,[cal]],[otherCourt.id,[gia]]
  ])seed=dispatch(seed,'join',{mode:'open',courtId,playerIds});
  seed.open.forEach((entry,index)=>{entry.arrived=(index+1)*100;});
  const originalQueue=structuredClone(seed.open);
  const next=dispatch(seed,'book-pair-match',{courtId:bookedCourt.id,sides:[[ari,bea],[cal,dee]]});
  const game=next.matches.at(-1);
  assert.equal(game.directPairing,true);

  await as(org);
  const session=await rpc('start_open_play',[seed]);
  await rpc('commit_club',[session.club_id,session.version,next,'book-pair-match']);
  const invite=await rpc('create_open_score_invite',[session.club_id,game.id]);
  await as(stranger);
  let board=await rpc('read_open_score',[invite.token]);
  assert.equal(board.match.id,game.id);
  assert.deepEqual(board.match.sides.map(side=>side.playerIds),[[ari,bea],[cal,dee]]);
  const move=async(action,data={})=>{
    board=await rpc('score_open_match',[invite.token,board.revision,action,data]);
  };
  await move('start-score',{serving:0,right:[0,0]});
  for(let i=0;i<11;i++)await move('rally',{side:0});
  await move('save-result');
  assert.deepEqual(board.match.result,[11,0]);
  assert.equal(board.court.status,'available');
  await assert.rejects(rpc('read_open_score',[invite.token]),/Scoring link has expired/);

  await as(org);
  const saved=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  assert.deepEqual(saved.payload.open,originalQueue);
  assert.deepEqual(saved.payload.courts[1],otherCourt);

  // A later queue-scheduled game still sends its players to the back.
  let regular=dispatch(saved.payload,'call-next',{courtId:bookedCourt.id});
  const regularId=regular.matches.at(-1).id;
  regular=dispatch(regular,'save-result',{matchId:regularId,result:[11,0]});
  const result=await rpc('commit_club',[session.club_id,saved.version,regular,'save-result']);
  assert.equal(result.payload.open.find(entry=>entry.playerIds.includes(cal)).arrived,300);
  assert(result.payload.open.find(entry=>entry.playerIds.includes(ari)).arrived>300);
});
await check('shared tournaments use an independent third-place target and complete after the last required result',async()=>{
  let state=dispatch(emptyState(),'new-tournament',{
    division:'Open singles',playForThird:true,earlyTarget:11,semifinalTarget:15,finalTarget:21,thirdPlaceTarget:9,
  });
  for(const name of ['First Seed','Second Seed','Third Seed','Fourth Seed']){
    state=dispatch(state,'add-player',{name,skill:'Intermediate'});
    state=dispatch(state,'register-entrant',{playerIds:[state.players.at(-1).id]});
  }
  state=dispatch(state,'generate-tournament');
  for(const semifinal of state.matches.filter(game=>game.status==='ready')){
    state=dispatch(state,'save-result',{matchId:semifinal.id,result:[15,0]});
  }
  const final=state.matches.find(game=>game.status==='ready'&&!game.thirdPlace);
  const bronze=state.matches.find(game=>game.thirdPlace);
  const courtId=state.courts[0].id;
  await as(org);
  const session=await rpc('start_open_play',[state]);
  const invite=await rpc('create_court_invite',[session.club_id,courtId,'tournament',12]);
  await as(guest);
  await rpc('accept_invite',[invite.token]);
  await as(org);

  let version=session.version;
  const save=async(action)=>{
    const committed=await rpc('commit_club',[session.club_id,version,state,action]);
    version=committed.version;
    state=committed.payload;
  };
  state=dispatch(state,'save-result',{matchId:final.id,result:[21,0]});
  await save('save-result');
  assert.equal(state.tournament.status,'active');
  assert.equal(state.matches.find(game=>game.id===final.id).rules.target,21);

  state=dispatch(state,'start-score',{matchId:bronze.id,courtId});
  await save('start-score');
  assert.equal(state.matches.find(game=>game.id===bronze.id).scoring.target,9);
  state=dispatch(state,'tournament-scoring',{
    eventId:state.tournament.id,earlyTarget:11,semifinalTarget:15,finalTarget:21,thirdPlaceTarget:17,margin:2,
  });
  await save('tournament-scoring');
  assert.equal(state.tournament.roundTargets.thirdPlace,17);
  for(let i=0;i<9;i++)state=dispatch(state,'rally',{matchId:bronze.id,side:0});
  state=dispatch(state,'save-result',{matchId:bronze.id});
  await save('save-result');
  assert.equal(state.tournament.status,'completed');
  const scoredBronze=state.matches.find(game=>game.id===bronze.id);
  assert.equal(scoredBronze.rules.target,9);
  assert.deepEqual(scoredBronze.result,[9,0]);
  const invalid=structuredClone(state);
  invalid.matches.find(game=>game.id===bronze.id).result=[8,0];
  await assert.rejects(rpc('commit_club',[session.club_id,version,invalid,'invalid-bronze-score']),/Invalid final score/);
  await as(guest);
  await assert.rejects(rpc('read_board',[invite.token]),/expired or been revoked/);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/011_remove_court_limit.sql','utf8'));
await check('shared sessions can add and use courts beyond eight while keeping court-specific limits',async()=>{
  const initial=emptyState();
  const expanded=structuredClone(initial);
  for(let i=initial.courts.length+1;i<=12;i++){
    expanded.courts.push({id:crypto.randomUUID(),name:`Court ${i}`,status:'available',matchId:null});
  }
  const openCourt=expanded.courts[8];
  const tournamentCourt=expanded.courts[11];

  await as(org);
  const session=await rpc('start_open_play',[initial]);
  const commit=(version,state,action)=>rpc('commit_club',[session.club_id,version,state,action]);
  const saved=await commit(session.version,expanded,'settings');
  assert.equal(saved.payload.courts.length,12);
  assert.deepEqual(saved.payload.courts.slice(0,initial.courts.length),initial.courts);
  assert.equal((await db.query('select id from public.courts where club_id=$1',[session.club_id])).rows.length,12);
  await assert.rejects(commit(saved.version,{...expanded,courts:[]},'settings'),/Add at least one court/);

  const reserved=expanded.courts.filter(court=>court.id!==openCourt.id).map(court=>court.id);
  let state=dispatch(saved.payload,'new-tournament',{division:'Open singles',courtIds:reserved});
  for(const name of ['Tournament A','Tournament B']){
    state=dispatch(state,'add-player',{name,skill:'Intermediate'});
    state=dispatch(state,'register-entrant',{playerIds:[state.players.at(-1).id]});
  }
  state=dispatch(state,'generate-tournament');
  const match=state.matches.at(-1);
  state=dispatch(state,'assign-match',{matchId:match.id,courtId:tournamentCourt.id});
  const booked=await commit(saved.version,state,'assign-match');
  assert.equal(booked.payload.tournament.courtIds.length,11);
  assert.equal(booked.payload.matches.at(-1).courtId,tournamentCourt.id);
  await assert.rejects(rpc('create_court_invite',[session.club_id,tournamentCourt.id,'open',12]),/reserved for the tournament/);
  const link=await rpc('create_court_invite',[session.club_id,openCourt.id,'open',12]);
  await as(guest);
  const accepted=await rpc('accept_invite',[link.token]);
  assert.equal(accepted.court_id,openCourt.id);
  await rpc('guest_action',[link.token,'join',{name:'Court Nine Player',skill:'Intermediate'}]);
  const checkedIn=await rpc('read_board',[link.token]);
  assert.deepEqual(checkedIn.payload.courts,[openCourt]);
  assert.equal(checkedIn.payload.open[0].courtId,openCourt.id);

  // Verify the database's per-court cap independently of the browser validator.
  const overCapacity=structuredClone(checkedIn.payload.open);
  const addedPlayers=Array.from({length:16},(_,i)=>({
    id:crypto.randomUUID(),name:`Capacity Player ${i+1}`,skill:'Intermediate',
  }));
  for(const player of addedPlayers){
    overCapacity.push({id:crypto.randomUUID(),playerIds:[player.id],courtId:openCourt.id,status:'waiting'});
  }
  await as(org);
  const current=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const fullCourt={...current.payload,open:overCapacity,players:[...current.payload.players,...addedPlayers]};
  await assert.rejects(commit(current.version,fullCourt,'check-in'),/limit is 16/);
});
await check('the existing club creation API accepts larger venues and still rejects zero courts',async()=>{
  await as(org);
  const pass=(await rpc('platform_action',['purchase-pass',{}])).pass;
  const clubData={pass_id:pass.id,name:'Twelve-court venue'};
  await assert.rejects(rpc('platform_action',['create-club',{...clubData,courts:0}]),/add at least one court/);
  const created=await rpc('platform_action',['create-club',{...clubData,courts:12}]);
  const result=(await db.query('select payload from public.club_state where club_id=$1',[created.club.id])).rows[0];
  assert.equal(result.payload.courts.length,12);
});
await check('an Open Play departure updates existing staff scoring links or expires them when the court is released',async()=>{
  let state=emptyState();
  const [court,otherCourt]=state.courts;
  for(const name of ['Alex','Bea','Cal','Dee','Eli','Fay','Gia']){
    state=dispatch(state,'add-player',{name,skill:'Intermediate'});
  }
  const [alex,bea,cal,dee,eli,fay,gia]=state.players.map(player=>player.id);
  for(const [courtId,playerIds] of [
    [court.id,[alex,bea]],[court.id,[cal,dee]],[court.id,[eli]],[court.id,[fay]],[otherCourt.id,[gia]],
  ])state=dispatch(state,'join',{mode:'open',courtId,playerIds});
  state.open.forEach((entry,index)=>{entry.arrived=(index+1)*100;});
  const queue=structuredClone(state.open);
  state=dispatch(state,'call-next',{courtId:court.id});
  const match=state.matches.at(-1);
  assert.deepEqual(match.sides.map(side=>side.playerIds),[[alex,bea],[cal,dee]]);

  await as(org);
  const session=await rpc('start_open_play',[state]);
  const invite=await rpc('create_open_score_invite',[session.club_id,match.id]);
  const courtInvite=await rpc('create_court_invite',[session.club_id,court.id,'open',12]);
  const readClub=async()=>(
    await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])
  ).rows[0];
  const departure=(version,payload,data)=>rpc('commit_club',[session.club_id,version,
    dispatch(payload,'open-player-left',{matchId:match.id,...data}),'open-player-left']);
  const readScore=()=>rpc('read_open_score',[invite.token]);
  const score=(revision,action,data={})=>rpc('score_open_match',[invite.token,revision,action,data]);

  await as(stranger);
  const original=await readScore();
  await as(org);
  const replaced=await departure(session.version,state,{playerId:alex,replacementId:eli});
  assert.equal(replaced.payload.courts[0].matchId,match.id);
  await assert.rejects(departure(session.version,state,{playerId:alex}),/STALE/);
  assert.equal(replaced.payload.open.some(entry=>entry.playerIds.includes(alex)),false);
  assert.equal(replaced.payload.open.find(entry=>entry.id===queue[0].id).arrived,queue[0].arrived);
  assert.deepEqual(replaced.payload.open.find(entry=>entry.id===queue[0].id).playerIds,[bea]);

  await as(stranger);
  await assert.rejects(score(original.revision,'start-score',{serving:0,right:[0,0]}),/stale/i);
  const updated=await readScore();
  const lineup=updated.match.sides.map(side=>side.playerIds);
  assert(lineup.some(side=>side.includes(bea)&&side.includes(eli)));
  assert.equal(updated.players.some(player=>player.id===alex),false);
  assert.equal(updated.players.some(player=>player.id===eli),true);
  await rpc('accept_invite',[courtInvite.token]);
  const publicBoard=await rpc('read_board',[courtInvite.token]);
  assert.deepEqual(publicBoard.payload.matches[0].sides.map(side=>side.playerIds),lineup);
  assert.equal(publicBoard.payload.open.some(entry=>entry.playerIds.includes(alex)),false);
  let live=await score(updated.revision,'start-score',{serving:0,right:[0,0]});
  live=await score(live.revision,'rally',{side:0});
  assert.deepEqual(live.match.scoring.points,[1,0]);

  await as(org);
  const beforeRelease=await readClub();
  const released=await departure(beforeRelease.version,beforeRelease.payload,{playerId:cal});
  assert.equal(released.payload.matches.at(-1).status,'cancelled');
  assert.equal(released.payload.matches.at(-1).scoring,null);
  assert.equal(released.payload.matches.at(-1).result,null);
  assert(released.payload.players.some(player=>player.id===cal));
  assert.equal(released.payload.courts[0].matchId,null);
  assert.equal(released.payload.courts[0].status,'available');
  assert.deepEqual(released.payload.courts[1],otherCourt);
  for(const [index,playerIds] of [[0,[bea]],[1,[dee]],[2,[eli]],[3,[fay]],[4,[gia]]]){
    const entry=released.payload.open.find(item=>item.id===queue[index].id);
    assert.deepEqual(entry.playerIds,playerIds);
    assert.equal(entry.arrived,queue[index].arrived);
    assert.equal(entry.status,'waiting');
  }
  await as(stranger);
  await assert.rejects(readScore(),/Scoring link has expired/);
  await assert.rejects(score(live.revision,'rally',{side:0}),/Scoring link has expired/);
  const availableBoard=await rpc('read_board',[courtInvite.token]);
  assert.equal(availableBoard.payload.courts[0].status,'available');
  assert.deepEqual(availableBoard.payload.matches,[]);
  assert.equal(availableBoard.payload.open.some(entry=>entry.playerIds.includes(cal)),false);
});
await check('clearing an unplayed shared tournament preserves arrivals, reservations, and its court QR',async()=>{
  let state=emptyState();
  const [tournamentCourt,openCourt]=state.courts;
  state=dispatch(state,'new-tournament',{name:'Weekend tournament',division:'Open singles',courtIds:[tournamentCourt.id]});
  for(const name of ['Adrian','Robin','Dani']){
    state=dispatch(state,'add-player',{name,skill:'Intermediate'});
    state=dispatch(state,'register-entrant',{playerIds:[state.players.at(-1).id]});
  }
  state=dispatch(state,'register-and-join',{name:'Open Play player',skill:'Beginner',mode:'open',courtId:openCourt.id});
  const stagedPlayerId=state.open[0].playerIds[0];
  state=dispatch(state,'stage-tournament-player',{eventId:state.tournament.id,playerId:stagedPlayerId});
  state=dispatch(state,'generate-tournament');
  assert(state.matches.some(match=>match.status==='bye'));

  await as(org);
  const session=await rpc('start_open_play',[state]);
  const invite=await rpc('create_court_invite',[session.club_id,tournamentCourt.id,'tournament',12]);
  await as(guest);
  await rpc('accept_invite',[invite.token]);
  await rpc('guest_action',[invite.token,'join',{name:'Tournament arrival',skill:'Beginner'}]);

  await as(org);
  const {payload,version}=(await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const eventId=payload.tournament.id;
  assert.deepEqual(payload.tournament.pairingPlayerIds,[stagedPlayerId]);
  const updated=dispatch(payload,'clear-entrants',{
    eventId,entryIds:payload.tournament.entrants.map(entry=>entry.id),pairingPlayerIds:[stagedPlayerId],discardDraw:true,
  });
  const saved=await rpc('commit_club',[session.club_id,version,updated,'clear-entrants']);
  const cleared=saved.payload;
  assert.equal(cleared.tournament.id,eventId);
  assert.equal(cleared.tournament.status,'registration');
  assert.deepEqual(cleared.tournament.entrants,[]);
  assert.equal(cleared.tournament.pairingPlayerIds,undefined);
  assert.deepEqual(cleared.matches,[]);
  assert.deepEqual(cleared.tournament.courtIds,[tournamentCourt.id]);
  assert.deepEqual(cleared.players,payload.players);
  assert.deepEqual(cleared.open,payload.open);
  assert.deepEqual(cleared.courtCheckIns,payload.courtCheckIns);

  await as(guest);
  const board=await rpc('read_board',[invite.token]);
  assert.equal(board.payload.tournament.status,'registration');
  assert.deepEqual(board.payload.matches,[]);
  assert.equal(board.payload.courtCheckIns[0].name,'Tournament arrival');
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/012_single_court_capacity.sql','utf8'));
await check('one-court QR check-ins exceed 16 and adding a second court restores the limit',async()=>{
  let state=dispatch(emptyState(),'settings',{courts:1});
  const courtId=state.courts[0].id;
  state=dispatch(state,'new-tournament',{division:'Open singles'});
  for(let i=1;i<=16;i++){
    state=dispatch(state,'register-and-join',{name:'Open player '+i,skill:'Intermediate',mode:'open',courtId});
    state=dispatch(state,'register-and-join',{name:'Tournament player '+i,skill:'Intermediate',mode:'tournament',courtId});
  }
  await as(org);
  const session=await rpc('start_open_play',[state]);
  const read=async()=> (await db.query('select payload,version from public.club_state where club_id=$1',[session.club_id])).rows[0];
  const commit=(version,payload)=>rpc('commit_club',[session.club_id,version,payload,'settings']);
  const open=await rpc('create_court_invite',[session.club_id,courtId,'open',12]);
  const tournament=await rpc('create_court_invite',[session.club_id,courtId,'tournament',12]);
  const checkIn={name:'QR player',skill:'Intermediate'};

  await as(guest);
  await rpc('accept_invite',[open.token]);
  await rpc('guest_action',[open.token,'join',{...checkIn,partner:'QR partner'}]);
  const openBoard=await rpc('read_board',[open.token]);
  assert.equal(openBoard.court_count,1);
  assert.equal(openBoard.payload.open.flatMap(entry=>entry.playerIds).length,18);
  await as(stranger);
  await rpc('accept_invite',[tournament.token]);
  await rpc('guest_action',[tournament.token,'join',checkIn]);
  const tournamentBoard=await rpc('read_board',[tournament.token]);
  assert.equal(tournamentBoard.court_count,1);
  assert.equal(tournamentBoard.payload.courtCheckIns.length,17);

  await as(org);
  const before=await read();
  const expanded=structuredClone(before.payload);
  expanded.courts.push({id:crypto.randomUUID(),name:'Court 2',status:'closed',matchId:null});
  // Commit directly to exercise the server limit independently of the frontend's settings guard.
  await assert.rejects(commit(before.version,expanded),/Reduce Open Play on Court 1 to 16 players/);
  assert.deepEqual(await read(),before);
  expanded.open.splice(0,2);
  await assert.rejects(commit(before.version,expanded),/Reduce Tournament on Court 1 to 16 players/);
  assert.deepEqual(await read(),before);
  expanded.courtCheckIns.shift();
  const twoCourts=await commit(before.version,expanded);
  assert.equal(twoCourts.payload.courts[1].status,'closed');

  await as(viewer);
  for(const {token} of [open,tournament]){
    await rpc('accept_invite',[token]);
    const board=await rpc('read_board',[token]);
    assert.equal(board.court_count,2);
    assert.deepEqual(board.payload.courts.map(court=>court.id),[courtId]);
    await assert.rejects(rpc('guest_action',[token,'join',checkIn]),/limit is 16/);
  }
  await as(org);
  const oneCourt=await commit(twoCourts.version,{...twoCourts.payload,courts:twoCourts.payload.courts.slice(0,1)});
  assert.equal(oneCourt.payload.courts.length,1);
  await as(viewer);
  await rpc('guest_action',[open.token,'join',checkIn]);
  assert.equal((await rpc('read_board',[open.token])).court_count,1);
});
await db.exec('reset role');
await db.exec(await readFile('supabase/migrations/013_player_result_links.sql','utf8'));
await check('player results links expose only that player’s completed matches and expire', async () => {
  let gameState = dispatch(emptyState(), 'settings', {sessionTitle:'Test tournament day'});
  for (const name of ['Alex', 'Alex', 'Casey', 'Devon', 'Ellis', 'Fabian', 'Waiting player']) {
    gameState = dispatch(gameState, 'add-player', {name, skill:'Intermediate'});
  }
  const [alex, otherAlex, casey, devon, ellis, fabian, waiting] = gameState.players.map(player => player.id);
  const courtId = gameState.courts[0].id;
  function callPair(sides) {
    gameState = dispatch(gameState, 'book-pair-match', {courtId, sides});
    return gameState.courts[0].matchId;
  }
  const openMatch = callPair([[casey, devon], [alex, ellis]]);
  gameState = dispatch(gameState, 'save-result', {matchId:openMatch, result:[7, 11]});
  const otherMatch = callPair([[otherAlex, casey], [devon, ellis]]);
  gameState = dispatch(gameState, 'save-result', {matchId:otherMatch, result:[11, 2]});
  const unscored = callPair([[alex, ellis], [casey, devon]]);
  gameState = dispatch(gameState, 'save-result', {matchId:unscored, withoutScore:true});
  gameState = dispatch(gameState, 'new-tournament', {name:'Finished cup', division:'Open singles'});
  for (const id of [alex, casey]) gameState = dispatch(gameState, 'register-entrant', {playerIds:[id]});
  gameState = dispatch(gameState, 'generate-tournament');
  const final = gameState.matches.at(-1);
  const finalScore = final.sides[0].playerIds.includes(alex) ? [4, 11] : [11, 4];
  gameState = dispatch(gameState, 'save-result', {matchId:final.id, result:finalScore});
  gameState = dispatch(gameState, 'new-tournament', {name:'New cup', division:'Open singles', confirm:true});
  const activeMatch = callPair([[alex, fabian], [casey, devon]]);

  await as(org);
  const shared = await rpc('start_open_play', [gameState]);
  const createLink = playerId => rpc('create_player_results_link', [shared.club_id, playerId]);
  const readResults = token => rpc('read_player_results', [token]);
  await assert.rejects(createLink(waiting), /completed game/);
  await assert.rejects(createLink(crypto.randomUUID()), /registered player/);
  await as(stranger);
  await assert.rejects(createLink(alex), /Organizer access required/);
  await as(org);
  const link = await createLink(alex);
  assert.match(link.token, /^[0-9a-f]{64}$/);
  const duration = Date.parse(link.expires_at) - Date.now();
  assert(duration > 6 * 86400000 && duration <= 7 * 86400000);
  assert.deepEqual(Object.keys(link).sort(), ['expires_at', 'token']);
  await assert.rejects(db.query('select * from public.player_result_links'), /permission denied/);

  await as(null, 'anon');
  await assert.rejects(createLink(alex), /permission denied/);
  await assert.rejects(readResults('bad-link'), /expired or is unavailable/);
  await assert.rejects(readResults('0'.repeat(64)), /expired or is unavailable/);
  const report = await readResults(link.token);
  assert.deepEqual(Object.keys(report).sort(), ['matches', 'player_name', 'session_title']);
  assert.equal(report.player_name, 'Alex');
  assert.equal(report.session_title, 'Test tournament day');
  assert.deepEqual(report.matches.map(match => match.id).sort(), [openMatch, unscored, final.id].sort());
  const openResult = report.matches.find(match => match.id === openMatch);
  assert.deepEqual(Object.keys(openResult).sort(), ['court_name', 'finished', 'id', 'label', 'mode', 'outcome', 'score', 'side_a', 'side_b']);
  assert.deepEqual(openResult.score, [7, 11]);
  assert.equal(openResult.court_name, 'Court 1');
  assert.equal(openResult.side_a, 'Casey & Devon');
  assert.equal(openResult.side_b, 'Alex & Ellis');
  assert.equal(openResult.outcome, 'Win');
  assert.equal(report.matches.find(match => match.id === final.id).outcome, 'Loss');
  assert.equal(report.matches.find(match => match.id === unscored).score, null);
  assert.equal(report.matches.find(match => match.id === unscored).outcome, 'Unscored');
  assert(!JSON.stringify(report).includes(alex));

  await as(org);
  const finished = dispatch(gameState, 'save-result', {matchId:activeMatch, result:[11, 5]});
  await rpc('commit_club', [shared.club_id, shared.version, finished, 'save-result']);
  const replacement = await createLink(alex);
  await as(null, 'anon');
  await assert.rejects(readResults(link.token), /expired or is unavailable/);
  assert((await readResults(replacement.token)).matches.some(match => match.id === activeMatch));

  await db.exec('reset role');
  const {rows} = await db.query('select token_hash from public.player_result_links where club_id=$1', [shared.club_id]);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, replacement.token);
  await db.query("update public.player_result_links set expires_at=now()-interval '1 second' where club_id=$1", [shared.club_id]);
  await as(null, 'anon');
  await assert.rejects(readResults(replacement.token), /expired or is unavailable/);
});
console.log(`${passed} database checks passed against PostgreSQL (PGlite). Remote Supabase was not modified.`);
await db.close();
