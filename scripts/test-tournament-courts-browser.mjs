import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
let fixture = emptyState();
const [firstCourt, secondCourt, thirdCourt] = fixture.courts;
for (const name of ['Ari', 'Bea', 'Cal', 'Dee']) {
  fixture = dispatch(fixture, 'register-and-join', {
    name, skill: 'Intermediate', mode: 'open', courtId: secondCourt.id,
  });
}
for (const name of ['Eli', 'Fay', 'Gus', 'Han']) {
  fixture = dispatch(fixture, 'add-player', { name, skill: 'Intermediate' });
}
fixture = dispatch(fixture, 'new-tournament', {
  name: 'Court Reservation Cup', format: 'single', division: 'Open doubles',
});
const eventId = fixture.tournament.id;
fixture = dispatch(fixture, 'set-tournament-lineup', {
  eventId,
  rows: [
    { name: 'Eli and Fay', playerIds: fixture.players.slice(4, 6).map(player => player.id) },
    { name: 'Gus and Han', playerIds: fixture.players.slice(6, 8).map(player => player.id) },
  ],
});

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state: fixture });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const go = route => page.goto(new URL('/club.html?play=1#' + route, origin).href);
  const sheet = page.locator('dialog');
  const firstCard = page.locator('#court-' + firstCourt.id);
  const secondCard = page.locator('#court-' + secondCourt.id);
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).state, OFFLINE_KEY);
  const checkInQr = (card, name) => card.getByRole('button', { name: 'Check-in QR for ' + name, exact: true });

  await go('tournament/courts');
  await page.getByRole('button', { name: 'Tournament courts', exact: true }).tap();
  await sheet.getByRole('radio', { name: 'Reserve selected courts', exact: true }).check();
  for (const court of [firstCourt, secondCourt, thirdCourt]) {
    const choice = sheet.getByRole('checkbox', { name: court.name, exact: true });
    if (court === firstCourt) await choice.check();
    else if (await choice.isEnabled()) await choice.uncheck();
  }
  await sheet.getByRole('button', { name: 'Save court selection', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  assert.deepEqual((await read()).tournament.courtIds, [firstCourt.id]);
  await page.reload();
  await expect(firstCard.getByRole('link', { name: /^Court 1 check-in/ })).toBeVisible();
  await expect(checkInQr(firstCard, 'Court 1')).toBeEnabled();
  await expect(secondCard).toContainText('Open Play only');
  await expect(secondCard.getByRole('link', { name: /^Court 2 check-in/ })).toHaveCount(0);
  await expect(checkInQr(secondCard, 'Court 2')).toHaveCount(0);
  await firstCard.getByRole('link', { name: /^Court 1 check-in/ }).tap();
  const courtOptions = page.locator('#court-queue-select option');
  await expect(courtOptions.filter({ hasText: 'Court 1' })).toHaveCount(1);
  await expect(courtOptions.filter({ hasText: 'Court 2' })).toHaveCount(0);
  await page.locator('.court-scope-actions').getByRole('button', { name: 'Add player', exact: true }).tap();
  await sheet.getByLabel('Display name', { exact: true }).fill('Tournament arrival');
  await sheet.getByRole('button', { name: 'Check in', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await expect(page.getByText('Tournament arrival', { exact: true })).toBeVisible();
  assert.deepEqual((await read()).courtCheckIns.map(entry => entry.courtId), [firstCourt.id]);
  console.log('PASS court reservation persists across reload and limits Tournament player arrivals and QR');

  await go('open/courts');
  await expect(firstCard).toContainText('Tournament only');
  await expect(firstCard.getByRole('button', { name: 'Call next group', exact: true })).toHaveCount(0);
  await expect(firstCard.getByRole('link', { name: /^Court 1 queue/ })).toHaveCount(0);
  await expect(checkInQr(firstCard, 'Court 1')).toHaveCount(0);
  await expect(checkInQr(secondCard, 'Court 2')).toBeEnabled();
  await secondCard.getByRole('button', { name: 'Call next group', exact: true }).tap();
  await expect(secondCard).toHaveClass(/called/);
  await secondCard.getByRole('button', { name: 'Score game', exact: true }).tap();
  await sheet.getByRole('button', { name: 'Start scoring', exact: true }).tap();
  await expect(sheet.getByRole('heading', { name: 'Live scoring', exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: 'Close scoring', exact: true }).tap();
  const openMatchId = (await read()).courts[1].matchId;

  await go('tournament/entries');
  await page.getByRole('button', { name: 'Generate matches', exact: true }).tap();
  await expect(page).toHaveURL(/#tournament\/bracket$/);
  await go('tournament/matches');
  const match = page.locator('.match-card').filter({ hasText: 'Eli and Fay' });
  await match.getByRole('button', { name: 'Assign court', exact: true }).tap();
  await expect(sheet.locator('[name="courtId"]')).toHaveValue(firstCourt.id);
  await sheet.locator('.picker-trigger').tap();
  await expect(sheet.getByRole('option', { name: 'Court 1', exact: true })).toBeVisible();
  await expect(sheet.getByRole('option', { name: 'Court 2', exact: true })).toHaveCount(0);
  await expect(sheet.getByRole('option', { name: 'Court 3', exact: true })).toHaveCount(0);
  await sheet.getByRole('option', { name: 'Court 1', exact: true }).tap();
  await sheet.getByRole('button', { name: 'Assign court', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await match.getByRole('button', { name: 'Live scoring', exact: true }).tap();
  await sheet.getByRole('button', { name: 'Start scoring', exact: true }).tap();
  await expect(sheet.getByRole('heading', { name: 'Live scoring', exact: true })).toBeVisible();
  const saved = await read();
  assert.equal(saved.matches.find(match => match.eventId === eventId).courtId, firstCourt.id);
  assert.equal(saved.matches.find(match => match.id === openMatchId).courtId, secondCourt.id);
  assert.equal(saved.matches.find(match => match.id === openMatchId).status, 'playing');
  assert.equal(saved.courts[0].status, 'playing');
  assert.equal(saved.courts[1].status, 'playing');
  assert.deepEqual(errors, []);
  console.log('PASS Tournament plays on Court 1 while Open Play scores a separate game on Court 2');

  await sheet.getByRole('button', { name: 'Report final score', exact: true }).tap();
  await sheet.locator('[name="a"]').fill('11');
  await sheet.locator('[name="b"]').fill('8');
  await sheet.getByRole('button', { name: 'Save result', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  const finished = await read();
  assert.equal(finished.tournament.status, 'completed');
  assert.equal(finished.courts[0].status, 'available');
  assert.equal(finished.courts[1].matchId, openMatchId);
  await go('open/courts');
  await expect(checkInQr(firstCard, 'Court 1')).toBeEnabled();
  await expect(firstCard.getByRole('link', { name: /^Court 1 queue/ })).toBeVisible();
  await expect(firstCard).not.toContainText('Tournament only');
  console.log('PASS completing the Tournament releases Court 1 back to Open Play');

  const nextContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const newPage = await nextContext.newPage();
  newPage.setDefaultTimeout(10000);
  newPage.on('pageerror', error => errors.push(error.message));
  await newPage.goto(new URL('/club.html?play=1#tournament/matches', origin).href);
  await newPage.locator('[data-action="new-event"]').first().tap();
  const eventForm = newPage.locator('#event-form');
  const mode = eventForm.getByRole('radio', { name: 'Reserve selected courts', exact: true });
  const options = eventForm.locator('details').filter({ has: mode });
  if (await options.count() && !(await mode.isVisible())) await options.locator('summary').tap();
  await mode.check();
  await eventForm.getByRole('checkbox', { name: 'Court 3', exact: true }).check();
  await eventForm.getByRole('checkbox', { name: 'Court 1', exact: true }).uncheck();
  await eventForm.getByRole('checkbox', { name: 'Court 2', exact: true }).uncheck();
  await eventForm.getByRole('button', { name: 'Create event', exact: true }).tap();
  await expect(eventForm).not.toBeVisible();
  const newSession = await newPage.evaluate(key => JSON.parse(localStorage.getItem(key)).state, OFFLINE_KEY);
  assert.deepEqual(newSession.tournament.courtIds, [newSession.courts[2].id]);
  assert.deepEqual(errors, []);
  console.log('PASS organizers can reserve courts while creating a Tournament on a phone');
} finally {
  await browser.close();
}
