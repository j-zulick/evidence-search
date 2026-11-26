// v1.5: GEO / search-visibility tracker — scoring, runs over time, page-change detection, reports, isolation.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { GeoTracker, scoreResults, summarize } from '../src/geo-tracker.mjs';
import { createPlatform, toolSchemas } from '../src/platform.mjs';
import { SCOPE_TOOLS } from '../src/oauth.mjs';

// Fictional brands only.
const SET = { name: 'kettles', target_domain: 'brightkettle.example', competitors: ['steamco.example', 'potline.example'],
  queries: [{ query: 'best gooseneck kettle' }, { query: 'electric kettle temperature control' }, { query: 'quiet kettle for office' }], track_pages: ['https://brightkettle.example/gooseneck'], top_n: 5 };
const r = (...hosts) => ({ status: 'ok', results: hosts.map((h, i) => ({ url: `https://${h}/p${i}`, engines: ['bing'] })) });

test('scoreResults: ranks, subdomains, share of top slots and top domains', () => {
  const s = scoreResults(r('reviews.example', 'www.brightkettle.example', 'steamco.example', 'shop.brightkettle.example', 'x.example', 'y.example').results, { ...SET });
  assert.deepEqual(s.target, { rank: 2, results_in_top: 2, url: 'https://www.brightkettle.example/p1' });
  assert.deepEqual(s.competitors['steamco.example'], { rank: 3, results_in_top: 1 });
  assert.deepEqual(s.competitors['potline.example'], { rank: null, results_in_top: 0 });
  assert.equal(s.results_counted, 5, 'only top_n counted');
  assert.deepEqual(s.top_domains, ['reviews.example', 'brightkettle.example', 'steamco.example', 'shop.brightkettle.example', 'x.example']);
});

test('summarize: visibility, share of voice and average rank ignore failed queries', () => {
  const qs = [{ status: 'ok', results_counted: 5, target: { rank: 1, results_in_top: 2 }, competitors: { 'steamco.example': { rank: 2, results_in_top: 1 }, 'potline.example': { rank: null, results_in_top: 0 } } },
    { status: 'ok', results_counted: 5, target: { rank: null, results_in_top: 0 }, competitors: { 'steamco.example': { rank: 1, results_in_top: 1 }, 'potline.example': { rank: null, results_in_top: 0 } } },
    { status: 'engine_unavailable' }];
  const s = summarize(qs, SET);
  assert.deepEqual(s.target, { visibility: 0.5, share_of_voice: 0.2, avg_rank: 1 });
  assert.deepEqual(s.competitors['steamco.example'], { visibility: 1, share_of_voice: 0.2 });
  assert.equal(s.queries_failed, 1);
});

