import test from 'node:test';
import assert from 'node:assert/strict';
import { orgScore, parseRolesQuery, matchesKeywords, normaliseGreenhouse, normaliseLever, normaliseAshby, normaliseWikidataEntity, matchSecCompany, normaliseSecSubmissions, padCik, CompanyProfiles, companyPolicy } from '../src/company-profiles.mjs';
import { createPlatform } from '../src/platform.mjs';

// Synthetic fixtures with fictional companies.
const GH = { jobs: [
  { id: 1, title: 'Senior SEO Manager', absolute_url: 'https://boards.greenhouse.io/examplecorp/jobs/1', updated_at: '2026-11-10T12:00:00Z', location: { name: 'Remote - US' }, departments: [{ name: 'Marketing' }], company_name: 'Example Corp', content: '&lt;p&gt;Own organic growth.&lt;/p&gt;'.replace(/&lt;/g, '<').replace(/&gt;/g, '>') },
  { id: 2, title: 'Account Executive', absolute_url: 'https://boards.greenhouse.io/examplecorp/jobs/2', updated_at: '2026-11-01T12:00:00Z', location: { name: 'Pittsburgh, PA' }, departments: [{ name: 'Sales' }] },
  { id: 3, title: 'Bad link', absolute_url: 'javascript:alert(1)' },
] };
const LEVER = [
  { id: 'a', text: 'Growth Marketing Lead', hostedUrl: 'https://jobs.lever.co/examplecorp/a', createdAt: Date.parse('2026-11-12T00:00:00Z'), categories: { location: 'New York', team: 'Growth', commitment: 'Full-time' }, workplaceType: 'remote', descriptionPlain: 'Lead growth.' },
];
const ASHBY = { jobs: [
  { id: 'x', title: 'SEO Content Strategist', jobUrl: 'https://jobs.ashbyhq.com/examplecorp/x', publishedAt: '2026-11-14T00:00:00Z', location: 'Austin, TX', isRemote: false, department: 'Marketing', employmentType: 'FullTime', descriptionPlain: 'Content.', compensation: { compensationTierSummary: '$120K – $150K' } },
  { id: 'y', title: 'Hidden role', jobUrl: 'https://jobs.ashbyhq.com/examplecorp/y', isListed: false },
] };
const ENTITY = { id: 'Q1', modified: '2026-10-01T00:00:00Z', labels: { en: { value: 'Example Corp' } }, descriptions: { en: { value: 'fictional software company' } }, claims: {
  P856: [{ rank: 'normal', mainsnak: { datavalue: { value: 'https://example.com' } } }],
  P159: [{ rank: 'normal', mainsnak: { datavalue: { value: { id: 'Q10' } } } }],
  P571: [{ rank: 'normal', mainsnak: { datavalue: { value: { time: '+2001-05-01T00:00:00Z' } } } }],
  P1128: [{ rank: 'normal', mainsnak: { datavalue: { value: { amount: '+900' } } } }, { rank: 'preferred', mainsnak: { datavalue: { value: { amount: '+1200' } } } }],
  P249: [{ rank: 'deprecated', mainsnak: { datavalue: { value: 'OLD' } } }, { rank: 'normal', mainsnak: { datavalue: { value: 'EXMP' } } }],
} };
const TICKERS = { 0: { cik_str: 1234, ticker: 'EXMP', title: 'Example Corp Inc.' }, 1: { cik_str: 99, ticker: 'OTHR', title: 'Other Example Holdings' } };
const SUB = { cik: '1234', name: 'Example Corp Inc.', tickers: ['EXMP'], sicDescription: 'Services-Prepackaged Software', filings: { recent: {
  form: ['4', '10-Q', '8-K', '10-K'], accessionNumber: ['0001-26-000004', '0001-26-000003', '0001-26-000002', '0001-26-000001'], filingDate: ['2026-11-05', '2026-11-01', '2026-10-15', '2026-02-20'], reportDate: ['', '2026-09-30', '', '2025-12-31'], primaryDocument: ['f4.xml', 'q3.htm', 'ek.htm', 'k.htm'], primaryDocDescription: ['', 'Quarterly report', 'Current report', 'Annual report'],
} } };

