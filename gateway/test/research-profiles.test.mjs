import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rebuildAbstract, normaliseOpenAlex, normaliseS2, normaliseGitHub, mergePapers, ResearchProfiles, profilePolicy } from '../src/research-profiles.mjs';

const gh = JSON.parse(readFileSync(new URL('./fixtures/github-search.json', import.meta.url)));
const OA = { results: [{ id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1/abc', display_name: 'Web Archiving at Scale', publication_year: 2020, cited_by_count: 50, open_access: { oa_url: 'https://x.org/a.pdf' }, primary_location: { source: { display_name: 'JCDL' } }, authorships: [{ author: { display_name: 'A. Author' } }], abstract_inverted_index: { WARC: [0], files: [1], store: [2], 'captures.': [3] } }, { id: 'https://openalex.org/W2', doi: null, display_name: '', publication_year: 2021 }] };
const S2 = { data: [{ title: 'Web archiving at scale', url: 'https://www.semanticscholar.org/paper/x', year: 2020, citationCount: 55, externalIds: { DOI: '10.1/ABC' }, authors: [{ name: 'A. Author' }], venue: 'JCDL', abstract: null }, { title: 'Citation rot in research', url: 'https://www.semanticscholar.org/paper/y', year: 2024, citationCount: 12, externalIds: {}, authors: [], abstract: 'Links decay.' }] };

test('rebuilds OpenAlex inverted-index abstracts and ignores bad positions', () => {
  assert.equal(rebuildAbstract({ b: [1], a: [0], c: [3], bad: [-1, 99999] }), 'a b c');
  assert.equal(rebuildAbstract(null), '');
});

test('normalises OpenAlex and Semantic Scholar to gateway result shape', () => {
  const oa = normaliseOpenAlex(OA);
  assert.equal(oa.length, 1, 'untitled work dropped');
  assert.deepEqual({ url: oa[0].url, content: oa[0].content, engines: oa[0].engines }, { url: 'https://doi.org/10.1/abc', content: 'WARC files store captures.', engines: ['openalex'] });
  assert.equal(oa[0].meta.venue, 'JCDL');
  const s2 = normaliseS2(S2);
  assert.equal(s2[0].url, 'https://doi.org/10.1/ABC');
  assert.equal(s2[1].url, 'https://www.semanticscholar.org/paper/y');
});

test('merges papers across sources by DOI (case-insensitive) and keeps both provenances', () => {
  const m = mergePapers([normaliseOpenAlex(OA), normaliseS2(S2)]);
  assert.equal(m.length, 2);
  assert.deepEqual(m[0].engines, ['openalex', 'semantic_scholar']);
  assert.equal(m[0].meta.cited_by, 55);
  assert.equal(m[0].content, 'WARC files store captures.');
});

test('normalises a real GitHub search response (fixture captured Nov 2026)', () => {
  const r = normaliseGitHub(gh, Date.parse('2026-11-07T00:00:00Z'));
  assert.ok(r.length >= 3);
  for (const x of r) { assert.match(x.url, /^https:\/\/github\.com\//); assert.deepEqual(x.engines, ['github']); assert.equal(typeof x.meta.stars, 'number'); }
  assert.ok(r.find(x => x.title === 'webrecorder/warcio').meta.license === 'Apache-2.0');
});

const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('papers profile: skips OpenAlex without key, degrades on S2 429, never throws', async () => {
  const seen = [];
  const p = new ResearchProfiles({ policy: profilePolicy({}), fetcher: async u => { seen.push(String(u)); return reply(429, {}); } });
  const out = await p.search({ query: 'web archive', profile: 'papers' });
  assert.equal(out.status, 'degraded');
  assert.deepEqual(out.attempts, [{ engine: 'openalex', status: 'skipped', reason: 'no_api_key' }, { engine: 'semantic_scholar', status: 'failed', reason: 'upstream_rate_limited' }]);
  assert.equal(seen.length, 1);
});

test('papers profile with keys: sends key params/headers and merges', async () => {
  const seen = [];
  const fetcher = async (u, o) => { seen.push([String(u), o.headers]); return String(u).includes('openalex') ? reply(200, OA) : reply(200, S2); };
  const p = new ResearchProfiles({ policy: profilePolicy({ RESEARCH_OPENALEX_API_KEY: 'k1', RESEARCH_S2_API_KEY: 'k2' }), fetcher });
  const out = await p.search({ query: 'web archive', profile: 'papers', num_results: 5 });
  assert.equal(out.status, 'ok');
  assert.match(seen.find(s => s[0].includes('openalex'))[0], /api_key=k1/);
  assert.equal(seen.find(s => s[0].includes('semanticscholar'))[1]['x-api-key'], 'k2');
  assert.equal(out.results[0].engines.length, 2);
});

test('github profile uses token when set; rejects bad input', async () => {
  let h;
  const p = new ResearchProfiles({ policy: profilePolicy({ RESEARCH_GITHUB_TOKEN: 't' }), fetcher: async (_u, o) => { h = o.headers; return reply(200, gh); } });
  const out = await p.search({ query: 'warc', profile: 'github' });
  assert.equal(h.authorization, 'Bearer t');
  assert.equal(out.status, 'ok');
  await assert.rejects(p.search({ query: 'x', profile: 'github' }), /query_too_short/);
  await assert.rejects(p.search({ query: 'warc', profile: 'jobs' }), /unknown_profile/);
});
