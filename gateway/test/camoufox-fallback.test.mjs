import test from 'node:test'; import assert from 'node:assert/strict';
import { FirecrawlFallbackReader } from '../src/firecrawl-fallback.mjs';
import { CamoufoxReader, camoufoxPolicy, looksBlocked } from '../src/camoufox-reader.mjs';
const long = 'x'.repeat(2000);
const base = (r) => ({ read: async () => { if (r instanceof Error) throw r; return r; } });
const fc = (r) => ({ read: async () => r, policy: {} });
const cf = (r) => ({ read: async () => r });
const okFc = { status: 'ok', extractor: 'firecrawl', markdown: long, title: 'Real', http_status: 200, truncated: false, total_chars: 2000, returned_chars: 2000 };
const okCf = { status: 'ok', extractor: 'camoufox', renderer: 'camoufox-0.4.11', markdown: long, title: 'Listings', http_status: 200, truncated: false, total_chars: 2000, returned_chars: 2000 };
test('native good: no escalation', async () => { const r = await new FirecrawlFallbackReader(base({ text: long, title: 't' }), fc(okFc), { camoufox: cf(okCf) }).read('https://a.com/'); assert.equal(r.text, long); assert.equal(r.coverage, undefined); });
test('native thin -> firecrawl', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), fc(okFc), { camoufox: cf(okCf) }).read('https://a.com/'); assert.equal(r.coverage.extractor, 'firecrawl'); });
test('firecrawl timeout -> camoufox', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), fc({ status: 'failed', outcome: 'timeout' }), { camoufox: cf(okCf) }).read('https://zillow.com/x'); assert.equal(r.coverage.extractor, 'camoufox'); assert.equal(r.coverage.escalation, 'native_thin'); assert.ok(r.limitations.includes('firecrawl_fallback_unavailable:timeout')); });
test('firecrawl returns challenge page -> camoufox', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), fc({ ...okFc, title: 'Just a moment...', markdown: 'Checking your browser' }), { camoufox: cf(okCf) }).read('https://a.com/'); assert.equal(r.coverage.extractor, 'camoufox'); });
test('native challenge page escalates even when long enough', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'Attention Required! '.repeat(30), title: 'Attention Required! | Cloudflare' }), fc(okFc), {}).read('https://a.com/'); assert.equal(r.coverage.extractor, 'firecrawl'); });
test('all fail: native result kept with labels', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), fc({ status: 'failed', outcome: 'timeout' }), { camoufox: cf({ status: 'failed', outcome: 'blocked_by_site' }) }).read('https://a.com/'); assert.equal(r.text, 'hi'); assert.ok(r.limitations.includes('camoufox_fallback_unavailable:blocked_by_site')); });
test('blocked_url never escalates', async () => { const e = Object.assign(Error('x'), { code: 'blocked_url' }); let called = false; await assert.rejects(new FirecrawlFallbackReader(base(e), fc(okFc), { camoufox: { read: async () => { called = true; return okCf; } } }).read('http://169.254.169.254/')); assert.equal(called, false); });
test('non-standard port never escalates', async () => { let called = false; const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), null, { camoufox: { read: async () => { called = true; return okCf; } } }).read('https://a.com:8443/'); assert.equal(called, false); assert.equal(r.text, 'hi'); });
test('camoufox only (firecrawl disabled)', async () => { const r = await new FirecrawlFallbackReader(base({ text: 'hi' }), null, { camoufox: cf(okCf) }).read('https://a.com/'); assert.equal(r.coverage.extractor, 'camoufox'); });
test('looksBlocked', () => { assert.ok(looksBlocked('', 'Just a moment...', 403)); assert.ok(looksBlocked('short', 'g2.com', 403)); assert.ok(!looksBlocked(long, 'Pittsburgh PA Real Estate', 200)); });
test('policy defaults and disable', () => { assert.equal(camoufoxPolicy({}).endpoint, 'http://172.17.0.1:8790'); assert.equal(camoufoxPolicy({ RESEARCH_CAMOUFOX_ENABLED: 'false' }), null); assert.throws(() => camoufoxPolicy({ RESEARCH_CAMOUFOX_ENABLED: 'yes' })); });
const svc = (status, body) => async () => ({ status, json: async () => body });
test('reader: ok, blocked, busy, timeout cooldown', async () => {
  const p = camoufoxPolicy({});
  assert.equal((await new CamoufoxReader({ policy: p, fetchImpl: svc(200, { status: 'ok', text: long, title: 'T', http_status: 200 }) }).read('https://a.com/')).status, 'ok');
  assert.equal((await new CamoufoxReader({ policy: p, fetchImpl: svc(200, { status: 'ok', text: 'x', title: 'Just a moment...', http_status: 403 }) }).read('https://a.com/')).outcome, 'blocked_by_site');
  assert.equal((await new CamoufoxReader({ policy: p, fetchImpl: svc(429, { status: 'busy' }) }).read('https://a.com/')).outcome, 'busy');
  const r = new CamoufoxReader({ policy: p, fetchImpl: svc(504, { status: 'failed', error: 'hard_timeout' }) });
  for (let i = 0; i < 3; i++) await r.read('https://a.com/'); assert.equal((await r.read('https://a.com/')).outcome, 'cooldown');
  assert.equal((await new CamoufoxReader({ policy: p, fetchImpl: async () => { throw new TypeError('fetch failed'); } }).read('https://a.com/')).outcome, 'transport_error');
});

test('a site\'s "page unavailable" stub counts as blocked (live: Autotrader returned it as a complete page)', () => {
  assert.ok(looksBlocked('We are sorry, this page is unavailable right now.', 'Autotrader - page unavailable', 200));
  assert.ok(!looksBlocked('x'.repeat(3000) + ' the page unavailable message is explained here', 'How to fix errors', 200));
});
