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
