// SERP features as data — provider mapping, segments, sampling, budgets, the deferred AI Overview follow-up,
// the presence-only browser fallback, the serp_features tool and the tracker's AI Overview columns. Fictional brands only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url';
import { featuresFromSerpApi, featuresFromSerper, featuresFromLeftOut, aiOverviewSegment, domainView, combineSamples } from '../src/serp-features.mjs';
import { GoogleSearch, googleSearchPolicy, SerpApiProvider, SerperProvider, BrowserProvider } from '../src/google-search.mjs';
import { GeoTracker, serpOf, summarizeSerp } from '../src/geo-tracker.mjs';
import { toolSchemas } from '../src/platform.mjs';
import { SCOPE_TOOLS } from '../src/oauth.mjs';

const FX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = n => JSON.parse(readFileSync(join(FX, n), 'utf8'));
const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('SerpApi: AI Overview references and cited domains, PAA (AI-written flagged), snippet, every other block, organic with clean URLs', () => {
  const s = featuresFromSerpApi(fx('serpapi-aio.json'));
  assert.equal(s.coverage, 'full'); assert.equal(s.present.ai_overview, true); assert.equal(s.ai_overview.citations, 'listed');
  assert.deepEqual(s.ai_overview.cited_domains, ['reviews.example', 'brightkettle.example', 'steamco.example']);
  assert.match(s.ai_overview.text, /slow, controlled pour[\s\S]*counterweighted/);
  assert.equal(s.featured_snippet.domain, 'reviews.example');
  assert.deepEqual(s.people_also_ask.map(q => [q.source_domain, q.ai_generated]), [['brightkettle.example', false], [null, true]]);
  for (const f of ['local_pack', 'knowledge_panel', 'videos', 'shopping', 'discussions', 'ads', 'related_searches']) assert.equal(s.present[f], true, f);
  assert.equal(s.present.top_stories, false);
  assert.deepEqual(s.ads, { top: 1, bottom: 1, total: 2 });
  assert.equal(s.organic[2].url, 'https://www.brightkettle.example/gooseneck', 'tracking parameters removed');
  assert.equal(s.organic_only, false);
});

test('Serper: snippet, PAA, knowledge graph and stories map to the same shape; no AI Overview means none', () => {
  const s = featuresFromSerper(fx('serper-features.json'));
  assert.equal(s.coverage, 'partial'); assert.equal(s.present.ai_overview, false);
  assert.equal(s.featured_snippet.domain, 'brightkettle.example');
  assert.equal(s.people_also_ask[0].source_domain, 'potline.example');
  assert.equal(s.present.top_stories, true); assert.equal(s.knowledge_panel.type, 'Appliance');
});

test('segments and domain view: cited, not cited, no AI Overview, citations unknown; subdomains count', () => {
  const s = featuresFromSerpApi(fx('serpapi-aio.json'));
  assert.equal(aiOverviewSegment(s, 'brightkettle.example'), 'ai_overview_cited');
  assert.equal(aiOverviewSegment(s, 'potline.example'), 'ai_overview_not_cited');
  assert.equal(aiOverviewSegment(featuresFromSerper(fx('serper-features.json')), 'brightkettle.example'), 'no_ai_overview');
  assert.equal(aiOverviewSegment(featuresFromSerpApi(fx('serpapi-deferred.json')), 'a.example'), 'ai_overview_citations_unknown');
  assert.deepEqual(domainView(s, 'brightkettle.example'), { organic_rank: 3, ai_overview_segment: 'ai_overview_cited', ai_overview_cited: true, featured_snippet_owner: false, paa_answers_owned: 1 });
  const b = featuresFromLeftOut({ ai_overview: 1, people_also_ask: 2, ad: 1 }, [{ url: 'https://x.example/', title: 'X' }]);
  assert.equal(b.coverage, 'presence_only'); assert.equal(b.present.people_also_ask, true);
  assert.equal(aiOverviewSegment(b, 'x.example'), 'ai_overview_citations_unknown', 'the browser route cannot see citations');
});

test('combineSamples: trigger rate and citation rate with counts, plus a note below 3 looks', () => {
  const a = featuresFromSerpApi(fx('serpapi-aio.json')), none = featuresFromSerper(fx('serper-features.json'));
  const c = combineSamples([a, none, a], 'brightkettle.example');
  assert.deepEqual([c.ai_overview.shown, c.ai_overview.trigger_rate, c.ai_overview.target_cited, c.ai_overview.citation_rate_when_shown], [2, 0.667, 2, 1]);
  assert.equal(c.ai_overview.cited_domains[0].times, 2); assert.equal(c.note, null);
  assert.match(combineSamples([a]).note, /samples >= 3/);
});

