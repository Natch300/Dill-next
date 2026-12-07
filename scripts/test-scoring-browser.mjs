import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {emptyOfflineState,OFFLINE_KEY} from '../js/offline-state.js';
import {dispatch} from '../js/engine.js';
import {tournamentRules} from '../js/tournament.js';
await mkdir('test-results',{recursive:true});
const browser=await chromium.launch({headless:true,channel:'chromium'}),base=process.env.TEST_ORIGIN||'http://localhost:5173';
const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
let seed=emptyOfflineState();for(let i=1;i<=24;i++)seed=dispatch(seed,'register-and-join',{name:`Player ${String(i).padStart(2,'0')}`,skill:'Intermediate',mode:'open'});
await context.addInitScript(({key,state})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({state,version:1}));},{key:OFFLINE_KEY,state:seed});
page.on('pageerror',e=>errors.push(e.message));
const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),OFFLINE_KEY);
const setFixture=state=>page.evaluate(({key,state})=>{const old=JSON.parse(localStorage.getItem(key));localStorage.setItem(key,JSON.stringify({state,version:old.version+1}));},{key:OFFLINE_KEY,state});
try{
  await page.goto(base+'/club.html?play=1#open/pairing');const source=page.locator('.pair-player').nth(18),target=page.locator('.pair-slot').first();
  await target.scrollIntoViewIfNeeded();await source.scrollIntoViewIfNeeded();const a=await source.boundingBox();await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(a.x+a.width/2+12,a.y+a.height/2,{steps:5});
  await target.scrollIntoViewIfNeeded();const b=await target.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10});
  const before=await page.evaluate(()=>({list:document.querySelector('.pair-player-list').scrollTop,page:scrollY}));assert(before.list>500);await page.mouse.up();await expect(target).toContainText('Player 19');
  const after=await page.evaluate(()=>({list:document.querySelector('.pair-player-list').scrollTop,page:scrollY}));assert(Math.abs(after.list-before.list)<=1);assert(Math.abs(after.page-before.page)<=1);
  await page.locator('.pair-player').nth(19).click();const listBefore=await page.locator('.pair-player-list').evaluate(el=>el.scrollTop);await page.locator('.pair-slot').nth(1).click();assert.equal(await page.locator('.pair-player-list').evaluate(el=>el.scrollTop),listBefore);console.log('PASS drag and tap retain the scrolled player list and page position');
  await page.goto(base+'/club.html?play=1#tournament/matches');await page.locator('[data-action="new-event"]').first().click();
  await expect(page.getByLabel('Early rounds / pool games',{exact:true})).toHaveValue('11');await expect(page.getByLabel('Semifinals',{exact:true})).toHaveValue('15');await expect(page.getByLabel('Finals',{exact:true})).toHaveValue('21');await page.locator('#event-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();
  let state=(await read()).state;state=dispatch(state,'set-tournament-lineup',{eventId:state.tournament.id,rows:Array.from({length:8},(_,i)=>({playerIds:state.players.slice(i*2,i*2+2).map(p=>p.id)}))});state=dispatch(state,'generate-tournament');await setFixture(state);
  await page.goto(base+'/club.html?play=1#tournament/matches');await page.reload();await page.locator('.match-card.ready').first().getByRole('button',{name:'Live scoring',exact:true}).click();await expect(page.locator('#start-score-form')).toContainText('To 11 points');await page.locator('#start-score-form [type="submit"]').click();await page.locator('.wide-scorer').waitFor();
  assert((await page.locator('.wide-scorer').boundingBox()).width>=1000);assert((await page.locator('.score-pad').first().boundingBox()).height>=240);
  await page.locator('[data-action="rally"][data-side="1"]').click();await expect(page.locator('.score-call>strong')).toHaveText('0\u20130\u20131');await expect(page.locator('[data-action="rally"][data-side="1"]')).toBeFocused();await page.keyboard.press('Enter');await expect(page.locator('.score-pad-points').nth(1)).toHaveText('1');await page.getByRole('button',{name:'Undo rally',exact:false}).click();await expect(page.locator('.score-pad-points').nth(1)).toHaveText('0');
  await page.screenshot({path:'test-results/tournament-scorer-desktop.png'});
  for(const [width,height] of [[320,700],[390,844],[844,390]]){
    await page.setViewportSize({width,height});assert(await page.locator('.wide-scorer').evaluate(el=>el.scrollWidth<=el.clientWidth+1));const box=await page.locator('.rally-buttons').boundingBox();assert(box.y+box.height<=height,`rally controls outside ${width}x${height}`);await page.screenshot({path:`test-results/tournament-scorer-${width}.png`});
  }
  await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'Close scoring',exact:true}).click();await page.getByRole('button',{name:'Scoring settings',exact:true}).click();await page.getByLabel('Early rounds / pool games',{exact:true}).fill('13');await page.getByLabel('Finals',{exact:true}).fill('25');await page.locator('#tournament-scoring-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();
  state=(await read()).state;assert.equal(state.matches.find(m=>m.scoring).scoring.target,11);assert.equal(tournamentRules(state.tournament,state.matches.find(m=>m.status==='ready'),state.matches).target,13);
  await page.getByRole('button',{name:'Scoring settings',exact:true}).click();await page.getByLabel('Early rounds / pool games',{exact:true}).fill('11');await page.getByLabel('Finals',{exact:true}).fill('21');await page.locator('#tournament-scoring-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();console.log('PASS direct live scoring, large responsive controls, keyboard rally/undo and protected active targets');
  state=(await read()).state;
  while(state.matches.some(m=>m.round<3&&['ready','playing'].includes(m.status))){const m=state.matches.find(m=>m.round<3&&['ready','playing'].includes(m.status));state=dispatch(state,'save-result',{matchId:m.id,result:[tournamentRules(state.tournament,m,state.matches).target,0]});}
  await setFixture(state);await page.reload();const final=page.locator('.match-card.ready');await expect(final.locator('.match-target')).toHaveText('To 21 · win by 2');
  await final.getByRole('button',{name:'Live scoring',exact:true}).click();await expect(page.locator('#start-score-form')).toContainText('To 21 points');await page.locator('#start-score-form [type="submit"]').click();await expect(page.locator('.scoring-rule')).toContainText('To 21');await page.locator('.wide-scorer').getByRole('button',{name:'Report final score',exact:true}).click();
  await page.locator('[name="a"]').fill('11');await page.locator('[name="b"]').fill('0');await page.locator('#report-form [type="submit"]').click();await expect(page.locator('#report-form .form-error')).toContainText('21');
  await page.locator('[name="a"]').fill('21');await page.locator('[name="b"]').fill('19');await page.locator('#report-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();state=(await read()).state;assert.deepEqual(state.matches.find(m=>m.round===3).result,[21,19]);assert.deepEqual(errors,[]);console.log('PASS finals use 21 for both live scoring and manual reporting');
  const eventBadge=page.locator('.event-summary').getByText('Completed',{exact:true});
  await expect(eventBadge).toBeVisible();
  assert.equal(state.tournament.status,'completed');
  assert.equal(state.tournament.courtIds,undefined);
  state.tournament.status='active';
  await setFixture(state);
  await page.reload();
  await expect(eventBadge).toBeVisible();
  console.log('PASS a completed shared-court event and an older completed save both show Completed');

  // Start with the same roster and a new event so the option is exercised through the organizer form.
  await setFixture(seed);
  await page.reload();
  await page.locator('[data-action="new-event"]').first().click();
  const thirdPlaceToggle=page.getByRole('checkbox',{name:'Play a third-place match'});
  const thirdPlaceTarget=page.locator('dialog [name="thirdPlaceTarget"]');
  await expect(thirdPlaceToggle).toBeVisible();
  await expect(thirdPlaceToggle).not.toBeChecked();
  await expect(thirdPlaceTarget).toBeHidden();
  const formatPicker=page.locator('#event-form .picker').filter({has:page.locator('[name="format"]')});
  await formatPicker.locator('.picker-trigger').click();
  await formatPicker.getByRole('option',{name:/Round Robin/}).click();
  await expect(thirdPlaceToggle).toBeHidden();
  await expect(thirdPlaceTarget).toBeHidden();
  await formatPicker.locator('.picker-trigger').click();
  await formatPicker.getByRole('option',{name:/Single Elimination/}).click();
  await thirdPlaceToggle.check();
  await thirdPlaceTarget.fill('13');
  await page.locator('#event-form [type="submit"]').click();
  await expect(page.locator('dialog')).not.toBeVisible();
  state=(await read()).state;
  assert.equal(state.tournament.playForThird,true);
  assert.equal(state.tournament.roundTargets.thirdPlace,13);
  await page.getByRole('button',{name:'Scoring settings',exact:true}).click();
  await expect(thirdPlaceToggle).toBeChecked();
  await thirdPlaceToggle.uncheck();
  await page.locator('#tournament-scoring-form [type="submit"]').click();
  await expect(page.locator('dialog')).not.toBeVisible();
  assert.equal((await read()).state.tournament.playForThird,false);
  await page.getByRole('button',{name:'Scoring settings',exact:true}).click();
  await thirdPlaceToggle.check();
  await thirdPlaceTarget.fill('17');
  await page.locator('#tournament-scoring-form [type="submit"]').click();
  await expect(page.locator('dialog')).not.toBeVisible();
  state=(await read()).state;
  state=dispatch(state,'set-tournament-lineup',{
    eventId:state.tournament.id,
    rows:Array.from({length:4},(_,index)=>({playerIds:state.players.slice(index*2,index*2+2).map(player=>player.id)}))
  });
  await setFixture(state);
  await page.goto(base+'/club.html?play=1#tournament/pairing');
  await page.reload();
  const playoffName='Third-place match';
  const bronzeLabel=page.getByText(playoffName,{exact:true});
  await page.getByRole('button',{name:'Bracket preview',exact:true}).click();
  const bronzePreview=page.locator('.pair-bracket-match').filter({has:bronzeLabel});
  await expect(bronzePreview).toContainText('Loser of semifinal W1.1');
  await expect(bronzePreview).toContainText('Loser of semifinal W1.2');

  await page.getByRole('link',{name:'Entrants',exact:true}).click();
  await page.getByRole('button',{name:'Generate matches',exact:true}).click();
  const bronze=page.locator('.bracket .match-card').filter({has:bronzeLabel});
  await expect(bronze).toContainText('Loser of semifinal W1.1');
  await expect(bronze).toContainText('Loser of semifinal W1.2');
  const semifinalLosers=[];
  const reportResult=async(a,b)=>{
    await page.locator('#report-form [name="a"]').fill(String(a));
    await page.locator('#report-form [name="b"]').fill(String(b));
    await page.locator('#report-form [type="submit"]').click();
  };
  for(const [index,result] of [[0,[15,0]],[1,[0,15]]]){
    const label=`W1.${index+1}`;
    const semifinal=page.locator('.bracket .match-card').filter({has:page.getByText(label,{exact:true})});
    const match=(await read()).state.matches.find(game=>game.label===label);
    semifinalLosers.push(match.sides[index===0?1:0]);
    await semifinal.getByRole('button',{name:'Report final score',exact:true}).click();
    await reportResult(...result);
    await expect(page.locator('dialog')).not.toBeVisible();
  }
  for(const loser of semifinalLosers)await expect(bronze).toContainText(loser.name);
  await page.getByRole('button',{name:'Scoring settings',exact:true}).click();
  await expect(thirdPlaceToggle).toBeHidden();
  await expect(thirdPlaceTarget).toHaveValue('17');
  await thirdPlaceTarget.fill('19');
  await page.locator('#tournament-scoring-form [type="submit"]').click();
  await expect(page.locator('dialog')).not.toBeVisible();

  const titleMatch=page.locator('.bracket .match-card').filter({has:page.getByText('W2.1',{exact:true})});
  await expect(titleMatch.locator('.match-target')).toHaveText('To 21 · win by 2');
  await titleMatch.getByRole('button',{name:'Report final score',exact:true}).click();
  await reportResult(21,19);
  await expect(page.locator('dialog')).not.toBeVisible();
  await expect(page.locator('.event-summary').getByText('In progress',{exact:true})).toBeVisible();
  assert.equal((await read()).state.tournament.status,'active');

  await expect(bronze.locator('.match-target')).toHaveText('To 19 · win by 2');
  await bronze.getByRole('button',{name:'Live scoring',exact:true}).click();
  await expect(page.locator('#start-score-form')).toContainText('To 19 points');
  await page.locator('#start-score-form [type="submit"]').click();
  await expect(page.locator('.scoring-rule')).toContainText('To 19');
  await page.locator('.wide-scorer').getByRole('button',{name:'Report final score',exact:true}).click();
  await reportResult(15,17);
  await expect(page.locator('#report-form .form-error')).toContainText('19');
  await reportResult(17,19);
  await expect(page.locator('dialog')).not.toBeVisible();
  await expect(eventBadge).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.getByRole('button',{name:'Next round',exact:true}).click();
  await expect(bronze).toBeVisible();
  await expect(bronze.locator('.bracket-side.won')).toContainText(semifinalLosers[1].name);
  await expect(bronze.locator('.bracket-side.won')).toContainText('Third place');
  const completedState=(await read()).state;
  const bronzeResult=completedState.matches.find(match=>match.thirdPlace);
  assert.equal(completedState.tournament.status,'completed');
  assert.deepEqual(bronzeResult.result,[17,19]);
  assert.equal(bronzeResult.winner,semifinalLosers[1].id);
  assert.deepEqual(errors,[]);
  console.log('PASS third-place scoring uses a separate target and completes the event after the title match');
}catch(error){await page.screenshot({path:'test-results/scoring-flow-failure.png'});console.error(error);process.exitCode=1;}finally{await browser.close();}
