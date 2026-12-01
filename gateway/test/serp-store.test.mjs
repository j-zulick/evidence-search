// Rebuild S3: the SERP store — saved searches keyed by their conditions, comparisons, GEO runs and the v1.x import.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { SerpStore } from '../src/search/store.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';
import { GeoTracker, asStoreAnswer } from '../src/geo-tracker.mjs';

// Fictional domains only.
const ITEMS = {
  desktop: ['https://brightkettle.example/gooseneck', 'https://steamco.example/kettles', 'https://reviews.example/best'],
  mobile: ['https://steamco.example/kettles', 'https://brightkettle.example/gooseneck', 'https://shop.example/kettle'],
  tablet: ['https://brightkettle.example/gooseneck', 'https://reviews.example/best', 'https://steamco.example/kettles'],
};
let clock = Date.parse('2026-11-26T12:00:00Z');
const now = () => new Date(clock += 60000);
function registry() {
  const google = { name: 'google', kind: 'free', supports: { devices: ['desktop', 'mobile', 'tablet'], sessions: ['signed_out', 'signed_in'], location: true },
    run: async req => ({ status: 'ok', provider: 'browser', items: ITEMS[req.device || 'desktop'].map((url, i) => ({ url, title: 't' + i, engine: 'google', rank: i + 1 })) }) };
  return new SearchRegistry({ providers: [google], now });
}

test('store: a saved search keeps its conditions, engine outcomes and records, per client', async () => {
  const store = new SerpStore({ file: ':memory:', now });
  const reg = registry();
  const a = await reg.search({ query: 'Gooseneck  Kettle', engines: ['google'], device: 'mobile', location: 'Pittsburgh, PA' });
  const id = store.saveSearch('c1', a, { label: 'kettles' });
  const [h] = store.history('c1', { query: 'gooseneck kettle' });
  assert.equal(h.id, id); assert.equal(h.device, 'mobile'); assert.equal(h.location, 'Pittsburgh, PA'); assert.equal(h.session, 'signed_out');
  assert.equal(h.engines, 'google'); assert.equal(h.engine_outcomes.google.state, 'results'); assert.equal(h.coverage.results, 1); assert.equal(h.label, 'kettles');
  const rows = store.results('c1', id);
  assert.deepEqual(rows.map(r => r.url_key), ['steamco.example/kettles', 'brightkettle.example/gooseneck', 'shop.example/kettle']);
  assert.deepEqual(rows[0].ranks, { google: 1 }); assert.equal(rows[0].host, 'steamco.example');
  assert.deepEqual(store.history('c2', { query: 'gooseneck kettle' }), [], 'another client sees nothing');
  assert.equal(store.results('c2', id), null);
  assert.throws(() => store.history('../c1'), /invalid_client/);
  assert.deepEqual(store.status(), { enabled: true, schema_version: 2, searches: 1, results: 3, geo_runs: 0, ai_overviews: 0, ai_overview_evaluations: 0, answers: 0 });
});

test('store: compare puts the latest search for each device side by side', async () => {
  const store = new SerpStore({ file: ':memory:', now });
  const reg = registry();
  for (const device of ['desktop', 'mobile', 'tablet']) store.saveSearch('c1', await reg.search({ query: 'gooseneck kettle', engines: ['google'], device }));
  const c = store.compare('c1', { query: 'gooseneck kettle', conditions: [{ device: 'desktop' }, { device: 'mobile' }] });
  assert.equal(c.status, 'ok');
  assert.deepEqual(c.conditions.map(x => x.condition), ['desktop/signed_out/any/en', 'mobile/signed_out/any/en']);
  const guide = c.pages.find(p => p.url_key === 'brightkettle.example/gooseneck');
  assert.deepEqual(guide.ranks, [1, 2]); assert.equal(guide.spread, 1); assert.equal(guide.in_all, true);
  assert.deepEqual(c.pages.find(p => p.url_key === 'shop.example/kettle').ranks, [null, 3]);
  assert.equal(c.overlap_top, 0.5);   // 2 shared of 4 distinct pages
  const missing = store.compare('c1', { query: 'gooseneck kettle', conditions: [{ device: 'desktop' }, { device: 'mobile', session: 'signed_in' }] });
  assert.equal(missing.status, 'partial'); assert.equal(missing.conditions[1].status, 'not_saved');
  assert.throws(() => store.compare('c1', { query: 'x', conditions: [{}] }), /invalid_arguments/);
});

test('store: older engine-list answers are stored as records too', () => {
  const a = asStoreAnswer({ status: 'ok', results: [{ url: 'https://a.example/x', title: 'A', engines: ['bing', 'duckduckgo'], ranking: { observations: [{ engine: 'bing', rank: 1 }, { engine: 'duckduckgo', rank: 2 }] } }] },
    { query: 'q', now: new Date('2026-11-26T00:00:00Z') });
  assert.equal(a.request.device, 'desktop'); assert.equal(a.results[0].engines_agreeing, 2);
  assert.equal(a.results[0].independent_sources, 1, 'DuckDuckGo and Bing share an index');
  const store = new SerpStore({ file: ':memory:' });
  const id = store.saveSearch('c1', a);
  assert.deepEqual(store.results('c1', id)[0].ranks, { bing: 1, duckduckgo: 2 });
});

