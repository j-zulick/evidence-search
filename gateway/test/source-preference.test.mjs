// primary-source preference. Cases come from benchmark Run 0 (docs/EVALS.md).
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { classifySource, orderCandidates, citationQuality, entityTokens, relevance } from '../src/research-jobs/source-type.mjs';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';

test('classifies the Run 0 sources', () => {
  const nist = 'According to NIST SP 800-63B-4, what are the rules for password length?';
  assert.equal(classifySource('https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63b-4.pdf', nist).type, 'primary');
  assert.equal(classifySource('https://pages.nist.gov/800-63-4/sp800-63b.html', nist).type, 'primary');
  assert.equal(classifySource('https://password.so/guides/nist-password-guidelines', nist).type, 'unknown');
  assert.equal(classifySource('https://docs.python.org/3/howto/free-threading-python.html').type, 'primary');
  assert.equal(classifySource('https://peps.python.org/pep-0779/').type, 'primary');
  assert.equal(classifySource('https://dev.to/x/unlocking-true-parallelism').type, 'secondary');
  assert.equal(classifySource('https://nodejs.org/en/about/previous-releases').type, 'primary');
  assert.equal(classifySource('https://endoflife.date/nodejs').type, 'reference');
  assert.equal(classifySource('https://en.wikipedia.org/wiki/Mount_Everest').type, 'reference');
  for (const u of ['https://dictionary.cambridge.org/x', 'https://www.merriam-webster.com/x', 'https://docs.searxng.org/', 'https://finance.yahoo.com/q', 'https://www.youtube.com/watch?v=1'])
    assert.equal(classifySource(u).type, 'low_value', u);
  assert.equal(classifySource('https://www.gov.uk/x').type, 'unknown');                 // bare gov.uk host is not a .gov.uk subdomain
  assert.equal(classifySource('https://www.ons.gov.uk/x').type, 'primary');
  assert.equal(classifySource('not a url').type, 'unknown');
});

test('a host named in the question counts as primary; generic words do not', () => {
  assert.ok(entityTokens('What does Acmecorp say about Widgets?').includes('acmecorp'));
  assert.equal(classifySource('https://acmecorp.com/news', 'What does Acmecorp say about widgets?').type, 'primary');
  assert.equal(classifySource('https://versions.example/', 'Which versions are supported right now?').type, 'unknown');
});

test('reading order: type first, then rank; ties keep rank interleaving', () => {
  const c = (url, rank) => ({ url, discovery: { rank } });
  const out = orderCandidates([c('https://dev.to/a', 1), c('https://dictionary.cambridge.org/b', 1), c('https://password.so/c', 2), c('https://nvlpubs.nist.gov/d', 3), c('https://en.wikipedia.org/e', 2), c('https://pages.nist.gov/f', 1)], 'NIST rules');
  assert.deepEqual(out.map(x => new URL(x.url).hostname), ['pages.nist.gov', 'nvlpubs.nist.gov', 'en.wikipedia.org', 'password.so', 'dev.to', 'dictionary.cambridge.org']);
});

test('citationQuality reports the primary share', () => {
  const sources = [{ source_id: 'S1', source_type: { type: 'primary' } }, { source_id: 'S2', source_type: { type: 'secondary' } }];
  assert.deepEqual(citationQuality([{ citations: [{ source_id: 'S1' }, { source_id: 'S2' }] }, { citations: [{ source_id: 'S1' }] }], sources),
    { citations: 3, by_type: { primary: 2, reference: 0, unknown: 0, secondary: 1, low_value: 0 }, primary_share: 0.667 });
  assert.equal(citationQuality([], sources).primary_share, null);
});

const PAGE = 'Intro.\n\nVerifiers SHALL require passwords to be a minimum of fifteen characters in length when used alone.\n\nEnd.';
function harness(env, max_pages = 2) {
  const reads = []; let payload = null;
  const call = async (_c, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['nist password rules'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: ['https://dictionary.cambridge.org/password', 'https://blog.example/nist-guide', 'https://pages.nist.gov/800-63-4/sp800-63b.html'].map(url => ({ url, title: 'T', engines: ['brave'] })) };
    if (tool === 'read_page') { reads.push(args.url); return { status: 'ok', final_url: args.url, title: 'P', text: PAGE, coverage: { mode: 'full_extracted_snapshot', truncated: false }, content_hash: 'h' + reads.length, next_char: null, limitations: [] }; }
    return { status: 'unknown_tool', error: true };
  };
  const fetchImpl = async (_u, init) => {
    payload = JSON.parse(init.body);
    const draft = { summary: 'S', findings: [{ claim: 'Fifteen characters.', citations: [{ source_id: 'S1', quote: 'Verifiers SHALL require passwords to be a minimum of fifteen characters' }] }], contradictions: [], gaps: [], uncertainty: 'u', follow_up_queries: [] };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(draft) } }] }) };
  };
  const jobs = createResearchJobs({ env: { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', ...env }, call, stateDir: mkdtempSync(join(tmpdir(), 'pref-')), fetchImpl });
  const run = async () => {
    const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'According to NIST SP 800-63B-4, what is the minimum password length?', budgets: { max_pages: max_pages }, depth: 1 }));
    await jobs.wait(s.job_id);
    return (await jobs.handle('c1', 'research_report', jobSchemas.research_report.parse({ job_id: s.job_id }))).report;
  };
  return { jobs, reads, run, payload: () => payload };
}

