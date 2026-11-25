// v1.4: grounded_answer — verbatim pass-through, budget, failure modes, and the compliance limits (no MCP, no crawling).
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createPlatform } from '../src/platform.mjs';
import { parseGrounded, groundingPolicy, GeminiGrounding } from '../src/gemini-grounding.mjs';
import { SCOPE_TOOLS } from '../src/oauth.mjs';

const FIX = JSON.parse(readFileSync(new URL('./fixtures/gemini-grounded.json', import.meta.url)));
const KEY = 'AIza-should-never-leak';
const base = () => ({ RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'gg-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false', GEMINI_API_KEY: KEY });
const fakeSearch = { status: () => ({}), close() {} };
const ok = body => async () => new Response(JSON.stringify(body), { status: 200 });

test('parseGrounded keeps answer, sources, supports and suggestions unmodified', () => {
  const g = parseGrounded(FIX);
  assert.equal(g.answer, FIX.candidates[0].content.parts[0].text);
  assert.deepEqual(g.sources.map(s => s.title), ['parks.example.gov', 'trailnews.example']);
  assert.equal(g.sources[0].uri, FIX.candidates[0].groundingMetadata.groundingChunks[0].web.uri, 'redirect URI passed through, not resolved');
  assert.deepEqual(g.supports[0], { start_index: 0, end_index: 56, text: 'Ridgeline Trail reopened on March 3 after bridge repairs.', source_indices: [0, 1] });
  assert.equal(g.search_suggestions_html, FIX.candidates[0].groundingMetadata.searchEntryPoint.renderedContent);
  assert.equal(g.grounded, true);
  assert.equal(parseGrounded({ candidates: [{ content: { parts: [{ text: 'no search needed' }] } }] }).grounded, false);
});

test('request shape: google_search tool, key in header only, distinct queries counted toward the daily cap', async () => {
  let seen;
  const g = new GeminiGrounding({ policy: groundingPolicy({ GEMINI_API_KEY: KEY, RESEARCH_GROUNDING_DAILY_QUERY_CAP: '3' }), fetchImpl: async (url, init) => { seen = { url, init }; return new Response(JSON.stringify(FIX)); } });
  const r = await g.answer({ question: 'When did Ridgeline Trail reopen?' });
  assert.ok(seen.url.endsWith('/models/gemini-3.5-flash:generateContent')); assert.ok(!seen.url.includes(KEY));
  assert.equal(seen.init.headers['x-goog-api-key'], KEY);
  assert.deepEqual(JSON.parse(seen.init.body).tools, [{ google_search: {} }]);
  assert.equal(r.status, 'ok'); assert.equal(r.engine, 'google_grounded'); assert.equal(r.queries_used, 2);
  assert.deepEqual(r.budget, { queries_used_today: 2, daily_query_cap: 3 });
  assert.ok(r.display_requirements.do_not.length >= 4);
  await g.answer({ question: 'again' });
  const blocked = await g.answer({ question: 'third' });
  assert.equal(blocked.status, 'grounding_budget_exhausted');
});

test('budget resets at UTC midnight; per-request limit is flagged', async () => {
  let t = Date.parse('2026-11-12T23:59:00Z');
  const g = new GeminiGrounding({ policy: groundingPolicy({ GEMINI_API_KEY: KEY, RESEARCH_GROUNDING_DAILY_QUERY_CAP: '2', RESEARCH_GROUNDING_MAX_QUERIES_PER_REQUEST: '1' }), fetchImpl: ok(FIX), now: () => t });
  const r = await g.answer({ question: 'q' }); assert.deepEqual(r.flags, ['queries_over_per_request_limit']);
  assert.equal((await g.answer({ question: 'q' })).status, 'grounding_budget_exhausted');
  t += 120000; assert.equal((await g.answer({ question: 'q' })).status, 'ok');
});

test('failures are reported, never thrown or leaked', async () => {
  const mk = f => new GeminiGrounding({ policy: groundingPolicy({ GEMINI_API_KEY: KEY }), fetchImpl: f });
  assert.equal((await mk(async () => new Response('{"error":{"message":"key ' + KEY + ' bad"}}', { status: 400 })).answer({ question: 'q' })).status, 'grounding_failed');
  assert.equal((await mk(async () => new Response('slow down', { status: 429 })).answer({ question: 'q' })).status, 'grounding_rate_limited');
  assert.equal((await mk(async () => { throw new TypeError('net'); }).answer({ question: 'q' })).status, 'grounding_unavailable');
  assert.equal((await mk(async () => new Response('not json')).answer({ question: 'q' })).status, 'grounding_failed');
});

test('platform: off without a key; on with a key over /v1/call; never registered over MCP or granted by OAuth scopes', async () => {
  const off = createPlatform({ ...base(), GEMINI_API_KEY: '' }, { searchService: fakeSearch });
  assert.equal((await off.call('c1', 'grounded_answer', { question: 'abc?' })).status, 'grounding_disabled'); off.close();
  const p = createPlatform(base(), { searchService: fakeSearch, groundingFetch: ok(FIX) });
  const r = await p.call('web-app', 'grounded_answer', { question: 'When did Ridgeline Trail reopen?' });
  assert.equal(r.status, 'ok');
  const s = await p.call('web-app', 'research_status', {});
  assert.equal(s.google_grounded.enabled, true); assert.equal(s.google_grounded.mcp, false); assert.ok(!JSON.stringify(s).includes(KEY));
  const server = p.mcp('web-app', ['grounded_answer', 'research_status']);
  assert.deepEqual(Object.keys(server._registeredTools), ['research_status']);
  assert.ok(!Object.values(SCOPE_TOOLS).flat().includes('grounded_answer'));
  p.close();
});

test('invalid model id refuses to start', () => {
  assert.throws(() => groundingPolicy({ GEMINI_API_KEY: KEY, GEMINI_GROUNDING_MODEL: 'bad model/../x' }), /invalid_grounding_model/);
  assert.equal(groundingPolicy({ GEMINI_API_KEY: KEY, RESEARCH_GROUNDING_ENABLED: 'false' }), null);
});
