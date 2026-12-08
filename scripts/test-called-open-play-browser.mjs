import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
const fixture = emptyState();
const [firstCourt, secondCourt] = fixture.courts;
let state = fixture;
for (const [name, partner] of [['Ari Santos', 'Bea Reyes'], ['Cal Ramos', 'Dee Tan']]) {
  state = dispatch(state, 'register-and-join', {
    name, partner, skill: 'Intermediate', mode: 'open', courtId: firstCourt.id
  });
}
state = dispatch(state, 'call-next', { courtId: firstCourt.id, scopeOnly: true });
const calledMatchId = state.courts[0].matchId;
const readyPlayer = state.players.find(player => player.name === 'Cal Ramos');
state = dispatch(state, 'ready', {
  id: state.open.find(entry => entry.playerIds.includes(readyPlayer.id)).id,
  playerId: readyPlayer.id
});
for (const [name, partner, courtId] of [
  ['Going Home', undefined, firstCourt.id],
  ['Waiting Partner', 'Leaving Partner', firstCourt.id],
  ['Paused Player', undefined, firstCourt.id],
  ['Other Court Player', undefined, secondCourt.id]
]) {
  state = dispatch(state, 'register-and-join', {
    name, partner, skill: 'Intermediate', mode: 'open', courtId
  });
}
state = dispatch(state, 'queue-action', {
  id: state.open.find(entry => entry.name === 'Paused Player').id,
  action: 'pause', mode: 'open'
});

