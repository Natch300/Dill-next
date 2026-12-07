import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {emptyOfflineState,OFFLINE_KEY} from '../js/offline-state.js';
import {dispatch} from '../js/engine.js';
await mkdir('test-results',{recursive:true});
const browser=await chromium.launch({headless:true,channel:'chromium'}),base=process.env.TEST_ORIGIN||'http://localhost:5173';
const context=await browser.newContext({viewport:{width:1440,height:1000}});let seed=emptyOfflineState();
for(const name of ['Ari','Bea','Cal','Dee','Eli','Fay','Gus','Han'])seed=dispatch(seed,'add-player',{name,skill:'Intermediate'});
for(const {id} of seed.players.slice(0,4))seed=dispatch(seed,'join',{mode:'open',playerIds:[id]});
await context.addInitScript(({key,state})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({state,version:1}));},{key:OFFLINE_KEY,state:seed});
const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
let failurePage=page;
const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
const setFixture=state=>page.evaluate(({key,state})=>{
  const {version}=JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key,JSON.stringify({state,version:version+1}));
},{key:OFFLINE_KEY,state});
const rosterPlayer=name=>page.locator('.pair-player').filter({has:page.locator('strong',{hasText:new RegExp('^'+name+'$')})});
async function drag(source,target){
  // Start the real mouse drag before scrolling: sticky rosters change position as the page scrolls.
  await source.scrollIntoViewIfNeeded();const a=await source.boundingBox();
  await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(a.x+a.width/2+12,a.y+a.height/2,{steps:5});
  await target.scrollIntoViewIfNeeded();const b=await target.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10});await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.up();
}
try{
  await page.goto(base+'/club.html?offline=1#open/pairing');await page.getByRole('heading',{name:'Partner table',exact:true}).waitFor();
  await page.locator('.pair-slot').nth(0).scrollIntoViewIfNeeded();
  await rosterPlayer('Ari').dragTo(page.locator('.pair-slot').nth(0));await expect(page.locator('.pair-slot').nth(0)).toContainText('Ari');
  await rosterPlayer('Bea').dragTo(page.locator('.pair-slot').nth(1));
  await rosterPlayer('Cal').focus();await page.keyboard.press('Enter');await page.locator('.pair-slot').nth(2).focus();await page.keyboard.press('Enter');
  await rosterPlayer('Dee').click();await page.locator('.pair-slot').nth(3).click();
  await page.getByRole('button',{name:'Save partners to queue',exact:true}).click();await expect(page.getByRole('button',{name:'Save partners to queue',exact:true})).toBeEnabled();
  let s=await read();assert.equal(s.open.length,2);assert.deepEqual(s.open[0].playerIds,seed.players.slice(0,2).map(p=>p.id));
  await page.reload();await page.getByRole('heading',{name:'Partner table',exact:true}).waitFor();await expect(page.locator('.pair-slot').nth(0)).toContainText('Ari');
  console.log('PASS desktop drag, keyboard/tap placement, partner save and reload');
  await rosterPlayer('Ari').click();await page.locator('.pair-slot').nth(3).click();
  const second=await context.newPage();await second.goto(base+'/club.html?offline=1#open/queue');await second.locator('[data-action="add-player"]').first().click();await second.getByLabel('Display name',{exact:true}).fill('New arrival');await second.locator('#add-player-form [type="submit"]').click();await expect(second.locator('dialog')).not.toBeVisible();
  await expect(page.getByText('The club changed while you were arranging players.',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'Save partners to queue',exact:true})).toBeDisabled();await expect(page.locator('.pair-slot').nth(3)).toContainText('Ari');
  await page.getByRole('button',{name:'Reload saved lineup',exact:true}).click();await page.getByRole('button',{name:'Discard draft',exact:true}).click();await expect(page.locator('.pair-slot').nth(0)).toContainText('Ari');await second.close();console.log('PASS concurrent updates retain the draft and block stale partner saves');

  const reload=page.getByRole('button',{name:'Reload saved lineup',exact:true});
  const slots=page.locator('.pair-slot');
  async function replaceSavedPlayer(outgoing,incoming){
    const saved=await read();
    const outgoingId=saved.players.find(player=>player.name===outgoing).id;
    const replacementId=saved.players.find(player=>player.name===incoming).id;
    const entryId=saved.open.find(entry=>entry.playerIds.includes(outgoingId)).id;
    const state=dispatch(saved,'substitute-player',{mode:'open',entryId,outgoingId,replacementId});
    // Same-tab writes do not emit a storage event here, so the visible store remains out of date.
    await setFixture(state);
  }
  await rosterPlayer('Ari').click();
  await slots.nth(3).click();
  await replaceSavedPlayer('Ari','Eli');
  await reload.click();
  await page.getByRole('button',{name:'Keep editing',exact:true}).click();
  await expect(slots.nth(3)).toContainText('Ari');
  await expect(slots.filter({hasText:'Eli'})).toHaveCount(0);
  await reload.click();
  await page.getByRole('button',{name:'Discard draft',exact:true}).click();
  await expect(slots.filter({hasText:'Eli'})).toHaveCount(1);
  await expect(slots.filter({hasText:'Ari'})).toHaveCount(0);
  await expect(page.locator('#toast')).toHaveText('Saved lineup reloaded');
  await replaceSavedPlayer('Eli','Fay');
  await reload.click();
  await expect(page.getByRole('button',{name:'Discard draft',exact:true})).toHaveCount(0);
  await expect(slots.filter({hasText:'Fay'})).toHaveCount(1);
  await expect(slots.filter({hasText:'Eli'})).toHaveCount(0);
  console.log('PASS reload reads the latest saved lineup after keeping or discarding a draft');

  await rosterPlayer('New arrival').click();
  await slots.nth(0).click();
  await expect(slots.nth(0)).toContainText('New arrival');
  const snapshot=await page.evaluate(key=>{
    const saved=localStorage.getItem(key);
    localStorage.removeItem(key);
    return saved;
  },OFFLINE_KEY);
  await reload.click();
  const discardSheet=page.locator('dialog');
  const discard=discardSheet.getByRole('button',{name:'Discard draft',exact:true});
  await discard.click();
  await expect(discardSheet.getByRole('alert')).toHaveText('Club not found in this browser.');
  await expect(slots.nth(0)).toContainText('New arrival');
  await page.evaluate(({key,snapshot})=>localStorage.setItem(key,snapshot),{key:OFFLINE_KEY,snapshot});
  await discard.click();
  await expect(slots.nth(0)).not.toContainText('New arrival');
  await expect(slots.filter({hasText:'New arrival'})).toHaveCount(1);
  await expect(page.locator('#toast')).toHaveText('Saved lineup reloaded');
  console.log('PASS failed reload retains the draft and allows retry');

  await page.goto(base+'/club.html?offline=1#tournament/pairing');await page.locator('[data-action="new-event"]').first().click();await page.locator('#event-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();
  s=await read();
  for(const {id} of seed.players)s=dispatch(s,'stage-tournament-player',{eventId:s.tournament.id,playerId:id});
  await setFixture(s);await page.goto(base+'/club.html?offline=1#tournament/pairing');await page.reload();
  await page.getByRole('button',{name:'Add team',exact:true}).click();await page.getByRole('button',{name:'Add team',exact:true}).click();
  for(let i=0;i<8;i++){await rosterPlayer(seed.players[i].name).click();await page.locator('.pair-slot').nth(i).click();}
  await page.getByRole('button',{name:'Bracket preview',exact:true}).click();await expect(page.locator('.pair-bracket-round')).toHaveCount(2);await expect(page.locator('.pair-connectors path')).toHaveCount(2);
  await drag(page.locator('[data-pair-team]').nth(0),page.locator('[data-pair-team]').nth(2));
  await expect(page.locator('.pair-slot').nth(0)).toContainText('Eli');
  await page.screenshot({path:'test-results/pairing-bracket-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'Save lineup',exact:true}).click();await expect(page.getByRole('button',{name:'Save lineup',exact:true})).toBeEnabled();
  s=await read();assert.deepEqual(s.tournament.entrants[0].playerIds,seed.players.slice(4,6).map(p=>p.id));
  await page.goto(base+'/club.html?offline=1#tournament/entries');await page.getByRole('button',{name:'Generate matches',exact:true}).click();await page.locator('.bracket').waitFor();s=await read();assert.deepEqual(s.matches.find(m=>m.mode==='tournament'&&m.label==='W1.1').sides[0].playerIds,seed.players.slice(4,6).map(p=>p.id));
  await page.goto(base+'/club.html?offline=1#tournament/pairing');await page.getByRole('heading',{name:'Tournament teams',exact:true}).waitFor();console.log('PASS bracket team swaps create the expected matches and keep substitution controls available');
  await page.goto(base+'/club.html?offline=1#open/pairing');
  for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`overflow ${width}`);}
  console.log('PASS pairing workspace fits all tested viewport widths');
  assert.deepEqual(errors,[]);
  for(const format of ['double','round','pool','playoffs']){
    const ctx=await browser.newContext();let state=emptyOfflineState();for(let i=0;i<12;i++)state=dispatch(state,'add-player',{name:`Entrant ${i+1}`,skill:'Beginner'});
    state=dispatch(state,'new-tournament',{format,division:'Open doubles',pools:2,qualify:2});state=dispatch(state,'set-tournament-lineup',{eventId:state.tournament.id,rows:Array.from({length:6},(_,i)=>({playerIds:state.players.slice(i*2,i*2+2).map(p=>p.id)}))});
    await ctx.addInitScript(({key,state})=>localStorage.setItem(key,JSON.stringify({state,version:1})),{key:OFFLINE_KEY,state});const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(base+'/club.html?offline=1#tournament/pairing');await p.getByRole('button',{name:'Bracket preview',exact:true}).click();await expect(p.locator('.pair-bracket-match').first()).toBeVisible();
    if(format==='double'){await p.getByRole('button',{name:'Lower',exact:true}).click();await expect(p.locator('.pair-bracket-match').first()).toContainText('L1.1');await p.getByRole('button',{name:'Finals',exact:true}).click();await expect(p.locator('.pair-bracket-match').first()).toContainText('F1.1');}
    await ctx.close();
  }
  assert.deepEqual(errors,[]);console.log('PASS all five tournament formats preview without runtime errors');
  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  let mobileState=seed;
  for(let i=1;i<=24;i++)mobileState=dispatch(mobileState,'add-player',{name:`Guest ${String(i).padStart(2,'0')}`,skill:'Intermediate'});
  mobileState=dispatch(mobileState,'new-tournament',{format:'single',division:'Open doubles'});
  mobileState=dispatch(mobileState,'set-tournament-lineup',{
    eventId:mobileState.tournament.id,
    rows:Array.from({length:4},(_,index)=>({playerIds:seed.players.slice(index*2,index*2+2).map(player=>player.id)}))
  });
  for(const {id} of mobileState.players.slice(seed.players.length)){
    mobileState=dispatch(mobileState,'stage-tournament-player',{eventId:mobileState.tournament.id,playerId:id});
  }
  await mobile.addInitScript(({key,state})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({state,version:1}));
  },{key:OFFLINE_KEY,state:mobileState});
  const phone=await mobile.newPage();failurePage=phone;
  phone.on('pageerror',error=>errors.push(error.message));
  const board=phone.locator('.pairing-workspace');
  const list=board.locator('.pair-player-list');
  const paneButton=name=>board.locator(`[data-pair-page="${name}"]`);
  const phonePlayer=name=>list.locator('.pair-player').filter({has:phone.getByText(name,{exact:true})});
  const boardSlot=board.locator('.pair-slot');
  async function checkPane(name){
    await expect(board).toHaveAttribute('data-pair-mobile-page',name);
    await expect(paneButton(name)).toHaveAttribute('aria-pressed','true');
  }
  await phone.goto(base+'/club.html?offline=1#open/pairing');
  await checkPane('players');
  await expect(paneButton('bracket')).toHaveCount(0);
  await phonePlayer('Ari').tap();
  await checkPane('teams');
  await boardSlot.first().tap();
  await expect(boardSlot.first()).toContainText('Ari');
  await paneButton('players').tap();
  await phonePlayer('Bea').tap();
  await checkPane('teams');
  await boardSlot.nth(1).tap();
  await phone.getByRole('button',{name:'Save partners to queue',exact:true}).tap();
  await expect(board.locator('[data-pair-draft]')).toHaveAttribute('data-dirty','false');
  const readPhone=()=>phone.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  assert.deepEqual((await readPhone()).open[0].playerIds,seed.players.slice(0,2).map(player=>player.id));
  console.log('PASS true touch Open Play partner selection and save');

  await phone.goto(base+'/club.html?offline=1#tournament/pairing');
  await checkPane('players');
  const search=phone.getByRole('searchbox',{name:'Find a player'});
  const unplaced=phone.getByRole('button',{name:'Unplaced',exact:true});
  await search.fill('Guest');
  await unplaced.tap();
  const guest=phonePlayer('Guest 13');
  await guest.scrollIntoViewIfNeeded();
  const rosterTop=await list.evaluate(element=>element.scrollTop);
  assert.ok(rosterTop>0,'The long player list must scroll before testing scroll restoration');
  await guest.tap();
  await checkPane('teams');
  const mobileSelection=board.locator('.pair-mobile-selection');
  await expect(mobileSelection).toContainText('Guest 13');
  await expect(mobileSelection.getByRole('button',{name:'Clear selection'})).toBeVisible();
  await boardSlot.first().tap();
  await expect(boardSlot.first()).toContainText('Guest 13');
  await checkPane('teams');
  await paneButton('players').tap();
  await checkPane('players');
  await expect(search).toHaveValue('Guest');
  await expect(unplaced).toHaveAttribute('aria-pressed','true');
  await expect(guest).toBeHidden();
  await expect.poll(()=>list.evaluate(element=>element.scrollTop)).toBe(rosterTop);
  await paneButton('teams').tap();
  await phone.getByRole('button',{name:'Remove Guest 13 from this slot'}).tap();
  await expect(boardSlot.first()).toHaveAccessibleName(/empty/);
  await paneButton('players').tap();
  await phonePlayer('Guest 14').tap();
  await checkPane('teams');
  await mobileSelection.getByRole('button',{name:'Clear selection'}).tap();
  await expect(mobileSelection.getByRole('button',{name:'Clear selection'})).toBeHidden();
  await expect(boardSlot.first()).toHaveAccessibleName(/empty/);
  await paneButton('players').tap();
  await phonePlayer('Guest 14').tap();
  await checkPane('teams');
  await paneButton('bracket').tap();
  await checkPane('bracket');
  const opening=board.locator('.pair-bracket-match').first();
  await opening.getByRole('button',{name:/player 1, empty/}).tap();
  await expect(opening).toContainText('Guest 14');
  const firstSeed=opening.getByRole('button',{name:/^Team position 1:/});
  await firstSeed.tap();
  await expect(firstSeed).toHaveAttribute('aria-pressed','true');
  const opponent=opening.locator('[data-pair-team]').nth(1);
  const opponentLabel=await opponent.getAttribute('aria-label');
  const opponentPosition=Number(opponentLabel.match(/^Team position (\d+):/)[1]);
  const replacementId=mobileState.players.find(player=>player.name==='Guest 14').id;
  await opponent.tap();
  await expect(opening.locator('.pair-bracket-side').nth(1)).toContainText('Guest 14');
  await phone.screenshot({path:'test-results/pairing-mobile.png',fullPage:true});
  await phone.getByRole('button',{name:'Save lineup',exact:true}).tap();
  await expect(board.locator('[data-pair-draft]')).toHaveAttribute('data-dirty','false');
  const savedTournament=(await readPhone()).tournament;
  assert.deepEqual(savedTournament.entrants[0].playerIds,mobileState.tournament.entrants[opponentPosition-1].playerIds);
  assert.deepEqual(savedTournament.entrants[opponentPosition-1].playerIds,[replacementId,seed.players[1].id]);
  await phone.reload();
  await paneButton('bracket').tap();
  await expect(opening.locator('.pair-bracket-side').nth(1)).toContainText('Guest 14');
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'phone bracket must fit viewport');
  assert.deepEqual(errors,[]);
  await mobile.close();console.log('PASS true touch tournament placement, player-list scroll, clear, bracket seed swap and saved lineup');

  const tablet=await browser.newContext({viewport:{width:1024,height:900},isMobile:true,hasTouch:true});
  await tablet.addInitScript(({key,state})=>localStorage.setItem(key,JSON.stringify({state,version:1})),{key:OFFLINE_KEY,state:seed});
  const tabletPage=await tablet.newPage();failurePage=tabletPage;
  await tabletPage.goto(base+'/club.html?offline=1#open/pairing');
  const grip=tabletPage.locator('.pair-player .pair-grip').nth(1),slot=tabletPage.locator('.pair-slot').nth(1);await grip.scrollIntoViewIfNeeded();const a=await grip.boundingBox(),cdp=await tablet.newCDPSession(tabletPage);
  const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y,id:1,radiusX:2,radiusY:2}]});
  await touch('touchStart',a.x+a.width/2,a.y+a.height/2);await expect(tabletPage.locator('.pair-drag-ghost')).toBeVisible();
  await slot.scrollIntoViewIfNeeded();const b=await slot.boundingBox();await touch('touchMove',b.x+b.width/2,b.y+b.height/2);await touch('touchEnd');
  await expect(slot).toContainText('Bea');await expect(tabletPage.locator('.pair-drag-ghost')).toHaveCount(0);await tablet.close();console.log('PASS wide tablet touch grip drag and drop');
}catch(error){await failurePage.screenshot({path:'test-results/pairing-failure.png',fullPage:true});console.error(error);process.exitCode=1;}finally{await browser.close();}
