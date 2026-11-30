// Rebuild S4: signed-in vs signed-out Google capture. Synthetic pages only; no live Google call.
import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCookies, signedInPolicy, SignedInSession } from '../src/signed-in.mjs';
import { GoogleDirectSearch } from '../src/google-direct.mjs';
import { GoogleSearch, BrowserProvider, googleSearchPolicy } from '../src/google-search.mjs';
import { createProviders } from '../src/search/providers.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';
import { SerpStore } from '../src/search/store.mjs';

const COOKIES_JSON = JSON.stringify([
  { name: 'SID', value: 'synthetic-sid', domain: '.google.com', path: '/', expirationDate: 1893456000, secure: true, httpOnly: true },
  { name: 'NID', value: 'synthetic-nid', domain: 'www.google.com', path: '/' },
  { name: 'other', value: 'x', domain: '.example.com', path: '/' },
  { name: 'evil', value: 'x', domain: '.google.com.evil.example', path: '/' },
]);
const page = urls => `<html><body><div id="rso">${urls.map((u, i) => `<div class="MjjYud" data-hveid="R${i}"><a href="${u}"><h3>Result ${i + 1}</h3></a><div class="VwiC3b">snippet ${i + 1}</div></div>`).join('')}</div></body></html>`;
const SIGNED_OUT = ['https://brightkettle.example/gooseneck', 'https://steamco.example/kettles', 'https://reviews.example/best'];
const SIGNED_IN = ['https://steamco.example/kettles', 'https://brightkettle.example/gooseneck', 'https://forum.example/kettles'];

function browser({ session = 'ok', supportsSession = true, start = Date.parse('2026-11-26T12:00:00Z') } = {}) {
  const bodies = [];
  let t = start;
  const now = () => (t += 120000);
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (b.session === 'signed_in' && session === 'expired') return new Response(JSON.stringify({ status: 'not_signed_in' }), { status: 200 });
    const signedIn = b.session === 'signed_in';
    return new Response(JSON.stringify({ status: 'ok', results: [], html: page(signedIn ? SIGNED_IN : SIGNED_OUT), params_applied: true, device: 'desktop', device_applied: true,
      ...(supportsSession ? { session: b.session || 'signed_out', session_applied: true } : {}) }), { status: 200 });
  };
  const signedIn = new SignedInSession({ policy: signedInPolicy({ RESEARCH_GOOGLE_SIGNED_IN_ENABLED: 'true', RESEARCH_GOOGLE_SIGNED_IN_COOKIES_FILE: '/run/secrets/google-cookies.json', RESEARCH_GOOGLE_SIGNED_IN_DAILY_LIMIT: '3' }), readFile: () => COOKIES_JSON, now });
  const direct = new GoogleDirectSearch({ policy: { endpoint: 'http://camoufox.test', minIntervalMs: 5000, dailyLimit: 50, cooldownMs: 60000 }, signedIn, fetchImpl, now });
  return { bodies, direct, signedIn, google: new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser,serpapi', RESEARCH_GOOGLE_SERPAPI_KEY: 'k', RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), browser: new BrowserProvider({ direct }), now }) };
}

test('cookies: JSON and cookies.txt exports, Google domains only', () => {
  const j = parseCookies(COOKIES_JSON);
  assert.deepEqual(j.map(c => c.name), ['SID', 'NID']);
  assert.equal(j[0].expires, 1893456000); assert.equal(j[1].expires, -1); assert.equal(j[0].httpOnly, true);
  const txt = parseCookies('# Netscape HTTP Cookie File\n#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabc\n.example.com\tTRUE\t/\tFALSE\t0\tx\ty\n');
  assert.deepEqual(txt, [{ name: 'SID', value: 'abc', domain: '.google.com', path: '/', expires: 1893456000, secure: true, httpOnly: true }]);
  assert.equal(parseCookies(JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ name: 'c' + i, value: 'v', domain: '.google.com' })))).length, 30);
});

test('policy: off by default; on needs a cookies file; limits are bounded', () => {
  assert.equal(signedInPolicy({}), null);
  assert.throws(() => signedInPolicy({ RESEARCH_GOOGLE_SIGNED_IN_ENABLED: 'true' }), /invalid_signed_in_configuration/);
  assert.throws(() => signedInPolicy({ RESEARCH_GOOGLE_SIGNED_IN_ENABLED: 'true', RESEARCH_GOOGLE_SIGNED_IN_COOKIES_FILE: '/x', RESEARCH_GOOGLE_SIGNED_IN_DAILY_LIMIT: '5000' }), /invalid_signed_in_configuration/);
  assert.equal(signedInPolicy({ RESEARCH_GOOGLE_SIGNED_IN_ENABLED: 'true', RESEARCH_GOOGLE_SIGNED_IN_COOKIES_FILE: '/x' }).dailyLimit, 20);
});

