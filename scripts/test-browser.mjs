import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import {demoState} from '../js/demo.js';
import {OFFLINE_KEY} from '../js/offline-state.js';
await mkdir('test-results',{recursive:true});
const browser=await chromium.launch({headless:true,channel:'chromium'});
const context=await browser.newContext({viewport:{width:1440,height:1000}});
// Populated fixtures belong to this isolated test browser, never normal startup.
await context.addInitScript(({key,state})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({version:1,state}));},{key:OFFLINE_KEY,state:demoState()});
const page=await context.newPage(), errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
const base=process.env.TEST_URL||'http://localhost:5173/club.html?demo=1';
let checks=0;
const pass=name=>{console.log('PASS '+name);checks++;};
try {
  await page.goto(base);await page.getByRole('heading',{name:'Open Play.'}).waitFor();await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.locator('.court-card').count(),3);pass('demo loads three courts without setup');
  await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.locator('[data-action="score"]').first().click();await page.locator('.score-call').waitFor();
  const before=await page.locator('.score-call>strong').textContent();await page.locator('[data-action="rally"][data-side="1"]').click();await expect(page.locator('.score-call>strong')).not.toHaveText(before);
  await page.locator('[data-action="undo"]').click();await expect(page.locator('.score-call>strong')).toHaveText(before);pass('rally controls and undo update exact score call');
  await page.screenshot({path:'test-results/scoring-desktop.png'});
  await page.locator('[data-action="close"]').click();await page.reload();await page.locator('[data-action="score"]').first().click();assert.equal(await page.locator('.score-call>strong').textContent(),before);pass('live score recovers after reload');await page.locator('[data-action="close"]').click();
  const second=await context.newPage();await second.goto(base);await second.locator('.court-card').first().waitFor();
  await page.locator('[data-action="call-next"]').first().click();await second.waitForFunction(()=>document.querySelectorAll('.court-card.called').length===2);pass('second tab receives court assignment');
  await page.locator('[data-action="settings"]').click();await page.locator('accent-picker [data-color="#9ad5f9"]').click();await page.locator('#settings-form [type="submit"]').click();
  await second.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()==='#9ad5f9');await page.reload();assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#9ad5f9');pass('club accent persists and synchronizes');
  await page.locator('[data-action="settings"]').click();await page.locator('accent-picker [data-color="#d5f36b"]').click();await page.locator('#settings-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();
  await page.locator('[data-action="add-player"]').first().click();await page.getByLabel('Display name',{exact:true}).fill('Browser Test Player');await page.locator('#add-player-form [type="submit"]').click();await expect(page.locator('dialog')).not.toBeVisible();pass('player registration and check-in form saves');
  for(const [route,heading] of [['tournament/matches','Match center'],['tournament/bracket','Dill Next Weekend Cup'],['tournament/standings','Pool A'],['tournament/entries','Entrants'],['open/history','Session results']]) {
    await page.goto(`${base}#${route}`);await page.getByRole('heading',{name:heading,exact:false}).first().waitFor();
  }pass('Open Play and tournament sections render');
  for(const route of ['mixer/roster','challenge/queue']){
    await page.goto(`${base}#${route}`);
    await expect(page).toHaveURL(/#open\/queue$/);
    await expect(page.getByRole('heading',{name:'Player queue',exact:true})).toBeVisible();
  }
  await expect(page.getByText(/Social Mixer|Challenge Court/)).toHaveCount(0);
  pass('old organizer routes open the Open Play queue');
  await page.goto(`${base}#tournament/entries`);await page.locator('[data-action="new-event"]').click();
  const day=page.locator('date-range [data-day]').nth(10);await day.click();await day.focus();await page.keyboard.press('ArrowRight');assert.notEqual(await page.evaluate(()=>document.activeElement.dataset.day),await day.getAttribute('data-day'));
  await page.keyboard.press('PageDown');await page.keyboard.press('Enter');assert(await page.locator('date-range [name="end"]').inputValue());pass('calendar keyboard day and month navigation');
  const options=page.locator('.picker').first();await options.locator('.picker-trigger').click();await page.keyboard.press('End');await page.keyboard.press('Enter');assert.equal(await options.locator('input').inputValue(),'pool');pass('custom dropdown supports keyboard selection');
  await page.locator('[data-action="close"]').click();
  for(const [width,height] of [[320,740],[375,812],[390,844],[844,390],[768,1024],[1280,800],[1920,1080]]) {
    await page.setViewportSize({width,height});await page.goto(`${base}#open/courts`);await page.locator('.court-card').first().waitFor();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert(!overflow,`horizontal overflow at ${width}x${height}`);
    await page.screenshot({path:`test-results/layout-${width}x${height}.png`,fullPage:true});
    if(width===375){await page.locator('[data-action="score"]').first().click();await page.screenshot({path:'test-results/scoring-mobile.png'});assert(await page.locator('.rally-btn').first().isVisible());await page.locator('[data-action="close"]').click();}
    if(width===844){await page.locator('[data-action="score"]').first().click();const bounds=await page.locator('.rally-buttons').boundingBox();assert(bounds.y+bounds.height<=height,'landscape rally buttons below fold');await page.screenshot({path:'test-results/scoring-landscape.png'});await page.locator('[data-action="close"]').click();}
  }pass('320px through desktop and phone landscape layouts have no page overflow');
  await page.setViewportSize({width:375,height:812});await page.emulateMedia({reducedMotion:'reduce'});await page.goto(`${base}#tournament/bracket`);assert.equal(await page.locator('.bracket-round:visible').count(),1);await page.screenshot({path:'test-results/bracket-mobile.png'});pass('mobile bracket shows one round and supports reduced motion');
  await page.goto(`${base}#open/courts`);await page.evaluate(()=>document.documentElement.style.fontSize='24px');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);pass('150% text sizing stays within phone viewport');
  await page.evaluate(()=>document.documentElement.style.fontSize='');
  await page.locator('[data-action="settings"]').click();await page.keyboard.press('Escape');assert.equal(await page.locator('dialog').evaluate(d=>d.open),false);pass('sheets dismiss with Escape');
  const display = await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:320,height:740}});
  await display.addInitScript(({key,state})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({version:1,state}));
  },{key:OFFLINE_KEY,state:demoState()});
  const spectator = await display.newPage();
  spectator.on('pageerror',error=>errors.push(error.message));
  await spectator.goto(`${base}#display/courts`);
  await expect(spectator.locator('.display-courts .court-card')).toHaveCount(3);
  await expect(spectator.getByText('1 available',{exact:true})).toBeVisible();
  await expect(spectator.getByText('2 occupied',{exact:true})).toBeVisible();
  await expect(spectator.locator('.display-courts .playing .team-names strong')).toHaveCount(4);
  await expect(spectator.locator('.display-courts .playing .court-score')).toHaveCount(2);
  await expect(spectator.locator('.court-card button, .display-bottom [data-action]')).toHaveCount(0);
  for(const [width,height] of [[320,740],[390,844],[844,390]]){
    await spectator.setViewportSize({width,height});
    const layout = await spectator.locator('.display-courts').evaluate(board=>{
      const courts = [...board.children].map(court=>court.getBoundingClientRect());
      return {
        fits: document.documentElement.scrollWidth<=innerWidth,
        stacked: courts[0].bottom<=courts[1].top
      };
    });
    assert(layout.fits,`court display overflow at ${width}x${height}`);
    assert.equal(layout.stacked,width<650,`court display columns at ${width}x${height}`);
    if(width!==320) await spectator.screenshot({path:`test-results/court-display-${width}x${height}.png`,fullPage:true});
  }
  pass('phone court display shows lineups and scores in portrait and landscape');
  await spectator.setViewportSize({width:390,height:844});
  await spectator.goto(`${base}#open/courts`);
  await spectator.getByRole('button',{name:'Manage courts'}).tap();
  await spectator.getByRole('button',{name:'Increase Number of courts'}).tap();
  await spectator.getByRole('button',{name:'Save court count'}).tap();
  await expect(spectator.locator('.courts-board .court-card')).toHaveCount(4);
  await spectator.getByRole('button',{name:'Manage courts'}).tap();
  const count=spectator.getByRole('spinbutton',{name:'Number of courts'});
  await count.fill('8');
  await spectator.getByRole('button',{name:'Increase Number of courts'}).tap();
  await expect(count).toHaveValue('9');
  await count.fill('12');
  await spectator.getByRole('button',{name:'Save court count'}).tap();
  await expect(spectator.locator('.courts-board .court-card')).toHaveCount(12);

  await spectator.getByRole('link',{name:/^Court 12 queue/}).tap();
  const court12=spectator.locator('.queue-console');
  await expect(court12.getByRole('heading',{name:'Court 12 queue'})).toBeVisible();
  await court12.locator('.court-scope-actions').getByRole('button',{name:'Add player',exact:true}).tap();
  await spectator.getByLabel('Display name',{exact:true}).fill('Court 12 arrival');
  await spectator.locator('#add-player-form').getByRole('button',{name:'Check in',exact:true}).tap();
  await expect(court12.getByText('Court 12 arrival',{exact:true})).toBeVisible();
  await spectator.getByRole('button',{name:'Session settings'}).tap();
  await expect(count).toHaveValue('12');
  await count.fill('13');
  await spectator.locator('#settings-form').getByRole('button',{name:'Save changes',exact:true}).tap();
  await expect(spectator.locator('dialog')).not.toBeVisible();
  await spectator.reload();
  await expect(court12.getByText('Court 12 arrival',{exact:true})).toBeVisible();
  await spectator.goto(`${base}#open/courts`);
  await expect(spectator.locator('.courts-board .court-card')).toHaveCount(13);
  await expect(spectator.getByRole('link',{name:/^Court 12 queue, 1 of 16/})).toBeVisible();
  pass('managing courts and session settings allow more than eight courts while preserving play and check-ins');
  const scoring = spectator.locator('.court-card.playing [data-action="score"]');
  assert((await scoring.boundingBox()).height>=44,'Court scoring needs a touch-sized trigger');
  await scoring.tap();
  await expect(spectator.locator('.rally-btn').first()).toBeVisible();
  await display.close();pass('organizers can adjust court count and open scoring by touch');
  const compact = await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:320,height:568}});
  await compact.addInitScript(({key,state})=>localStorage.setItem(key,JSON.stringify({version:1,state})),{key:OFFLINE_KEY,state:demoState()});
  const phone = await compact.newPage();
  phone.on('pageerror',error=>errors.push(error.message));
  await phone.goto(`${base}#open/courts`);
  const quick = phone.locator('[data-action="call-first-court"]');
  const dock = phone.locator('#mobile-nav');
  await expect(quick).toBeEnabled();
  const quickBounds=await quick.boundingBox();
  assert(quickBounds.height>=44&&quickBounds.y+quickBounds.height<=(await dock.boundingBox()).y,'Quick call fits above the dock');
  await quick.tap();
  await expect(phone.locator('.court-card.called')).toHaveCount(2);
  await phone.getByRole('link',{name:/^Queue/}).tap();
  const queueSearch=phone.getByRole('searchbox',{name:'Find a queue entry'});
  await queueSearch.fill('Javi');
  const result=phone.locator('[data-queue-text]:visible');
  await expect(result).toHaveCount(1);
  await result.getByRole('checkbox').tap();
  await queueSearch.fill('missing player');
  await expect(result).toContainText('Javi');
  await result.locator('summary[aria-label="More actions for Javi Aquino"]').tap();
  await expect(result.getByRole('button',{name:'Substitute',exact:true})).toBeVisible();
  const menuBounds=await result.locator('.queue-action-menu').boundingBox();
  assert(menuBounds.y+menuBounds.height<=(await dock.boundingBox()).y,'Queue menu clears the bottom dock');
  await phone.screenshot({path:'test-results/compact-320-queue.png'});
  await phone.goto(`${base}#tournament/bracket`);
  const roundPicker = phone.getByLabel('Jump to round');
  await roundPicker.selectOption({label:'Round 3'});
  await expect(phone.locator('.bracket-round.current')).toHaveAttribute('data-round','3');
  const roundBounds=await roundPicker.boundingBox();
  assert(roundBounds.y+roundBounds.height<=(await dock.boundingBox()).y,'Round picker fits on the first screen');
  await phone.screenshot({path:'test-results/compact-320-bracket.png'});
  await phone.evaluate(()=>document.documentElement.style.fontSize='32px');
  await expect(phone.getByRole('link',{name:'Pairing board'})).toBeVisible();
  const navigationFits=await phone.evaluate(()=>{
    const links=document.querySelectorAll('.section-tabs a, #mobile-nav a');
    return document.documentElement.scrollWidth<=innerWidth&&[...links].every(link=>{
      const label=[...link.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim())
        || link.querySelector('.section-label-short, span:last-child');
      if(!label)return true;
      const range=document.createRange();
      range.selectNodeContents(label);
      const hit=link.getBoundingClientRect();
      return [...range.getClientRects()].every(rect=>rect.left>=hit.left-1&&rect.right<=hit.right+1);
    });
  });
  assert(navigationFits,'Mobile navigation labels fit at 200% text size');
  await phone.evaluate(()=>document.documentElement.style.fontSize='');
  await phone.goto(`${base}#tournament/matches`);
  const filters=phone.locator('.match-filter-panel');
  await expect(filters).not.toHaveAttribute('open');
  await filters.locator('summary').tap();
  const status=filters.locator('.picker').filter({has:phone.locator('[name="matchStatusFilter"]')});
  await status.locator('.picker-trigger').tap();
  await status.getByRole('option',{name:'Ready to play',exact:true}).tap();
  await expect(phone.locator('.match-grid > .match-card').first()).toBeVisible();
  assert.equal(await phone.locator('.match-grid > .match-card:not(.ready)').count(),0);
  await filters.locator('summary').tap();
  await expect(filters.locator('summary')).toContainText('shown');
  await phone.goto(`${base}#open/courts`);
  await phone.locator('.court-card.playing [data-action="score"]').tap();
  const report=phone.getByRole('button',{name:'Report final score',exact:true});
  const reportBounds=await report.boundingBox();
  assert(reportBounds.height>=44&&reportBounds.y+reportBounds.height<=568,'Scoring actions fit the short phone viewport');
  await phone.screenshot({path:'test-results/compact-320-scoring.png'});
  await phone.getByRole('button',{name:'Close scoring'}).tap();
  await phone.goto(`${base}#tournament/entries`);
  await phone.getByRole('button',{name:'New event',exact:true}).tap();
  await expect(phone.getByText('Customize scoring',{exact:true})).toBeVisible();
  await expect(phone.locator('.event-options')).not.toHaveAttribute('open');
  await expect(phone.locator('.pool-options')).toBeHidden();
  await compact.close();pass('compact phone quick call, queue search and selection, bracket jump and scoring actions work by touch');
  assert.deepEqual(errors,[]);pass('no browser console or runtime errors');
  await writeFile('test-results/browser-summary.json',JSON.stringify({checks,errors,date:new Date().toISOString()},null,2));
  console.log(`${checks} browser checks passed.`);
} catch(error) {await page.screenshot({path:'test-results/failure.png',fullPage:true});console.error(error.message);process.exitCode=1;} finally {await browser.close();}
