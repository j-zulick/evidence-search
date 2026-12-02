// Open-only clients (RESEARCH_OPEN_ONLY_CLIENTS): the public site's visitor client may search the open engines and
// YaCy and nothing else. These tests prove a visitor can't reach Google or the answer engines by any route, even
// with RESEARCH_ANSWER_CLIENTS unset and even if the client were granted more tools. Synthetic data only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOnlyClients, openOnlyRefusal, OPEN_ONLY_TOOLS } from '../src/open-only.mjs';
import { EngineRouter } from '../src/engine-router.mjs';
import { createPlatform, toolSchemas } from '../src/platform.mjs';
import { PRESETS } from '../bin/clients.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'open-only-'));
const RESULTS = [{ url: 'https://docs.example/a', title: 'Kettle guide', content: 'How kettles work', engines: ['brave'], source_rank: 1 }];
const fakeSearch = () => {
  const calls = [];
  return { calls, engines: ['brave', 'bing'], status: () => ({}), close() {}, async search(args, clientID) { calls.push({ args, clientID }); return { status: 'ok', results: RESULTS }; } };
};
const baseEnv = () => ({ RESEARCH_STATE_DIR: tmp(), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false',
  OPENROUTER_API_KEY: 'sk-or-test-fake', RESEARCH_OPEN_ONLY_CLIENTS: 'visitor' });   // RESEARCH_ANSWER_CLIENTS deliberately unset

test('configuration: ids parsed, bad ids refused, empty means none', () => {
  assert.deepEqual([...openOnlyClients({ RESEARCH_OPEN_ONLY_CLIENTS: 'visitor, public-site' })], ['visitor', 'public-site']);
  assert.equal(openOnlyClients({}).size, 0);
  assert.throws(() => openOnlyClients({ RESEARCH_OPEN_ONLY_CLIENTS: 'bad id!' }), /invalid_open_only_clients/);
});

test('the public preset has neither serp nor geo_track_run, nor anything else that reaches Google or money', () => {
  assert.deepEqual(PRESETS.public, ['search', 'status']);
  for (const t of PRESETS.public) assert.ok(OPEN_ONLY_TOOLS.has(t), t);
  for (const t of ['serp', 'geo_track_run', 'track', 'grounded_answer', 'google_search', 'compare_search', 'research', 'research_start']) assert.ok(!PRESETS.public.includes(t), t);
});

test('pure rule: only open searches pass', () => {
  const kind = e => ({ kagi: 'paid', yacy: 'free', searxng: 'free', brave: 'open' })[e] ?? null;
  assert.equal(openOnlyRefusal('search', { query: 'q', sources: 'open' }, kind), null);
  assert.equal(openOnlyRefusal('search', { query: 'q', engines: ['searxng', 'yacy'], device: 'desktop' }, kind), null);
  assert.equal(openOnlyRefusal('search', { query: 'q', engines: ['brave'] }, kind), null);
  assert.equal(openOnlyRefusal('research_search', { query: 'q' }, kind), null);
  assert.equal(openOnlyRefusal('status', {}, kind), null);
  const r = (n, a) => openOnlyRefusal(n, a, kind)?.reason;
  assert.equal(r('search', { query: 'q', sources: 'both' }), 'sources_must_be_open');
  assert.equal(r('search', { query: 'q', sources: 'google' }), 'sources_must_be_open');
  assert.equal(r('search', { query: 'q', engines: 'free' }), 'engines_must_be_named');
  assert.equal(r('search', { query: 'q', engines: 'all' }), 'engines_must_be_named');
  assert.equal(r('search', { query: 'q', sources: 'open', device: 'mobile' }), 'engines_must_be_named');
  assert.equal(r('search', { query: 'q', engines: ['searxng', 'google'] }), 'engine_not_open');
  assert.equal(r('search', { query: 'q', engines: ['kagi'] }), 'engine_not_open');
  assert.equal(r('search', { query: 'q', engines: ['duckduckgo'] }), 'engine_not_open');
  assert.equal(r('search', { query: 'q', engines: ['searxng'], session: 'signed_in' }), 'signed_in_needs_google');
  assert.equal(r('research_search', { query: 'q', engines: ['google'] }), 'engine_not_open');
  for (const t of ['serp', 'serp_features', 'geo_track_run', 'track', 'grounded_answer', 'google_search', 'compare_search', 'research', 'research_start', 'plan_research', 'read', 'read_page', 'crawl', 'crawl_site', 'analyze_page'])
    assert.equal(r(t, {}), 'tool_not_available_to_open_only_clients', t);
});

