import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { dispatch, emptyState } from '../js/engine.js';
import { OFFLINE_KEY } from '../js/offline-state.js';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
const workspace = new URL('/club.html?play=1#open/courts', origin).href;
const organizerId = '11111111-1111-4111-8111-111111111111';
const staffId = '22222222-2222-4222-8222-222222222222';
const token = 'fixed-staff-scoring-browser-token';
const inactive = 'Scoring link has expired or this game is no longer active';

function session(id) {
  const accessToken = [
    { alg: 'HS256', typ: 'JWT' },
    { sub: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 },
  ].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.test';
  return {
    access_token: accessToken, refresh_token: 'test-refresh-' + id, token_type: 'bearer', expires_in: 3600,
    user: {
      id, aud: 'authenticated', role: 'authenticated', is_anonymous: true, user_metadata: {},
      app_metadata: { provider: 'anonymous' }, created_at: new Date().toISOString(),
    },
  };
}

let fixture = emptyState();
const [firstCourt, secondCourt] = fixture.courts;
const clubId = fixture.session.id;
for (const [court, players] of [[firstCourt, ['Ari', 'Bea', 'Cal', 'Dee']], [secondCourt, ['Erin', 'Finn', 'Gio', 'Hana']]]) {
  for (const name of players) {
    fixture = dispatch(fixture, 'register-and-join', {
      name, skill: 'Intermediate', mode: 'open', courtId: court.id,
    });
  }
}

let shared, staffMatchId, rejectNextRally = false, rejectNextOrganizerRally = false;
let organizerStaleReplies = 0;
const subscriptions = new Set();
const requests = [];
const errors = [];
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const game = id => shared.payload.matches.find(match => match.id === id);
const court = id => shared.payload.courts.find(item => item.id === id);

function publish(payload) {
  shared = { ...shared, payload, version: shared.version + 1 };
  for (const send of subscriptions) send();
}

function scoreView() {
  const match = game(staffMatchId);
  const ids = match.sides.flatMap(side => side.playerIds);
  return {
    court: court(secondCourt.id), match,
    players: shared.payload.players.filter(player => ids.includes(player.id)).map(({ id, name }) => ({ id, name })),
    revision: createHash('sha256').update(JSON.stringify(match)).digest('hex'),
  };
}

async function mockSupabase(context, userId) {
  await context.routeWebSocket('wss://**', socket => {
    let publishRevision;
    socket.onMessage(message => {
      const [joinRef, ref, topic, event, payload] = JSON.parse(message);
      if (event === 'phx_join') {
        const bindings = (payload.config.postgres_changes || []).map((filter, index) => ({ ...filter, id: index + 1 }));
        socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: bindings } }]));
        if (!bindings.length || userId !== organizerId) return;
        publishRevision = () => socket.send(JSON.stringify([joinRef, null, topic, 'postgres_changes', {
          ids: bindings.map(binding => binding.id),
          data: {
            schema: 'public', table: 'club_revisions', type: 'UPDATE',
            columns: [], record: {}, old_record: {}, commit_timestamp: new Date().toISOString(),
          },
        }]));
        subscriptions.add(publishRevision);
      } else if (event === 'heartbeat') {
        socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]));
      }
    });
    socket.onClose(() => subscriptions.delete(publishRevision));
  });

  await context.route('https://*.supabase.co/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const data = request.postDataJSON();
    requests.push({ userId, path });
    const respond = (body, status = 200) => route.fulfill({ status, json: body });
    const fail = (message, status = 400) => respond({ message }, status);

    if (path === '/auth/v1/signup') return respond(session(userId));
    if (path === '/rest/v1/rpc/start_open_play') {
      assert.equal(userId, organizerId);
      shared = { club_id: clubId, version: 1, payload: data.p_payload };
      return respond(shared);
    }
    if (path === '/rest/v1/club_members') {
      assert.equal(userId, organizerId);
      return respond({ role: 'organizer' });
    }
    if (path === '/rest/v1/club_state') {
      assert.equal(userId, organizerId);
      return respond(shared);
    }
    if (path === '/rest/v1/rpc/commit_club') {
      assert.equal(userId, organizerId);
      if (rejectNextOrganizerRally && data.p_action === 'rally') {
        rejectNextOrganizerRally = false;
        const payload = dispatch(shared.payload, 'open-court-scoring', { courtId: secondCourt.id, target: 11 });
        shared = { ...shared, payload, version: shared.version + 1 };
      }
      if (data.p_expected !== shared.version) {
        organizerStaleReplies++;
        return fail('STALE', 409);
      }
      publish(data.p_payload);
      return respond(shared);
    }
    if (path === '/rest/v1/rpc/create_open_score_invite') {
      assert.equal(userId, organizerId);
      assert.equal(data.p_club, clubId);
      assert.equal(data.p_match, court(secondCourt.id).matchId);
      staffMatchId = data.p_match;
      return respond({ token, expires_at: new Date(Date.now() + 7200000).toISOString(), court_id: secondCourt.id, match_id: staffMatchId });
    }
    if (path === '/rest/v1/rpc/read_open_score' || path === '/rest/v1/rpc/score_open_match') {
      assert.equal(userId, staffId);
      if (data.p_token !== token || !game(staffMatchId)?.courtId) return fail(inactive);
      if (path.endsWith('/read_open_score')) return respond(scoreView());
      assert(['start-score', 'rally', 'undo', 'save-result'].includes(data.p_action));
      assert(!('matchId' in data.p_data) && !('courtId' in data.p_data));
      if (rejectNextRally && data.p_action === 'rally') {
        rejectNextRally = false;
        publish(dispatch(shared.payload, 'rally', { matchId: staffMatchId, side: 0 }));
      }
      if (data.p_expected !== scoreView().revision) return fail('STALE_SCORE', 409);
      publish(dispatch(shared.payload, data.p_action, { ...data.p_data, matchId: staffMatchId }));
      return respond(scoreView());
    }
    throw new Error('Unexpected Supabase request ' + path);
  });
}