const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('parses role queries into safe board slugs and keywords', () => {
  assert.deepEqual(parseRolesQuery('Example Corp, globex: SEO Manager'), { boards: ['example-corp', 'globex'], keywords: 'seo manager' });
  assert.deepEqual(parseRolesQuery('../../etc/passwd'), { boards: ['etcpasswd'], keywords: '' });
  assert.deepEqual(parseRolesQuery('evil.com/x?y'), { boards: ['evil-comxy'], keywords: '' });
  assert.equal(parseRolesQuery('a,b,c,d,e').boards.length, 0, 'one-letter slugs dropped');
  assert.equal(parseRolesQuery('aa,bb,cc,dd').boards.length, 3, 'at most three boards');
  assert.ok(matchesKeywords('Senior SEO Manager Marketing', 'seo manager'));
  assert.ok(!matchesKeywords('Account Executive', 'seo'));
});

test('normalises Greenhouse, Lever and Ashby postings to one job shape', () => {
  const g = normaliseGreenhouse(GH, 'examplecorp');
  assert.equal(g.length, 2, 'non-https link dropped');
  assert.equal(g[0].content, 'Own organic growth.');
  assert.deepEqual({ remote: g[0].meta.remote, department: g[0].meta.department, provider: g[0].meta.provider, company: g[0].meta.company }, { remote: true, department: 'Marketing', provider: 'greenhouse', company: 'Example Corp' });
  const l = normaliseLever(LEVER, 'examplecorp');
  assert.equal(l[0].meta.remote, true, 'workplaceType=remote');
  assert.equal(l[0].meta.employment_type, 'Full-time');
  assert.equal(l[0].published_date, '2026-11-12T00:00:00.000Z');
  const a = normaliseAshby(ASHBY, 'examplecorp');
  assert.equal(a.length, 1, 'unlisted job dropped');
  assert.equal(a[0].meta.salary, '$120K – $150K');
});

test('normalises a Wikidata entity: preferred rank wins, deprecated skipped, items labelled', () => {
  const r = normaliseWikidataEntity(ENTITY, { Q10: 'Pittsburgh' });
  assert.equal(r.url, 'https://www.wikidata.org/wiki/Q1');
  assert.deepEqual({ site: r.meta.official_website, hq: r.meta.headquarters, inc: r.meta.inception, emp: r.meta.employees, t: r.meta.ticker }, { site: 'https://example.com', hq: 'Pittsburgh', inc: '2001-05-01', emp: 1200, t: 'EXMP' });
  assert.match(r.content, /HQ: Pittsburgh · Founded: 2001 · Employees: 1200/);
  assert.equal(normaliseWikidataEntity(null), null);
});

test('matches SEC companies by name, ignoring suffixes, then ticker', () => {
  assert.equal(matchSecCompany(TICKERS, 'Example Corp').cik_str, 1234);
  assert.equal(matchSecCompany(TICKERS, 'other example').cik_str, 99);
  assert.equal(matchSecCompany(TICKERS, 'exmp').cik_str, 1234);
  assert.equal(matchSecCompany(TICKERS, 'Nonexistent Widgets'), null);
  assert.equal(padCik(1234), '0000001234');
});

test('keeps only material SEC forms and builds archive URLs', () => {
  const f = normaliseSecSubmissions(SUB);
  assert.deepEqual(f.map(x => x.meta.form), ['10-Q', '8-K', '10-K']);
  assert.equal(f[0].url, 'https://www.sec.gov/Archives/edgar/data/1234/000126000003/q3.htm');
  assert.equal(f[0].meta.report_date, '2026-09-30');
});

function fakeFetch(routes, calls = []) {
  return async (url, opts) => {
    const u = String(url); calls.push({ url: u, ua: opts?.headers?.['user-agent'] });
    for (const [re, fn] of routes) if (re.test(u)) return fn(u);
    return reply(404, {});
  };
}

