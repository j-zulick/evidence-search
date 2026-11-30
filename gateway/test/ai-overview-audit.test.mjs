// AI Overview audit: capture from the browser page or a SERP API answer, claims, independent evaluation, report.
// Synthetic pages only; no live Google call.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitClaims, bestPassage, AiOverviewAudit, auditPolicy } from '../src/serp/ai-overview-audit.mjs';
import { SerpStore } from '../src/search/store.mjs';
import { featuresFromLeftOut } from '../src/serp-features.mjs';
import { parseGoogleSerp } from '../src/google-results.mjs';

const TEXT = 'Gooseneck kettles pour slowly and precisely, which suits pour-over coffee. Most electric models hold a set temperature for about 30 minutes. The Brightkettle Pro boils a full litre in under two minutes. Stovetop kettles never need descaling at all.';
const PAGES = {
  'https://brightkettle.example/pro': 'Our spec sheet. The Brightkettle Pro boils a full litre in under two minutes. It holds temperature for 60 minutes.',
  'https://coffee.example/guide': 'Why a gooseneck? Gooseneck kettles pour slowly and precisely, which suits pour-over coffee better than a regular spout.',
  'https://hold.example/review': 'In our tests, most electric models hold a set temperature for about 30 minutes before switching off.',
  'https://scale.example/care': 'Every kettle collects limescale; stovetop kettles need descaling too, about every month in hard-water areas.',
};
const FEATURES = { query: 'best gooseneck kettle', provider: 'serpapi', snapshots: [{ provider: 'serpapi', coverage: 'full', captured_at: '2026-11-26T12:00:00.000Z', raw_sha256: 'a'.repeat(64),
  present: { ai_overview: true }, ai_overview: { text: TEXT, citations: 'listed', references: [{ url: 'https://brightkettle.example/pro', title: 'Pro', domain: 'brightkettle.example' }, { url: 'https://coffee.example/guide', title: 'Guide', domain: 'coffee.example' }] } }] };

function setup({ score = null, judge = null, policy = auditPolicy({}), search = true } = {}) {
  const store = new SerpStore({ file: ':memory:' });
  const reads = [], searches = [];
  const read = async url => { reads.push(url); if (!PAGES[url]) throw Object.assign(Error('read_failed'), { code: 'read_failed' }); return { text: PAGES[url] }; };
  const searchFn = async (claim, opts) => { searches.push({ claim, ...opts }); return { results: [{ url: 'https://brightkettle.example/other' }, { url: 'https://hold.example/review' }, { url: 'https://scale.example/care' }] }; };
  const audit = new AiOverviewAudit({ store, read, search: search ? searchFn : null, score, judge, policy, now: () => new Date('2026-11-26T12:30:00Z') });
  return { store, audit, reads, searches };
}

test('claims: sentences only, no fragments or duplicates, capped', () => {
  assert.deepEqual(splitClaims(TEXT), [
    'Gooseneck kettles pour slowly and precisely, which suits pour-over coffee.', 'Most electric models hold a set temperature for about 30 minutes.',
    'The Brightkettle Pro boils a full litre in under two minutes.', 'Stovetop kettles never need descaling at all.']);
  assert.deepEqual(splitClaims('AI Overview. Short. Brightkettle Pro'), []);
  assert.equal(splitClaims(TEXT + ' ' + TEXT, { max: 2 }).length, 2);
});

test('passages: exact match first, otherwise the best 1-3 sentence window by word overlap', () => {
  const e = bestPassage('The Brightkettle Pro boils a full litre in under two minutes.', PAGES['https://brightkettle.example/pro']);
  assert.equal(e.exact, true); assert.equal(e.overlap, 1);
  const o = bestPassage('Electric models usually hold their temperature for 30 minutes.', PAGES['https://hold.example/review']);
  assert.equal(o.exact, false); assert.ok(o.overlap >= 0.5, String(o.overlap)); assert.match(o.passage, /30 minutes/);
  assert.equal(bestPassage('anything at all here', '').passage, null);
});

test('evaluate: cited support, support found only elsewhere, unsupported; capture never changes; Google and cited sites left out', async () => {
  const t = setup();
  const c = t.audit.capture('c1', FEATURES);
  assert.equal(c.status, 'ok'); assert.equal(c.claims, 4); assert.equal(c.references, 2);
  const before = JSON.stringify(t.store.aiOverview('c1', c.overview_id));
  const r = await t.audit.evaluate('c1', c.overview_id);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.claims.map(x => x.verdict), ['supported_by_citation', 'supported_elsewhere_only', 'supported_by_citation', 'unsupported']);
  assert.equal(r.claims[2].citation.url, 'https://brightkettle.example/pro'); assert.equal(r.claims[2].citation.method, 'exact');
  assert.equal(r.claims[1].elsewhere.url, 'https://hold.example/review');
  assert.deepEqual({ ...r.summary, cited_domains: undefined }, { claims: 4, checked: 4, supported_by_citation: 2, supported_elsewhere_only: 1, unsupported: 1, contradicted: 0, unchecked: 0,
    citation_fidelity: 0.5, support_rate: 0.75, cited_pages_read: 2, cited_pages: 2, cited_domains: undefined });
  assert.deepEqual(t.searches[0].exclude_domains, ['brightkettle.example', 'coffee.example']);
  assert.ok(!t.reads.some(u => u === 'https://brightkettle.example/other'), 'independent reads skip the cited sites');
  assert.equal(JSON.stringify(t.store.aiOverview('c1', c.overview_id)), before, 'the evaluator cannot change the capture');
  assert.equal(t.store.evaluations('c1').length, 1); assert.equal(t.store.evaluations('c2').length, 0, 'per client');
  assert.equal((await t.audit.evaluate('c2', c.overview_id)).status, 'not_found');
});

