import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const appOrigin = new URL(process.env.TEST_APK_ORIGIN || 'http://localhost:5174').origin;
const publicOrigin = new URL(process.env.TEST_ORIGIN || 'http://localhost:5173').origin;
const introUrl = new URL('/apk/', appOrigin).href;
const workspaceUrl = new URL('/club.html?play=1#open/courts', appOrigin).href;
const seenKey = 'dill-next-apk-intro-complete';
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];

function listenForErrors(page) {
  page.on('pageerror', error => errors.push(error.message));
}

async function checkSlide(page, index) {
  const pages = page.locator('[data-intro-page]');
  await expect(page.locator('[data-intro-slide]:visible')).toHaveCount(1);
  await expect(pages.nth(index)).toHaveAttribute('aria-current', 'step');
  await expect(page.locator('[data-intro-page][aria-current="step"]')).toHaveCount(1);
}

async function swipe(cdp, { from, to, y }) {
  const touchPoint = x => ({ x, y, id: 1 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint(from)] });
  for (const step of [1, 2, 3]) {
    const x = from + ((to - from) * step / 3);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touchPoint(x)] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

try {
  await mkdir('test-results', { recursive: true });
  const mobile = await browser.newContext({
    viewport: { width: 320, height: 620 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const externalRequests = [];
  await mobile.route('**/*', route => {
    if (new URL(route.request().url()).origin === appOrigin) return route.continue();
    externalRequests.push(route.request().url());
    return route.abort();
  });
  const page = await mobile.newPage();
  listenForErrors(page);
  await page.goto(introUrl);
  const next = page.getByRole('button', { name: 'Next' });
  const start = page.getByRole('link', { name: 'Start Open Play' });
  await expect(page.getByRole('heading', { name: 'Welcome to Dill Next.' })).toBeVisible();
  await checkSlide(page, 0);
  const cdp = await mobile.newCDPSession(page);
  const photo = await page.locator('.intro-photo').boundingBox();
  assert(photo, 'First slide image must be visible');
  const y = photo.y + photo.height / 2;
  await swipe(cdp, { from: 302, to: 100, y });
  await checkSlide(page, 0);
  await swipe(cdp, { from: 256, to: 100, y });
  await checkSlide(page, 1);
  await swipe(cdp, { from: 70, to: 210, y });
  await checkSlide(page, 0);
  console.log('PASS touch navigation recognizes horizontal swipes and reserves the screen edge');

  await next.focus();
  await page.keyboard.press('Enter');
  await checkSlide(page, 1);
  await page.keyboard.press('ArrowRight');
  await checkSlide(page, 2);
  await expect(start).toBeFocused();
  await expect(page.getByRole('status')).toContainText('3 of 3');
  await page.keyboard.press('ArrowLeft');
  await checkSlide(page, 1);
  await expect(next).toBeFocused();
  await page.getByRole('button', { name: 'Back' }).click();
  await checkSlide(page, 0);
  await page.getByRole('button', { name: 'Slide 3, Scoring' }).click();
  await checkSlide(page, 2);
  assert.equal(await page.locator('[data-intro-slide]:visible').evaluate(slide => getComputedStyle(slide).animationName), 'none');
  console.log('PASS buttons, keyboard focus, slide announcements and reduced motion');

  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height });
    for (let index = 0; index < 3; index++) {
      await page.locator('[data-intro-page]').nth(index).tap();
      await checkSlide(page, index);
      const fits = await page.evaluate(() => {
        const { scrollWidth, scrollHeight } = document.documentElement;
        return scrollWidth <= innerWidth && scrollHeight <= innerHeight + 1;
      });
      assert(fits, `Slide ${index+1} needs scrolling at ${width} × ${height}`);
    }
    await page.screenshot({ path: `test-results/apk-intro-${width}x${height}.png` });
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  for (let index = 0; index < 3; index++) {
    await page.locator('[data-intro-page]').nth(index).tap();
    await checkSlide(page, index);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Slide ${index+1} overflows horizontally at 200% text size`);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await start.tap();
  await expect(page).toHaveURL(workspaceUrl);
  await expect(page.getByRole('heading', { name: 'Open Play.' })).toBeVisible();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), seenKey), 'true');
  await page.goto(introUrl);
  await expect(page).toHaveURL(workspaceUrl);
  await page.goto(introUrl+'?intro=1');
  await checkSlide(page, 0);
  assert.deepEqual(externalRequests, []);
  await mobile.close();
  console.log('PASS all mobile widths, bundled files, workspace entry, first-run persistence and replay');

  const skipContext = await browser.newContext();
  const skipPage = await skipContext.newPage();
  listenForErrors(skipPage);
  await skipPage.goto(introUrl);
  await skipPage.getByRole('link', { name: 'Skip intro' }).click();
  await expect(skipPage).toHaveURL(workspaceUrl);
  assert.equal(await skipPage.evaluate(key => localStorage.getItem(key), seenKey), 'true');
  await skipContext.close();

  const publicPage = await browser.newPage();
  listenForErrors(publicPage);
  assert.equal((await publicPage.request.get(publicOrigin+'/apk/')).status(), 404);
  assert.equal((await publicPage.request.get(publicOrigin+'/apk/intro.js')).status(), 404);
  await publicPage.goto(publicOrigin);
  await expect(publicPage.locator('[data-intro-deck]')).toHaveCount(0);
  assert.equal(await publicPage.evaluate(key => localStorage.getItem(key), seenKey), null);
  assert.deepEqual(errors, []);
  console.log('PASS Skip persists and the public site is isolated from the APK intro');
} finally {
  await browser.close();
}