test('roles: tries every board on every provider, merges, filters and sorts newest first', async () => {
  const calls = [];
  const p = new CompanyProfiles({ fetcher: fakeFetch([[/greenhouse\.io\/v1\/boards\/examplecorp\//, () => reply(200, GH)], [/lever\.co\/v0\/postings\/examplecorp/, () => reply(200, LEVER)], [/ashbyhq\.com\/posting-api\/job-board\/examplecorp/, () => reply(200, ASHBY)]], calls), now: () => Date.parse('2026-11-18T00:00:00Z') });
  const r = await p.roles({ query: 'examplecorp, nosuchco: seo', num_results: 10 });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.boards, ['examplecorp', 'nosuchco']);
  assert.deepEqual(r.results.map(x => x.title), ['SEO Content Strategist', 'Senior SEO Manager']);
  assert.equal(r.total_matches, 2);
  assert.equal(calls.length, 6, '2 boards × 3 providers');
  for (const c of calls) assert.match(c.url, /^https:\/\/(boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com)\//);
  assert.equal(r.attempts.filter(a => a.board === 'nosuchco').every(a => a.status === 'no_results'), true, '404 board is no_results, not failure');
});

test('roles: upstream failures degrade to attempt records', async () => {
  const p = new CompanyProfiles({ fetcher: fakeFetch([[/greenhouse/, () => reply(500, {})], [/lever/, () => reply(429, {})], [/ashby/, () => { throw Object.assign(Error('t'), { name: 'TimeoutError' }); }]]) });
  const r = await p.roles({ query: 'examplecorp' });
  assert.equal(r.status, 'degraded');
  assert.deepEqual(r.attempts.map(a => a.reason), ['upstream_http_500', 'upstream_rate_limited', 'timeout']);
  await assert.rejects(p.roles({ query: '!!' }), /query_too_short/);
});

test('company: Wikidata facts plus SEC filings with the declared User-Agent; SEC skipped without one', async () => {
  const routes = [
    [/wbsearchentities/, () => reply(200, { search: [{ id: 'Q1' }, { id: 'Q2' }] })],
    [/wbgetentities.*props=labels%7Cdescriptions/, () => reply(200, { entities: { Q1: ENTITY, Q2: { id: 'Q2', labels: { en: { value: 'Example Corp (album)' } }, claims: {} } } })],
    [/wbgetentities.*props=labels&/, () => reply(200, { entities: { Q10: { labels: { en: { value: 'Pittsburgh' } } } } })],
    [/company_tickers\.json/, () => reply(200, TICKERS)],
    [/submissions\/CIK0000001234\.json/, () => reply(200, SUB)],
  ];
  const calls = [];
  const withSec = new CompanyProfiles({ policy: companyPolicy({ RESEARCH_SEC_USER_AGENT: 'Example Research ops@example.com' }), fetcher: fakeFetch(routes, calls) });
  const r = await withSec.company({ query: 'Example Corp' });
  assert.equal(r.status, 'ok');
  assert.equal(r.results[0].meta.headquarters, 'Pittsburgh', 'organisation ranked before the album');
  assert.ok(r.results.some(x => x.meta.form === '10-K'));
  assert.equal(calls.find(c => /sec\.gov/.test(c.url)).ua, 'Example Research ops@example.com');
  await withSec.company({ query: 'Example Corp' });
  assert.equal(calls.filter(c => /company_tickers/.test(c.url)).length, 1, 'ticker list cached for a day');

  const noSec = new CompanyProfiles({ fetcher: fakeFetch(routes) });
  const r2 = await noSec.company({ query: 'Example Corp' });
  assert.deepEqual(r2.attempts.find(a => a.engine === 'sec_edgar'), { engine: 'sec_edgar', status: 'skipped', reason: 'no_user_agent' });
  assert.equal(r2.status, 'ok', 'a skipped source does not make the result partial');
});

test('platform routes profile=company and profile=roles, and reports them in research_status', async () => {
  const fakeSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };
  const platform = createPlatform({ RESEARCH_JOBS_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false' }, { searchService: fakeSearch });
  try {
    const s = await platform.call('a', 'research_status', {});
    assert.equal(s.profiles.company, true);
    assert.equal(s.profiles.sec_edgar, false);
    assert.deepEqual(s.profiles.roles, ['greenhouse', 'lever', 'ashby']);
    assert.equal((await platform.call('a', 'research_profile_search', { query: 'x', profile: 'company' })).status, 'invalid_arguments', 'schema still enforced');
  } finally { platform.close(); }
});

test('year-precision dates drop the unknown parts; companies outrank namesake places', () => {
  const e = { id: 'Q5', labels: { en: { value: 'Y Corp' } }, claims: { P571: [{ rank: 'normal', mainsnak: { datavalue: { value: { time: '+2011-00-00T00:00:00Z' } } } }] } };
  assert.equal(normaliseWikidataEntity(e).meta.inception, '2011');
  const city = { meta: { official_website: 'https://city.example', inception: '1951' } };
  const company = { meta: { official_website: 'https://co.example', industry: 'automotive', exchange: 'TSE' } };
  assert.ok(orgScore(company) > orgScore(city));
});

test('job text: an escaped entity is decoded once', () => {
  const g = normaliseGreenhouse({ jobs: [{ id: 1, title: 'SEO lead', absolute_url: 'https://boards.example.com/j/1', updated_at: '2026-11-01T00:00:00Z', content: '<p>Write &amp;lt;title&amp;gt; tags &amp; meta</p>' }] }, 'examplecorp');
  assert.equal(g[0].content, 'Write &lt;title&gt; tags & meta');
});