function chain({ serpapi, serper, browser, limits = {} } = {}) {
  const policy = googleSearchPolicy({ RESEARCH_GOOGLE_SERPAPI_KEY: serpapi ? 'k1' : '', RESEARCH_GOOGLE_SERPER_KEY: serper ? 'k2' : '',
    RESEARCH_GOOGLE_SERPAPI_DAILY_LIMIT: String(limits.serpapi ?? 8), RESEARCH_GOOGLE_SERPER_DAILY_LIMIT: String(limits.serper ?? 80) });
  const calls = [];
  const sp = new SerpApiProvider({ key: serpapi ? 'k1' : null, endpoint: 'https://serpapi.example/search.json', fetchImpl: async u => { calls.push(String(u)); return serpapi(String(u)); } });
  const se = new SerperProvider({ key: serper ? 'k2' : null, endpoint: 'https://serper.example/search', fetchImpl: async (u, init) => { calls.push('serper:' + init.body); return serper(); } });
  return { g: new GoogleSearch({ policy, serpapi: sp, serper: se, browser: browser || new BrowserProvider({ direct: null }) }), calls };
}

test('serpFeatures: SerpApi first; a deferred AI Overview is fetched with its page_token as a second billed query', async () => {
  const { g, calls } = chain({ serpapi: u => jsonRes(u.includes('google_ai_overview') ? fx('serpapi-aio-followup.json') : fx('serpapi-deferred.json')), serper: () => jsonRes({}) });
  const r = await g.serpFeatures({ query: 'kettle', target_domain: 'steamco.example' });
  assert.equal(r.status, 'ok'); assert.equal(r.provider, 'serpapi');
  assert.equal(r.target.ai_overview_segment, 'ai_overview_cited');
  assert.equal(calls.length, 2); assert.match(calls[1], /engine=google_ai_overview&page_token=TOKEN_abcdefgh123/);
  assert.match(calls[0], /no_cache=true/); assert.ok(r.snapshots[0].raw_sha256.length === 64 && r.snapshots[0].ai_overview_raw_sha256);
  assert.equal(g.usage.used('serpapi'), 2, 'both looks count against the daily cap');
  assert.ok(!JSON.stringify(r).includes('k1'), 'the key never appears in the result');
});

test('serpFeatures: samples repeat the query; caps stop it and fall through to Serper; then to presence-only browser', async () => {
  let n = 0;
  const { g } = chain({ serpapi: () => jsonRes(n++ % 2 ? fx('serper-features.json') : fx('serpapi-aio.json')), serper: () => jsonRes(fx('serper-features.json')), limits: { serpapi: 2 } });
  const r = await g.serpFeatures({ query: 'kettle', samples: 3, target_domain: 'brightkettle.example' });
  assert.equal(r.summary.samples, 3); assert.deepEqual(r.snapshots.map(s => s.provider), ['serpapi', 'serpapi', 'serper']);
  assert.equal(r.summary.ai_overview.shown, 1);
  const direct = { policy: { dailyLimit: 100 }, waitMs: () => 0, status: () => ({}), search: async () => ({ status: 'ok', results: [{ url: 'https://brightkettle.example/a', title: 'A' }], left_out: { ai_overview: 1, people_also_ask: 1 } }) };
  const { g: free } = chain({ browser: new BrowserProvider({ direct }) });
  const b = await free.serpFeatures({ query: 'kettle', samples: 3, target_domain: 'brightkettle.example' });
  assert.equal(b.coverage, 'presence_only'); assert.equal(b.summary.samples, 1, 'the paced browser route looks once');
  assert.equal(b.target.ai_overview_segment, 'ai_overview_citations_unknown'); assert.match(b.notes.join(' '), /SerpApi key/);
  const none = await chain({}).g.serpFeatures({ query: 'kettle' });
  assert.equal(none.status, 'engine_unavailable'); assert.match(none.hint, /RESEARCH_GOOGLE_SERPAPI_KEY/);
});

test('serp_features tool: schema bounds, OAuth scope research:geo', () => {
  assert.equal(toolSchemas.serp_features.safeParse({ query: 'x', samples: 4 }).success, false);
  assert.equal(toolSchemas.serp_features.safeParse({ query: 'x', target_domain: 'not a domain' }).success, false);
  assert.equal(toolSchemas.serp_features.parse({ query: 'kettle' }).samples, 1);
  assert.ok(SCOPE_TOOLS['research:geo'].includes('serp_features'));
});