test('GEO tracker: one run per device, saved in the store, with a by-device summary and report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'geo-s3-'));
  const store = new SerpStore({ file: join(root, 'serp', 'serp.sqlite'), now });
  let t = Date.parse('2026-11-26T10:00:00Z');
  const g = new GeoTracker({ root, now: () => t, store });
  const reg = registry(), seen = [];
  const search = async a => { seen.push([a.query, a.device || 'desktop']); return reg.search({ query: a.query, engines: ['google'], device: a.device || 'desktop' }); };
  const set = { name: 'kettles', target_domain: 'brightkettle.example', competitors: ['steamco.example'], queries: [{ query: 'gooseneck kettle' }], track_pages: [], top_n: 3, devices: ['desktop', 'mobile', 'tablet'] };
  const r = await g.run('c1', { set }, { search, read: async () => ({}) });
  assert.equal(r.status, 'ok');
  assert.deepEqual(seen, [['gooseneck kettle', 'desktop'], ['gooseneck kettle', 'mobile'], ['gooseneck kettle', 'tablet']]);
  assert.deepEqual(r.queries.map(q => [q.device, q.target.rank]), [['desktop', 1], ['mobile', 2], ['tablet', 1]]);
  assert.equal(r.summary.target.avg_rank, 1, 'the headline summary is the first device');
  assert.deepEqual(Object.fromEntries(Object.entries(r.summary.by_device).map(([d, v]) => [d, v.target.avg_rank])), { desktop: 1, mobile: 2, tablet: 1 });
  assert.equal(store.history('c1', { label: 'kettles' }).length, 3);
  assert.equal(store.geoRuns('c1', 'kettles').length, 1);
  const md = g.report('c1', { name: 'kettles' });
  assert.match(md.content, /## By device \(latest run\)/); assert.match(md.content, /\| mobile \| 100% \| 33% \| 2 \|/);
  assert.match(md.content, /gooseneck kettle \(mobile\) \| 2 \|/);
  const csv = g.report('c1', { name: 'kettles', format: 'csv' });
  assert.equal(csv.content.split('\n')[0], 'run_at,query,device,target_rank,steamco.example_rank,top_domains');
  assert.match(readFileSync(join(root, 'geo', 'c1', 'kettles', 'runs.jsonl'), 'utf8'), /"by_device"/, 'runs.jsonl is still written, for rollback');
});

test('GEO tracker: runs.jsonl from v1.x is imported once, so history carries over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'geo-s3i-'));
  const dir = join(root, 'geo', 'c1', 'kettles'); mkdirSync(dir, { recursive: true });
  const set = { name: 'kettles', target_domain: 'brightkettle.example', competitors: [], queries: [{ query: 'gooseneck kettle' }], track_pages: [], top_n: 3 };
  writeFileSync(join(dir, 'set.json'), JSON.stringify(set));
  const old = { run_at: '2026-11-01T10:00:00.000Z', set: 'kettles', target_domain: 'brightkettle.example', summary: { queries_ok: 1, queries_failed: 0, target: { visibility: 1, share_of_voice: 0.333, avg_rank: 3 }, competitors: {} }, queries: [{ query: 'gooseneck kettle', status: 'ok', target: { rank: 3 }, top_domains: [] }], pages: [] };
  writeFileSync(join(dir, 'runs.jsonl'), JSON.stringify(old) + '\n');
  const store = new SerpStore({ file: ':memory:' });
  const g = new GeoTracker({ root, now: () => Date.parse('2026-11-26T10:00:00Z'), store });
  const reg = registry();
  const r = await g.run('c1', { name: 'kettles' }, { search: a => reg.search({ query: a.query, engines: ['google'] }), read: async () => ({}) });
  assert.equal(r.previous_run_at, '2026-11-01T10:00:00.000Z');
  assert.equal(store.geoRuns('c1', 'kettles').length, 2);
  assert.equal(g.report('c1', { name: 'kettles' }).runs, 2);
  assert.equal(store.importGeoRuns('c1', 'kettles', [old]), 0, 'imported only once');
});

test('store: a result kept under the address its page showed stays marked not exact; another engine with the exact address clears it', async () => {
  const shown = { url: 'https://www.cars.com/shopping/ford-f_150', title: 'Ford F-150 for sale', engine: 'google', rank: 1, url_exact: false };
  const exact = { url: 'https://dealer.example/used/1', title: 'Used F-150', engine: 'google', rank: 2 };
  const google = { name: 'google', kind: 'free', supports: { devices: ['desktop'], sessions: ['signed_out'] }, run: async () => ({ status: 'ok', provider: 'browser', items: [shown, exact] }) };
  const r = await new SearchRegistry({ providers: [google], now }).search({ query: 'f-150 for sale', engines: ['google'] });
  assert.deepEqual(r.results.map(x => [x.url, x.url_exact]), [['https://www.cars.com/shopping/ford-f_150', false], ['https://dealer.example/used/1', undefined]]);
  const store = new SerpStore({ file: ':memory:', now });
  const id = store.saveSearch('c1', r);
  const rows = store.results('c1', id);
  assert.equal(rows[0].segment, 'displayed_url'); assert.equal(rows[0].url_exact, false);
  assert.equal(rows[1].segment, 'organic'); assert.equal(rows[1].url_exact, undefined);
  const bing = { name: 'bing', kind: 'open', supports: { devices: ['desktop'], sessions: ['signed_out'] }, run: async () => ({ status: 'ok', provider: 'bing', items: [{ url: 'https://www.cars.com/shopping/ford-f_150/', title: 'Ford F-150 for sale', engine: 'bing', rank: 1 }] }) };
  const both = await new SearchRegistry({ providers: [google, bing], now }).search({ query: 'f-150 for sale', engines: ['google', 'bing'] });
  assert.equal(both.results.find(x => x.url_key === r.results[0].url_key).url_exact, undefined, 'an engine that has the exact address clears the mark');
});