test('jobs read the primary source first, label sources and report primary share', async () => {
  const h = harness({});
  const report = await h.run();
  assert.equal(h.reads[0], 'https://pages.nist.gov/800-63-4/sp800-63b.html');
  assert.equal(h.reads.length, 2); assert.ok(!h.reads.includes('https://dictionary.cambridge.org/password'));   // page budget spent on better sources
  const user = JSON.parse(h.payload().messages[1].content);
  assert.equal(user.sources[0].source_type, 'primary');
  assert.match(h.payload().messages[0].content, /source_type "primary"/);
  assert.equal(report.sources[0].source_type.type, 'primary');
  assert.deepEqual(report.source_quality, { citations: 1, by_type: { primary: 1, reference: 0, unknown: 0, secondary: 0, low_value: 0 }, primary_share: 1 });
  h.jobs.close();
});

test('RESEARCH_SOURCE_PREFERENCE=off keeps plain search-rank order', async () => {
  const h = harness({ RESEARCH_SOURCE_PREFERENCE: 'off' });
  await h.run();
  assert.equal(h.reads[0], 'https://dictionary.cambridge.org/password');
  h.jobs.close();
});

test('reading order: pages that match the query first; home pages, number-only matches and a third page from one site drop back', () => {
  // Synthetic version of a live job (30 Nov): manufacturer home pages and year-trivia pages were read before the guides.
  const q = '2021 vs 2022 vs 2023 Ford F-150 model year changes';
  const c = (url, rank, title) => ({ url, discovery: { rank, query: q, title } });
  const out = orderCandidates([
    c('https://www.ford.example/', 1, 'Ford - New Vehicles, SUVs, Trucks'),
    c('https://en.wikipedia.org/wiki/2021', 2, '2021 - Wikipedia'),
    c('https://guides.example.com/ford-f-150-changes-by-model-year/', 3, 'Ford F-150 Changes by Model Year: 2021-2026'),
    c('https://news.example.net/2023-f150-changes', 4, '2023 Ford F-150 changes and updates'),
    c('https://news.example.net/2022-f150-changes', 5, '2022 Ford F-150 changes and updates'),
    c('https://news.example.net/2021-f150-changes', 6, '2021 Ford F-150 changes and updates'),
  ], 'Ford F-150 model years');
  assert.deepEqual(out.map(x => x.url), [
    'https://guides.example.com/ford-f-150-changes-by-model-year/', 'https://news.example.net/2023-f150-changes', 'https://news.example.net/2022-f150-changes',
    'https://www.ford.example/', 'https://en.wikipedia.org/wiki/2021', 'https://news.example.net/2021-f150-changes']);
  assert.equal(relevance(c('https://en.wikipedia.org/wiki/2021', 2, '2021 - Wikipedia')), 0);
  assert.equal(relevance({ url: 'https://a.example/', discovery: { rank: 1 } }), null, 'no title: no score, old order kept');
});

test('reading order: names and model codes in the query weigh double, so generic listing pages and a maker\'s home pages drop back', () => {
  // Synthetic version of the second live job (30 Nov): local pages for another town and the maker's site pages were read early.
  const c = (url, rank, query, title) => ({ url, discovery: { rank, query, title } });
  const qa = 'used 2021-2023 Ford F-150 Lariat FX4 for sale Sarasota FL', qb = 'Ford F-150 Lariat FX4 package standard equipment features', qc = '2021 vs 2022 vs 2023 Ford F-150 model year changes';
  const generic = c('https://www.listings.example/used-cars-othertown-fl', 1, qa, 'Used Cars for Sale in Othertown, FL');
  const maker = c('https://www.maker.example/buy/', 1, qb, 'Buy a New Ford Vehicle Online or In Store');
  const compare = c('https://cars.example.org/compare/2022-vs-2023', 2, qc, 'Compare 2023 Ford F-150 vs. 2022 Ford F-150');
  const local = c('https://dealer.example.com/used/f150-lariat-sarasota', 3, qa, 'Used Ford F-150 Lariat for Sale near Sarasota, FL');
  assert.ok(relevance(generic) < 0.5 && relevance(maker) < 0.25, JSON.stringify([relevance(generic), relevance(maker)]));
  const out = orderCandidates([generic, maker, compare, local], 'Buying a used Ford F-150 Lariat FX4 in Sarasota');
  assert.deepEqual(out.map(x => x.url), [compare.url, local.url, generic.url, maker.url]);
});
