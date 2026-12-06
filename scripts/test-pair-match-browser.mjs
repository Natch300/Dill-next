import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { courtPlayerIds } from '../js/court-queues.js';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
let fixture = emptyState();
const [first, second] = fixture.courts;
const roster = [
  ['Ari Santos', 'Bea Reyes', first.id],
  ['Cal Ramos', '', null],
  ['First Waiting', '', first.id],
  ['Eli Gomez', '', second.id],
  ['Fay Tan', '', second.id],
  ['Gus Lim', '', second.id],
  ['Hana Cruz', '', second.id],
];
for (const [name, partner, courtId] of roster) {
  fixture = dispatch(fixture, 'register-and-join', {
    name, partner, skill: 'Intermediate', mode: 'open', courtId,
  });
}
fixture.open.forEach((entry, index) => { entry.arrived = Date.now() - 60_000 + index; });
const id = name => fixture.players.find(player => player.name === name).id;
const firstQueueSnapshot = fixture.open.filter(entry => entry.courtId !== second.id);

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state: fixture });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('/club.html?play=1#open/courts', origin).href);
  const court = page.locator('#court-' + first.id);
  const otherCourt = page.locator('#court-' + second.id);
  const sheet = page.locator('dialog');
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).state, OFFLINE_KEY);

  async function choose(name, player) {
    const picker = sheet.locator('.picker').filter({ has: page.locator(`[name="${name}"]`) });
    const option = picker.getByRole('option', { name: new RegExp('^' + player + '\\b') });
    await picker.locator('.picker-trigger').tap();
    await expect(picker.getByRole('option', { name: /^Eli Gomez/ })).toHaveCount(0);
    await option.tap();
  }

  await court.getByRole('button', { name: 'Pair vs. pair', exact: true }).tap();
  await expect(sheet).toBeVisible();
  assert.equal(await sheet.evaluate(el => el.scrollWidth > el.clientWidth), false);
  await choose('side0player0', 'Ari Santos');
  await choose('side0player1', 'Bea Reyes');
  await choose('side1player0', 'Cal Ramos');
  await choose('side1player1', 'Add a walk-in');
  await sheet.locator('[name="side1player1Name"]').fill('Dee Rivera');
  await sheet.getByRole('button', { name: 'Book court', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await expect(court.locator('.team-row').first()).toContainText('Ari Santos');
  await expect(court.locator('.team-row').first()).toContainText('Bea Reyes');
  await expect(court.locator('.team-row').last()).toContainText('Cal Ramos');
  await expect(court.locator('.team-row').last()).toContainText('Dee Rivera');
  let saved = await read();
  const booking = saved.matches.find(game => game.courtId === first.id);
  const walkIn = saved.players.find(player => player.name === 'Dee Rivera');
  const sides = [[id('Ari Santos'), id('Bea Reyes')], [id('Cal Ramos'), walkIn.id]];
  assert.deepEqual(booking.sides.map(side => side.playerIds), sides);
  assert.equal(booking.mode, 'open');
  assert.equal(booking.directPairing, true);
  assert.equal(saved.open.length, fixture.open.length);
  assert.equal(courtPlayerIds(saved, 'open', first.id).size, 5);
  assert.equal(saved.open.find(entry => entry.playerIds.includes(id('Cal Ramos'))).courtId ?? null, null);
  assert(!saved.open.some(entry => entry.playerIds.includes(walkIn.id)));
  console.log('PASS book pairs and a walk-in by touch, keeping other-court players out and counting capacity');

  await otherCourt.getByRole('button', { name: 'Call next group', exact: true }).tap();
  await expect(otherCourt).toHaveClass(/called/);
  await court.getByRole('button', { name: 'Score game', exact: true }).tap();
  await sheet.getByRole('button', { name: 'Start scoring', exact: true }).tap();
  await expect(sheet.getByRole('heading', { name: 'Live scoring', exact: true })).toBeVisible();
  const score = sheet.locator('.rally-btn').first().locator('.score-pad-points');
  await sheet.locator('.rally-btn.serving-side').tap();
  await expect(score).toHaveText('1');
  await sheet.getByRole('button', { name: 'Undo rally', exact: true }).tap();
  await expect(score).toHaveText('0');
  for (let i = 0; i < 11; i++) await sheet.locator('.rally-btn.serving-side').tap();
  await sheet.getByRole('button', { name: 'Save result', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await expect(court).toHaveClass(/available/);
  await expect(otherCourt).toHaveClass(/called/);
  saved = await read();
  assert.deepEqual(saved.matches.find(game => game.id === booking.id).result, [11, 0]);
  assert.deepEqual(saved.open.filter(entry => entry.courtId !== second.id), firstQueueSnapshot);
  assert.equal(courtPlayerIds(saved, 'open', first.id).size, 3);
  assert.equal(courtPlayerIds(saved, 'open', second.id).size, 4);
  assert.deepEqual(errors, []);
  console.log('PASS score and finish the booked game while a separate court calls players, preserving queue places');
} finally {
  await browser.close();
}