test('platform: a visitor cannot reach the answer engines or Google by any route; other clients are unaffected', async () => {
  const svc = fakeSearch();
  const p = createPlatform(baseEnv(), { searchService: svc });
  const refused = async (name, args) => { const out = await p.call('visitor', name, args); assert.equal(out.status, 'open_engines_only', `${name} ${JSON.stringify(args)} -> ${out.status}`); };
  // every route that reaches the answer engines (OpenRouter money, Google AI Mode)
  await refused('serp', { query: 'best kettle', action: 'answers' });
  await refused('serp', { query: 'best kettle', action: 'answers', answer_engines: ['google_ai_mode'] });
  await refused('track', { action: 'run', set: { name: 'kettles', target_domain: 'kettle.example', queries: [{ query: 'best kettle' }], answer_engines: ['chatgpt'] } });
  await refused('geo_track_run', { set: { name: 'kettles', target_domain: 'kettle.example', queries: [{ query: 'best kettle' }], answer_engines: ['chatgpt'] } });
  await refused('serp', { query: 'best kettle', action: 'import', html: '<html><body>' + 'synthetic page '.repeat(10) + '</body></html>', surface: 'ai_mode' });
  // every route that reaches Google
  await refused('search', { query: 'best kettle' });
  await refused('search', { query: 'best kettle', sources: 'google' });
  await refused('search', { query: 'best kettle', engines: 'free' });
  await refused('search', { query: 'best kettle', engines: ['google'] });
  await refused('google_search', { query: 'best kettle' });
  await refused('compare_search', { query: 'best kettle' });
  await refused('serp', { query: 'best kettle' });
  await refused('serp_features', { query: 'best kettle' });
  await refused('grounded_answer', { question: 'what is a kettle?' });
  await refused('research', { question: 'what is the best kettle?' });
  await refused('research_search', { query: 'best kettle', engines: ['google'] });
  assert.equal(svc.calls.length, 0, 'nothing reached a search engine');
  // what a visitor may do
  const open = await p.call('visitor', 'search', { query: 'best kettle', sources: 'open' });
  assert.equal(open.status, 'ok'); assert.deepEqual(open.results.map(x => x.url), ['https://docs.example/a']);
  const named = await p.call('visitor', 'search', { query: 'best kettle', engines: ['searxng'], device: 'desktop' });
  assert.notEqual(named.status, 'open_engines_only');
  // the operator's own client is not limited by the visitor rule
  const joe = await p.call('joe', 'serp', { query: 'best kettle', action: 'answers', answer_engines: ['chatgpt'] });
  assert.notEqual(joe.status, 'open_engines_only');
  assert.ok(toolSchemas.search);
  p.close?.();
});

test('router: an open-only client never gets the browser engines or the Google fallback, even when results are weak', async () => {
  const google = { calls: 0, async search() { this.calls++; return { status: 'ok', results: [{ url: 'https://g.example/x', title: 'x' }] }; } };
  const weak = { engines: [], status: () => ({}), async search() { return { status: 'ok', results: [] }; } };
  const policy = { auto: [], cacheMs: 0, fallback: ['google'], fallbackWaitS: 0 };
  const r = new EngineRouter({ search: weak, google, policy, openOnly: new Set(['visitor']) });
  await r.search({ query: 'best gooseneck kettle', pageno: 1 }, 'visitor');
  assert.equal(google.calls, 0, 'no Google fallback for the visitor');
  const named = await r.search({ query: 'best gooseneck kettle', engines: ['google'] }, 'visitor');
  assert.equal(named.status, 'open_engines_only'); assert.equal(google.calls, 0);
  await r.search({ query: 'best gooseneck kettle', pageno: 1 }, 'joe');
  assert.equal(google.calls, 1, 'other clients keep the fallback');
});
