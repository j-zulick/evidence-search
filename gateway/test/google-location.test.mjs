import test from 'node:test'; import assert from 'node:assert/strict';
import { canonicalLocation, uule, locationCountry } from '../src/google-location.mjs';
import { GoogleSearch, googleSearchPolicy, BrowserProvider, SerperProvider } from '../src/google-search.mjs';
import { GoogleDirectSearch, googleDirectPolicy } from '../src/google-direct.mjs';
import { readFileSync } from 'node:fs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function fakeBrowser() {
  const calls = [];
  return { calls, provider: new BrowserProvider({ direct: { policy: { dailyLimit: 100 }, supportsPaging: false, waitMs: () => 0, status: () => ({}),
    async search(a) { calls.push(a); return { status: 'ok', results: [{ url: 'https://b.example.org/', title: 'B', snippet: 'b' }] }; } } }) };
}

test('canonical names: "City, ST" expands to the Google canonical form; other names keep their parts', () => {
  assert.equal(canonicalLocation('Pittsburgh, PA'), 'Pittsburgh,Pennsylvania,United States');
  assert.equal(canonicalLocation(' Sarasota ,  fl '), 'Sarasota,Florida,United States');
  assert.equal(canonicalLocation('Toronto, Ontario, Canada'), 'Toronto,Ontario,Canada');
  assert.equal(canonicalLocation('Pittsburgh,Pennsylvania,United States'), 'Pittsburgh,Pennsylvania,United States');
  assert.equal(canonicalLocation('Paris, XY'), 'Paris,XY', 'an unknown two-letter code is kept as given');
  for (const bad of ['', ' , ', 'a;b', 'x'.repeat(64), '<script>', null, 42]) assert.equal(canonicalLocation(bad), null, String(bad));
});

test('uule: fixed prefix, the length as one base64 character, the name in unpadded base64', () => {
  const name = 'Pittsburgh,Pennsylvania,United States';
  assert.equal(name.length, 37);
  assert.equal(uule(name), 'w+CAIQICIl' + Buffer.from(name).toString('base64').replace(/=+$/, ''));
  assert.equal(uule('A'), 'w+CAIQICIBQQ');
  assert.throws(() => uule('x'.repeat(64)), /invalid_location/);
  assert.equal(locationCountry(name), 'us');
  assert.equal(locationCountry('Toronto,Ontario,Canada'), null);
});

test('policy: RESEARCH_GOOGLE_LOCATION sets the default; a name that cannot be a place is refused', () => {
  assert.equal(googleSearchPolicy({}).location, null);
  assert.equal(googleSearchPolicy({ RESEARCH_GOOGLE_LOCATION: 'Pittsburgh, PA' }).location, 'Pittsburgh,Pennsylvania,United States');
  assert.throws(() => googleSearchPolicy({ RESEARCH_GOOGLE_LOCATION: 'a;b' }), /invalid_google_configuration/);
});

test('search: the default location is sent and recorded; a named one wins; each location is cached apart', async () => {
  const b = fakeBrowser();
  const g = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_LOCATION: 'Pittsburgh, PA' }), browser: b.provider });
  const d = await g.search({ query: 'used trucks' });
  assert.equal(b.calls[0].location, 'Pittsburgh,Pennsylvania,United States');
  assert.equal(b.calls[0].country, 'us', 'a United States name implies gl=us');
  assert.equal(d.location, 'Pittsburgh,Pennsylvania,United States'); assert.equal(d.location_source, 'default'); assert.equal(d.location_method, 'uule');
  const n = await g.search({ query: 'used trucks', location: 'Sarasota, FL' });
  assert.equal(b.calls.length, 2, 'another location is not served from the cache');
  assert.equal(n.location, 'Sarasota,Florida,United States'); assert.equal(n.location_source, 'request');
  const again = await g.search({ query: 'used trucks', location: 'Sarasota,Florida,United States' });
  assert.equal(again.cached, true);
  const bad = await g.search({ query: 'used trucks', location: 'a;b' });
  assert.equal(bad.status, 'invalid_arguments'); assert.equal(bad.reason, 'location_not_recognised');
  const none = new GoogleSearch({ policy: googleSearchPolicy({}), browser: fakeBrowser().provider });
  const r = await none.search({ query: 'used trucks' });
  assert.equal(r.location, undefined, 'no location is recorded when none was sent');
});

