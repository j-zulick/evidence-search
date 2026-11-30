// Ad/tracker-heavy site penalty (opt-in) and the Small Web list fetch script. Synthetic pages and feeds only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { trackerHosts, siteOf, TRACKER_SUFFIXES, TrackerSignalReader } from '../src/search/trackers.mjs';
import { refine } from '../src/search/refine.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';
import { SerpStore } from '../src/search/store.mjs';
import { simpleSchemas, createSimpleTools } from '../src/simple-tools.mjs';

const PAGE = `<!doctype html><html><head>
  <script async src="https://www.googletagmanager.com/gtag/js?id=X"></script>
  <script src='//securepubads.g.doubleclick.net/tag/js/gpt.js'></script>
  <script src="https://stats.doubleclick.net/other.js"></script>
  <link rel="preload" href="https://c.amazon-adsystem.com/aax2/apstag.js" as="script">
  <link rel="dns-prefetch" href="https://cdn.taboola.com">
  <link rel="stylesheet" href="https://widgets.outbrain.com/outbrain.css">
  <script src="/js/app.js"></script>
  <script src="https://cdn.news.example/js/site.js"></script>
  <script src="https://libs.cdnhost.example/lib.js"></script>
  <!-- <script src="https://static.criteo.net/js/ld.js"></script> -->
</head><body>
  <iframe src="https://ads.adnxs.com/frame"></iframe>
  <img src="https://sb.scorecardresearch.com/p?c1=2" alt="">
  <img src="data:image/gif;base64,R0lGOD">
  <img src="https://img.news.example/a.png">
  <script>var notASrc = "https://www.google-analytics.com/analytics.js";</script>
</body></html>`;

test('tracker list: homegrown, about forty or more host suffixes, all plain hosts', () => {
  assert.ok(TRACKER_SUFFIXES.length >= 40);
  for (const s of TRACKER_SUFFIXES) assert.match(s, /^[a-z0-9.-]+\.[a-z]{2,}$/, s);
  assert.equal(new Set(TRACKER_SUFFIXES).size, TRACKER_SUFFIXES.length);
});

test('trackerHosts: listed third-party hosts in script, iframe, img and preload/prefetch links; distinct and sorted', () => {
  assert.deepEqual(trackerHosts(PAGE, 'https://www.news.example/story'),
    ['adnxs.com', 'amazon-adsystem.com', 'doubleclick.net', 'googletagmanager.com', 'scorecardresearch.com']);
  // dns-prefetch, stylesheet links, inline script text, comments, relative, data: and unlisted hosts never count.
  assert.deepEqual(trackerHosts('<link rel="prefetch" href="https://cdn.taboola.com/x.js"><img src=https://ct.pinterest.com/v3/>', 'https://shop.example/'), ['ct.pinterest.com', 'taboola.com']);
  assert.deepEqual(trackerHosts('<p>no tags</p>', 'https://shop.example/'), []);
  assert.deepEqual(trackerHosts('', 'not a url'), []);
});

test('trackerHosts: same-site hosts never count', () => {
  assert.equal(siteOf('a.b.example.co.uk'), 'example.co.uk'); assert.equal(siteOf('cdn.news.example'), 'news.example');
  const own = '<script src="https://ssl.google-analytics.com/ga.js"></script><script src="https://www.googletagmanager.com/gtm.js"></script>';
  assert.deepEqual(trackerHosts(own, 'https://www.google-analytics.com/home'), ['googletagmanager.com']);
  assert.deepEqual(trackerHosts('<img src="https://px.taboola.com/p.gif">', 'https://blog.taboola.com/post'), []);
});

const html = body => ({ http_status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(body) });
const fakeReader = result => ({ seen: [], async read(url, signal, options) { this.seen.push(options); return typeof result === 'function' ? result(url) : result; } });

test('TrackerSignalReader: records the domain signal from the page HTML; the read answer is unchanged', async () => {
  const recorded = [];
  const inner = fakeReader(url => ({ source_url: url, final_url: 'https://www.news.example/story', title: 'T', text: 'text', limitations: [], raw: html(PAGE) }));
  const reader = new TrackerSignalReader(inner, { record: (d, h) => recorded.push([d, h]) });
  const r = await reader.read('https://news.example/story', null, { allowLargeText: true });
  assert.equal(inner.seen[0].includeRaw, true, 'raw bytes are asked for so the HTML is at hand');
  assert.ok(!('raw' in r), 'raw bytes are not returned unless the caller asked');
  assert.deepEqual(Object.keys(r).sort(), ['final_url', 'limitations', 'source_url', 'text', 'title']);
  assert.deepEqual(recorded, [['news.example', ['adnxs.com', 'amazon-adsystem.com', 'doubleclick.net', 'googletagmanager.com', 'scorecardresearch.com']]]);
  const withRaw = await reader.read('https://news.example/story', null, { includeRaw: true });
  assert.ok(Buffer.isBuffer(withRaw.raw.body), 'include_raw still returns the bytes');
});

