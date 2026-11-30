// routing-20261110 (A2): engine-router + query-routing patch. Offline; fakes only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { EngineRouter, engineRouterPolicy, fuseRRF, urlKey, createEngineRouter } from '../src/engine-router.mjs';
import { DdgDirectSearch } from '../src/ddg-direct.mjs';

const R = (host, n, engine) => Array.from({ length: n }, (_, i) => ({ url: `https://${host}/p${i}`, title: `${host} ${i}`, content: 'c', engines: [engine] }));
function fakeSearx(results = R('a.example', 3, 'brave')) {
  const calls = [];
  return { calls, status: () => ({ routing: { enabled: true } }), async search(args, client) { calls.push({ args, client }); return { status: 'ok', query: args.query, results, attempts: [{ engine: 'brave', status: 'ok' }], routing: { mode: args.engines ? 'explicit' : 'automatic' }, limitations: ['x'], cache_hit: false }; } };
}
function fakeTool(engine, { status = 'ok', results } = {}) {
  const calls = [];
  return { calls, async search(a) { calls.push(a); return { status, engine, results: status === 'ok' ? (results || R(engine === 'google_direct' ? 'g.example' : 'd.example', 2, engine)) : [], ...(status === 'rate_limited' ? { retry_after_s: 7 } : {}) }; } };
}
const ARGS = { query: 'postgres merge returning', language: 'en', categories: 'general', safesearch: '1', pageno: 1, num_results: 8 };

