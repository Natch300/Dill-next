import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
let fixture = emptyState();
const [firstCourt, secondCourt] = fixture.courts;
const groups = [
  [firstCourt, 'Ari Santos', 'Bea Reyes'],
  [firstCourt, 'Cal Ramos', 'Dee Tan'],
  [firstCourt, 'Eli Rivera'],
  [firstCourt, 'Fay Gomez', 'Gus Lim'],
  [secondCourt, 'Hana Cruz', 'Ian Reyes'],
  [secondCourt, 'Joy Tan', 'Kai Lim'],
];
for (const [court, name, partner] of groups) {
  fixture = dispatch(fixture, 'register-and-join', {
    name, partner, skill: 'Intermediate', mode: 'open', courtId: court.id,
  });
}
fixture.open.forEach((entry, index) => { entry.arrived = Date.now() - 60_000 + index; });
for (const court of [firstCourt, secondCourt]) {
  fixture = dispatch(fixture, 'call-next', { courtId: court.id, scopeOnly: true });
}
const idFor = name => fixture.players.find(player => player.name === name).id;
const entryFor = (state, name) => state.open.find(entry => entry.playerIds.includes(idFor(name)));
const firstMatchId = fixture.courts[0].matchId;
const secondMatchId = fixture.courts[1].matchId;
const entryNames = (state, entry) => entry.playerIds.map(id => state.players.find(player => player.id === id).name);

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
try {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state: fixture });
  const page = await phone.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const load = route => page.goto(`${origin}/club.html?play=1#open/${route}`);
  const readState = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).state, OFFLINE_KEY);
  const court = page.locator(`#court-${firstCourt.id}`);
  const otherCourt = page.locator(`#court-${secondCourt.id}`);
  const sheet = page.locator('dialog');
  const picker = name => sheet.locator('.picker').filter({ has: page.locator(`[name="${name}"]`) });

  async function openDeparture() {
    await court.locator('summary[aria-label="Options for Court 1"]').tap();
    await court.getByRole('button', { name: 'Player left', exact: true }).tap();
    await expect(sheet.getByRole('heading', { name: /^Player left/ })).toBeVisible();
  }

  async function choose(name, label) {
    const field = picker(name);
    await field.locator('.picker-trigger').tap();
    await field.getByRole('option', { name: label }).tap();
  }

  await load('courts');
  await expect(court).toHaveClass(/called/);
  await openDeparture();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(sheet.getByRole('button', { name: 'Remove player and release court' })).toBeDisabled();
  assert(await sheet.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth),
    'Departure dialog fits a 320px phone');
  await choose('playerId', /^Bea Reyes/);
  const replacement = picker('replacementId');
  await replacement.locator('.picker-trigger').tap();
  await expect(replacement.getByRole('option', { name: /^Fay Gomez/ })).toHaveCount(0);
  await expect(replacement.getByRole('option', { name: /^Hana Cruz/ })).toHaveCount(0);
  await replacement.getByRole('option', { name: /^Eli Rivera/ }).tap();
  assert(await sheet.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth),
    'Departure dialog fits with a replacement selected');
  await sheet.getByRole('button', { name: 'Replace player', exact: true }).tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet).not.toBeVisible();
  await expect(court).toHaveClass(/called/);
  await expect(court.locator('.team-row').first()).toContainText('Eli Rivera');
  await expect(court.locator('.team-row').first()).toContainText('Ari Santos');
  await expect(court.getByText('Bea Reyes', { exact: true })).toHaveCount(0);
  let saved = await readState();
  assert.equal(saved.courts[0].matchId, firstMatchId);
  assert.deepEqual(entryNames(saved, entryFor(saved, 'Ari Santos')), ['Ari Santos']);
  assert.equal(entryFor(saved, 'Ari Santos').arrived, entryFor(fixture, 'Ari Santos').arrived);
  assert.equal(entryFor(saved, 'Bea Reyes'), undefined);
  assert.equal(entryFor(saved, 'Eli Rivera').status, 'called');
  assert.equal(entryFor(saved, 'Eli Rivera').arrived, entryFor(fixture, 'Eli Rivera').arrived);
  console.log('PASS replace a departing player before scoring while preserving the remaining partner’s queue place');

  await court.getByRole('button', { name: 'Score game', exact: true }).tap();
  await sheet.getByRole('button', { name: 'Start scoring', exact: true }).tap();
  await sheet.locator('.rally-btn.serving-side').tap();
  await expect(sheet.locator('.rally-btn.serving-side .score-pad-points')).toHaveText('1');
  await sheet.getByRole('button', { name: 'Player left', exact: true }).tap();
  await expect(sheet.getByRole('heading', { name: 'Player left', exact: true })).toBeVisible();
  await expect(sheet.locator('[name="replacementId"]')).toHaveCount(0);
  await expect(sheet.getByText(/live score will be discarded/i)).toBeVisible();
  await choose('playerId', /^Cal Ramos/);
  const live = await readState();
  await sheet.getByRole('button', { name: 'Keep scoring', exact: true }).tap();
  await expect(sheet.locator('.rally-btn.serving-side .score-pad-points')).toHaveText('1');
  assert.deepEqual(await readState(), live);
  await sheet.getByRole('button', { name: 'Close scoring', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await expect(court).toHaveClass(/playing/);
  await openDeparture();
  await choose('playerId', /^Cal Ramos/);
  await sheet.getByRole('button', { name: 'Remove player and release court', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
  await expect(court).toHaveClass(/available/);
  await expect(otherCourt).toHaveClass(/called/);
  saved = await readState();
  const interrupted = saved.matches.find(match => match.id === firstMatchId);
  assert.equal(interrupted.status, 'cancelled');
  assert.equal(interrupted.courtId, null);
  assert.equal(interrupted.result, null);
  assert.equal(entryFor(saved, 'Cal Ramos'), undefined);
  assert.deepEqual(entryNames(saved, entryFor(saved, 'Dee Tan')), ['Dee Tan']);
  assert.deepEqual(saved.matches.find(match => match.id === secondMatchId),
    fixture.matches.find(match => match.id === secondMatchId));
  assert.deepEqual(entryFor(saved, 'Fay Gomez'), entryFor(fixture, 'Fay Gomez'));
  for (const name of ['Ari Santos', 'Dee Tan', 'Eli Rivera']) {
    assert.equal(entryFor(saved, name).status, 'waiting');
    assert.equal(entryFor(saved, name).arrived, entryFor(fixture, name).arrived);
  }

  await load('queue/' + firstCourt.id);
  await page.reload();
  const queue = page.locator('.queue-console');
  for (const name of ['Ari Santos', 'Dee Tan', 'Eli Rivera']) {
    await expect(queue.getByText(name, { exact: true })).toBeVisible();
  }
  for (const name of ['Bea Reyes', 'Cal Ramos']) {
    await expect(queue.getByText(name, { exact: true })).toHaveCount(0);
  }
  await load('courts');
  await court.getByRole('button', { name: 'Call next group', exact: true }).tap();
  await expect(court).toHaveClass(/called/);
  await expect(court.getByText('Bea Reyes', { exact: true })).toHaveCount(0);
  await expect(court.getByText('Cal Ramos', { exact: true })).toHaveCount(0);
  await expect(otherCourt).toHaveClass(/called/);
  assert.deepEqual(errors, []);
  console.log('PASS leave from live scoring, keep the game or release it, then call a new group');
} finally {
  await browser.close();
}
