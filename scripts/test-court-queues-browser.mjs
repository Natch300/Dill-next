import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import QRCode from 'qrcode';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';
import { courtPlayerIds } from '../js/court-queues.js';

const origin=process.env.TEST_ORIGIN||'http://localhost:5173';
const browser=await chromium.launch({headless:true,channel:'chromium'});
const errors=[];
const organizerId='11111111-1111-4111-8111-111111111111';
const guestId='22222222-2222-4222-8222-222222222222';
const otherGuestId='33333333-3333-4333-8333-333333333333';
const token='fixed-court-check-in-test-token';
const retiredToken='retired-court-check-in-test-token';
const appUrl=(route,search='play=1')=>origin+'/club.html?'+search+'#'+route;

async function fixture(context,state){
  await context.addInitScript(({key,state})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({state,version:1}));
  },{key:OFFLINE_KEY,state});
}

function seedCourt(state,courtId,count){
  for(let i=1;i<=count;i++){
    state=dispatch(state,'register-and-join',{name:'First Court '+i,skill:'Intermediate',mode:'open',courtId});
  }
  return state;
}

async function pageFor(context){
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  return page;
}

async function checkInManually(page,name){
  await page.locator('.court-scope-actions').getByRole('button',{name:'Add player',exact:true}).click();
  await page.getByLabel('Display name',{exact:true}).fill(name);
  await page.locator('#add-player-form').getByRole('button',{name:'Check in',exact:true}).click();
  await expect(page.locator('dialog')).not.toBeVisible();
}

