import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
const courtUrl = route => `${origin}/club.html?play=1#${route}`;
let seed = emptyState();
const tournamentTeams = ['Midnight Flyers', 'Lime Lights', 'Blue Comets', 'Copper Crew'];
for (const [index, team] of tournamentTeams.entries()) {
  seed = dispatch(seed, 'add-player', { name: `Player ${index + 1} of ${team}`, skill: 'Intermediate' });
}
seed = dispatch(seed, 'new-tournament', {
  name: 'Center Court Cup', format: 'single', division: 'Open singles',
  semifinalTarget: 11, finalTarget: 15, thirdPlaceTarget: 9, playForThird: true,
});
for (const [index, name] of tournamentTeams.entries()) {
  seed = dispatch(seed, 'register-entrant', { name, playerIds: [seed.players[index].id] });
}
seed = dispatch(seed, 'generate-tournament');
for (const match of seed.matches.filter(match => match.round === 1 && !match.thirdPlace)) {
  seed = dispatch(seed, 'save-result', { matchId: match.id, result: [11, 4] });
}
const third = seed.matches.find(match => match.thirdPlace);
seed = dispatch(seed, 'save-result', { matchId: third.id, result: [6, 9] });
const final = seed.matches.find(match => match.round === 2 && !match.thirdPlace);
assert.equal(final.status, 'ready');
const expectedPlaces = [
  ['Champion', final.sides[0].name],
  ['Runner-up', final.sides[1].name],
  ['Third place', third.sides[1].name],
];

// Keep an unrelated Open Play game in progress to verify the display still includes its court.
const courtId = seed.courts[1].id;
for (const name of ['Kai Lane', 'Mira Park', 'Ren Cole', 'Jules Rey']) {
  seed = dispatch(seed, 'register-and-join', { name, skill: 'Beginner', mode: 'open', courtId });
}
seed = dispatch(seed, 'call-next', { courtId, scopeOnly: true });
const openMatchId = seed.courts[1].matchId;
seed = dispatch(seed, 'start-score', { matchId: openMatchId });

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
try {
  await mkdir('test-results', { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state: seed });
  const organizer = await context.newPage();
  const display = await context.newPage();
  for (const page of [organizer, display]) page.on('pageerror', error => errors.push(error.message));
  const winners = organizer.getByRole('link', { name: 'Winners', exact: true });
  const organizerPodium = organizer.getByRole('region', { name: 'Tournament podium', exact: true });
  const displayPodium = display.getByRole('region', { name: 'Tournament podium', exact: true });

  await organizer.goto(courtUrl('tournament/matches'));
  await winners.click();
  await expect(organizer).toHaveURL(/#tournament\/winners$/);
  await expect(winners).toHaveAttribute('aria-current', 'page');
  await expect(organizer.getByRole('heading', { name: 'Winners', exact: true })).toBeVisible();
  await expect(organizer.getByRole('heading', { name: 'Results pending', exact: true })).toBeVisible();
  await expect(organizerPodium).toHaveCount(0);
  await display.goto(courtUrl('display/courts'));
  await expect(display.locator(`#court-${courtId}`)).toContainText('Kai Lane');
  await expect(displayPodium).toHaveCount(0);
  console.log('PASS Winners opens before completion without showing unfinished placements');

  await organizer.getByRole('link', { name: 'Matches', exact: true }).click();
  const finalCard = organizer.locator(`[data-match="${final.id}"]`);
  await finalCard.getByRole('button', { name: 'Report final score', exact: true }).click();
  const report = organizer.locator('#report-form');
  await report.locator('[name="a"]').fill('15');
  await report.locator('[name="b"]').fill('12');
  await report.getByRole('button', { name: 'Save result', exact: true }).click();
  await expect(organizer.locator('dialog')).not.toBeVisible();
  await winners.click();

  // The display was already open and should update when the organizer saves.
  for (const podium of [organizerPodium, displayPodium]) {
    await expect(podium).toBeVisible();
    for (const [index, [place, name]] of expectedPlaces.entries()) {
      const card = podium.locator(index === 0 ? '.podium-champion' : `.podium-place-${index + 1}`);
      await expect(card.locator('.podium-placement')).toHaveText(`${index + 1} ${place}`);
      await expect(card.getByText(name, { exact: true })).toBeVisible();
    }
  }
  await expect(display.locator(`#court-${courtId}`)).toHaveClass(/playing/);
  await expect(display.getByRole('heading', { name: 'Courts', exact: true })).toBeVisible();
  await displayPodium.screenshot({ path: 'test-results/winners-display.png', animations: 'disabled' });
  console.log('PASS saving the final publishes the podium on Winners and the open Court Display');

  await organizer.setViewportSize({ width: 320, height: 640 });
  await organizer.emulateMedia({ reducedMotion: 'reduce' });
  await organizer.reload();
  await expect(organizerPodium).toBeVisible();
  for (const [, name] of expectedPlaces) await expect(organizerPodium.getByText(name, { exact: true })).toBeVisible();
  assert(await organizer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert(await organizerPodium.evaluate(podium => podium.getAnimations({ subtree: true }).every(animation => animation.playState !== 'running')));
  await organizerPodium.screenshot({ path: 'test-results/winners-phone.png', animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.log('PASS Winners stays readable after reload on a 320px phone with reduced motion');
} finally {
  await browser.close();
}
