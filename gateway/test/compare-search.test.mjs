import test from 'node:test'; import assert from 'node:assert/strict';
import { z } from 'zod';
import { mergeRanks, compareSearch, compareSchema } from '../src/compare-search.mjs';

const G = [
  { rank: 1, url: 'https://peps.python.org/pep-0779/', title: 'PEP 779', snippet: 'g1' },
  { rank: 2, url: 'https://docs.python.org/3/howto/free-threading-python.html', title: 'Docs', google_url: 'https://www.google.com/url?q=https://docs.python.org/3/howto/free-threading-python.html' },
  { rank: 3, url: 'https://only-google.example.org/', title: 'Google only' },
];
const O = [   // rank-fusion output from the other engines
  { url: 'http://www.peps.python.org/pep-0779?utm_source=bing', title: 'PEP 779 – Criteria', engines: ['bing', 'brave'], ranking: { observations: [{ engine: 'bing', rank: 1 }, { engine: 'brave', rank: 3 }] } },
  { url: 'https://only-others.example.org/x', title: 'Others only', engines: ['brave'], ranking: { observations: [{ engine: 'brave', rank: 1 }] } },
  { url: 'https://docs.python.org/3/howto/free-threading-python.html/', engines: ['bing'], ranking: { observations: [{ engine: 'bing', rank: 5 }] } },
  { url: 'https://cse.example.org/', engines: ['google cse'], ranking: { observations: [{ engine: 'google cse', rank: 1 }] } },
];

test('mergeRanks: one row per page with Google rank beside each engine rank, agreement and gap', () => {
  const { results, summary } = mergeRanks({ google: G, others: O, num: 10 });
  const by = Object.fromEntries(results.map(r => [r.title, r]));
  assert.equal(results[0].title, 'PEP 779', 'ranked high on both sides comes first');
  assert.deepEqual([by['PEP 779'].google_rank, by['PEP 779'].ranks, by['PEP 779'].agreement, by['PEP 779'].rank_gap], [1, { bing: 1, brave: 3 }, 'both', 0]);
  assert.deepEqual([by.Docs.google_rank, by.Docs.best_other_rank, by.Docs.rank_gap], [2, 5, 3]);
  assert.match(by.Docs.google_url, /google\.com\/url/);
  assert.equal(by['Google only'].agreement, 'google_only');
  assert.equal(by['Others only'].agreement, 'others_only');
  assert.ok(!results.some(r => r.url.includes('cse.example')), 'Google-family engines (google cse) never count as "other engines"');
  assert.deepEqual(results.map(r => r.rank), [1, 2, 3, 4]);
  assert.deepEqual([summary.both, summary.google_only, summary.others_only], [2, 1, 1]);
  assert.equal(summary.top_overlap, 0.67);
});

test('mergeRanks: page 2 keeps absolute ranks; plain results without fusion data still compare', () => {
  const { results } = mergeRanks({ google: [{ rank: 11, url: 'https://a.example/' }], others: [{ url: 'https://a.example', engines: ['brave'], source_rank: 12 }], num: 10, page: 2 });
  assert.equal(results[0].rank, 11); assert.deepEqual(results[0].ranks, { brave: 12 }); assert.equal(results[0].google_rank, 11);
});

test('compareSearch: runs both sides in parallel with matching arguments; one side down -> partial, not a failure', async () => {
  const calls = [];
  const google = { async search(a) { calls.push(['g', a]); return { status: 'ok', provider: 'browser', results: G }; } };
  const searchOthers = async a => { calls.push(['o', a]); return { status: 'ok', results: O }; };
  const args = compareSchema(z).parse({ query: 'free threaded python', time_range: 'week', engines: ['google', 'bing'], safesearch: '0', page: 2 });
  const r = await compareSearch({ args, google, searchOthers });
  assert.equal(r.status, 'ok'); assert.equal(r.google.provider, 'browser');
  const [g, o] = [calls.find(c => c[0] === 'g')[1], calls.find(c => c[0] === 'o')[1]];
  assert.deepEqual([g.time_range, g.page, g.safe, g.num], ['week', 2, 'off', 10]);
  assert.deepEqual([o.time_range, o.pageno, o.engines], ['month', 2, ['bing']], 'SearXNG has no week -> month; google never asked of SearXNG');
  assert.deepEqual(r.others.engines.sort(), ['bing', 'brave']);
  const down = await compareSearch({ args: compareSchema(z).parse({ query: 'x y' }), google: { async search() { return { status: 'engine_unavailable', hint: 'h', results: [] }; } }, searchOthers });
  assert.equal(down.status, 'partial'); assert.equal(down.google.hint, 'h'); assert.ok(down.results.every(x => x.agreement === 'others_only'));
  const off = await compareSearch({ args: compareSchema(z).parse({ query: 'x y', google: false }), google, searchOthers });
  assert.equal(off.google.status, 'not_requested');
});

test('compareSearch: both sides failing -> failed; thrown errors are contained', async () => {
  const r = await compareSearch({ args: compareSchema(z).parse({ query: 'x y' }), google: { async search() { throw Error('boom'); } }, searchOthers: async () => { throw Error('engine_unavailable'); } });
  assert.equal(r.status, 'failed'); assert.equal(r.results.length, 0);
});

test('compareSearch: stable output contract for saved-response importers (fields, time zone, per-engine attempts)', async () => {
  const google = { async search() { return { status: 'ok', provider: 'fixture', cached: false, results: [{ rank: 1, url: 'https://inventory.example/vehicle/123', title: 'Demonstration listing' }] }; } };
  const searchOthers = async () => ({ status: 'partial', attempts: [{ engine: 'bing', status: 'ok', extra: 'dropped' }, { engine: 'brave', status: 'engine_unavailable' }], results: [{ url: 'https://inventory.example/vehicle/123', engines: ['bing'], ranking: { observations: [{ engine: 'bing', rank: 2 }] } }] });
  const args = compareSchema(z).parse({ query: 'example truck for sale', language: 'en', country: 'us', num: 3, engines: ['bing', 'brave'] });
  const r = await compareSearch({ args, google, searchOthers });
  assert.deepEqual([r.status, r.query, r.google.status, r.google.provider, r.google.cached, r.others.status], ['ok', 'example truck for sale', 'ok', 'fixture', false, 'partial']);
  assert.match(r.fetched_at, /Z$/, 'timestamp carries a time zone');
  assert.deepEqual(r.others.attempts, [{ engine: 'bing', status: 'ok' }, { engine: 'brave', status: 'engine_unavailable' }]);
  const [row] = r.results;
  assert.deepEqual([row.url, row.title, row.rank, row.google_rank, row.ranks], ['https://inventory.example/vehicle/123', 'Demonstration listing', 1, 1, { bing: 2 }]);
  const empty = await compareSearch({ args, google: { async search() { return { status: 'no_results', results: [] }; } }, searchOthers: async () => ({ status: 'no_results', results: [] }) });
  const failed = await compareSearch({ args, google: { async search() { throw Error('down'); } }, searchOthers: async () => { throw Error('timeout'); } });
  assert.deepEqual([empty.status, failed.status, failed.google.status, failed.others.status], ['no_results', 'failed', 'engine_unavailable', 'timeout'], 'empty and failed stay distinct');
});
