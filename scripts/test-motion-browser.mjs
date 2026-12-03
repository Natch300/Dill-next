import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';

const origin = process.env.TEST_ORIGIN || 'http://localhost:5173';
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];

function collectErrors(page) {
  page.on('pageerror', error => errors.push(error.message));
}

async function checkMenu(page) {
  const toggle = page.locator('[data-play-toggle]');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#play-menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.locator('#play-menu a').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#play-menu')).toBeHidden();
  await expect(toggle).toBeFocused();
}

try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'no-preference' });
  collectErrors(desktop);
  await desktop.addInitScript(() => {
    window.sawHeroMotion = false;
    const observer = new MutationObserver(records => {
      if (records.some(({ target }) => target.matches('[data-motion="hero"]') && target.style.transform)) {
        window.sawHeroMotion = true;
        observer.disconnect();
      }
    });
    observer.observe(document, { attributes: true, attributeFilter: ['style'], subtree: true });
  });
  await desktop.goto(origin);
  await expect(desktop.locator('html')).toHaveClass(/\blenis\b/);
  await expect.poll(() => desktop.evaluate(() => window.sawHeroMotion)).toBe(true);
  await expect.poll(() => desktop.locator('[data-motion="hero"]').evaluateAll(elements =>
    elements.every(element => !element.style.transform && !element.style.opacity)
  )).toBe(true);
  await checkMenu(desktop);
  const heroGuide = desktop.locator('.public-hero a[href="#how"]');
  await heroGuide.click();
  await expect(desktop).toHaveURL(/#how$/);
  await expect(desktop.locator('#how h2')).toBeInViewport();
  await expect(desktop.locator('#how h2')).toBeFocused();
  const spotlightMount = desktop.locator('[data-spotlight-mount]');
  await spotlightMount.scrollIntoViewIfNeeded();
  const light = spotlightMount.locator('.spotlight-card__light');
  await expect(light).toBeAttached();
  const hitArea = await spotlightMount.boundingBox();
  assert.ok(hitArea && hitArea.width > 0 && hitArea.height > 0);
  await desktop.mouse.move(hitArea.x + hitArea.width / 2, hitArea.y + hitArea.height / 2);
  await expect.poll(() => light.evaluate(element => Number(getComputedStyle(element).opacity))).toBeGreaterThan(.01);
  console.log('PASS desktop motion settles, keyboard menu and section anchors work, and pointer spotlight lights up');

  await desktop.evaluate(() => { location.hash = 'signin'; });
  await expect(desktop.locator('#auth-form')).toBeVisible();
  await expect(desktop.locator('html')).not.toHaveClass(/\blenis\b/);
  await expect(spotlightMount).toHaveCount(0);
  await desktop.goBack();
  await expect(desktop.locator('html')).toHaveClass(/\blenis\b/);
  await spotlightMount.scrollIntoViewIfNeeded();
  await expect(light).toBeAttached();
  await desktop.emulateMedia({ reducedMotion: 'reduce' });
  await expect(desktop.locator('html')).not.toHaveClass(/\blenis\b/);
  await expect(light).toHaveCount(0);
  await expect(desktop.locator('.public-hero h1')).toBeVisible();
  await desktop.close();
  console.log('PASS route changes and live reduced-motion preference release landing effects');

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  collectErrors(mobile);
  await mobile.goto(origin);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await expect(mobile.locator('html')).not.toHaveClass(/\blenis\b/);
  await checkMenu(mobile);
  await mobile.locator('[data-play-toggle]').tap();
  await mobile.locator('#play-menu').getByRole('link', { name: /Open Play/i }).first().tap();
  await expect(mobile.getByRole('heading', { name: 'Open Play.' })).toBeVisible();
  await mobile.locator('[data-action="add-player"]').first().tap();
  await mobile.getByLabel('Display name', { exact: true }).fill('Motion check');
  await mobile.locator('#add-player-form [type="submit"]').tap();
  await expect(mobile.locator('dialog')).not.toBeVisible();
  await mobile.close();
  console.log('PASS touch navigation and the organizer form keep native scrolling and keyboard behavior');

  const fallback = await browser.newPage({ reducedMotion: 'no-preference' });
  collectErrors(fallback);
  await fallback.route(/\/vendor\/(gsap|lenis|spotlight)[^/]*$/, route => route.abort());
  await fallback.goto(origin);
  await expect(fallback.locator('.public-hero h1')).toBeVisible();
  await fallback.getByRole('link', { name: 'Start Open Play' }).first().click();
  await expect(fallback.getByRole('heading', { name: 'Open Play.' })).toBeVisible();
  console.log('PASS landing and primary CTA work without the enhancement modules');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