try {
  const phone = await browser.newContext({ viewport:{width:390, height:844}, isMobile:true, hasTouch:true });
  await phone.addInitScript(({key, state}) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({state,version:1}));
  }, { key:OFFLINE_KEY, state });
  const page = await phone.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const go = route => page.goto(`${origin}/club.html?play=1#open/${route}`);
  const court = page.locator(`#court-${firstCourt.id}`);
  const queue = page.locator('.queue-console');
  const sheet = page.locator('dialog');
  const edit = court.getByRole('button',{name:'Edit teams',exact:true});
  const clear = queue.getByRole('button',{name:'Clear queue',exact:true});
  const readState = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  const idFor = name => state.players.find(player => player.name === name).id;
  const playerNames = (saved,side) => side.playerIds.map(id => saved.players.find(player => player.id === id).name);
  const rowFor = name => queue.locator('.queue-row').filter({hasText:name});

  async function choose(name, text) {
    const picker = sheet.locator('.picker').filter({has:page.locator(`[name="${name}"]`)});
    await picker.locator('.picker-trigger').tap();
    await picker.getByRole('option',{name:text}).tap();
  }

  await go('courts');
  await expect(court).toHaveClass(/called/);
  await edit.tap();
  await expect(sheet.getByRole('heading',{name:'Edit called lineup'})).toBeVisible();
  await page.setViewportSize({width:320,height:568});
  assert(await sheet.evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),'Lineup editor fits a 320px phone');
  await mkdir('test-results',{recursive:true});
  await page.screenshot({path:'test-results/called-open-play-lineup-phone.png'});
  await page.setViewportSize({width:390,height:844});
  await choose('side0player1',/^Cal Ramos/);
  await expect(sheet.locator('[name="side1player0"]')).toHaveValue(idFor('Bea Reyes'));
  await sheet.getByRole('button',{name:'Swap sides',exact:true}).tap();
  await expect(sheet.locator('[name="side0player0"]')).toHaveValue(idFor('Bea Reyes'));
  await expect(sheet.locator('[name="side1player1"]')).toHaveValue(idFor('Cal Ramos'));
  await choose('serving',/^Side B/);
  await sheet.getByRole('button',{name:'Save lineup',exact:true}).tap();
  await expect(sheet).not.toBeVisible();
  await expect(court.locator('.team-row').first()).toContainText('Bea Reyes');
  await expect(court.locator('.team-row').last()).toContainText('Cal Ramos');
  let saved = await readState();
  const lineup = saved.matches.find(game => game.id === calledMatchId);
  assert.deepEqual(lineup.sides.map(side => playerNames(saved,side)), [
    ['Bea Reyes','Dee Tan'], ['Ari Santos','Cal Ramos']
  ]);
  assert.equal(lineup.status,'called');
  assert.equal(lineup.firstServingSide,1);
  assert(saved.open.find(entry => entry.playerIds.includes(readyPlayer.id)).readyIds.includes(readyPlayer.id));

  await go('queue/'+firstCourt.id);
  const leavingSolo = rowFor('Going Home');
  await leavingSolo.locator('summary').tap();
  await leavingSolo.getByRole('button',{name:'Remove from queue',exact:true}).tap();
  await expect(leavingSolo).toHaveCount(0);
  const leavingPair = rowFor('Leaving Partner');
  await leavingPair.locator('summary').tap();
  await leavingPair.getByRole('button',{name:'Remove a player',exact:true}).tap();
  await expect(sheet.getByRole('heading',{name:'Remove a player from the queue'})).toBeVisible();
  await choose('playerId','Leaving Partner');
  await sheet.getByRole('button',{name:'Remove player',exact:true}).tap();
  await expect(rowFor('Waiting Partner')).toBeVisible();
  await expect(leavingPair).toHaveCount(0);
  await expect(rowFor('Paused Player')).toBeVisible();
  await clear.tap();
  await expect(sheet.getByRole('heading',{name:/Clear.*queue/i})).toBeVisible();
  await sheet.getByRole('button',{name:'Confirm',exact:true}).tap();
  await expect(sheet).not.toBeVisible();
  await expect(rowFor('Waiting Partner')).toHaveCount(0);
  await expect(rowFor('Paused Player')).toHaveCount(0);
  saved = await readState();
  assert.equal(saved.open.filter(entry => entry.courtId === firstCourt.id && ['waiting','paused'].includes(entry.status)).length,0);
  assert.equal(saved.open.find(entry => entry.courtId === secondCourt.id).name,'Other Court Player');
  assert.equal(saved.courts[0].matchId, calledMatchId);
  assert(saved.players.some(player => player.name === 'Going Home'));
  console.log('PASS remove a solo or one partner, and clear only the chosen court’s waiting and paused queue');

  await go('courts');
  await page.reload();
  await expect(court.locator('.team-row').first()).toContainText('Bea Reyes');
  await court.getByRole('button',{name:'Score game',exact:true}).tap();
  await expect(sheet.locator('[name="serving"]')).toHaveValue('1');
  await sheet.getByRole('button',{name:'Start scoring',exact:true}).tap();
  await expect(sheet.locator('.rally-btn.serving-side')).toContainText('Ari Santos');
  await sheet.getByRole('button',{name:'Close scoring'}).tap();
  await expect(edit).toHaveCount(0);
  await go('queue/'+firstCourt.id);
  await expect(queue.getByRole('heading',{name:'Court 1 queue'})).toBeVisible();
  await queue.locator('.court-scope-actions').getByRole('button',{name:'Add player',exact:true}).tap();
  await sheet.getByLabel('Display name',{exact:true}).fill('Last Waiting Player');
  await sheet.getByRole('button',{name:'Check in',exact:true}).tap();
  await expect(rowFor('Last Waiting Player')).toBeVisible();
  await clear.tap();
  await sheet.getByRole('button',{name:'Confirm',exact:true}).tap();
  await expect(rowFor('Last Waiting Player')).toHaveCount(0);
  saved = await readState();
  assert.equal(saved.matches.find(game => game.id === calledMatchId).scoring.serving,1);
  assert.equal(saved.courts[0].matchId,calledMatchId);
  console.log('PASS edit called partners and first serve on mobile, reload, and lock the lineup after scoring starts');
  await phone.close();

  const rotation = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  let rotationState = emptyState();
  const rotationCourtId = rotationState.courts[0].id;
  const organizerTime = Date.now();
  for (let i = 1; i <= 8; i++) {
    rotationState = dispatch(rotationState, 'register-and-join', {
      name:`Rotation Player ${i}`, skill:'Intermediate', mode:'open', courtId:rotationCourtId
    });
    // Server-timed QR check-ins can be ahead of the organizer device clock.
    rotationState.open.at(-1).arrived = organizerTime + (i <= 4 ? -5000 : 5000) + i;
  }
  const firstGroup = rotationState.open.slice(0,4).map(entry => entry.name);
  const waitingGroup = rotationState.open.slice(4).map(entry => entry.name);
  await rotation.addInitScript(({key,state}) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({state,version:1}));
  },{key:OFFLINE_KEY,state:rotationState});
  const rotationPage = await rotation.newPage();
  rotationPage.on('pageerror',error => errors.push(error.message));
  await rotationPage.clock.setFixedTime(organizerTime);
  await rotationPage.goto(`${origin}/club.html?play=1#open/courts`);
  const rotationCourt = rotationPage.locator(`#court-${rotationCourtId}`);
  const callNext = rotationCourt.getByRole('button',{name:'Call next group',exact:true});
  const rotationSheet = rotationPage.locator('dialog');
  await callNext.tap();
  await expect(rotationCourt).toHaveClass(/called/);
  for (const name of firstGroup) await expect(rotationCourt).toContainText(name);
  await rotationCourt.getByRole('button',{name:'Score game',exact:true}).tap();
  await rotationSheet.getByRole('button',{name:'Start scoring',exact:true}).tap();
  for (let i = 0; i < 11; i++) await rotationSheet.locator('.rally-btn.serving-side').tap();
  await rotationSheet.getByRole('button',{name:'Save result',exact:true}).tap();
  await expect(rotationSheet).not.toBeVisible();
  await expect(rotationCourt).toHaveClass(/available/);
  await callNext.tap();
  await expect(rotationCourt).toHaveClass(/called/);
  for (const name of waitingGroup) await expect(rotationCourt).toContainText(name,{timeout:3000});
  const rotated = await rotationPage.evaluate(key => JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  assert.deepEqual(rotated.open.filter(entry => entry.status === 'waiting').map(entry => entry.name),firstGroup);
  console.log('PASS finishing live scoring calls the waiting group before any players who just finished');
  await rotation.close();

  const latePair = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  let latePairState = emptyState();
  const [pairCourt, otherCourt] = latePairState.courts;
  for (const [court, participants] of [[pairCourt,['Inez','Jay','Kai','Luz']],[otherCourt,['Mia','Noel','Oli','Paz']]]) {
    for (const name of participants) {
      latePairState = dispatch(latePairState, 'register-and-join', {name,skill:'Intermediate',courtId:court.id});
    }
    latePairState = dispatch(latePairState, 'call-next', {courtId:court.id,scopeOnly:true});
  }
  await latePair.addInitScript(({key,state}) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({state,version:1}));
  },{key:OFFLINE_KEY,state:latePairState});
  const latePairPage = await latePair.newPage();
  latePairPage.on('pageerror',error => errors.push(error.message));
  const goLatePair = tab => latePairPage.goto(`${origin}/club.html?play=1#open/${tab}`);
  const latePairSheet = latePairPage.locator('dialog');
  const pairQueue = latePairPage.locator('.queue-console');
  const pairCourtCard = latePairPage.locator(`#court-${pairCourt.id}`);
  const otherCourtCard = latePairPage.locator(`#court-${otherCourt.id}`);

  await goLatePair('queue/'+pairCourt.id);
  await pairQueue.locator('.court-scope-actions').getByRole('button',{name:'Add player',exact:true}).tap();
  await latePairSheet.getByLabel('Display name',{exact:true}).fill('Quin');
  await latePairSheet.getByLabel(/Partner.s name/).fill('Rae');
  await latePairSheet.getByRole('button',{name:'Check in',exact:true}).tap();
  await expect(pairQueue.getByText('Quin & Rae',{exact:true})).toBeVisible();
  const pairingHint = /next stack.+Call selected group.+two volunteers.+Pair vs\. pair/;
  await expect(pairQueue.locator('.queue-call-status')).toHaveText(pairingHint);
  await expect(pairQueue.getByRole('button',{name:'Call next',exact:true})).toBeDisabled();

  await goLatePair('courts');
  const upNext = latePairPage.locator('.queue-panel');
  await expect(upNext).toContainText('Quin & Rae');
  await expect(upNext.locator('.next-group p')).toHaveText(pairingHint);
  await expect(upNext.getByText('2 waiting',{exact:true})).toBeVisible();
  await expect(upNext.getByRole('link',{name:/View full queue/})).toHaveAttribute('href','#open/queue/'+pairCourt.id);
  await expect(latePairPage.locator('.court-quick-actions').getByRole('button',{name:'Call next group',exact:true})).toBeDisabled();
  await expect(pairCourtCard).toHaveClass(/called/);
  await expect(otherCourtCard).toHaveClass(/called/);

  await pairCourtCard.getByLabel(`Options for ${pairCourt.name}`).tap();
  await pairCourtCard.getByRole('button',{name:'Finish without score',exact:true}).tap();
  await latePairSheet.getByRole('button',{name:'Confirm',exact:true}).tap();
  await expect(pairCourtCard).toHaveClass(/available/);
  await goLatePair('queue/'+pairCourt.id);
  for (const name of ['Quin & Rae','Inez','Jay']) {
    await pairQueue.getByRole('checkbox',{name:`Select ${name}`,exact:true}).check();
  }
  await pairQueue.getByRole('button',{name:'Call selected group',exact:true}).tap();
  await expect(pairCourtCard.getByRole('group',{name:'Side 1',exact:true}).locator('.team-names strong')).toHaveText(['Quin','Rae']);
  await expect(pairCourtCard.getByRole('group',{name:'Side 2',exact:true}).locator('.team-names strong')).toHaveText(['Inez','Jay']);
  await expect(otherCourtCard.getByRole('group',{name:'Side 1',exact:true}).locator('.team-names strong')).toHaveText(['Mia','Noel']);
  const afterLatePair = await latePairPage.evaluate(key => JSON.parse(localStorage.getItem(key)).state,OFFLINE_KEY);
  assert.equal(afterLatePair.courts[1].matchId,latePairState.courts[1].matchId);
  assert.deepEqual(afterLatePair.open.filter(entry=>entry.status==='waiting').map(entry=>entry.name),['Kai','Luz']);
  assert.deepEqual(errors,[]);
  await latePair.close();
  console.log('PASS a late pair sees its options and can play with two selected players from the next stack');
} finally {
  await browser.close();
}