test('tracker with serp_features: per-query segments, citation shares for target and competitors, report and CSV columns', async () => {
  const set = { name: 'kettles-aio', target_domain: 'brightkettle.example', competitors: ['steamco.example', 'potline.example'], top_n: 5,
    queries: [{ query: 'best gooseneck kettle' }, { query: 'quiet kettle' }], track_pages: [], serp_features: true, serp_samples: 1, language: 'en' };
  const search = async () => ({ status: 'ok', results: [{ url: 'https://reviews.example/a' }, { url: 'https://brightkettle.example/b' }] });
  const snaps = { 'best gooseneck kettle': featuresFromSerpApi(fx('serpapi-aio.json')), 'quiet kettle': featuresFromSerper(fx('serper-features.json')) };
  const features = async a => ({ status: 'ok', provider: 'serpapi', coverage: 'full', target: domainView(snaps[a.query], a.target_domain), summary: combineSamples([snaps[a.query]], a.target_domain), snapshots: [{ ...snaps[a.query], raw_sha256: 'f'.repeat(64) }] });
  const t = new GeoTracker({ root: mkdtempSync(join(tmpdir(), 'geo-serp-')) });
  const r = await t.run('consultant', { set }, { search, read: async () => ({}), features });
  assert.equal(r.status, 'ok');
  assert.deepEqual([r.queries[0].serp.ai_overview_segment, r.queries[1].serp.ai_overview_segment], ['ai_overview_cited', 'no_ai_overview']);
  assert.deepEqual(r.queries[0].serp.competitors_cited, { 'steamco.example': true, 'potline.example': false });
  const sp = r.summary.serp;
  assert.deepEqual([sp.ai_overview_queries, sp.ai_overview_share, sp.target_citation_share, sp.snippets_owned, sp.paa_answers_owned], [1, 0.5, 1, 1, 1]);
  assert.equal(sp.competitors['steamco.example'].citation_share, 1);
  const md = t.report('consultant', { name: 'kettles-aio' }).content;
  assert.match(md, /## AI Overviews and SERP features/); assert.match(md, /AI Overview shown for 1 of 2 queries \(50%\)/); assert.match(md, /AI Overview, target cited/);
  const csv = t.report('consultant', { name: 'kettles-aio', format: 'csv' }).content.split('\n');
  assert.match(csv[0], /ai_overview_segment/); assert.match(csv[1], /ai_overview_cited/);
  assert.deepEqual(serpOf({ status: 'daily_limit' }, set), { status: 'daily_limit' });
  assert.equal(summarizeSerp([{ status: 'ok', serp: { status: 'daily_limit' } }], set).queries_failed, 1);
});

test('SerpApi shopping: shopping, inline and immersive product blocks -> one record list; direct URLs only; ads stay a count', () => {
  const s = featuresFromSerpApi(fx('serpapi-shopping.json'));
  assert.equal(s.present.shopping, true);
  assert.deepEqual(s.shopping.map(p => [p.position, p.title, p.source]), [[1, 'BrightKettle Pro 1L', 'BrightKettle Store'], [2, 'SteamCo Pour 900', 'SteamCo'], [3, 'Potline Slim Kettle', 'Potline'], [4, 'Kettlehaus Mini', 'Kettlehaus']], 'duplicate card and untitled card dropped');
  assert.deepEqual(s.shopping[0], { position: 1, title: 'BrightKettle Pro 1L', price: '$89.00', extracted_price: 89, source: 'BrightKettle Store', url: 'https://www.brightkettle.example/pro', rating: 4.6, reviews: 1280, sponsored: true });
  assert.equal(s.shopping[1].url, null, 'a Google product page is not a merchant URL'); assert.equal(s.shopping[1].extracted_price, 1249.99); assert.equal(s.shopping[1].sponsored, false);
  assert.equal(s.shopping[2].url, 'https://potline.example/slim', 'Google redirect unwrapped');
  assert.deepEqual([s.shopping[3].price, s.shopping[3].extracted_price, s.shopping[3].rating, s.shopping[3].reviews], ['€39,90', null, null, null], 'price kept as shown; unclear numbers are null');
  assert.deepEqual(s.ads, { top: 1, bottom: 0, total: 1 });
  const many = featuresFromSerpApi({ shopping_results: Array.from({ length: 30 }, (_, i) => ({ title: `Kettle ${i}`, source: 'Shop', price: `$${i}.00` })) });
  assert.equal(many.shopping.length, 20);
  assert.equal(featuresFromSerpApi({ organic_results: [] }).present.shopping, false);
});

test('Serper shopping: its shopping array maps to the same record shape (ratingCount -> reviews, price parsed)', () => {
  const s = featuresFromSerper(fx('serper-shopping.json'));
  assert.equal(s.present.shopping, true);
  assert.deepEqual(s.shopping[0], { position: 1, title: 'BrightKettle Pro 1L', price: '$89.00', extracted_price: 89, source: 'BrightKettle Store', url: 'https://www.brightkettle.example/pro', rating: 4.6, reviews: 1280, sponsored: false });
  assert.deepEqual([s.shopping[1].url, s.shopping[1].extracted_price, s.shopping[1].reviews], [null, 1249.99, null]);
  assert.equal(featuresFromSerper(fx('serper-features.json')).present.shopping, false);
});

test('browser route: a Shopping block is presence only; tracker counts shopping queries and the report mentions it only when shown', async () => {
  const b = featuresFromLeftOut({ shopping: 1 }, []);
  assert.equal(b.present.shopping, true); assert.deepEqual(b.shopping, []);
  assert.equal(featuresFromLeftOut({}, []).present.shopping, false);
  const set = { name: 'kettles-shop', target_domain: 'brightkettle.example', competitors: [], top_n: 5,
    queries: [{ query: 'buy gooseneck kettle' }, { query: 'kettle history' }], track_pages: [], serp_features: true, serp_samples: 1, language: 'en' };
  const snaps = { 'buy gooseneck kettle': featuresFromSerpApi(fx('serpapi-shopping.json')), 'kettle history': featuresFromSerper(fx('serper-features.json')) };
  const features = async a => ({ status: 'ok', provider: 'serpapi', coverage: 'full', target: domainView(snaps[a.query], a.target_domain), summary: combineSamples([snaps[a.query]], a.target_domain), snapshots: [{ ...snaps[a.query], raw_sha256: 'e'.repeat(64) }] });
  const search = async () => ({ status: 'ok', results: [{ url: 'https://brightkettle.example/b' }] });
  const t = new GeoTracker({ root: mkdtempSync(join(tmpdir(), 'geo-shop-')) });
  const r = await t.run('consultant', { set }, { search, read: async () => ({}), features });
  assert.deepEqual(r.queries.map(q => q.serp.shopping_shown), [true, false]);
  assert.deepEqual([r.summary.serp.shopping_queries, r.summary.serp.shopping_share], [1, 0.5]);
  assert.match(t.report('consultant', { name: 'kettles-shop' }).content, /Shopping results shown for 1 of 2 queries \(50%\)/);
  const none = { ...set, name: 'kettles-noshop', queries: [{ query: 'kettle history' }] };
  await t.run('consultant', { set: none }, { search, read: async () => ({}), features });
  assert.doesNotMatch(t.report('consultant', { name: 'kettles-noshop' }).content, /Shopping/);
  assert.equal(summarizeSerp([], set).shopping_queries, 0);
});

test('browser route: map pack, business panel and listing carousels show as present; paid carousels count as ads', async () => {
  const { featuresFromLeftOut } = await import('../src/serp-features.mjs');
  const s = featuresFromLeftOut({ ad: 1, local_pack: 1, knowledge_panel: 1, listings: 2, sponsored_listings: 1 }, [{ url: 'https://a.example/', title: 'A' }]);
  assert.equal(s.present.local_pack, true);
  assert.equal(s.present.knowledge_panel, true);
  assert.equal(s.knowledge_panel.presence_only, true);
  assert.deepEqual(s.listings, { carousels: 2, sponsored: 1 });
  assert.equal(s.ads.total, 2);
  assert.equal(s.organic_only, false);
  const plain = featuresFromLeftOut({}, []);
  assert.equal(plain.listings, undefined);
  assert.equal(plain.present.local_pack, false);
});

test('browser route: videos, top stories, discussions and related searches are present; other answer blocks are never a featured snippet', () => {
  const s = featuresFromLeftOut({ videos: 2, top_stories: 1, discussions: 1, related_searches: 1, answer_block: 1 }, []);
  assert.deepEqual(['videos', 'top_stories', 'discussions', 'related_searches'].map(f => s.present[f]), [true, true, true, true]);
  assert.equal(s.featured_snippet, null);
  assert.equal(featuresFromLeftOut({}, []).present.videos, false);
});
