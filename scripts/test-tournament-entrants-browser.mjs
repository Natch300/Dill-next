import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = new URL(process.env.TEST_ORIGIN || 'http://localhost:5173').origin;
const workspaceUrl = route => `${origin}/club.html?offline=1#${route}`;
const entrantsUrl = workspaceUrl('tournament/entries');
const skill = 'Intermediate';
let fixture = dispatch(emptyState(), 'settings', { openSize: 2 });
const [tournamentCourt, openCourt, waitingCourt] = fixture.courts;
for (const name of ['Ari', 'Bea', 'Cal', 'Dee']) {
  fixture = dispatch(fixture, 'add-player', { name, skill });
}
const players = fixture.players.map(player => player.id);
fixture = dispatch(fixture, 'new-tournament', { name: 'Earlier Cup', division: 'Open singles' });
for (const id of players.slice(0, 2)) {
  fixture = dispatch(fixture, 'register-entrant', { playerIds: [id] });
}
fixture = dispatch(fixture, 'generate-tournament');
fixture = dispatch(fixture, 'save-result', { matchId: fixture.matches[0].id, result: [11, 8] });
fixture = dispatch(fixture, 'new-tournament', {
  name: 'Dill Next Cup', division: 'Open singles', courtIds: [tournamentCourt.id], confirm: true,
});
for (const id of players) {
  fixture = dispatch(fixture, 'register-entrant', { playerIds: [id] });
}
fixture = dispatch(fixture, 'join', { mode: 'tournament', courtId: tournamentCourt.id, playerIds: [players[0]] });
for (const name of ['Eli', 'Fay']) {
  fixture = dispatch(fixture, 'register-and-join', { name, skill, mode: 'open', courtId: openCourt.id });
}
fixture = dispatch(fixture, 'call-next', { courtId: openCourt.id, scopeOnly: true });
fixture = dispatch(fixture, 'join', { mode: 'open', playerIds: [players[2]] });
fixture = dispatch(fixture, 'register-and-join', { name: 'Gus', skill, mode: 'open', courtId: waitingCourt.id });

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
async function checkOffline(state, verify) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const unexpectedRequests = [];
  const errors = [];
  await context.route('**/*', route => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    unexpectedRequests.push(url);
    return route.abort();
  });
  await context.routeWebSocket('**/*', socket => {
    unexpectedRequests.push(socket.url());
    return socket.close();
  });
  await context.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state });
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(entrantsUrl);
    await expect(page.getByRole('heading', { name: 'Entrants 4/24', exact: true })).toBeVisible();
    const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), OFFLINE_KEY);
    await verify(page, read);
    assert.deepEqual(unexpectedRequests, []);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const clearButton = page => page.getByRole('main').getByRole('button', { name: 'Clear entrants', exact: true });
const confirmation = page => page.getByRole('dialog', { name: 'Clear tournament entrants?', exact: true });
const pairingNames = page => page.locator('.pair-player-list .pair-player strong');
async function expectPairingNames(page, route, names) {
  await page.goto(workspaceUrl(route));
  const board = page.locator('.pairing-workspace');
  await expect(board).toBeVisible();
  const roster = board.getByRole('heading', { name: 'Player list', exact: true });
  if (!await roster.isVisible()) await board.getByRole('button', { name: 'Players', exact: true }).tap();
  await expect(roster).toBeVisible();
  if (names.length) await expect(pairingNames(page)).toHaveText(names);
  else await expect(pairingNames(page)).toHaveCount(0);
}
async function addSavedPlayer(page, name) {
  await page.locator('#pair-roster').getByRole('button', { name: 'Add player', exact: true }).tap();
  const sheet = page.getByRole('dialog');
  await sheet.getByText('Use an existing player', { exact: true }).tap();
  await sheet.getByRole('button', { name: /^Club player/ }).tap();
  await sheet.getByRole('option', { name: new RegExp(`^${name}\\b`) }).tap();
  await sheet.getByRole('button', { name: 'Add existing player', exact: true }).tap();
  await expect(sheet).not.toBeVisible();
}
function assertCleared(state) {
  const tournament = state.tournament;
  assert.equal(tournament.id, fixture.tournament.id);
  assert.equal(tournament.status, 'registration');
  assert.deepEqual(tournament.entrants, []);
  assert.deepEqual(tournament.courtIds, fixture.tournament.courtIds);
  for (const key of ['players', 'courtCheckIns', 'open', 'matches', 'events', 'courts']) {
    assert.deepEqual(state[key], fixture[key], `Clearing entrants changed ${key}`);
  }
}

