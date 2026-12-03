import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {emptyOfflineState,OFFLINE_KEY} from '../js/offline-state.js';
import {dispatch} from '../js/engine.js';
await mkdir('test-results',{recursive:true});
let seed=emptyOfflineState();for(let i=1;i<=14;i++)seed=dispatch(seed,'add-player',{name:'Player '+i,skill:'Intermediate'});
seed=dispatch(seed,'new-tournament',{format:'pool',division:'Open doubles',pools:2,qualify:2,earlyTarget:11,semifinalTarget:15,finalTarget:21});
seed=dispatch(seed,'set-tournament-lineup',{eventId:seed.tournament.id,rows:Array.from({length:6},(_,i)=>({playerIds:seed.players.slice(i*2,i*2+2).map(p=>p.id)}))});seed=dispatch(seed,'generate-tournament');
const last=seed.matches.at(-1);for(const m of seed.matches.slice(0,-1))seed=dispatch(seed,'save-result',{matchId:m.id,result:[11,0]});
const browser=await chromium.launch({headless:true,channel:'chromium'}),base=process.env.TEST_ORIGIN||'http://localhost:5173',context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
await context.addInitScript(({key,state})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({state,version:1}));},{key:OFFLINE_KEY,state:seed});page.on('pageerror',e=>errors.push(e.message));
const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
const fixture=state=>page.evaluate(({key,state})=>localStorage.setItem(key,JSON.stringify({state,version:10})),{key:OFFLINE_KEY,state});
try{
  await page.goto(base+'/club.html?play=1#tournament/bracket');await page.locator(`[data-match="${last.id}"]`).getByRole('button',{name:'Report final score',exact:true}).click();await page.locator('[name="a"]').fill('11');await page.locator('[name="b"]').fill('0');await page.locator('#report-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();
  await expect(page.getByRole('heading',{name:'Semifinals',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Final',exact:true})).toBeVisible();await expect(page.locator('.bracket .match-card')).toHaveCount(3);await page.reload();await expect(page.getByRole('heading',{name:'Semifinals',exact:true})).toBeVisible();
  let state=await read(),original=structuredClone(state.matches.filter(m=>m.status==='final')),team=state.matches.find(m=>m.section==='Playoffs'&&m.round===1).sides[0];console.log('PASS last pool score shows seeded semifinals and final immediately and after reload');
  await page.goto(base+'/club.html?play=1#tournament/pairing');await page.getByRole('heading',{name:'Tournament teams',exact:true}).waitFor();await page.locator(`[data-action="substitute"][data-id="${team.id}"]`).click();await page.getByLabel('New substitute name',{exact:true}).fill('Replacement Riley');await page.getByRole('button',{name:'Save substitute',exact:true}).click();await expect(page.locator('dialog')).not.toBeVisible();await expect(page.locator('.substitute-teams')).toContainText('Replacement Riley');
  state=await read();assert.deepEqual(state.matches.filter(m=>m.status==='final'),original);const incoming=state.players.find(p=>p.name==='Replacement Riley').id;assert(state.tournament.entrants.find(e=>e.id===team.id).playerIds.includes(incoming));
  await page.goto(base+'/club.html?play=1#tournament/bracket');await expect(page.locator('.bracket')).toContainText('Replacement Riley');await page.screenshot({path:'test-results/pool-playoffs-substitute.png',fullPage:true});console.log('PASS generated tournament teams accept new substitutes while preserving completed pool results');
  // Existing already-finished pools get a repair action; it does not rerun or reset pool games.
  state.matches=state.matches.filter(m=>m.section!=='Playoffs');state.tournament.qualifiers=[];await fixture(state);await page.reload();await page.getByRole('button',{name:'Create playoff bracket',exact:true}).click();await page.locator('#advance-playoffs-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();await expect(page.getByRole('heading',{name:'Semifinals',exact:true})).toBeVisible();assert.deepEqual((await read()).matches.filter(m=>m.status==='final'),original);console.log('PASS existing completed pool events can create missing playoffs without losing results');
  await page.goto(base+'/club.html?play=1#tournament/entries');await page.setViewportSize({width:390,height:844});await expect(page.locator('[data-action="substitute"]').first()).toBeVisible();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:'test-results/substitute-mobile.png',fullPage:true});
  let local=emptyOfflineState();for(const name of ['Original','Partner','Existing substitute'])local=dispatch(local,'add-player',{name,skill:'Intermediate'});
  local=dispatch(local,'join',{playerIds:local.players.slice(0,2).map(p=>p.id)});
  await fixture(local);await page.goto(base+'/club.html?play=1#open/queue');await page.reload();
  await page.locator('.queue-more > summary').first().click();
  await page.getByRole('button',{name:'Substitute',exact:true}).first().click();
  const picker=page.locator('.picker').filter({has:page.locator('[name="replacementId"]')});await picker.locator('.picker-trigger').click();await page.keyboard.press('End');await page.keyboard.press('Enter');await expect(page.locator('#new-substitute')).not.toBeVisible();await page.getByRole('button',{name:'Save substitute',exact:true}).click();await expect(page.locator('dialog')).not.toBeVisible();await expect(page.locator('.queue-person')).toContainText('Existing substitute');
  assert.deepEqual(errors,[]);console.log('PASS Open Play substitutions keep the other partner');
}catch(error){await page.screenshot({path:'test-results/substitution-failure.png',fullPage:true});console.error(error);process.exitCode=1;}finally{await browser.close();}
