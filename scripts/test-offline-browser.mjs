import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {OFFLINE_KEY,LEGACY_KEY} from '../js/offline-state.js';
import {demoState} from '../js/demo.js';
import {dispatch} from '../js/engine.js';
const browser=await chromium.launch({headless:true,channel:'chromium'});
const base=process.env.TEST_ORIGIN||'http://localhost:5173';
try{
  const context=await browser.newContext();const remote=[];
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin===base)return route.continue();remote.push(route.request().url());return route.abort();});
  await context.routeWebSocket('**/*',socket=>{remote.push(socket.url());return socket.close();});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const startOpenPlay = async () => {
    await page.goto(base);
    await page.locator('.hero-actions').getByRole('link',{name:'Start Open Play',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Open Play.'})).toBeVisible();
  };
  await startOpenPlay();
  const read=(tab=page)=>tab.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  let s=await read();assert.equal(s.players.length,0);assert.equal(s.open.length,0);assert.equal(s.matches.length,0);assert.equal(s.courts.length,3);
  for(const name of ['Alex','Bea','Chris','Dani']){await page.locator('[data-action="add-player"]').first().click();await page.getByLabel('Display name',{exact:true}).fill(name);await page.locator('#add-player-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();}
  await page.getByRole('checkbox',{name:'Select Alex',exact:true}).check();await page.getByRole('checkbox',{name:'Select Bea',exact:true}).check();await page.getByRole('button',{name:'Pair selected solos',exact:true}).click();await expect(page.locator('.queue-person').filter({hasText:'Alex & Bea'})).toBeVisible();
  for(const box of await page.locator('[name="stackEntry"]').all())await box.check();
  await page.getByRole('button',{name:'Call selected group',exact:true}).click();await expect(page.locator('.court-card.called')).toBeVisible();
  await page.reload();await page.getByRole('heading',{name:'Open Play.'}).waitFor();s=await read();assert.equal(s.players.length,4);assert.equal(s.matches.length,1);assert(s.matches[0].sides.some(side=>side.playerIds.length===2&&side.playerIds.every(id=>s.players.find(p=>p.id===id)&&['Alex','Bea'].includes(s.players.find(p=>p.id===id).name))));
  const second=await context.newPage();await second.goto(base+'/club.html?explore=1#open/courts');await expect(second.locator('.court-card.called')).toBeVisible();
  assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);console.log('PASS empty offline start, manual entry/pairing/call, reload and same-browser tabs with no external requests');

  const sharedUrl='club.html?session=22222222-2222-4222-8222-222222222222&live=1#open/queue';
  await page.evaluate(({sessionId,url})=>{
    localStorage.setItem('dill-next-active-play',url);
    localStorage.setItem('dill-next-shared-'+sessionId,url);
  },{sessionId:s.session.id,url:sharedUrl});
  await startOpenPlay();
  assert.equal((await read()).session.id,s.session.id);
  await second.goto(base+'/club.html?offline=1#open/courts');
  await expect(second.locator('.court-card.called')).toBeVisible();
  await page.locator('[data-action="add-player"]').first().click();
  await page.getByLabel('Display name',{exact:true}).fill('Ellie');
  await page.locator('#add-player-form [type="submit"]').click();
  await expect(page.locator('.queue-person').filter({hasText:'Ellie'})).toBeVisible();
  const localCopy=await read();
  assert.notEqual(localCopy.session.id,s.session.id);
  assert.deepEqual(localCopy.matches.map(match=>match.id),s.matches.map(match=>match.id));
  await page.reload();
  await expect(page.locator('.queue-person').filter({hasText:'Ellie'})).toBeVisible();
  assert.equal((await read()).session.id,localCopy.session.id);
  await second.goto(base+'/club.html?offline=1#open/courts');
  await expect(second.locator('.court-card.called')).toBeVisible();
  assert.equal((await read(second)).session.id,localCopy.session.id);
  assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);
  console.log('PASS localhost Start and the explicit offline route open a writable local workspace despite a saved shared session');

  const court=localCopy.courts[1];
  await page.goto(base+'/club.html?play=1#open/queue/'+court.id);
  await page.locator('.court-scope-actions').getByRole('button',{name:'Court QR',exact:true}).click();
  const shareDialog=page.getByRole('dialog');
  await shareDialog.getByRole('button',{name:'Generate local QR',exact:true}).click();
  const localQr=shareDialog.getByRole('img',{name:'Local QR code for court check-in',exact:true});
  await expect(localQr).toHaveAttribute('src',/^data:image\/png;base64,/);
  await expect(shareDialog.getByRole('button',{name:'Download print sign',exact:true})).toHaveCount(0);
  const openCheckIn=shareDialog.getByRole('link',{name:'Open check-in in new tab',exact:true});
  const inviteUrl=new URL(await openCheckIn.getAttribute('href'),base);
  assert.equal(inviteUrl.origin,new URL(base).origin);
  assert.equal(inviteUrl.searchParams.get('live'),'0');
  assert.ok(inviteUrl.searchParams.get('invite'));
  const [guest]=await Promise.all([context.waitForEvent('page'),openCheckIn.click()]);
  guest.on('pageerror',error=>errors.push(error.message));
  await expect(guest.getByRole('heading',{name:court.name,exact:true})).toBeVisible();
  await guest.getByLabel('Your display name',{exact:true}).fill('Offline QR Player');
  await guest.getByRole('button',{name:'Check in',exact:true}).click();
  await expect(guest.getByRole('heading',{name:'Offline QR Player',exact:true})).toBeVisible();
  await shareDialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  await expect(page.locator('.queue-person').filter({hasText:'Offline QR Player'})).toBeVisible();
  const afterCheckIn=await read();
  const added=afterCheckIn.players.find(player=>player.name==='Offline QR Player');
  assert.equal(afterCheckIn.open.find(entry=>entry.playerIds.includes(added.id)).courtId,court.id);
  await guest.close();
  assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);
  console.log('PASS local court QR opens real check-in in another tab and updates the organizer queue without external requests');

  await page.locator('.court-scope-actions').getByRole('button',{name:'Court QR',exact:true}).click();
  await shareDialog.getByRole('button',{name:'Enable phone check-in',exact:true}).click();
  await expect(shareDialog.getByRole('alert')).toHaveText('Couldn’t reach Dill Next’s online service. Check your internet connection and try again.');
  await expect(shareDialog.getByRole('button',{name:'Generate local QR',exact:true})).toBeEnabled();
  await shareDialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  console.log('PASS unreachable phone check-in explains how to reconnect and keeps local QR available');

  await page.goto(base+'/#signin');
  const signIn=page.locator('#auth-form');
  await signIn.getByLabel('Email',{exact:true}).fill('offline@example.test');
  await signIn.getByLabel('Password',{exact:true}).fill('test-password-123');
  await signIn.getByRole('button',{name:'Sign in'}).click();
  await expect(signIn.getByRole('alert')).toHaveText('Couldn’t reach account services. Connect to the internet to sign in or keep playing locally.');
  await expect(page.getByRole('link',{name:/Keep playing/})).toBeVisible();
  assert.ok(remote.some(url=>new URL(url).pathname==='/auth/v1/token'));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('PASS unreachable sign-in explains how to reconnect or keep playing locally');

  const offline=await browser.newContext();
  const offlineRequests=[];
  await offline.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>false}));
  await offline.route('**/*',route=>{
    if(new URL(route.request().url()).origin===new URL(base).origin)return route.continue();
    offlineRequests.push(route.request().url());
    return route.abort();
  });
  const offlinePage=await offline.newPage();
  await offlinePage.goto(base+'/#signin');
  await expect(offlinePage.getByRole('heading',{name:'Sign in requires internet',exact:true})).toBeVisible();
  await expect(offlinePage.locator('#auth-form')).toHaveCount(0);
  await offlinePage.getByRole('link',{name:'Keep playing locally',exact:true}).click();
  await expect(offlinePage.getByRole('heading',{name:'Open Play.'})).toBeVisible();
  await offlinePage.goto(base+'/club.html?offline=1#open/history');
  await offlinePage.getByRole('button',{name:'Save event to my history',exact:true}).click();
  await expect(offlinePage.getByRole('heading',{name:'Event history requires internet',exact:true})).toBeVisible();
  await expect(offlinePage.getByText('Your event is ready to save when you reconnect.',{exact:true})).toBeVisible();
  assert.deepEqual(offlineRequests,[]);
  await offline.close();
  console.log('PASS known-offline sign-in offers local play and event history preserves the pending save without network requests');

  const migration=await browser.newContext();let legacy=demoState();legacy=dispatch(legacy,'register-and-join',{name:'My saved player',skill:'Intermediate',mode:'open'});const original=JSON.stringify({state:legacy,version:7});
  await migration.addInitScript(({key,value})=>{if(!localStorage.getItem(key))localStorage.setItem(key,value);},{key:LEGACY_KEY,value:original});
  const old=await migration.newPage();await old.goto(base+'/club.html?offline=1#open/queue');await expect(old.locator('.queue-person').filter({hasText:'My saved player'})).toBeVisible();
  const saved=await old.evaluate(({key,legacyKey})=>({current:JSON.parse(localStorage.getItem(key)),backup:localStorage.getItem(legacyKey)}),{key:OFFLINE_KEY,legacyKey:LEGACY_KEY});assert.equal(saved.current.state.players.length,1);assert.equal(saved.current.state.open.length,1);assert(saved.current.state.courts.every(c=>c.status==='available'));assert.equal(saved.backup,original);
  await old.reload();await old.getByRole('heading',{name:'Open Play.'}).waitFor();assert.equal(await old.evaluate(key=>JSON.parse(localStorage.getItem(key)).version,OFFLINE_KEY),1);
  console.log('PASS existing sample cleanup preserves added player/check-in, keeps backup and runs only once');await migration.close();
}finally{await browser.close();}