function trackErrors(page) {
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  return page;
}

async function setCourtTarget(page, courtName, target) {
  await page.getByRole('button', { name: 'Scoring rules for ' + courtName }).click();
  const sheet = page.locator('dialog');
  const picker = sheet.locator('.picker').filter({ has: page.locator('[name="target"]') });
  await picker.locator('.picker-trigger').click();
  await picker.getByRole('option', { name: new RegExp('^' + target + '\\b') }).click();
  await sheet.getByRole('button', { name: 'Save scoring rules', exact: true }).click();
  await expect(sheet).not.toBeVisible();
}

try {
  const host = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await host.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
  }, { key: OFFLINE_KEY, state: fixture });
  await mockSupabase(host, organizerId);
  const organizer = trackErrors(await host.newPage());
  await organizer.goto(workspace);
  await setCourtTarget(organizer, 'Court 1', 15);
  await setCourtTarget(organizer, 'Court 2', 21);
  const organizerCourt = id => organizer.locator('#court-' + id);
  for (const { id } of [firstCourt, secondCourt]) {
    const card = organizerCourt(id);
    await card.getByRole('button', { name: 'Call next group', exact: true }).click();
    await expect(card).toHaveClass(/called/);
  }
  const organizerSheet = organizer.locator('dialog');
  const shareScoringButton = organizerCourt(secondCourt.id).getByRole('button', { name: 'Share scoring link', exact: true });
  const options = organizerCourt(secondCourt.id).getByLabel('Options for Court 2');
  if (!(await shareScoringButton.isVisible()) && await options.isVisible()) await options.click();
  await shareScoringButton.click();
  await organizer.getByRole('button', { name: /Enable (phone check-in|sharing)/i }).click();
  const staffLink = organizerSheet.getByLabel('Staff scoring link');
  const generate = organizerSheet.getByRole('button', { name: /Generate.*(QR|link)/i });
  await expect(staffLink.or(generate).first()).toBeVisible();
  if (await generate.isVisible()) await generate.click();
  await expect(staffLink).toBeVisible();
  const scoreUrl = new URL(await staffLink.inputValue());
  assert.equal(scoreUrl.searchParams.get('score'), token);
  assert.equal(scoreUrl.searchParams.has('invite'), false);
  assert.equal(scoreUrl.searchParams.has('session'), false);
  await expect(organizerSheet.getByRole('img', { name: /scor.*QR|QR.*scor/i })).toHaveAttribute('src', /^data:image\/png;base64,/);
  assert.equal(court(firstCourt.id).openTarget, 15);
  assert.equal(court(secondCourt.id).openTarget, 21);
  await organizer.keyboard.press('Escape');
  await expect(organizerSheet).not.toBeVisible();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await mockSupabase(phone, staffId);
  const staff = trackErrors(await phone.newPage());
  scoreUrl.hash = 'open/queue';
  await staff.goto(scoreUrl.href);
  await expect(staff.getByRole('heading', { name: /Staff scoring/i })).toBeVisible();
  await expect(staff.getByText('Court 2 · Open Play', { exact: true })).toBeVisible();
  await expect(staff.getByText(/To 21 points, win by 2/)).toBeVisible();
  await expect(staff.getByText(/Ari|Bea|Cal|Dee/)).toHaveCount(0);
  await expect(staff.getByRole('link', { name: 'Tournament', exact: true })).toHaveCount(0);
  await expect(staff.getByRole('button', { name: 'Add player', exact: true })).toHaveCount(0);

  await organizerCourt(firstCourt.id).getByRole('button', { name: 'Score game', exact: true }).click();
  await expect(organizerSheet.getByText(/To 15 points, win by 2/)).toBeVisible();
  await organizerSheet.getByRole('button', { name: 'Start scoring', exact: true }).click();
  const organizerMatch = court(firstCourt.id).matchId;
  await staff.getByRole('button', { name: 'Start scoring', exact: true }).tap();
  const staffRally = side => staff.locator('.rally-btn').nth(side);
  await expect(staffRally(0)).toBeVisible();
  assert.equal(game(staffMatchId).scoring.target, 21);
  assert.equal(await staff.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const beforeStale = organizerStaleReplies;
  rejectNextOrganizerRally = true;
  await organizerSheet.locator('.rally-btn.serving-side').click();
  await expect(organizerSheet.locator('.score-pad-points').first()).toHaveText('1');
  assert(organizerStaleReplies > beforeStale);
  assert.equal(court(secondCourt.id).openTarget, 11);
  assert.equal(game(staffMatchId).scoring.target, 21);
  await staffRally(0).tap();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('1');
  await staff.getByRole('button', { name: 'Undo rally', exact: true }).tap();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('0');
  await expect(organizerSheet.locator('.score-pad-points').first()).toHaveText('1');
  assert.deepEqual(game(organizerMatch).scoring.points, [1, 0]);
  console.log('PASS organizer and anonymous staff score different Open Play courts concurrently');

  rejectNextRally = true;
  await staffRally(0).tap();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('1');
  await expect(staff.getByText(/Someone else updated this game/)).toBeVisible();
  await staffRally(0).tap();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('2');
  console.log('PASS staff scoring refreshes a stale game before another rally');

  // Fast-forward through actual side-out rules to test deuce without tapping 40 rallies.
  const rallies = [...Array(18).fill(0), 1, ...Array(20).fill(1), 0, 0];
  publish(rallies.reduce((state, side) => dispatch(state, 'rally', { matchId: staffMatchId, side }), shared.payload));
  assert.deepEqual(game(staffMatchId).scoring.points, [20, 20]);
  await staff.reload();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('20');
  await expect(staffRally(1).locator('.score-pad-points')).toHaveText('20');
  await staffRally(0).tap();
  await expect(staffRally(0).locator('.score-pad-points')).toHaveText('21');
  await expect(staff.getByRole('button', { name: 'Save result', exact: true })).toHaveCount(0);
  await staffRally(0).tap();
  await staff.getByRole('button', { name: 'Save result', exact: true }).tap();
  await expect(staff.getByRole('heading', { name: 'Result saved', exact: true })).toBeVisible();
  assert.deepEqual(game(staffMatchId).result, [22, 20]);
  assert.equal(court(secondCourt.id).status, 'available');
  assert.equal(court(firstCourt.id).matchId, organizerMatch);
  await expect(organizerSheet.locator('.score-pad-points').first()).toHaveText('1');
  await staff.reload();
  await expect(staff.getByRole('heading', { name: 'Scoring link unavailable', exact: true })).toBeVisible();
  await expect(staff.locator('.rally-btn')).toHaveCount(0);
  assert.deepEqual(errors, []);
  assert(requests.filter(request => request.userId === staffId).every(({ path }) =>
    ['/auth/v1/signup', '/rest/v1/rpc/read_open_score', '/rest/v1/rpc/score_open_match'].includes(path)));
  console.log('PASS staff win-by-two finish saves the game, frees only its court and expires the link');
} finally {
  await browser.close();
}