test('evaluate: NLI contradiction wins over word overlap; a blind judge only breaks ties; without pages a claim is unchecked', async () => {
  const score = async ({ claim }) => /descaling/.test(claim) ? { verdict: 'contradicted', score: 0.02, method: 'nli', borderline: false } : { verdict: 'partial', score: 0.5, method: 'nli', borderline: true };
  const judged = [];
  const judge = async ({ claim }) => { judged.push(claim); return { verdict: 'supported', method: 'llm:test' }; };
  const t = setup({ score, judge });
  const { overview_id } = t.audit.capture('c1', FEATURES);
  const r = await t.audit.evaluate('c1', overview_id);
  assert.equal(r.claims[3].verdict, 'contradicted');
  assert.ok(judged.length > 0 && judged.every(c => !/descaling/.test(c)), 'the judge never overrides a confident NLI verdict');
  assert.match(r.method, /nli/); assert.match(r.method, /blind_judge/);
  const none = setup({ search: false });
  const id2 = none.audit.capture('c1', { ...FEATURES, snapshots: [{ ...FEATURES.snapshots[0], ai_overview: { ...FEATURES.snapshots[0].ai_overview, references: [{ url: 'https://gone.example/x' }] } }] }).overview_id;
  const r2 = await none.audit.evaluate('c1', id2);
  assert.ok(r2.claims.every(x => x.verdict === 'unchecked')); assert.equal(r2.summary.citation_fidelity, null);
});

test('daily cap, report, and nothing captured when the page shows no readable AI Overview', async () => {
  const t = setup({ policy: auditPolicy({ RESEARCH_AIO_AUDIT_DAILY_LIMIT: '1' }) });
  const { overview_id } = t.audit.capture('c1', FEATURES);
  await t.audit.evaluate('c1', overview_id);
  assert.equal((await t.audit.evaluate('c1', overview_id)).status, 'daily_limit');
  const md = t.audit.report('c1', { query: 'best gooseneck kettle' });
  assert.match(md.content, /# AI Overview audit: best gooseneck kettle/); assert.match(md.content, /\| 50% \| 75% \|/);
  assert.match(md.content, /supported elsewhere only/);
  assert.equal(t.audit.report('c2').status, 'no_evaluations');
  assert.equal(t.audit.capture('c1', { query: 'q', snapshots: [{ present: { ai_overview: true }, ai_overview: { text: null, references: [] } }] }).status, 'ai_overview_not_readable');
  assert.equal(t.audit.capture('c1', { query: 'q', snapshots: [{ present: {} }] }).status, 'no_ai_overview');
});

test('capture from the browser route: the AI Overview text and links are parsed from the page, never as organic results', () => {
  const html = readFileSync(new URL('./fixtures/google/serp-mixed.html', import.meta.url), 'utf8');
  const parsed = parseGoogleSerp(html);
  assert.ok(!parsed.results.some(r => { try { return new URL(r.url).hostname === 'ai-cited.example.org'; } catch { return false; } }));
  const f = featuresFromLeftOut(parsed.left_out, parsed.results, parsed.ai_overview);
  assert.equal(f.coverage, 'browser_parsed'); assert.equal(f.ai_overview.citations, 'listed');
  assert.deepEqual(f.ai_overview.cited_domains, ['ai-cited.example.org']); assert.match(f.ai_overview.text, /removes the GIL/);
  assert.equal(featuresFromLeftOut({ ai_overview: 1 }, []).ai_overview.citations, 'not_available_on_this_route');
});

test('serp tool: audit captures through serp_features, then grades; audit_report reads the results', async () => {
  const { z } = await import('zod');
  const { simpleSchemas, createSimpleTools } = await import('../src/simple-tools.mjs');
  const t = setup();
  const calls = [];
  const call = async (id, name, args) => { calls.push({ name, args }); return FEATURES; };
  const tools = createSimpleTools({ call, store: () => t.store, audit: () => t.audit });
  const S = simpleSchemas(z);
  const r = await tools.handle('c1', 'serp', S.serp.parse({ query: 'best gooseneck kettle', action: 'audit', devices: ['mobile'] }));
  assert.equal(r.status, 'ok'); assert.equal(r.summary.claims, 4);
  assert.deepEqual(calls[0], { name: 'serp_features', args: { query: 'best gooseneck kettle', language: 'en', device: 'mobile', samples: 1 } });
  assert.equal(t.store.aiOverview('c1', r.overview_id).device, 'mobile');
  const again = await tools.handle('c1', 'serp', S.serp.parse({ query: 'best gooseneck kettle', action: 'audit', overview_id: r.overview_id, independent: false }));
  assert.equal(again.status, 'ok'); assert.equal(calls.length, 1, 'a saved overview is graded without a new capture');
  const rep = await tools.handle('c1', 'serp', S.serp.parse({ query: 'best gooseneck kettle', action: 'audit_report' }));
  assert.equal(rep.evaluations, 2);
});
