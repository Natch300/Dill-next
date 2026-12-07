import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {OFFLINE_KEY} from '../js/offline-state.js';
import {dispatch} from '../js/engine.js';
const browser=await chromium.launch({headless:true,channel:'chromium'}),base=process.env.TEST_ORIGIN||'http://localhost:5173';
await mkdir('test-results',{recursive:true});
const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[],requests=[];
page.on('pageerror',e=>errors.push(e.message));
const organizer='11111111-1111-4111-8111-111111111111',account='22222222-2222-4222-8222-222222222222';
const archives=new Map();
let shared=null,anonCalls=0,authCalls=0;
const token=id=>[Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'),Buffer.from(JSON.stringify({sub:id,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),'test'].join('.');
const session=(id,anonymous)=>({access_token:token(id),refresh_token:'test-refresh-'+id,token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id,aud:'authenticated',role:'authenticated',email:anonymous?'':'history@example.test',is_anonymous:anonymous,user_metadata:{},app_metadata:{provider:'email'},created_at:new Date().toISOString()}});
await context.route('https://*.supabase.co/**',async route=>{
  const req=route.request(),url=new URL(req.url()),body=req.postDataJSON?.();requests.push(url.pathname);
  let data;
  if(url.pathname==='/auth/v1/signup'){anonCalls++;data=session(organizer,true);}
  else if(url.pathname==='/auth/v1/token'){authCalls++;data=session(account,false);}
  else if(url.pathname==='/auth/v1/logout')data={};
  else if(url.pathname==='/rest/v1/rpc/start_open_play'){shared={club_id:body.p_payload.session.id,payload:body.p_payload,version:1};data=shared;}
  else if(url.pathname==='/rest/v1/club_members')data={role:'organizer'};
  else if(url.pathname==='/rest/v1/club_state')data=shared;
  else if(url.pathname==='/rest/v1/rpc/commit_club'){assert.equal(body.p_expected,shared.version);shared={...shared,payload:body.p_payload,version:shared.version+1};data=shared;}
  else if(url.pathname==='/rest/v1/rpc/create_invite')data={token:'check-in-token-for-test',expires_at:new Date(Date.now()+43200000).toISOString()};
  else if(url.pathname==='/rest/v1/rpc/revoke_invites')data=null;
  else if(url.pathname==='/rest/v1/event_history'){
    const claims=JSON.parse(Buffer.from(req.headers().authorization.split('.')[1],'base64url').toString());assert.equal(claims.sub,account,'History must use its separate account identity');
    if(req.method()==='POST'){
      assert.equal(body.user_id,account);
      assert.equal(url.searchParams.get('on_conflict'),'user_id,event_id');
      assert.match(req.headers().prefer,/resolution=merge-duplicates/);
      archives.set(body.event_id,body);
      data=null;
    }
    else if(url.searchParams.has('event_id'))data=archives.get(url.searchParams.get('event_id').slice(3));
    else data=[...archives.values()].reverse();
  }else throw new Error('Unexpected Supabase request '+req.method()+' '+url.pathname);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
});
try{
  await page.goto(base);await page.getByRole('link',{name:'Start Open Play',exact:false}).first().click();await page.getByRole('heading',{name:'Open Play.'}).waitFor();
  assert.equal(requests.length,0);await expect(page.getByText('Saved on this device',{exact:true})).toBeVisible();assert(!await page.locator('body').textContent().then(t=>/Offline Open Play|Club Owner Pass|Membership/.test(t)));
  await page.locator('[data-action="add-player"]').first().click();await page.getByLabel('Display name',{exact:true}).fill('Taylor');await page.locator('#add-player-form [type="submit"]').click();
  await page.getByRole('button',{name:'Session settings',exact:true}).click();await page.getByLabel('Session name',{exact:true}).fill('Friday Open Play');await page.locator('#settings-form [type="submit"]').click();await expect(page.locator('.session-banner')).toContainText('Friday Open Play');
  assert.equal(requests.length,0);console.log('PASS primary Open Play starts, registers players and saves settings without account/network');
  await page.goto(base+'/club.html?play=1#open/history');await page.getByRole('button',{name:'Save event to my history',exact:true}).click();await page.getByRole('link',{name:'Sign in for history',exact:true}).waitFor();await expect(page.getByText('Ready to save: Friday Open Play',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Sign in for history',exact:true}).click();await page.getByLabel('Email',{exact:true}).fill('history@example.test');await page.getByLabel('Password',{exact:true}).fill('test-password-123');await page.locator('#auth-form [type="submit"]').click();await page.getByRole('button',{name:'Save event to my history',exact:true}).click();await page.getByRole('link',{name:'View event',exact:true}).click();await expect(page.getByRole('heading',{name:'Friday Open Play',exact:true})).toBeVisible();await expect(page.locator('.history-players')).toContainText('Taylor');
  const [openArchive]=archives.values();
  assert.equal(openArchive.snapshot.players.length,1);assert.equal(authCalls,1);
  console.log('PASS optional account history saves and reopens the exact session snapshot');
  await page.goto(base+'/club.html?play=1#open/queue');await page.getByRole('button',{name:'Check-in QR',exact:false}).click();await page.getByRole('button',{name:'Enable phone check-in',exact:true}).click();await page.getByRole('heading',{name:'Player check-in',exact:true}).waitFor();await page.getByRole('button',{name:'Player check-in',exact:true}).click();await expect(page.locator('#share-result img')).toBeVisible();
  const invite=new URL(await page.locator('#invite-link').inputValue());assert.equal(invite.searchParams.get('invite'),'check-in-token-for-test');assert.equal(invite.searchParams.get('session'),shared.club_id);assert.equal(anonCalls,1);assert.equal(shared.payload.players[0].name,'Taylor');assert.equal(shared.payload.session.title,'Friday Open Play');
  await page.getByRole('button',{name:'Close dialog',exact:true}).click();await page.reload();await expect(page.getByText('Shared session',{exact:true})).toBeVisible();assert.equal(anonCalls,1);console.log('PASS optional phone check-in copies the session, generates QR, and retains organizer identity on reload');

  let tournamentState=dispatch(shared.payload,'new-tournament',{
    name:'Friday Singles Cup',format:'single',division:'Open singles',playForThird:true,
    semifinalTarget:11,finalTarget:15,thirdPlaceTarget:9
  });
  for(const name of ['Ari','Bea','Cal','Dee']){
    tournamentState=dispatch(tournamentState,'add-player',{name,skill:'Intermediate'});
    tournamentState=dispatch(tournamentState,'register-entrant',{name,playerIds:[tournamentState.players.at(-1).id]});
  }
  tournamentState=dispatch(tournamentState,'generate-tournament');
  const tournamentId=tournamentState.tournament.id;
  for(const semifinal of tournamentState.matches.filter(game=>game.eventId===tournamentId&&game.round===1)){
    tournamentState=dispatch(tournamentState,'save-result',{matchId:semifinal.id,result:[11,6]});
  }
  const bronze=tournamentState.matches.find(game=>game.eventId===tournamentId&&game.thirdPlace);
  tournamentState=dispatch(tournamentState,'save-result',{matchId:bronze.id,result:[9,5]});
  const final=tournamentState.matches.find(game=>game.eventId===tournamentId&&game.round===2&&!game.thirdPlace);
  tournamentState=dispatch(tournamentState,'save-result',{matchId:final.id,result:[15,12]});

  // Retain a real Open Play result in the shared state to test archive isolation.
  for(const name of ['Jules','Kai','Mira','Ren']){
    tournamentState=dispatch(tournamentState,'register-and-join',{name,skill:'Intermediate',mode:'open',courtId:tournamentState.courts[0].id});
  }
  tournamentState=dispatch(tournamentState,'call-next',{courtId:tournamentState.courts[0].id,scopeOnly:true});
  tournamentState=dispatch(tournamentState,'save-result',{matchId:tournamentState.courts[0].matchId,result:[11,0]});
  shared={...shared,payload:tournamentState,version:shared.version+1};
  const clubUrl=base+'/club.html?session='+shared.club_id+'&live=1';
  await page.goto(clubUrl+'#tournament/winners');
  await page.getByRole('button',{name:'Save tournament to my history',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Ready to save: Friday Singles Cup',exact:true})).toBeVisible();
  await page.locator('#save-history-form button[type="submit"]').click();
  const tournamentCard=page.locator('.archive-event').filter({has:page.getByRole('heading',{name:'Friday Singles Cup',exact:true})});
  const openCard=page.locator('.archive-event').filter({has:page.getByRole('heading',{name:'Friday Open Play',exact:true})});
  await expect(tournamentCard).toBeVisible();
  await expect(openCard).toBeVisible();
  await expect(tournamentCard.getByText('Tournament',{exact:true})).toBeVisible();
  assert.equal(archives.size,2);
  assert.equal(archives.get(shared.club_id),openArchive);
  let tournamentArchive=archives.get(tournamentId);
  assert.equal(tournamentArchive.summary.kind,'tournament');
  assert.notEqual(tournamentArchive.event_id,openArchive.event_id);
  assert.equal(tournamentArchive.summary.players,4);
  assert.equal(tournamentArchive.summary.games,4);
  assert(tournamentArchive.snapshot.matches.every(game=>game.eventId===tournamentId));
  await tournamentCard.getByRole('link',{name:'View event',exact:true}).click();
  await page.reload();
  await expect(page.getByRole('heading',{name:'Friday Singles Cup',exact:true})).toBeVisible();
  await expect(page.getByText('Single Elimination',{exact:false})).toBeVisible();
  const podium=page.locator('.archive-podium');
  for(const [placement,name] of [['Champion',final.sides[0].name],['Runner-up',final.sides[1].name],['Third place',bronze.sides[0].name]]){
    const entry=podium.getByRole('listitem').filter({has:page.getByText(placement,{exact:true})});
    await expect(entry.getByText(name,{exact:true})).toBeVisible();
  }
  const finalResult=page.locator('.result-row').filter({hasText:final.sides[0].name}).filter({hasText:final.sides[1].name});
  await expect(finalResult).toContainText(/15\s*[-–]\s*12/);
  await expect(page.locator('.history-players')).not.toContainText('Taylor');
  console.log('PASS a hosted tournament saves separately from Open Play and restores the podium and scores');

  await page.goto(clubUrl+'#tournament/matches');
  const finalCard=page.locator(`[data-match="${final.id}"]`);
  await finalCard.getByRole('button',{name:'Edit score',exact:true}).click();
  await page.locator('#report-form [name="a"]').fill('15');
  await page.locator('#report-form [name="b"]').fill('13');
  await page.locator('#report-form').getByRole('button',{name:'Save result',exact:true}).click();
  await expect(page.locator('dialog')).not.toBeVisible();
  await page.getByRole('link',{name:'Winners',exact:true}).click();
  await page.getByRole('button',{name:'Save tournament to my history',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Ready to save: Friday Singles Cup',exact:true})).toBeVisible();
  await page.locator('#save-history-form button[type="submit"]').click();
  await expect(tournamentCard).toHaveCount(1);
  await expect(openCard).toHaveCount(1);
  assert.equal(archives.size,2);
  assert.equal(archives.get(shared.club_id),openArchive);
  assert.notEqual(archives.get(tournamentId),tournamentArchive);
  tournamentArchive=archives.get(tournamentId);
  assert.deepEqual(tournamentArchive.snapshot.matches.find(game=>game.id===final.id).result,[15,13]);
  await tournamentCard.getByRole('link',{name:'View event',exact:true}).click();
  await expect(finalResult).toContainText(/15\s*[-–]\s*13/);
  console.log('PASS saving the same tournament again updates its archive without duplicating it or changing Open Play');

  await page.goto(base+'/#history');await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.goto(base+'/club.html?session='+shared.club_id+'&live=1#open/queue');await expect(page.getByText('Shared session',{exact:true})).toBeVisible();assert.equal(anonCalls,1);console.log('PASS history sign-out does not sign out the shared-session organizer');
  await page.goto(base);for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`landing overflow ${width}`);}
  await page.screenshot({path:'test-results/open-play-home.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:'test-results/open-play-home-mobile.png',fullPage:true});
  await page.goto(base+'/club.html?session='+shared.club_id+'&live=1#open/queue');await page.getByRole('button',{name:'Session settings',exact:true}).click();await page.getByRole('button',{name:'Start a new session',exact:true}).click();await page.getByRole('button',{name:'Start fresh',exact:true}).click();await page.waitForURL('**/club.html?play=1#open/queue');await page.getByRole('heading',{name:'Open Play.'}).waitFor();
  const fresh=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);assert.equal(fresh.players.length,0);assert.notEqual(fresh.session.id,shared.payload.session.id);assert.equal(archives.get(shared.club_id).snapshot.players.length,1);assert.equal(archives.get(tournamentId),tournamentArchive);assert.deepEqual(errors,[]);console.log('PASS starting a new session clears the working queue and keeps saved history');
}catch(error){await page.screenshot({path:'test-results/open-play-failure.png',fullPage:true});console.error(error);process.exitCode=1;}finally{await browser.close();}
