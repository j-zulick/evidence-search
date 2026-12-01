// Rebuild S5: the nine core tools — serp, export, crawl and track over the detailed tools; MCP core listing; scopes.
import test from 'node:test'; import assert from 'node:assert/strict';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { simpleSchemas, createSimpleTools, CORE_TOOLS } from '../src/simple-tools.mjs';
import { toolSchemas, descriptions, createPlatform } from '../src/platform.mjs';
import { PRESETS } from '../bin/clients.mjs';
import { SCOPE_TOOLS } from '../src/oauth.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';
import { SerpStore } from '../src/search/store.mjs';

const S = simpleSchemas(z);
function fake(responses = {}, { registry = null, store = null } = {}) {
  const calls = [];
  const call = async (id, name, args) => { calls.push({ name, args }); const r = responses[name]; return typeof r === 'function' ? r(args) : (r ?? { status: 'ok' }); };
  return { calls, tools: createSimpleTools({ call, registry, store: () => store, sleep: async () => {} }) };
}
const RANKS = { 'desktop/signed_out': ['https://a.example/1', 'https://b.example/2'], 'mobile/signed_out': ['https://b.example/2', 'https://c.example/3'],
  'desktop/signed_in': ['https://b.example/2', 'https://a.example/1'], 'mobile/signed_in': ['https://c.example/3'] };
function registry() {
  return new SearchRegistry({ providers: [{ name: 'google', kind: 'free', supports: { devices: ['desktop', 'mobile', 'tablet'], sessions: ['signed_out', 'signed_in'] },
    run: async req => { registry.fresh.push(req.fresh); return { status: 'ok', provider: 'browser', items: RANKS[`${req.device}/${req.session}`].map((url, i) => ({ url, title: 'T' + i, engine: 'google', rank: i + 1 })) }; } }] });
}
registry.fresh = [];

test('nine core tools: schemas, descriptions, the "core" preset, and every core tool reachable through an OAuth scope', () => {
  assert.deepEqual(CORE_TOOLS, ['search', 'serp', 'read', 'research', 'export', 'verify', 'crawl', 'track', 'status']);
  for (const t of CORE_TOOLS) { assert.ok(toolSchemas[t], t); assert.ok(descriptions[t]?.length > 40, t); }
  assert.deepEqual(PRESETS.core, CORE_TOOLS);
  const scoped = new Set(Object.values(SCOPE_TOOLS).flat());
  assert.deepEqual(CORE_TOOLS.filter(t => !scoped.has(t)), []);
});

test('serp capture: every device x session searched, saved and compared in one call', async () => {
  const store = new SerpStore({ file: ':memory:' });
  const { tools } = fake({}, { registry: registry(), store });
  const r = await tools.handle('c1', 'serp', S.serp.parse({ query: 'gooseneck kettle', devices: ['desktop', 'mobile'], sessions: ['signed_out', 'signed_in'] }));
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.captured.map(c => [c.condition, c.status]), [['desktop/signed_out', 'ok'], ['desktop/signed_in', 'ok'], ['mobile/signed_out', 'ok'], ['mobile/signed_in', 'ok']]);
  assert.deepEqual(r.conditions.map(c => c.condition), ['desktop/signed_out/any/en', 'desktop/signed_in/any/en', 'mobile/signed_out/any/en', 'mobile/signed_in/any/en']);
  assert.deepEqual(r.pages.find(p => p.url_key === 'b.example/2').ranks, [2, 1, 1, null]);
  const h = await tools.handle('c1', 'serp', S.serp.parse({ query: 'gooseneck kettle', action: 'history' }));
  assert.equal(h.searches.length, 4);
  assert.ok(registry.fresh.length >= 4 && registry.fresh.every(f => f === true), 'every capture asks for a fresh page, never the cache');
  assert.equal(h.searches[0].results, undefined, 'history rows carry no results unless asked');
  const hr = await tools.handle('c1', 'serp', S.serp.parse({ query: 'gooseneck kettle', action: 'history', with_results: true }));
  assert.ok(hr.searches.every(x => Array.isArray(x.results) && x.results.length && x.results.length <= 10));
  assert.deepEqual(Object.keys(hr.searches[0].results[0]).sort(), ['rank', 'url', 'url_key']);
  const c = await tools.handle('c1', 'serp', S.serp.parse({ query: 'gooseneck kettle', action: 'compare', sessions: ['signed_out', 'signed_in'] }));
  assert.deepEqual(c.pages.find(p => p.url_key === 'a.example/1').ranks, [1, 2]);
  const one = await tools.handle('c1', 'serp', S.serp.parse({ query: 'gooseneck kettle', devices: ['mobile'] }));
  assert.equal(one.condition, 'mobile/signed_out'); assert.equal(one.results[0].url_key, 'b.example/2');
  assert.equal((await tools.handle('c1', 'serp', S.serp.parse({ query: 'q', action: 'compare' }))).status, 'invalid_arguments');
  assert.equal((await fake().tools.handle('c1', 'serp', S.serp.parse({ query: 'q', action: 'history' }))).status, 'serp_store_disabled');
});