test('browser route: signed-in sends the session cookies (no user agent), keeps its own cap, and tags the answer', async () => {
  const b = browser();
  const r = await b.google.search({ query: 'gooseneck kettle', session: 'signed_in' });
  assert.equal(r.status, 'ok'); assert.equal(r.session, 'signed_in'); assert.equal(r.provider, 'browser');
  assert.equal(r.results[0].url, 'https://steamco.example/kettles');
  const sent = b.bodies[0];
  assert.equal(sent.session, 'signed_in'); assert.deepEqual(sent.cookies.map(c => c.name), ['SID', 'NID']); assert.equal(sent.user_agent, undefined);
  const out = await b.google.search({ query: 'gooseneck kettle' });
  assert.equal(b.bodies[1].session, undefined); assert.equal(b.bodies[1].cookies, undefined, 'signed-out searches never carry the account cookies');
  assert.equal(out.session, undefined); assert.equal(out.results[0].url, 'https://brightkettle.example/gooseneck');
  await b.google.search({ query: 'kettle 2', session: 'signed_in' }); await b.google.search({ query: 'kettle 3', session: 'signed_in' });
  const capped = await b.google.search({ query: 'kettle 4', session: 'signed_in' });
  assert.equal(capped.status, 'daily_limit');
  assert.deepEqual(b.signedIn.status(), { enabled: true, cookies_loaded: 2, used_today: 3, daily_limit: 3, last_check: 'signed_in', paused: false });
  assert.doesNotMatch(JSON.stringify(b.direct.status()), /synthetic-sid/, 'status never shows cookie values');
});

test('browser route: a signed-out page pauses signed-in searches; an older service is refused; SERP APIs are never used', async () => {
  const b = browser({ session: 'expired' });
  const r = await b.google.search({ query: 'gooseneck kettle', session: 'signed_in' });
  assert.equal(r.status, 'session_expired');
  assert.deepEqual(r.attempts.map(a => a.provider), ['browser'], 'SerpApi is configured but never asked for signed-in');
  const again = await b.google.search({ query: 'gooseneck kettle 2', session: 'signed_in' });
  assert.equal(again.status, 'session_expired'); assert.equal(b.bodies.length, 1, 'paused: no second browser call');
  assert.equal(b.signedIn.status().paused, true);
  const old = browser({ supportsSession: false });
  const o = await old.google.search({ query: 'gooseneck kettle', session: 'signed_in' });
  assert.equal(o.status, 'engine_unavailable'); assert.equal(o.attempts[0].reason, 'browser service predates signed-in capture');
});

test('registry and store: signed-in vs signed-out side by side; without the feature, signed-in is left out', async () => {
  const b = browser();
  const reg = new SearchRegistry({ providers: createProviders({ google: b.google }) });
  const store = new SerpStore({ file: ':memory:' });
  for (const session of ['signed_out', 'signed_in']) {
    const r = await reg.search({ query: 'gooseneck kettle', engines: ['google'], session });
    assert.equal(r.status, 'ok', session); assert.equal(r.results[0].capture.session, session);
    store.saveSearch('c1', r);
  }
  const c = store.compare('c1', { query: 'gooseneck kettle', conditions: [{ session: 'signed_out' }, { session: 'signed_in' }] });
  assert.equal(c.status, 'ok');
  assert.deepEqual(c.pages.find(p => p.url_key === 'brightkettle.example/gooseneck').ranks, [1, 2]);
  assert.deepEqual(c.pages.find(p => p.url_key === 'forum.example/kettles').ranks, [null, 3]);
  assert.equal(c.overlap_top, 0.5);
  const off = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser' }), browser: new BrowserProvider({ direct: new GoogleDirectSearch({ policy: { endpoint: 'http://x.test', minIntervalMs: 5000, dailyLimit: 5, cooldownMs: 60000 } }) }) });
  assert.deepEqual(off.supportsSessions, ['signed_out']);
  const r = await new SearchRegistry({ providers: createProviders({ google: off }) }).search({ query: 'q', engines: ['google'], session: 'signed_in' });
  assert.deepEqual(r.left_out, { google: 'session_not_supported' });
});

test('browser route: signed_in_unpersonalized uses the same account and cap, is sent and tagged as its own session, and never falls to a SERP API', async () => {
  const b = browser();
  const r = await b.google.search({ query: 'gooseneck kettle', session: 'signed_in_unpersonalized' });
  assert.equal(r.status, 'ok'); assert.equal(r.session, 'signed_in_unpersonalized'); assert.equal(r.provider, 'browser');
  assert.equal(b.bodies[0].session, 'signed_in_unpersonalized'); assert.deepEqual(b.bodies[0].cookies.map(c => c.name), ['SID', 'NID']);
  const personalised = await b.google.search({ query: 'gooseneck kettle', session: 'signed_in' });
  assert.equal(personalised.session, 'signed_in'); assert.equal(b.bodies.length, 2, 'the two signed-in sessions are cached apart');
  assert.equal(b.signedIn.status().used_today, 2, 'both count against the signed-in daily cap');
  assert.ok(b.google.supportsSessions.includes('signed_in_unpersonalized'));
  const old = browser({ supportsSession: false });
  assert.notEqual((await old.google.search({ query: 'kettle', session: 'signed_in_unpersonalized' })).status, 'ok', 'a browser service that cannot confirm the session is refused');
});