test('search: the SERP APIs get the canonical name as their location setting', async () => {
  let body;
  const g = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'serper', RESEARCH_GOOGLE_SERPER_KEY: 'sk' }),
    serper: new SerperProvider({ key: 'sk', endpoint: 'https://x/', fetchImpl: async (u, init) => { body = JSON.parse(init.body); return json(200, { organic: [{ position: 1, title: 'A', link: 'https://a.example.org/' }] }); } }) });
  const r = await g.search({ query: 'used trucks', location: 'Pittsburgh, PA' });
  assert.equal(body.location, 'Pittsburgh,Pennsylvania,United States'); assert.equal(body.gl, 'us');
  assert.equal(r.location_method, 'api_setting');
});

test('browser route: the location goes to the browser service as uule, and an older service that ignores it is refused', async () => {
  let sent;
  const mk = applied => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async (u, init) => {
    sent = JSON.parse(init.body); return json(200, { status: 'ok', params_applied: applied, results: [{ url: 'https://a.example.org/', title: 'A', snippet: 'a' }] }); } });
  const out = await mk(true).search({ query: 'used trucks', location: 'Pittsburgh,Pennsylvania,United States' });
  assert.equal(out.status, 'ok');
  assert.equal(sent.uule, uule('Pittsburgh,Pennsylvania,United States'));
  const old = await mk(undefined).search({ query: 'used trucks', location: 'Pittsburgh,Pennsylvania,United States' });
  assert.equal(old.status, 'unsupported');
});

test('browser route: the place Google says it used is kept on page_shape (signed out), sanitised', async () => {
  const html = readFileSync(new URL('./fixtures/google/serp-mixed.html', import.meta.url), 'utf8');
  const mk = shown => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(200, { status: 'ok', params_applied: true, html,
    results: [], page: { title: 'x', path: '/search', challenge_text: false, no_match: false, location_shown: shown } }) });
  const a = await mk({ place: 'Pittsburgh, PA', basis: 'based on your ip address', extra: 'dropped' }).search({ query: 'used trucks', location: 'Pittsburgh,Pennsylvania,United States' });
  assert.deepEqual(a.page_shape.location_shown, { place: 'Pittsburgh, PA', basis: 'based on your ip address' });
  const b = await mk(null).search({ query: 'used trucks' });
  assert.equal(b.page_shape.location_shown, null);
  const c = await mk({ place: 42 }).search({ query: 'used trucks' });
  assert.equal(c.page_shape.location_shown, null);
});

test('a failed browser call keeps its reason up to the engine entry (status and error type, never text)', async () => {
  const mk = body => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(502, body) });
  const a = await mk({ status: 'failed', error: 'TimeoutError' }).search({ query: 'used trucks' });
  assert.equal(a.status, 'engine_unavailable'); assert.equal(a.reason, 'failed:TimeoutError');
  const b = await mk({ status: 'failed', error: 'has spaces and <html>' }).search({ query: 'used trucks' });
  assert.equal(b.reason, 'failed');
  const direct = mk({ status: 'timeout' });
  const g = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser' }), browser: new BrowserProvider({ direct }) });
  const r = await g.search({ query: 'used trucks' });
  assert.equal(r.status, 'engine_unavailable'); assert.equal(r.reason, 'timeout');
});

test('location "none": no location at all, not even the default, recorded as location_source none', async () => {
  const b = fakeBrowser();
  const g = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_LOCATION: 'Pittsburgh, PA' }), browser: b.provider });
  const r = await g.search({ query: 'used trucks', location: 'none' });
  assert.equal(b.calls[0].location, null); assert.equal(b.calls[0].country, null);
  assert.equal(r.location, null); assert.equal(r.location_source, 'none');
  const d = await g.search({ query: 'used trucks' });
  assert.equal(b.calls.length, 2, 'the plain look and the default look are cached apart');
  assert.equal(d.location_source, 'default');
});

test('the Google cooldown and the day count survive a restart (state file)', async () => {
  const { mkdtempSync, readFileSync: rf } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'gd-')), 'google', 'direct.json');
  let t = 1e12;
  const mk = () => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => t, stateFile: file, fetchImpl: async () => json(200, { status: 'captcha' }) });
  const first = await mk().search({ query: 'used trucks' });
  assert.equal(first.status, 'engine_blocked');
  const saved = JSON.parse(rf(file, 'utf8'));
  assert.equal(saved.captcha, 1); assert.equal(saved.used, 1); assert.ok(saved.cooldownUntil > t);
  t += 60000;
  const again = mk();   // a redeploy: a new process reading the same state volume
  const r = await again.search({ query: 'used trucks' });
  assert.equal(r.status, 'engine_cooldown'); assert.ok(r.retry_after_s > 0);
  assert.equal(again.status().counters.captcha, 1); assert.equal(again.status().used_today, 1);
});