test('serp features, export, crawl and track call the detailed tools with the right arguments', async () => {
  const { calls, tools } = fake();
  await tools.handle('c', 'serp', S.serp.parse({ query: 'kettle', action: 'features', devices: ['tablet'], samples: 2, target_domain: 'brightkettle.example' }));
  await tools.handle('c', 'export', S.export.parse({ job_id: 'rj_' + 'a'.repeat(24) }));
  await tools.handle('c', 'crawl', S.crawl.parse({ url: 'https://dealer.example/inventory', action: 'listings', max_pages: 20 }));
  await tools.handle('c', 'crawl', S.crawl.parse({ url: 'https://dealer.example/', action: 'map', search: 'used' }));
  await tools.handle('c', 'crawl', S.crawl.parse({ url: 'https://dealer.example/', follow: 'sitemap' }));
  await tools.handle('c', 'track', S.track.parse({ name: 'kettles' }));
  await tools.handle('c', 'track', S.track.parse({ action: 'report', name: 'kettles', format: 'csv' }));
  await tools.handle('c', 'track', S.track.parse({ action: 'page_changes', job_id: 'rj_' + 'b'.repeat(24), source_id: 'S3' }));
  assert.deepEqual(calls.map(c => c.name), ['serp_features', 'research_export', 'crawl_inventory', 'map_site', 'crawl_site', 'geo_track_run', 'geo_report', 'page_changes']);
  assert.deepEqual(calls[0].args, { query: 'kettle', language: 'en', device: 'tablet', samples: 2, target_domain: 'brightkettle.example' });
  assert.deepEqual(calls[1].args, { job_id: 'rj_' + 'a'.repeat(24), format: 'markdown' });
  assert.deepEqual(calls[2].args, { start_urls: ['https://dealer.example/inventory'], mode: 'crawl', max_pages: 20, max_depth: 2 });
  await tools.handle('c', 'crawl', S.crawl.parse({ url: 'https://dealer.example/inventory', action: 'listings', render: 'browser', device: 'mobile' }));
  assert.deepEqual(calls.at(-1).args, { start_urls: ['https://dealer.example/inventory'], mode: 'crawl', max_pages: 50, max_depth: 2, render: 'browser', device: 'mobile' });
  assert.deepEqual(calls[3].args, { url: 'https://dealer.example/', limit: 100, search: 'used' });
  assert.equal(calls[4].args.mode, 'sitemap');
  assert.deepEqual(calls[5].args, { name: 'kettles' });
  assert.deepEqual(calls[6].args, { name: 'kettles', format: 'csv', runs: 10 });
  for (const bad of [{ action: 'page_changes', job_id: 'rj_' + 'b'.repeat(24) }, { action: 'report' }, {}]) {
    assert.equal((await tools.handle('c', 'track', S.track.parse(bad))).status, 'invalid_arguments');
  }
});

test('MCP: RESEARCH_MCP_TOOLS=core lists only core tools; older names still answer over HTTP as aliases', async () => {
  const fakeSearch = { status: () => ({}), close() {}, search: async () => ({ status: 'ok', results: [] }) };
  const env = { RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'core-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false' };
  const listed = p => Object.keys(p.mcp('c1')._registeredTools || {});
  const core = createPlatform({ ...env, RESEARCH_MCP_TOOLS: 'core' }, { searchService: fakeSearch });
  assert.deepEqual(listed(core).sort(), CORE_TOOLS.filter(t => t !== 'crawl').sort(), 'crawl is hidden when no crawler or Firecrawl is configured');
  assert.notEqual((await core.call('c1', 'research_search', { query: 'kettle' })).status, 'unknown_tool', 'alias still answers');
  const all = createPlatform(env, { searchService: fakeSearch });
  assert.ok(listed(all).includes('research_search') && listed(all).includes('serp'));
  assert.throws(() => createPlatform({ ...env, RESEARCH_MCP_TOOLS: 'some' }, { searchService: fakeSearch }), /invalid_mcp_tools/);
});