try {
  await checkOffline(fixture, async (page, read) => {
    await expectPairingNames(page, 'tournament/pairing', ['Ari', 'Bea', 'Cal', 'Dee']);
    await pairingNames(page).first().tap();
    await page.locator('.pair-slot').nth(1).tap();
    await expect(page.locator('[data-pair-draft]')).toHaveAttribute('data-dirty', 'true');
    await page.goto(entrantsUrl);
    await clearButton(page).tap();
    const sheet = confirmation(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Keep entrants', exact: true }).tap();
    await expect(sheet).not.toBeVisible();
    assert.deepEqual(await read(), { state: fixture, version: 1 });

    await clearButton(page).tap();
    await sheet.getByRole('button', { name: 'Clear entrants', exact: true }).tap();
    await expect(sheet).not.toBeVisible();
    await expect(page.getByRole('heading', { name: 'Entrants 0/24', exact: true })).toBeVisible();
    assertCleared((await read()).state);

    await expectPairingNames(page, 'tournament/pairing', []);
    await expect(page.locator('.pair-slot.filled')).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Player list', exact: true })).toBeVisible();
    await expect(pairingNames(page)).toHaveCount(0);
    await expectPairingNames(page, 'open/pairing', ['Cal']);
    await expectPairingNames(page, `open/pairing/${waitingCourt.id}`, ['Gus']);

    await expectPairingNames(page, 'open/pairing', ['Cal']);
    await pairingNames(page).first().tap();
    await page.locator('.pair-slot').nth(1).tap();
    await expect(page.locator('[data-pair-draft]')).toHaveAttribute('data-dirty', 'true');
    await page.goto(workspaceUrl('open/queue'));
    await page.getByRole('button', { name: 'Clear queue', exact: true }).tap();
    await page.getByRole('dialog', { name: 'Clear queue?', exact: true })
      .getByRole('button', { name: 'Confirm', exact: true }).tap();
    await expectPairingNames(page, 'open/pairing', []);
    await expect(page.locator('.pair-slot.filled')).toHaveCount(0);
    await expectPairingNames(page, `open/pairing/${waitingCourt.id}`, ['Gus']);
    const { state } = await read();
    assert.deepEqual(state.players, fixture.players);
    assert.deepEqual(state.open, fixture.open.filter(entry => !entry.playerIds.includes(players[2])));

    await expectPairingNames(page, 'open/pairing', []);
    await addSavedPlayer(page, 'Cal');
    await expect(pairingNames(page)).toHaveText(['Cal']);
    assert.deepEqual((await read()).state.players, fixture.players);
  });
  console.log('PASS offline clearing updates both Pairing Boards and preserves players, check-ins, other queues, and prior results');

  await checkOffline(fixture, async (page, read) => {
    await clearButton(page).tap();
    await confirmation(page).getByRole('button', { name: 'Clear entrants', exact: true }).tap();
    await expectPairingNames(page, 'tournament/pairing', []);

    await addSavedPlayer(page, 'Bea');
    await expect(pairingNames(page)).toHaveText(['Bea']);
    await pairingNames(page).first().tap();
    const firstSlot = page.locator('.pair-slot').first();
    await firstSlot.tap();
    await expect(firstSlot).toContainText('Bea');
    await page.getByRole('button', { name: 'Players', exact: true }).tap();

    await page.locator('#pair-roster').getByRole('button', { name: 'Add player', exact: true }).tap();
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Display name', { exact: true }).fill('Hana');
    await sheet.getByRole('button', { name: 'Add to player list', exact: true }).tap();
    await expect(pairingNames(page)).toHaveText(['Bea', 'Hana']);
    await expect(firstSlot).toContainText('Bea');
    await expect(page.getByRole('button', { name: 'Save lineup', exact: true })).toBeEnabled();
    await page.goto(entrantsUrl);
    await expect(page.getByRole('heading', { name: 'Entrants 0/24', exact: true })).toBeVisible();
    await clearButton(page).tap();
    await confirmation(page).getByRole('button', { name: 'Clear entrants', exact: true }).tap();
    await expectPairingNames(page, 'tournament/pairing', []);
    assert.deepEqual((await read()).state.players.map(player => player.name),
      [...fixture.players.map(player => player.name), 'Hana']);
  });
  console.log('PASS tournament Pairing Board uses a dedicated player list and can stage or clear saved and new players');

  const generated = dispatch(fixture, 'generate-tournament');
  await checkOffline(generated, async (page, read) => {
    await clearButton(page).tap();
    const sheet = confirmation(page);
    await expect(sheet).toContainText(/reopens registration/i);
    await sheet.getByRole('button', { name: 'Clear entrants', exact: true }).tap();
    await expect(page.getByRole('heading', { name: 'Entrants 0/24', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate matches', exact: true })).toBeVisible();
    assertCleared((await read()).state);
  });
  console.log('PASS clearing an unplayed bracket discards its matches and reopens registration offline');

  const semifinal = generated.matches.find(match => match.eventId === fixture.tournament.id && match.status === 'ready');
  const scored = dispatch(generated, 'save-result', { matchId: semifinal.id, result: [11, 7] });
  await checkOffline(scored, async (page, read) => {
    await expect(page.getByRole('main').locator('button:enabled').filter({ hasText: /^Clear entrants$/ })).toHaveCount(0);
    assert.deepEqual((await read()).state.matches.find(match => match.id === semifinal.id).result, [11, 7]);
  });
  console.log('PASS clearing entrants is unavailable after scoring a tournament game');
} finally {
  await browser.close();
}
