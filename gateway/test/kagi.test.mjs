// Optional paid Kagi provider: request shape, mapping (URL, title, rank only), persisted daily cap, auth failure stops
// further calls, 429 / 402 mapping, engines=free never asks it, engines=all does. Synthetic fixture and fake fetch only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { kagiPolicy, kagiProvider, kagiItems, kagiBlocks, kagiBody, createKagi, KAGI_ENDPOINT } from '../src/search/kagi.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';
import { createPlatform } from '../src/platform.mjs';

const FX = JSON.parse(readFileSync(new URL('./fixtures/kagi-search.json', import.meta.url), 'utf8'));
const KEY = 'synthetic-kagi-key-000';
const res = (status, body = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function fake(responses) {
  const calls = [];
  const queue = Array.isArray(responses) ? [...responses] : null;
  return { calls, fetchImpl: async (url, init) => { calls.push({ url: String(url), init }); return queue ? queue.shift() : responses(); } };
}
const make = (f, { limit = 100, stateDir = null, now } = {}) => kagiProvider({ policy: { key: KEY, dailyLimit: limit }, fetchImpl: f.fetchImpl, stateDir, ...(now ? { now } : {}) });

test('kagi policy: off without a key; key file preferred; cap default 100, range 0..10000', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kagi-'));
  try {
    assert.equal(kagiPolicy({}).key, null); assert.equal(kagiPolicy({}).dailyLimit, 100);
    assert.equal(createKagi({}), null, 'no key: not registered');
    writeFileSync(join(dir, 'k'), 'from-file\n');
    assert.equal(kagiPolicy({ RESEARCH_KAGI_API_KEY_FILE: join(dir, 'k'), RESEARCH_KAGI_API_KEY: 'from-env' }).key, 'from-file');
    assert.equal(kagiPolicy({ RESEARCH_KAGI_API_KEY: 'from-env' }).key, 'from-env');
    assert.equal(kagiPolicy({ RESEARCH_KAGI_DAILY_LIMIT: '0' }).dailyLimit, 0);
    for (const v of ['-1', '10001', '1.5', 'x']) assert.throws(() => kagiPolicy({ RESEARCH_KAGI_DAILY_LIMIT: v }), /invalid_kagi_configuration/);
    assert.throws(() => kagiPolicy({ RESEARCH_KAGI_API_KEY_FILE: join(dir, 'missing') }), /invalid_kagi_configuration/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kagi request: POST v1 search with a Bearer key and a JSON body (page, limit, safe search, time filters)', async () => {
  const f = fake([res(200, FX)]);
  await make(f).run({ query: 'gooseneck kettle', num: 5, page: 2, time_range: 'week', safe: 'off' });
  const [c] = f.calls;
  assert.equal(c.url, KAGI_ENDPOINT); assert.equal(c.init.method, 'POST'); assert.equal(c.init.redirect, 'error');
  assert.equal(c.init.headers.authorization, 'Bearer ' + KEY);
  assert.deepEqual(JSON.parse(c.init.body), { query: 'gooseneck kettle', limit: 5, safe_search: false, page: 2, lens: { time_relative: 'week' } });
  assert.ok(c.init.signal instanceof AbortSignal);
  assert.deepEqual(kagiBody({ query: 'q', time_range: 'year' }, Date.parse('2026-11-26T00:00:00Z')), { query: 'q', limit: 10, safe_search: true, filters: { after: '2025-11-26' } });
});

test('kagi mapping: organic results only; URL, title and rank kept, snippets and typed blocks dropped', async () => {
  const items = kagiItems(FX, 10);
  assert.deepEqual(items, [
    { url: 'https://www.brightkettle.example/guide', title: 'Gooseneck kettle guide', snippet: null, engine: 'kagi', rank: 1 },
    { url: 'https://reviews.example/kettles', title: 'Best kettles', snippet: null, engine: 'kagi', rank: 2 },
    { url: 'https://potline.example/slim', title: null, snippet: null, engine: 'kagi', rank: 3 },
  ]);
  assert.equal(kagiItems(FX, 1).length, 1);
  const r = await make(fake([res(200, FX)])).run({ query: 'kettle' });
  assert.equal(r.status, 'ok'); assert.equal(r.items.length, 3);
  const all = JSON.stringify(r);
  for (const gone of ['Kept out of storage', 'Also dropped', 'synthetic-trace', 'quietest', 'silent kettle', KEY]) assert.ok(!all.includes(gone), gone);
  assert.equal((await make(fake([res(200, { data: { search: [] } })])).run({ query: 'x' })).status, 'no_results');
  assert.equal((await make(fake([new Response('not json', { status: 200 })])).run({ query: 'x' })).status, 'bad_response');
});

test('kagi cap: persisted per day, survives a restart, resets the next day; cap 0 never calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kagi-cap-'));
  try {
    let t = Date.parse('2026-11-26T10:00:00Z');
    const f = fake(() => res(200, FX));
    const a = make(f, { limit: 2, stateDir: dir, now: () => t });
    assert.equal((await a.run({ query: 'one' })).status, 'ok');
    assert.equal((await a.run({ query: 'two' })).status, 'ok');
    assert.equal((await a.run({ query: 'three' })).status, 'daily_limit');
    assert.equal(f.calls.length, 2);
    const b = make(f, { limit: 2, stateDir: dir, now: () => t });   // restart
    assert.deepEqual(b.status(), { enabled: true, used_today: 2, daily_limit: 2 });
    assert.equal((await b.run({ query: 'four' })).status, 'daily_limit');
    t += 864e5;
    assert.equal((await b.run({ query: 'next day' })).status, 'ok');
    const z = fake(() => res(200, FX));
    assert.equal((await make(z, { limit: 0 }).run({ query: 'x' })).status, 'daily_limit'); assert.equal(z.calls.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kagi errors: 401/403 -> auth_failed and no further calls this process; 429 rate_limited; 402 quota_exhausted; 5xx provider_error', async () => {
  for (const code of [401, 403]) {
    const f = fake(() => res(code, { error: [{ code: '2', message: 'Unauthorized' }] }));
    const p = make(f);
    assert.equal((await p.run({ query: 'x' })).status, 'auth_failed');
    assert.equal((await p.run({ query: 'y' })).status, 'auth_failed');
    assert.equal(f.calls.length, 1, 'stops calling after an auth failure');
    assert.equal(p.status().auth_failed, true);
  }
  const rl = fake([res(429), res(200, FX)]), p = make(rl);
  assert.equal((await p.run({ query: 'x' })).status, 'rate_limited');
  assert.equal((await p.run({ query: 'x' })).status, 'ok', 'a rate limit is not sticky');
  assert.equal((await make(fake([res(402)])).run({ query: 'x' })).status, 'quota_exhausted');
  assert.equal((await make(fake([res(500)])).run({ query: 'x' })).status, 'provider_error');
  assert.equal((await make({ fetchImpl: async () => { throw new TypeError('network'); } }).run({ query: 'x' })).status, 'transport_error');
});

test('kagi in the registry: kind paid, absent from engines=free, present in engines=all and by name', async () => {
  const f = fake(() => res(200, FX));
  const free = { name: 'freebie', kind: 'free', run: async () => ({ status: 'ok', items: [{ url: 'https://reviews.example/kettles', title: 'Best kettles', rank: 1 }] }) };
  const reg = new SearchRegistry({ providers: [free, make(f)], now: () => new Date('2026-11-26T12:00:00Z') });
  assert.equal(reg.list().find(p => p.name === 'kagi').kind, 'paid');
  const a = await reg.search({ query: 'kettle', engines: 'free' });
  assert.equal(f.calls.length, 0); assert.equal(a.engines.kagi, undefined);
  const b = await reg.search({ query: 'kettle', engines: 'all' });
  assert.equal(f.calls.length, 1); assert.equal(b.engines.kagi.state, 'results');
  assert.deepEqual(b.results.find(r => r.url_key === 'reviews.example/kettles').ranks, { freebie: 1, kagi: 2 });
  await reg.search({ query: 'kettle', engines: ['kagi'] }); assert.equal(f.calls.length, 2);
  assert.ok(!JSON.stringify(reg.list()).includes(KEY));
});

test('research_status: kagi enabled/used_today/daily_limit, never the key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kagi-plat-'));
  try {
    const off = createPlatform({ RESEARCH_STATE_DIR: join(dir, 'a') });
    assert.deepEqual((await off.call('tester', 'research_status', {})).kagi, { enabled: false, used_today: 0, daily_limit: 100 });
    writeFileSync(join(dir, 'key'), KEY + '\n');
    const on = createPlatform({ RESEARCH_STATE_DIR: join(dir, 'b'), RESEARCH_KAGI_API_KEY_FILE: join(dir, 'key'), RESEARCH_KAGI_DAILY_LIMIT: '7' });
    const s = await on.call('tester', 'research_status', {});
    assert.deepEqual(s.kagi, { enabled: true, used_today: 0, daily_limit: 7 });
    assert.ok(!JSON.stringify(s).includes(KEY));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('typed blocks are counted per block on the engine entry; their contents are not kept', async () => {
  const json = { meta: {}, data: { search: [{ url: 'https://a.example/1', title: 'A' }], news: [{ url: 'https://n.example/' }, { url: 'https://n.example/2' }],
    adjacent_question: [{ q: 'x' }], infobox: { title: 'F-150' }, related_search: [], 'Bad Key': [1] } };
  assert.deepEqual(kagiBlocks(json), { news: 2, adjacent_question: 1, infobox: 1 });
  assert.equal(kagiBlocks({ data: { search: [] } }), null);
  const p = kagiProvider({ policy: { key: 'k', dailyLimit: 5 }, fetchImpl: async () => new Response(JSON.stringify(json), { status: 200 }) });
  const r = await p.run({ query: 'q', num: 5 });
  assert.deepEqual(r.blocks, { news: 2, adjacent_question: 1, infobox: 1 });
  assert.ok(!JSON.stringify(r).includes('n.example'), 'block contents are dropped');
});
