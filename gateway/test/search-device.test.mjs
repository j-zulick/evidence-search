import test from 'node:test'; import assert from 'node:assert/strict';
import { GoogleSearch, SerpApiProvider, googleSearchPolicy } from '../src/google-search.mjs';
import { createProviders } from '../src/search/providers.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';

// Synthetic SERP API answers: the same query ranks pages differently on each device.
const SERP = {
  desktop: [{ position: 1, link: 'https://shoes.example/guide', title: 'Guide', snippet: 'd1' }, { position: 2, link: 'https://store.example/running', title: 'Store', snippet: 'd2' }],
  mobile: [{ position: 1, link: 'https://store.example/running', title: 'Store', snippet: 'm1' }, { position: 2, link: 'https://www.shoes.example/guide/', title: 'Guide', snippet: 'm2' }],
  tablet: [{ position: 1, link: 'https://shoes.example/guide', title: 'Guide', snippet: 't1' }, { position: 2, link: 'https://reviews.example/top', title: 'Reviews', snippet: 't2' }],
};
function serpApi() {
  const seen = [];
  const fetchImpl = async url => {
    const device = new URL(url).searchParams.get('device') || 'desktop'; seen.push(device);
    return new Response(JSON.stringify({ organic_results: SERP[device] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { seen, provider: new SerpApiProvider({ key: 'test-key', endpoint: 'https://serpapi.test/search.json', fetchImpl }) };
}
const policy = (extra = {}) => googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser,serpapi', RESEARCH_GOOGLE_SERPAPI_KEY: 'test-key', ...extra });
const FIXED = () => new Date('2026-11-26T12:00:00.000Z');

test('Google: mobile and tablet go to SerpApi with device=…; desktop sends no device', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), serpapi: s.provider });
  const m = await google.search({ query: 'running shoes', device: 'mobile' });
  assert.equal(m.status, 'ok'); assert.equal(m.device, 'mobile'); assert.equal(m.provider, 'serpapi');
  assert.equal(m.results[0].url, 'https://store.example/running');
  const d = await google.search({ query: 'running shoes', prefer: 'api' });
  assert.equal(d.results[0].url, 'https://shoes.example/guide');
  assert.equal(d.device, undefined);
  await google.search({ query: 'running shoes', device: 'tablet' });
  assert.deepEqual(s.seen, ['mobile', 'desktop', 'tablet']);
});

test('Google: the cache keeps devices apart', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy(), serpapi: s.provider });
  await google.search({ query: 'running shoes', prefer: 'api' });
  await google.search({ query: 'running shoes', device: 'mobile' });
  await google.search({ query: 'running shoes', device: 'mobile' });
  assert.deepEqual(s.seen, ['desktop', 'mobile']);
});

test('Google: devices offered when SerpApi or the browser route is configured; otherwise mobile is refused cleanly', async () => {
  const s = serpApi();
  assert.deepEqual(new GoogleSearch({ policy: policy(), serpapi: s.provider }).supportsDevices, ['desktop', 'mobile', 'tablet']);
  const noKey = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser,serpapi' }) });
  assert.deepEqual(noKey.supportsDevices, ['desktop']);
  const r = await noKey.search({ query: 'running shoes', device: 'mobile' });
  assert.equal(r.status, 'engine_unavailable');
  const reg = new SearchRegistry({ providers: createProviders({ google: noKey }), now: FIXED });
  const out = await reg.search({ query: 'running shoes', device: 'mobile', engines: ['google'] });
  assert.deepEqual(out.left_out, { google: 'device_not_supported' });
});

test('registry: desktop, mobile and tablet SERPs parse into the same record, tagged with the device', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), serpapi: s.provider });
  const reg = new SearchRegistry({ providers: createProviders({ google }), now: FIXED });
  const runs = {};
  for (const device of ['desktop', 'mobile', 'tablet']) runs[device] = await reg.search({ query: 'running shoes', engines: ['google'], device });
  for (const [device, r] of Object.entries(runs)) {
    assert.equal(r.status, 'ok', device);
    assert.equal(r.request.device, device);
    for (const rec of r.results) {
      assert.deepEqual(Object.keys(rec), ['url', 'url_key', 'title', 'snippet', 'published_date', 'ranks', 'engines_agreeing', 'independent_sources', 'fused_rank', 'score', 'segments', 'capture']);
      assert.equal(rec.capture.device, device);
    }
  }
  const guide = d => runs[d].results.find(x => x.url_key === 'shoes.example/guide');
  assert.deepEqual([guide('desktop').ranks.google, guide('mobile').ranks.google, guide('tablet').ranks.google], [1, 2, 1]);
  assert.equal(runs.mobile.results[0].url_key, 'store.example/running');
  assert.deepEqual(s.seen, ['desktop', 'mobile', 'tablet']);
});