test('TrackerSignalReader: skips reads without HTML, blocked pages, and never fails a read when recording fails', async () => {
  const recorded = [];
  const record = (d, h) => recorded.push([d, h]);
  for (const result of [
    { source_url: 'https://a.example/', final_url: 'https://a.example/', text: 't', limitations: [] },                                     // fallback browser: no raw
    { source_url: 'https://a.example/x.txt', final_url: 'https://a.example/x.txt', text: 't', limitations: [], raw: { http_status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('x') } },
    { source_url: 'https://a.example/', final_url: 'https://a.example/', text: 't', limitations: ['blocked_by_site'], raw: html(PAGE) },
  ]) await new TrackerSignalReader(fakeReader(result), { record }).read(result.source_url, null, {});
  assert.deepEqual(recorded, []);
  const r = await new TrackerSignalReader(fakeReader({ source_url: 'https://a.example/', final_url: 'https://a.example/', text: 'ok', limitations: [], raw: html(PAGE) }),
    { record: () => { throw Error('disk full'); } }).read('https://a.example/', null, {});
  assert.equal(r.text, 'ok');
  await assert.rejects(new TrackerSignalReader({ read: async () => { throw Object.assign(Error('x'), { code: 'page_http_error' }); } }, { record }).read('https://a.example/'), { code: 'page_http_error' });
});

test('SERP store: domain signals upsert to the latest reading', () => {
  let t = 0; const store = new SerpStore({ file: ':memory:', now: () => new Date(Date.UTC(2026, 10, 1, 0, 0, t++)) });
  store.saveDomainSignal('www.news.example', ['doubleclick.net', 'taboola.com', 'doubleclick.net']);
  let s = store.domainSignals(['news.example', 'quiet.example']);
  assert.equal(s.size, 1); assert.deepEqual(s.get('news.example'), { tracker_hosts: ['doubleclick.net', 'taboola.com'], tracker_count: 2, checked_at: '2026-11-01T00:00:00.000Z' });
  store.saveDomainSignal('news.example', []);
  s = store.domainSignals(['www.news.example']);
  assert.deepEqual(s.get('news.example'), { tracker_hosts: [], tracker_count: 0, checked_at: '2026-11-01T00:00:01.000Z' });
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM domain_signals').get().n, 1);
  assert.throws(() => store.saveDomainSignal('bad host!', []), { code: 'invalid_arguments' });
});

const rec = (url, i) => ({ url, url_key: url, title: 'Kettle ' + i, snippet: 's', ranks: { google: i + 1 }, engines_agreeing: 1, fused_rank: i + 1, segments: ['organic'] });
const URLS = ['https://heavy.example/a', 'https://clean.example/b', 'https://pinned-heavy.example/c', 'https://light.example/d', 'https://unknown.example/e'];

test('refine: penalizeTrackers moves heavy sites after the others, pinned and raised are exempt, threshold applies', () => {
  const counts = new Map([['heavy.example', 7], ['pinned-heavy.example', 9], ['light.example', 4], ['clean.example', 0]]);
  const out = refine(URLS.map(rec), { penalizeTrackers: true, trackerCounts: counts, rules: { pin: ['pinned-heavy.example'] } });
  assert.deepEqual(out.results.map(r => r.url), ['https://pinned-heavy.example/c', 'https://clean.example/b', 'https://light.example/d', 'https://unknown.example/e', 'https://heavy.example/a']);
  assert.equal(out.results.at(-1).penalty, 'trackers'); assert.equal(out.results[0].penalty, undefined);
  assert.deepEqual(out.results.map(r => r.fused_rank), [1, 2, 3, 4, 5]);
  assert.equal(out.removed.penalized, 1);
  const strict = refine(URLS.map(rec), { penalizeTrackers: 4, trackerCounts: counts });
  assert.deepEqual(strict.results.filter(r => r.penalty).map(r => r.url), ['https://heavy.example/a', 'https://pinned-heavy.example/c', 'https://light.example/d']);
  assert.ok(!('penalized' in refine(URLS.map(rec), {}).removed), 'off by default');
  assert.equal(refine(URLS.map(rec), { penalizeTrackers: true }).removed.penalized, 0, 'no signals, no penalty');
});