function session(id){
  const jwt=[{alg:'HS256',typ:'JWT'},{sub:id,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600}]
    .map(part=>Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')+'.test';
  return {
    access_token:jwt,refresh_token:'test-refresh-'+id,token_type:'bearer',expires_in:3600,
    user:{id,aud:'authenticated',role:'authenticated',is_anonymous:true,user_metadata:{},
      app_metadata:{provider:'anonymous'},created_at:new Date().toISOString()}
  };
}

try{
  const seed=emptyState();
  const [first,second]=seed.courts;
  const local=await browser.newContext({viewport:{width:1440,height:1000}});
  await fixture(local,seedCourt(seed,first.id,15));
  const page=await pageFor(local);
  await page.goto(appUrl('open/queue/'+first.id));
  const queue=page.locator('.queue-console');
  await expect(queue.getByRole('heading',{name:'Court 1 queue'})).toBeVisible();
  await checkInManually(page,'Last Court One Spot');
  await expect(queue.getByText('16 of 16 players',{exact:false})).toBeVisible();
  await expect(queue.locator('.court-scope-actions').getByRole('button',{name:'Add player',exact:true})).toBeDisabled();
  await page.locator('#court-queue-select').selectOption(second.id);
  await expect(queue.getByRole('heading',{name:'Court 2 queue'})).toBeVisible();
  await expect(queue.getByText('Last Court One Spot',{exact:true})).toHaveCount(0);
  await checkInManually(page,'Second Court Player');
  await expect(queue.getByText('Second Court Player',{exact:true})).toBeVisible();
  await expect(queue.getByRole('button',{name:'Call next',exact:true})).toBeDisabled();
  await page.locator('#court-queue-select').selectOption(first.id);
  await expect(queue.getByRole('heading',{name:'Court 1 queue'})).toBeVisible();
  await queue.getByRole('button',{name:'Call next',exact:true}).click();
  await expect(page.locator(`#court-${first.id}.called`)).toBeVisible();
  const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  assert.equal(courtPlayerIds(stored,'open',first.id).size,16);
  assert.equal(courtPlayerIds(stored,'open',second.id).size,1);
  assert(stored.matches[0].sides.every(side=>side.playerIds.every(id=>stored.open.some(entry=>entry.courtId===first.id&&entry.playerIds.includes(id)))));
  await local.close();
  console.log('PASS manual court check-ins, separate queues, court-specific calls and the 16-player cap');

  const singleCourt = await browser.newContext({viewport:{width:1440,height:1000}});
  const remoteRequests = [];
  await singleCourt.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(origin).origin) return route.continue();
    remoteRequests.push(route.request().url());
    return route.abort();
  });
  await singleCourt.routeWebSocket('**/*', socket => {
    remoteRequests.push(socket.url());
    return socket.close();
  });
  await fixture(singleCourt, seedCourt(seed, first.id, 16));
  const capacityPage = await pageFor(singleCourt);
  const readCapacityState = () => capacityPage.evaluate(key => JSON.parse(localStorage.getItem(key)), OFFLINE_KEY);
  const courtCountForm = capacityPage.locator('#manage-courts-form');
  async function setCourtCount(count) {
    await capacityPage.getByRole('button', {name:'Manage courts',exact:true}).click();
    await courtCountForm.getByRole('spinbutton', {name:'Number of courts',exact:true}).fill(String(count));
    await courtCountForm.getByRole('button', {name:'Save court count',exact:true}).click();
  }
  const capacityQueue = capacityPage.locator('.queue-console');
  const addToCourt = capacityQueue.locator('.court-scope-actions').getByRole('button', {name:'Add player',exact:true});
  await capacityPage.goto(appUrl('open/courts'));
  await setCourtCount(1);
  await expect(courtCountForm).not.toBeVisible();
  await expect(capacityPage.locator('.court-grid .court-card')).toHaveCount(1);
  await expect(capacityPage.locator(`#court-${first.id} .court-line-link`)).not.toContainText('16/16');
  await capacityPage.goto(appUrl('open/queue/' + first.id));
  await expect(addToCourt).toBeEnabled();
  await checkInManually(capacityPage, 'Seventeenth Player');
  await expect(capacityQueue.getByText(/17 players/)).toBeVisible();
  await expect(capacityQueue.getByText(/of 16 players/)).toHaveCount(0);
  await expect(addToCourt).toBeEnabled();
  const overCapacity = await readCapacityState();
  assert.equal(courtPlayerIds(overCapacity.state, 'open', first.id).size, 17);

  await capacityPage.goto(appUrl('open/courts'));
  await setCourtCount(2);
  await expect(courtCountForm.getByRole('alert')).toContainText(/16/);
  await expect(courtCountForm.getByRole('alert')).toContainText(/reduce|move|remove/i);
  assert.deepEqual(await readCapacityState(), overCapacity, 'A rejected court count change preserves the queue and court settings');
  await capacityPage.getByRole('button', {name:'Close dialog',exact:true}).click();
  await capacityPage.goto(appUrl('open/queue/' + first.id));
  const extraPlayer = capacityQueue.locator('.queue-row').filter({hasText:'Seventeenth Player'});
  await extraPlayer.getByLabel('More actions for Seventeenth Player').click();
  await extraPlayer.getByRole('button', {name:'Remove from queue',exact:true}).click();
  await expect(extraPlayer).toHaveCount(0);

  await capacityPage.goto(appUrl('open/courts'));
  await setCourtCount(2);
  await expect(courtCountForm).not.toBeVisible();
  await expect(capacityPage.locator('.court-grid .court-card')).toHaveCount(2);
  await capacityPage.goto(appUrl('open/queue/' + first.id));
  await expect(capacityQueue.getByText('16 of 16 players', {exact:false})).toBeVisible();
  await expect(addToCourt).toBeDisabled();
  assert.deepEqual(remoteRequests, []);
  await singleCourt.close();
  console.log('PASS a single court accepts the seventeenth player and keeps its queue when switching back to capped courts is blocked');

  const liveSeed=emptyState();
  const [liveFirst,liveSecond]=liveSeed.courts;
  const clubId=liveSeed.session.id;
  let shared, scope, joinCount=0;
  async function mockSupabase(context,userId,{includeCourtCount=true}={}){
    await context.routeWebSocket('wss://**',route=>route.close());
    await context.route('https://*.supabase.co/**',async route=>{
      const request=route.request(),path=new URL(request.url()).pathname,data=request.postDataJSON();
      let response;
      if(path==='/auth/v1/signup')response=session(userId);
      else if(path==='/rest/v1/rpc/start_open_play'){
        assert.equal(userId,organizerId);
        shared={club_id:clubId,payload:data.p_payload,version:1};
        response=shared;
      }else if(path==='/rest/v1/club_members')response={role:'organizer'};
      else if(path==='/rest/v1/club_state')response=shared;
      else if(path==='/rest/v1/rpc/create_court_invite'){
        assert.equal(userId,organizerId);
        assert.deepEqual(data,{p_club:clubId,p_court:liveFirst.id,p_mode:'open',p_hours:12});
        scope={court_id:data.p_court,play_mode:data.p_mode,event_id:null};
        response={...scope,token,expires_at:new Date(Date.now()+43200000).toISOString()};
      }else if(path==='/rest/v1/rpc/accept_invite'){
        assert([token,retiredToken].includes(data.p_token));
        response={...scope,role:'guest',club_id:clubId};
        if(data.p_token===retiredToken)response.play_mode='challenge';
      }else if(path==='/rest/v1/rpc/read_board'){
        assert.equal(data.p_token,token);
        const payload={...shared.payload,courts:shared.payload.courts.filter(court=>court.id===scope.court_id),
          open:shared.payload.open.filter(entry=>entry.courtId===scope.court_id)};
        response={...scope,payload,version:shared.version,
          ...(includeCourtCount?{court_count:shared.payload.courts.length}:{})};
      }else if(path==='/rest/v1/rpc/guest_action'){
        assert.equal(userId,guestId);
        assert.deepEqual(data,{p_token:token,p_action:'join',p_data:{name:'Phone Guest',skill:'Intermediate',partner:''}});
        let state=dispatch(shared.payload,'add-player',{id:userId,name:data.p_data.name,skill:data.p_data.skill});
        state=dispatch(state,'join',{mode:scope.play_mode,courtId:scope.court_id,playerIds:[userId]});
        shared={...shared,payload:state,version:shared.version+1};
        joinCount++;
        response=null;
      }else throw new Error('Unexpected Supabase request '+path);
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(response)});
    });
  }
  const host=await browser.newContext({viewport:{width:1440,height:1000}});
  await fixture(host,seedCourt(liveSeed,liveFirst.id,15));
  await mockSupabase(host,organizerId);
  const organizer=await pageFor(host);
  await organizer.goto(appUrl('open/courts'));
  await organizer.getByRole('button',{name:'Check-in QR for Court 1'}).click();
  await organizer.getByRole('button',{name:'Enable phone check-in'}).click();
  await organizer.getByRole('button',{name:'Generate court QR'}).click();
  const qr=organizer.getByRole('img',{name:'QR code for court check-in'});
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute('src',/^data:image\/png;base64,/);
  const qrUrl=new URL(await organizer.getByLabel('Court check-in link').inputValue());
  assert.equal(qrUrl.searchParams.get('invite'),token);
  assert.equal(qrUrl.searchParams.get('session'),clubId);

  await organizer.setViewportSize({width:390,height:844});
  const [download]=await Promise.all([
    organizer.waitForEvent('download'),
    organizer.getByRole('button',{name:'Download print sign',exact:true}).click()
  ]);
  assert.match(download.suggestedFilename(),/\.png$/i);
  await mkdir('test-results',{recursive:true});
  const printSignPath='test-results/court-check-in-print-sign.png';
  await download.saveAs(printSignPath);
  const png=await readFile(printSignPath);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a','Print sign is a PNG');
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
  assert(width>=1800 && height>width,'Print sign is a high-resolution portrait');
  const {size,data}=QRCode.create(qrUrl.href,{errorCorrectionLevel:'M'}).modules;
  const expected=[];
  for(let row=-4;row<size+4;row++){
    for(let column=-4;column<size+4;column++){
      const isQuietZone=row<0||column<0||row>=size||column>=size;
      expected.push(isQuietZone?255:data[row*size+column]?0:255);
    }
  }
  const pixels=await organizer.evaluate(async ({src,moduleCount})=>{
    const image=new Image();
    image.src=src;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=image.width;
    canvas.height=image.height;
    const context=canvas.getContext('2d');
    context.drawImage(image,0,0);
    const scale=Math.floor(1200/moduleCount);
    const qrSize=scale*moduleCount;
    const left=Math.floor((image.width-qrSize)/2),top=2080-Math.floor(qrSize/2);
    const rgba=context.getImageData(left,top,qrSize,qrSize).data;
    const centers=[];
    for(let row=0;row<moduleCount;row++){
      for(let column=0;column<moduleCount;column++){
        const x=column*scale+Math.floor(scale/2),y=row*scale+Math.floor(scale/2);
        centers.push(rgba[(y*qrSize+x)*4]);
      }
    }
    return centers;
  },{src:`data:image/png;base64,${png.toString('base64')}`,moduleCount:size+8});
  assert.deepEqual(pixels,expected,'Print sign contains the exact court link with a four-module quiet zone');
  console.log('PASS download a high-resolution print sign with the same court QR');
  await organizer.setViewportSize({width:1440,height:1000});

  const phone=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await mockSupabase(phone,guestId);
  const guest=await pageFor(phone);
  const tampered=new URL(qrUrl);
  tampered.searchParams.set('court',liveSecond.id);
  tampered.hash='challenge/courts';
  await guest.goto(tampered.href);
  await expect(guest.getByRole('heading',{name:'Court 1',exact:true})).toBeVisible();
  await expect(guest.getByText('Open Play · Court check-in',{exact:true})).toBeVisible();
  await guest.getByLabel('Your display name',{exact:true}).fill('Phone Guest');
  await guest.locator('#guest-form').getByRole('button',{name:'Check in',exact:true}).tap();
  await expect(guest.getByRole('heading',{name:'Phone Guest',exact:true})).toBeVisible();
  await expect(guest.getByText('16 of 16 players checked in',{exact:true})).toBeVisible();
  assert.equal(courtPlayerIds(shared.payload,'open',liveSecond.id).size,0);

  const secondPhone=await browser.newContext();
  await mockSupabase(secondPhone,otherGuestId,{includeCourtCount:false});
  const lateGuest=await pageFor(secondPhone);
  await lateGuest.goto(qrUrl.href);
  await expect(lateGuest.getByRole('heading',{name:'Court queue is full',exact:true})).toBeVisible();
  await expect(lateGuest.locator('#guest-form')).toHaveCount(0);
  await organizer.goto(appUrl('open/queue/'+liveFirst.id,'session='+clubId+'&live=1'));
  await organizer.reload();
  await expect(organizer.locator('.queue-console').getByText('Phone Guest',{exact:true})).toBeVisible();
  assert.equal(joinCount,1);
  const retiredLink=new URL(qrUrl);
  retiredLink.searchParams.set('invite',retiredToken);
  await lateGuest.goto(retiredLink.href);
  await expect(lateGuest.getByRole('heading',{name:'This link is unavailable.'})).toBeVisible();
  await expect(lateGuest.getByText('Ask the organizer for a current Open Play or Tournament QR code.')).toBeVisible();
  await expect(lateGuest.locator('#guest-form')).toHaveCount(0);
  await Promise.all([host.close(),phone.close(),secondPhone.close()]);
  console.log('PASS court QR sharing, token scope, capacity and retired link handling');

  const onlyLiveCourt = seedCourt(dispatch(liveSeed,'settings',{courts:1}),liveFirst.id,16);
  shared = {club_id:clubId,payload:onlyLiveCourt,version:1};
  const singleCourtPhone = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await mockSupabase(singleCourtPhone,guestId);
  const singleCourtGuest = await pageFor(singleCourtPhone);
  await singleCourtGuest.goto(qrUrl.href);
  await expect(singleCourtGuest.getByText('16 players checked in',{exact:true})).toBeVisible();
  await singleCourtGuest.getByLabel('Your display name',{exact:true}).fill('Phone Guest');
  await singleCourtGuest.locator('#guest-form').getByRole('button',{name:'Check in',exact:true}).tap();
  await expect(singleCourtGuest.getByRole('heading',{name:'Phone Guest',exact:true})).toBeVisible();
  await expect(singleCourtGuest.getByText('17 players checked in',{exact:true})).toBeVisible();
  assert.equal(courtPlayerIds(shared.payload,'open',liveFirst.id).size,17);
  assert.equal(joinCount,2);
  assert.deepEqual(errors,[]);
  await singleCourtPhone.close();
  console.log('PASS scoped QR accepts more than 16 players when the shared session has one court');
}finally{
  await browser.close();
}