test('policy: off by default, validates values', () => {
  assert.equal(engineRouterPolicy({}), null);
  assert.deepEqual(engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }), { auto: ['duckduckgo'], cacheMs: 300000, fallback: ['google'], fallbackWaitS: 25 });
  assert.throws(() => engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'yes' }), /invalid_browser_routing/);
  assert.throws(() => engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on', RESEARCH_BROWSER_AUTO_ENGINES: 'bing' }), /invalid_browser_routing/);
  assert.deepEqual(engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on', RESEARCH_BROWSER_AUTO_ENGINES: 'duckduckgo,google', RESEARCH_BROWSER_CACHE_MS: '0', RESEARCH_BROWSER_FALLBACK_ENGINES: '' }), { auto: ['duckduckgo', 'google'], cacheMs: 0, fallback: [], fallbackWaitS: 25 });
  assert.throws(() => engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on', RESEARCH_BROWSER_FALLBACK_ENGINES: 'bing' }), /invalid_browser_routing/);
});

test('off: research_search is passed through untouched (identical object)', async () => {
  const sx = fakeSearx(), ddg = fakeTool('duckduckgo_direct');
  const r = createEngineRouter({ env: {}, search: sx, google: null, ddg });
  const out = await r.search({ ...ARGS, engines: ['duckduckgo'] }, 'c1');
  assert.deepEqual(sx.calls[0].args.engines, ['duckduckgo']); assert.equal(ddg.calls.length, 0);
  assert.equal(out.routing.browser, undefined); assert.equal(r.status().browser_routing.enabled, false);
});

test('explicit google only -> browser tool only, SearXNG not called', async () => {
  const sx = fakeSearx(), g = fakeTool('google_direct');
  const r = new EngineRouter({ search: sx, google: g, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search({ ...ARGS, engines: ['google'] }, 'c1');
  assert.equal(sx.calls.length, 0); assert.equal(g.calls.length, 1); assert.equal(g.calls[0].language, 'en');
  assert.equal(out.status, 'ok'); assert.ok(out.results.every(x => x.engines.includes('google_direct')));
  assert.deepEqual(out.routing.browser, { mode: 'explicit', engines: ['google_direct'], searxng_engines: [] });
});

test('explicit brave+duckduckgo -> SearXNG gets brave only, DDG via browser, results fused', async () => {
  const sx = fakeSearx(), d = fakeTool('duckduckgo_direct');
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search({ ...ARGS, engines: ['brave', 'duckduckgo'] }, 'c1');
  assert.deepEqual(sx.calls[0].args.engines, ['brave']); assert.equal(d.calls[0].region, 'us-en');
  assert.equal(out.results.length, 5);
  assert.deepEqual(out.attempts.map(a => a.engine), ['brave', 'duckduckgo_direct']);
  assert.ok(out.limitations.some(l => l.includes('duckduckgo_direct')));
});

test('explicit SearXNG-only engines -> untouched passthrough', async () => {
  const sx = fakeSearx(), d = fakeTool('duckduckgo_direct');
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search({ ...ARGS, engines: ['bing'] }, 'c1');
  assert.equal(d.calls.length, 0); assert.equal(out.routing.browser, undefined);
});

test('automatic (research jobs path) adds duckduckgo_direct; duplicates merge engines', async () => {
  const shared = { url: 'https://www.shared.example/doc/?utm_source=x#top', title: 'S', content: null, engines: ['brave'] };
  const sx = fakeSearx([shared, ...R('a.example', 2, 'brave')]);
  const d = fakeTool('duckduckgo_direct', { results: [{ url: 'https://shared.example/doc', title: 'S2', content: 'snippet', engines: ['duckduckgo_direct'] }, ...R('d.example', 1, 'duckduckgo_direct')] });
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search(ARGS, 'c1');
  assert.equal(sx.calls[0].args.engines, undefined, 'SearXNG keeps its own automatic routing');
  assert.equal(out.results[0].url, shared.url, 'found by both engines -> ranked first');
  assert.deepEqual(out.results[0].engines, ['brave', 'duckduckgo_direct']); assert.equal(out.results[0].content, 'snippet');
  assert.equal(out.results.length, 4); assert.equal(out.routing.browser.mode, 'automatic');
});

test('rate-limited browser engine -> SearXNG results still returned, status partial, retry hint', async () => {
  const sx = fakeSearx(), d = fakeTool('duckduckgo_direct', { status: 'rate_limited' });
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search(ARGS, 'c1');
  assert.equal(out.status, 'partial'); assert.equal(out.results.length, 3);
  assert.deepEqual(out.attempts.at(-1), { engine: 'duckduckgo_direct', status: 'rate_limited', results: 0, provenance: 'camoufox_browser', retry_after_s: 7 });
});

test('automatic search skips browser engines for time_range and later pages', async () => {
  const sx = fakeSearx(), d = fakeTool('duckduckgo_direct');
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  await r.search({ ...ARGS, time_range: 'month' }, 'c1'); await r.search({ ...ARGS, pageno: 2 }, 'c1');
  assert.equal(d.calls.length, 0); assert.equal(sx.calls.length, 2);
  const out = await r.search({ ...ARGS, time_range: 'day', engines: ['duckduckgo'] }, 'c1');
  assert.equal(out.attempts[0].status, 'time_range_not_supported'); assert.equal(d.calls.length, 0);
});

test('browser results are cached (no second browser query for the same search)', async () => {
  let t = 1000; const sx = fakeSearx(), d = fakeTool('duckduckgo_direct');
  const r = new EngineRouter({ search: sx, ddg: d, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }), now: () => t });
  await r.search(ARGS, 'c1'); const second = await r.search(ARGS, 'c2');
  assert.equal(d.calls.length, 1); assert.equal(second.attempts.at(-1).cache_hit, true);
  t += 300001; await r.search(ARGS, 'c1'); assert.equal(d.calls.length, 2);
});

test('missing tool -> engine_unavailable attempt; tool throwing never fails the search', async () => {
  const sx = fakeSearx();
  const boom = { search: async () => { throw new Error('socket hang up'); } };
  const r = new EngineRouter({ search: sx, ddg: boom, google: null, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  const out = await r.search({ ...ARGS, engines: ['brave', 'google', 'duckduckgo'] }, 'c1');
  assert.deepEqual(out.attempts.slice(1).map(a => [a.engine, a.status]), [['google_direct', 'engine_unavailable'], ['duckduckgo_direct', 'engine_unavailable']]);
  assert.equal(out.results.length, 3); assert.equal(out.status, 'partial');
});

test('works with the real DdgDirectSearch (its rate limit applies; non-English region mapping)', async () => {
  let t = 1e9; const posted = [];
  const fetchImpl = async (url, init) => { posted.push(JSON.parse(init.body)); return { status: 200, json: async () => ({ status: 'ok', results: [{ url: 'https://duckduckgo.com/l/?uddg=' + encodeURIComponent('https://x.example/a'), title: 'X' }] }) }; };
  const ddg = new DdgDirectSearch({ policy: { endpoint: 'http://cf', minIntervalMs: 10000, dailyLimit: 5, cooldownMs: 60000 }, fetchImpl, now: () => t });
  const r = new EngineRouter({ search: fakeSearx(), ddg, policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on', RESEARCH_BROWSER_CACHE_MS: '0' }), now: () => t });
  const a = await r.search({ ...ARGS, language: 'de' }, 'c1');
  assert.equal(posted[0].kl, 'de-de'); assert.ok(a.results.some(x => x.url === 'https://x.example/a' && x.engines.includes('duckduckgo_direct')));
  const b = await r.search({ ...ARGS, query: 'second query' }, 'c1');
  assert.equal(b.attempts.at(-1).status, 'rate_limited'); assert.equal(posted.length, 1);
});

test('status reports routing config and counters', async () => {
  const r = new EngineRouter({ search: fakeSearx(), ddg: fakeTool('duckduckgo_direct'), policy: engineRouterPolicy({ RESEARCH_BROWSER_ROUTING: 'on' }) });
  await r.search(ARGS, 'c1');
  const s = r.status().browser_routing;
  assert.deepEqual([s.enabled, s.auto_engines, s.available, s.counters.routed], [true, ['duckduckgo_direct'], ['duckduckgo_direct'], 1]);
});

test('urlKey / fuseRRF basics', () => {
  assert.equal(urlKey('https://WWW.A.example/x/?utm_medium=y&id=2#f'), 'a.example/x?id=2');
  const f = fuseRRF([{ results: R('a', 2, 'brave') }, { results: R('a', 1, 'ddg') }], 10);
  assert.equal(f.length, 2); assert.deepEqual(f[0].engines, ['brave', 'ddg']);
});

test('query-routing patch: off = unchanged; on = google/duckduckgo omitted as browser_routed', async () => {
  const cfg = { engines: ['brave', 'bing', 'duckduckgo', 'google cse'].map(name => ({ name, enabled: true, categories: ['general'], time_range_support: true })) };
  const args = { query: 'compare postgres vs mysql', categories: 'general', now: 0 };
  delete process.env.RESEARCH_BROWSER_ROUTING;
  const off = await import('../src/query-routing.mjs?off');
  const offRoute = off.routeQuery(args, ['brave', 'bing', 'duckduckgo'], cfg);
  assert.ok(offRoute.initial.includes('duckduckgo'), 'with browser routing off, duckduckgo stays a SearXNG engine for comparison queries');
  assert.ok(!offRoute.omitted.some(x => x.reason === 'browser_routed'));
  process.env.RESEARCH_BROWSER_ROUTING = 'on';
  const on = await import('../src/query-routing.mjs?on');
  const r = on.routeQuery(args, ['brave', 'bing', 'duckduckgo'], cfg);
  assert.ok(!r.initial.includes('duckduckgo') && !r.reserve.includes('duckduckgo'));
  assert.deepEqual(r.omitted, [{ engine: 'duckduckgo', reason: 'browser_routed' }]);
  delete process.env.RESEARCH_BROWSER_ROUTING;
});

// Fallback (seen live 30 Nov: the open engines answered a question with dictionary pages for one of its words).
const JUNK = [
  { url: 'https://dictionary.example/does', title: 'DOES Definition and Meaning', engines: ['bing'] },
  { url: 'https://grammar.example/do-vs-does', title: 'Do vs Does in English', engines: ['bing'] },
  { url: 'https://trucks.example.com/fx4-package', title: 'FX4 package contents explained', engines: ['bing'] },
];
const GOOD = [
  { url: 'https://forum.example.org/fx4-package-include', title: 'What does the FX4 package include', engines: ['google_direct'] },
  { url: 'https://dealer.example.net/fx4', title: 'FX4 off-road package details', engines: ['google_direct'] },
  { url: 'https://trucks.example.com/fx4-package', title: 'FX4 package contents explained', engines: ['google_direct'] },
];
const FQ = { ...ARGS, query: 'what does the fx4 package include' };
const ENV = { RESEARCH_BROWSER_ROUTING: 'on', RESEARCH_BROWSER_AUTO_ENGINES: '' };

test('fallback: weak open-engine results bring in Google; its results lead and off-topic ones are left out', async () => {
  const sx = fakeSearx(JUNK), google = fakeTool('google_direct', { results: GOOD });
  const r = createEngineRouter({ env: ENV, search: sx, google, ddg: null });
  const out = await r.search(FQ, 'c1');
  assert.equal(google.calls.length, 1);
  assert.deepEqual(out.routing.browser.fallback, { reason: 'few_on_topic_results', on_topic_before: 1, engines: ['google_direct'], open_results_left_out: 2 });
  assert.deepEqual(out.results.map(x => x.url), ['https://trucks.example.com/fx4-package', 'https://forum.example.org/fx4-package-include', 'https://dealer.example.net/fx4']);
  assert.deepEqual(out.results[0].engines.sort(), ['bing', 'google_direct']);
  assert.ok(out.attempts.some(a => a.engine === 'google_direct' && a.status === 'ok'));
  assert.equal(r.status().browser_routing.counters.fallbacks, 1);
});

test('fallback: not used when the open engines answer on topic, when turned off, or for an explicit engine list', async () => {
  const onTopic = R('a.example', 3, 'brave').map((x, i) => ({ ...x, title: 'Postgres merge returning guide ' + i }));
  let google = fakeTool('google_direct', { results: GOOD });
  await createEngineRouter({ env: ENV, search: fakeSearx(onTopic), google, ddg: null }).search(ARGS, 'c1');
  assert.equal(google.calls.length, 0, 'on-topic answer');
  google = fakeTool('google_direct', { results: GOOD });
  const off = await createEngineRouter({ env: { ...ENV, RESEARCH_BROWSER_FALLBACK_ENGINES: '' }, search: fakeSearx(JUNK), google, ddg: null }).search(FQ, 'c1');
  assert.equal(google.calls.length, 0, 'turned off'); assert.equal(off.routing?.browser?.fallback, undefined);
  google = fakeTool('google_direct', { results: GOOD });
  await createEngineRouter({ env: ENV, search: fakeSearx(JUNK), google, ddg: null }).search({ ...FQ, engines: ['bing'] }, 'c1');
  assert.equal(google.calls.length, 0, 'explicit engines are never widened');
});

test('fallback: a rate-limited Google is waited for once; if it still has nothing, the open results stay', async () => {
  let n = 0; const slept = [];
  const google = { async search() { n++; return n === 1 ? { status: 'rate_limited', results: [], retry_after_s: 7 } : { status: 'ok', results: GOOD }; } };
  const r = new EngineRouter({ search: fakeSearx(JUNK), google, policy: engineRouterPolicy(ENV), sleep: async ms => { slept.push(ms); } });
  const out = await r.search(FQ, 'c1');
  assert.deepEqual(slept, [7250]); assert.equal(n, 2); assert.equal(out.results.length, 3);
  const limited = { async search() { return { status: 'rate_limited', results: [], retry_after_s: 600 }; } };
  const r2 = new EngineRouter({ search: fakeSearx(JUNK), google: limited, policy: engineRouterPolicy(ENV), sleep: async () => { throw Error('must not wait 600 s'); } });
  const out2 = await r2.search(FQ, 'c1');
  assert.equal(out2.results.length, 3, 'open results kept, nothing left out'); assert.equal(out2.routing.browser.fallback.open_results_left_out, 0);
  assert.equal(out2.status, 'partial');
});