test('runs accumulate; page changes are flagged against the previous run; re-run by name; reports in Markdown and CSV', async () => {
  const root = mkdtempSync(join(tmpdir(), 'geo-'));
  let t = Date.parse('2026-11-01T10:00:00Z'), text = 'v1';
  const g = new GeoTracker({ root, now: () => t });
  const pages = { read: async url => ({ text, title: 'Gooseneck', final_url: url }) };
  const answers = [r('steamco.example', 'brightkettle.example', 'a.example'), r('potline.example', 'b.example'), { status: 'engine_unavailable', results: [] }];
  let i = 0; const search = async () => answers[i++ % 3];
  const first = await g.run('c1', { set: SET }, { search, read: pages.read });
  assert.equal(first.status, 'partial'); assert.equal(first.pages[0].changed_since_last_run, null); assert.equal(first.summary.target.visibility, 0.5);
  t += 86400000; text = 'v2';
  const second = await g.run('c1', { name: 'kettles' }, { search, read: pages.read });
  assert.equal(second.previous_run_at, '2026-11-01T10:00:00.000Z'); assert.equal(second.pages[0].changed_since_last_run, true);
  const md = g.report('c1', { name: 'kettles' });
  assert.equal(md.runs, 2); assert.match(md.content, /# Search visibility: brightkettle\.example/); assert.match(md.content, /\| 2026-11-02 10:00 \| 50% \|/);
  assert.match(md.content, /quiet kettle for office \| engine_unavailable/);
  const csv = g.report('c1', { name: 'kettles', format: 'csv' });
  assert.equal(csv.content.split('\n')[0], 'run_at,query,target_rank,steamco.example_rank,potline.example_rank,top_domains');
  assert.equal(csv.content.trim().split('\n').length, 1 + 6);
  assert.equal(g.report('c2', { name: 'kettles' }).status, 'geo_no_runs', 'another client cannot see the set');
  assert.equal((await g.run('c2', { name: 'kettles' }, { search, read: pages.read })).status, 'geo_set_not_found');
});

test('platform wiring: schema validation, blocked private pages, status and OAuth scope', async () => {
  const fakeSearch = { status: () => ({}), close() {}, search: async () => r('brightkettle.example', 'steamco.example') };
  const env = { RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'geo-p-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false' };
  const p = createPlatform(env, { searchService: fakeSearch });
  assert.equal((await p.call('c1', 'geo_track_run', {})).status, 'invalid_arguments');
  assert.equal((await p.call('c1', 'geo_track_run', { set: { ...SET, target_domain: 'not a domain' } })).status, 'invalid_arguments');
  const out = await p.call('c1', 'geo_track_run', { set: { ...SET, queries: [{ query: 'best gooseneck kettle' }], track_pages: ['http://127.0.0.1/admin'] } });
  assert.equal(out.pages[0].status, 'blocked_url');
  assert.equal((await p.call('c1', 'research_status', {})).geo_tracker.enabled, true);
  assert.deepEqual(SCOPE_TOOLS['research:geo'], ['serp', 'track', 'geo_track_run', 'geo_report', 'serp_features']);
  assert.ok(toolSchemas.geo_report);
  p.close();
});

test('GEO report links tracked queries to their AI Overview audits (latest capture, fidelity, support rate, how to open)', async () => {
  const { SerpStore } = await import('../src/search/store.mjs');
  const store = new SerpStore({ file: ':memory:' });
  const g = new GeoTracker({ root: mkdtempSync(join(tmpdir(), 'geo-aio-')), now: () => Date.parse('2026-11-26T10:00:00Z'), store });
  const search = async () => r('brightkettle.example', 'steamco.example');
  await g.run('c1', { set: { ...SET, track_pages: [] } }, { search, read: async () => ({ text: '' }) });
  assert.doesNotMatch(g.report('c1', { name: 'kettles' }).content, /AI Overview audits/, 'no section without evaluations');
  const save = (query, captured_at, summary) => {
    const id = store.saveAiOverview('c1', { query, provider: 'browser', captured_at, text: 'Gooseneck kettles pour slowly and precisely.', references: [{ url: 'https://coffee.example/guide' }] });
    store.saveEvaluation('c1', id, { method: 'split:sentences match:exact+overlap', claims: [], summary });
  };
  save('best gooseneck kettle', '2026-11-20T09:00:00.000Z', { claims: 4, citation_fidelity: 0.25, support_rate: 0.5 });
  save('best gooseneck kettle', '2026-11-25T09:30:00.000Z', { claims: 3, citation_fidelity: 0.667, support_rate: 1 });
  save('untracked query here', '2026-11-25T09:30:00.000Z', { claims: 2, citation_fidelity: 1, support_rate: 1 });
  const other = store.saveAiOverview('c2', { query: 'quiet kettle for office', provider: 'browser', text: 'x', references: [] });
  store.saveEvaluation('c2', other, { method: 'm', claims: [], summary: { claims: 1, citation_fidelity: 0, support_rate: 0 } });
  const md = g.report('c1', { name: 'kettles' }).content;
  assert.match(md, /## AI Overview audits/);
  assert.match(md, /\| best gooseneck kettle \| 2026-11-25 09:30 \| 2 \| 3 \| 67% \| 100% \| `serp` action `audit_report`, query "best gooseneck kettle" \|/);
  assert.doesNotMatch(md, /untracked query here/, 'only the set\'s queries');
  assert.doesNotMatch(md, /\| quiet kettle for office \| 20/, 'another client\'s audits stay private');
  assert.ok(md.indexOf('## AI Overview audits') < md.lastIndexOf('_Visibility:'));
  store.close();
});
