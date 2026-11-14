// Browser checks (axe WCAG 2.1 AA, keyboard, XSS, mobile overflow, live re-check badges) + screenshots, against the
// replay demo. Needs dev deps:  cd app && npm i && npx playwright install chromium && node test/browser-checks.mjs
const OUT = process.env.SHOTS_DIR || 'shots';
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const { createApp } = await import(new URL('../server.mjs', import.meta.url).href);
const { replayGateway, JOB_ID } = await import(new URL('../demo/replay-gateway.mjs', import.meta.url).href);
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const srv = createApp({ gateway: replayGateway({ stepMs: 500 }), pollMs: 300 });
await new Promise(r => srv.listen(8792, '127.0.0.1', r));
const base = 'http://127.0.0.1:8792/';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
mkdirSync(OUT + '/frames', { recursive: true });
const results = [];
const check = (name, ok, extra = '') => { results.push([ok ? 'PASS' : 'FAIL', name, extra]); };

async function axeRun(page, label) {
  await page.addScriptTag({ content: axe });
  const r = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map(v => v.id + ':' + v.nodes.length));
  check('axe WCAG 2.1 AA ' + label, r.length === 0, r.join(','));
}

for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2, bypassCSP: true });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base);
  await axeRun(page, scheme + ' (empty)');
  let f = 0; const frame = async () => { if (scheme === 'light') await page.screenshot({ path: `${OUT}/frames/f${String(f++).padStart(3, '0')}.png` }); };
  await frame();
  await page.fill('#objective', 'What did PEP 779 change about free-threaded (no-GIL) Python in Python 3.14, and is the GIL-free build still optional?');
  await frame();
  await page.click('#plan-btn');
  await page.locator('#plan-list li').first().waitFor({ timeout: 5000 });
  check('plan preview lists queries ' + scheme, (await page.locator('#plan-list li').count()) === 3);
  await frame();
  await page.click('#start-btn');
  for (let i = 0; i < 14; i++) { await page.waitForTimeout(400); await frame(); }
  await page.waitForSelector('#report:not([hidden]) .finding', { timeout: 20000 });
  await page.waitForTimeout(300); await frame();
  check('report renders 4 findings ' + scheme, (await page.locator('.finding').count()) === 4);
  check('no console errors ' + scheme, errors.length === 0, errors.join(' | '));
  // Re-check the first citation of finding 2 (PEP 779 itself, S1): real verify_citation result.
  const btn = page.locator('.finding').nth(1).locator('button', { hasText: 'Re-check live' }).first();
  await btn.scrollIntoViewIfNeeded(); await frame();
  await btn.click();
  await page.locator('.finding').nth(1).locator('.badge', { hasText: 'Live page unchanged' }).first().waitFor({ timeout: 5000 });
  for (let i = 0; i < 4; i++) { await page.waitForTimeout(250); await frame(); }
  const badges = await page.locator('.finding').nth(1).locator('.cite').first().locator('.badge').allTextContents();
  check('live re-check badges ' + scheme, badges.includes('Live page unchanged') && badges.some(b => b.startsWith('✓ Snapshot intact')), badges.join(' / '));
  await axeRun(page, scheme + ' (report)');
  await page.screenshot({ path: `${OUT}/report-${scheme}.png`, fullPage: true });
  await page.locator('.finding').nth(1).screenshot({ path: `${OUT}/citation-${scheme}.png` });
  // keyboard: Tab reaches the question box first and the Research button later
  await page.goto(base); await page.keyboard.press('Tab');
  const first = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  check('keyboard focus order starts at the question ' + scheme, first === 'objective' || first === 'A', first);
  await ctx.close();
}

// mobile + XSS: a hostile objective is rendered as text
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
const mp = await m.newPage();
await mp.goto(base + '#job=' + JOB_ID);
await mp.waitForSelector('#report:not([hidden]) .finding', { timeout: 20000 });
const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check('no horizontal overflow at 390px', !overflow);
await mp.screenshot({ path: OUT + '/report-mobile.png', fullPage: false });
await mp.evaluate(() => { try { localStorage.setItem('es-history', JSON.stringify([{ id: 'rj_' + 'b'.repeat(24), q: '<img src=x onerror=alert(1)>', at: 1 }])); } catch {} });
await mp.goto(base); await mp.click('summary');
const injected = await mp.evaluate(() => document.querySelectorAll('#history img').length);
check('history renders hostile text as text (no element injection)', injected === 0);
await m.close();

await browser.close(); srv.close();
for (const r of results) console.log(r.join('  '));
console.log(results.every(r => r[0] === 'PASS') ? 'ALL BROWSER CHECKS PASS' : 'SOME CHECKS FAILED');