// ---- part 2: the free browser route (Camoufox /serp with device emulation) -----------------------------------
import { GoogleDirectSearch } from '../src/google-direct.mjs';
import { BrowserProvider } from '../src/google-search.mjs';
import { readFileSync } from 'node:fs';
const MOBILE_HTML = readFileSync(new URL('./fixtures/google/serp-mobile.html', import.meta.url), 'utf8');
function camoufox({ supportsDevice = true } = {}) {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); bodies.push(body);
    const device = supportsDevice ? (body.device || 'desktop') : undefined;
    return new Response(JSON.stringify({ status: 'ok', results: [], html: MOBILE_HTML, params_applied: true,
      ...(supportsDevice ? { device, device_applied: true, device_method: device === 'desktop' ? 'native' : 'browser_emulation' } : {}) }), { status: 200 });
  };
  const direct = new GoogleDirectSearch({ policy: { endpoint: 'http://camoufox.test', minIntervalMs: 5000, dailyLimit: 10, cooldownMs: 60000 }, fetchImpl, now: (() => { let t = 1e12; return () => (t += 60000); })() });
  return { bodies, browser: new BrowserProvider({ direct }) };
}

test('browser route: mobile goes to the browser service with device=mobile and parses the mobile layout', async () => {
  const c = camoufox();
  const google = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser', RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: c.browser });
  assert.deepEqual(google.supportsDevices, ['desktop', 'mobile', 'tablet']);
  const r = await google.search({ query: 'running shoes', device: 'mobile', prefer: 'free' });
  assert.equal(r.status, 'ok'); assert.equal(r.provider, 'browser'); assert.equal(r.device, 'mobile'); assert.equal(r.device_method, 'browser_emulation');
  assert.equal(c.bodies[0].device, 'mobile');
  assert.deepEqual(r.results.map(x => x.url), ['https://store.example/running', 'https://shoes.example/guide', 'https://reviews.example/top']);
  assert.equal(r.left_out.ai_overview, 1); assert.equal(r.left_out.ad, 1);
});

test('browser route: an older browser service that ignores device is refused, and SerpApi answers instead', async () => {
  const c = camoufox({ supportsDevice: false }), s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: c.browser, serpapi: s.provider });
  const r = await google.search({ query: 'running shoes', device: 'tablet' });
  assert.equal(r.provider, 'serpapi'); assert.equal(r.device_method, 'api_setting');
  assert.deepEqual(r.attempts.map(a => [a.provider, a.status]), [['browser', 'unsupported'], ['serpapi', 'ok']]);
  const free = await new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser', RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: camoufox({ supportsDevice: false }).browser })
    .search({ query: 'running shoes', device: 'mobile', prefer: 'free' });
  assert.equal(free.status, 'engine_unavailable'); assert.equal(free.attempts[0].reason, 'browser service predates device emulation');
});

test('registry: engines=free sends mobile to the browser route only and records route, state, device method and coverage', async () => {
  const c = camoufox(), s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: c.browser, serpapi: s.provider });
  const reg = new SearchRegistry({ providers: createProviders({ google }), now: FIXED });
  const r = await reg.search({ query: 'running shoes', device: 'mobile' });
  const { blocks, page_shape: page, extraction, ...googleEntry } = r.engines.google;
  assert.equal(extraction, 'parser');
  assert.deepEqual(googleEntry, { status: "ok", state: "results", results: 3, route: "browser", device_method: "browser_emulation",
    link_resolution: { browser: null, gateway: { resolved: 0, unresolved: 0 }, displayed: 0, candidates: 3, kept: 3 } });
  // the page's own blocks and shape ride on the engine's entry (saved with the search; drift and history read them)
  assert.equal(blocks.ai_overview, 1); assert.equal(blocks.ad, 1);
  assert.match(page.sha256, /^[0-9a-f]{64}$/); assert.ok(page.bytes > 0); assert.ok(page.headings.includes('AI Overview'));
  assert.equal(typeof page.title_links, 'number');
  assert.deepEqual(r.coverage, { asked: 1, results: 1, zero_results: 0, failed: 0, not_asked: 0 });
  assert.deepEqual(s.seen, []);   // the paid route is never used for engines=free
  assert.equal(r.results[0].capture.device, 'mobile');
});