test('search: penalize_trackers ranks tracker-heavy sites last through registry.search and the search tool', async () => {
  const store = new SerpStore({ file: ':memory:' });
  store.saveDomainSignal('heavy.example', ['adnxs.com', 'criteo.com', 'doubleclick.net', 'googletagmanager.com', 'taboola.com', 'outbrain.com']);
  store.saveDomainSignal('clean.example', []);
  const provider = { name: 'google', kind: 'free', run: async () => ({ status: 'ok', items: URLS.map((url, i) => ({ url, title: 'Kettle ' + i, engine: 'google', rank: i + 1 })) }) };
  const asked = [];
  const reg = new SearchRegistry({ providers: [provider], domainSignals: hosts => { asked.push(...hosts); return store.domainSignals(hosts); } });
  const plain = await reg.search({ query: 'kettle', engines: ['google'], num: 5 });
  assert.equal(plain.results[0].url, 'https://heavy.example/a'); assert.equal(asked.length, 0, 'signals are only read when asked for');
  const r = await reg.search({ query: 'kettle', engines: ['google'], num: 5, penalizeTrackers: true });
  assert.deepEqual(r.results.map(x => x.url), [...URLS.slice(1), URLS[0]]);
  assert.equal(r.results.at(-1).penalty, 'trackers'); assert.equal(r.refined.penalized, 1); assert.equal(r.tracker_signals, 'store');
  assert.ok(asked.includes('heavy.example'));
  const noStore = await new SearchRegistry({ providers: [provider] }).search({ query: 'kettle', engines: ['google'], num: 5, penalizeTrackers: true });
  assert.equal(noStore.results[0].url, 'https://heavy.example/a'); assert.equal(noStore.tracker_signals, 'unavailable');
  const broken = await new SearchRegistry({ providers: [provider], domainSignals: () => { throw Error('locked'); } }).search({ query: 'kettle', engines: ['google'], num: 5, penalizeTrackers: true });
  assert.equal(broken.status, 'ok'); assert.equal(broken.tracker_signals, 'unavailable');

  const S = simpleSchemas(z);
  assert.equal(S.search.parse({ query: 'kettle' }).penalize_trackers, false);
  const tools = createSimpleTools({ call: async () => { throw Error('the plain path must not be used'); }, registry: reg, store: () => store });
  const t = await tools.handle('c1', 'search', S.search.parse({ query: 'kettle', num: 5, penalize_trackers: true }));
  assert.equal(t.status, 'ok'); assert.equal(t.results.at(-1).url, 'https://heavy.example/a'); assert.equal(t.results.at(-1).penalty, 'trackers');
});

const SCRIPT = new URL('../../ops/fetch-smallweb.sh', import.meta.url).pathname;
test('ops/fetch-smallweb.sh: unique lowercase hosts from a feed list, atomic write, refuses an empty list', () => {
  const root = mkdtempSync(join(tmpdir(), 'smallweb-')), outDir = join(root, 'out'); mkdirSync(outDir);
  const feeds = join(root, 'feeds.txt'), out = join(outDir, 'smallweb.txt');
  writeFileSync(feeds, '# synthetic feeds\r\nhttps://www.Blog.One.example/feed.xml\nhttp://two.example:8080/rss?x=1\n\nhttps://user@three.example/atom#top\nhttps://blog.one.example/other.xml\nnot a url\n  https://four.example.org/index.xml  \n');
  const run = (src, dest) => spawnSync('bash', [SCRIPT, src, dest], { encoding: 'utf8' });
  const ok = run('file://' + feeds, out);
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /^4 hosts written to /);
  assert.equal(readFileSync(out, 'utf8'), 'blog.one.example\nfour.example.org\nthree.example\ntwo.example\n');
  const empty = join(root, 'empty.txt'); writeFileSync(empty, '# nothing here\n\n');
  const refused = run('file://' + empty, out);
  assert.notEqual(refused.status, 0); assert.match(refused.stderr, /no hosts found/);
  assert.equal(readFileSync(out, 'utf8').split('\n').filter(Boolean).length, 4, 'the current list is kept');
  const missing = run('file://' + join(root, 'missing.txt'), out);
  assert.notEqual(missing.status, 0);
  assert.deepEqual(readdirSync(outDir), ['smallweb.txt'], 'no temporary files left behind');
});