test('browser route: mobile and tablet stay off until RESEARCH_GOOGLE_DIRECT_DEVICES turns them on', async () => {
  const { googleDirectPolicy } = await import('../src/google-direct.mjs');
  assert.deepEqual(googleDirectPolicy({}).devices, ['desktop']);
  assert.deepEqual(googleDirectPolicy({ RESEARCH_GOOGLE_DIRECT_DEVICES: 'desktop,mobile,tablet' }).devices, ['desktop', 'mobile', 'tablet']);
  assert.throws(() => googleDirectPolicy({ RESEARCH_GOOGLE_DIRECT_DEVICES: 'mobile' }), /invalid_google_direct_configuration/);
  const c = camoufox();
  c.browser.direct.policy.devices = ['desktop'];
  const off = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser', RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: c.browser });
  assert.deepEqual(off.supportsDevices, ['desktop']);
  assert.equal((await off.search({ query: 'running shoes', device: 'mobile', prefer: 'free' })).status, 'engine_unavailable');
  assert.equal(c.bodies.length, 0, 'the browser is never asked for a device that is off');
  const s = serpApi();
  const withApi = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: c.browser, serpapi: s.provider });
  assert.equal((await withApi.search({ query: 'running shoes', device: 'tablet' })).provider, 'serpapi');
});

// Google's basic layout (what the Firefox for Android emulation actually gets, seen live Nov 30): results and AI
// Overview citations behind opaque /url?q=<token> links. The route resolves each with one redirect request.
test('browser route, basic layout: results and AI Overview citations resolved from opaque links', async () => {
  const { GoogleDirectSearch } = await import('../src/google-direct.mjs');
  const res = (tok, title) => `<div><div data-hveid="h${tok}"><div class="Gx5Zad"><div class="sHTlR"><a href="/url?opi=1&amp;q=CAES${tok}&amp;sa=U"><h3 class="zBAuLc"><div>${title}</div></h3></a></div><div class="kCrYT"><div class="BNeawe s3v9rd">${title} snippet text</div></div></div></div></div>`;
  const html = `<html><body><div id="main">
    <div><div data-hveid="ai"><div class="Gx5Zad"><div><span><div role="heading">AI Overview</div></span></div>
      <div class="VqtGXb"><a href="/url?opi=1&amp;q=CAESref1">Towing guide... Example Guides</a><a href="/url?opi=1&amp;q=CAESref2">Recall list... Example Agency</a><a href="/url?opi=1&amp;q=CAESgone">Gone</a></div></div></div></div>
    ${res('r1', 'Used Lariat FX4 for sale')}${res('r2', 'FX4 package explained')}</div></body></html>`;
  const dest = { CAESr1: 'https://dealer.example.com/lariat', CAESr2: 'https://reviews.example.org/fx4', CAESref1: 'https://guides.example.net/towing', CAESref2: 'https://agency.example.gov/recalls' };
  const asked = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).endsWith('/serp')) return new Response(JSON.stringify({ status: 'ok', results: [], html, params_applied: true, device: 'mobile', device_applied: true, device_method: 'browser_emulation' }), { status: 200 });
    const tok = new URL(url).searchParams.get('q'); asked.push(tok);
    assert.equal(init.redirect, 'manual');
    return dest[tok] ? new Response(null, { status: 302, headers: { location: dest[tok] } }) : new Response('notice', { status: 200 });
  };
  const direct = new GoogleDirectSearch({ policy: { endpoint: 'http://camoufox.test', minIntervalMs: 5000, dailyLimit: 10, cooldownMs: 60000, devices: ['desktop', 'mobile', 'tablet'] }, fetchImpl, now: (() => { let t = 1e12; return () => (t += 60000); })() });
  const r = await direct.search({ query: 'used f-150 lariat fx4', device: 'mobile' });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.results.map(x => x.url), ['https://dealer.example.com/lariat', 'https://reviews.example.org/fx4']);
  assert.equal(r.results[0].snippet, 'Used Lariat FX4 for sale snippet text');
  assert.deepEqual(r.ai_overview.references.map(x => [x.index, x.url]), [[0, 'https://guides.example.net/towing'], [1, 'https://agency.example.gov/recalls']], 'the unresolvable citation is dropped, not shown as a google.com address');
  assert.ok(asked.includes('CAESgone'));
});
