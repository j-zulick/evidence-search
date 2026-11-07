// F4 — paper and GitHub research profiles.
// Free scholarly/code sources queried directly (not via SearXNG), normalised to the
// gateway's result shape so they merge with research_search output and can feed
// research jobs. Each source is optional and degrades to an attempt record.
//
// Nov 2026 facts (checked from the workspace):
// - OpenAlex keyless use is a small budget shared per IP; a free key (api_key=…) is
//   needed for reliable use. Without RESEARCH_OPENALEX_API_KEY the source is skipped.
// - Semantic Scholar answers 429 to keyless calls from shared IPs; x-api-key optional.
// - GitHub search works keyless (10 req/min); a token raises the limit.

const UA = 'research-gateway-profiles/1 (+self-hosted)';

export function profilePolicy(env = {}) {
  return Object.freeze({
    openalexKey: env.RESEARCH_OPENALEX_API_KEY || null,
    s2Key: env.RESEARCH_S2_API_KEY || null,
    githubToken: env.RESEARCH_GITHUB_TOKEN || null,
    timeoutMs: Number(env.RESEARCH_PROFILE_TIMEOUT_MS || 15000),
  });
}

// OpenAlex abstracts come as an inverted index {word: [positions]}.
export function rebuildAbstract(inv) {
  if (!inv || typeof inv !== 'object') return '';
  const words = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) if (Number.isInteger(p) && p >= 0 && p < 5000) words[p] = w;
  return words.filter(Boolean).join(' ');
}

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const doiUrl = d => (d ? (String(d).startsWith('http') ? String(d) : 'https://doi.org/' + d) : null);

export function normaliseOpenAlex(data) {
  return (data?.results || []).map(w => ({
    title: clip(w.display_name || w.title, 500),
    url: doiUrl(w.doi) || w.primary_location?.landing_page_url || w.id,
    content: clip(rebuildAbstract(w.abstract_inverted_index), 1400),
    engines: ['openalex'],
    published_date: w.publication_date || (w.publication_year ? String(w.publication_year) : null),
    meta: { kind: 'paper', year: w.publication_year ?? null, cited_by: w.cited_by_count ?? null, venue: w.primary_location?.source?.display_name || null, authors: (w.authorships || []).slice(0, 6).map(a => a.author?.display_name).filter(Boolean), open_access_url: w.open_access?.oa_url || null, doi: w.doi || null },
  })).filter(r => r.url && r.title);
}

export function normaliseS2(data) {
  return (data?.data || []).map(p => ({
    title: clip(p.title, 500),
    url: doiUrl(p.externalIds?.DOI) || p.url,
    content: clip(p.abstract || p.tldr?.text, 1400),
    engines: ['semantic_scholar'],
    published_date: p.publicationDate || (p.year ? String(p.year) : null),
    meta: { kind: 'paper', year: p.year ?? null, cited_by: p.citationCount ?? null, venue: p.venue || null, authors: (p.authors || []).slice(0, 6).map(a => a.name).filter(Boolean), open_access_url: p.openAccessPdf?.url || null, doi: p.externalIds?.DOI ? 'https://doi.org/' + p.externalIds.DOI : null, arxiv: p.externalIds?.ArXiv || null },
  })).filter(r => r.url && r.title);
}

export function normaliseGitHub(data, now = Date.now()) {
  return (data?.items || []).filter(r => !r.fork).map(r => {
    const ageDays = r.pushed_at ? Math.round((now - Date.parse(r.pushed_at)) / 86_400_000) : null;
    return {
      title: r.full_name, url: r.html_url, content: clip(r.description, 1400), engines: ['github'], published_date: r.pushed_at || null,
      meta: { kind: 'repository', stars: r.stargazers_count ?? null, forks: r.forks_count ?? null, language: r.language || null, license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : null, archived: Boolean(r.archived), days_since_push: ageDays, maintained: !r.archived && ageDays !== null && ageDays <= 365, topics: (r.topics || []).slice(0, 8) },
    };
  });
}

// Merge papers from both sources by DOI (then normalised title), keeping both provenances.
export function mergePapers(lists) {
  const key = r => (r.meta?.doi ? r.meta.doi.toLowerCase() : 't:' + r.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  const map = new Map();
  for (const r of lists.flat()) {
    const k = key(r); const prior = map.get(k);
    if (!prior) { map.set(k, { ...r, engines: [...r.engines], meta: { ...r.meta } }); continue; }
    for (const e of r.engines) if (!prior.engines.includes(e)) prior.engines.push(e);
    if (!prior.content && r.content) prior.content = r.content;
    prior.meta.cited_by = Math.max(prior.meta.cited_by ?? 0, r.meta.cited_by ?? 0);
    prior.meta.open_access_url ||= r.meta.open_access_url;
  }
  // Rank: agreement between sources, then citations per year of age.
  const year = new Date().getUTCFullYear();
  return [...map.values()].sort((a, b) => (b.engines.length - a.engines.length) || ((b.meta.cited_by || 0) / Math.max(1, year - (b.meta.year || year) + 1) - (a.meta.cited_by || 0) / Math.max(1, year - (a.meta.year || year) + 1)));
}

export class ResearchProfiles {
  constructor({ policy = profilePolicy({}), fetcher = fetch, now = Date.now } = {}) { this.policy = policy; this.fetcher = fetcher; this.now = now; }
  async #json(url, headers = {}) {
    const res = await this.fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(this.policy.timeoutMs), headers: { accept: 'application/json', 'user-agent': UA, ...headers } });
    if (res.status === 429) throw Error('upstream_rate_limited');
    if (!res.ok) throw Error('upstream_http_' + res.status);
    return res.json();
  }
  async #source(name, fn) {
    try { const results = await fn(); return { attempt: { engine: name, status: results.length ? 'ok' : 'no_results', accepted: results.length }, results }; }
    catch (e) { const reason = /^(upstream_\w+)$/.test(e.message) ? e.message : e.name === 'TimeoutError' ? 'timeout' : 'upstream_unavailable'; return { attempt: { engine: name, status: 'failed', reason }, results: [] }; }
  }
  openalex(query, n) {
    if (!this.policy.openalexKey) return Promise.resolve({ attempt: { engine: 'openalex', status: 'skipped', reason: 'no_api_key' }, results: [] });
    const u = new URL('https://api.openalex.org/works');
    u.search = new URLSearchParams({ search: query, 'per-page': String(n), select: 'id,doi,display_name,publication_year,publication_date,cited_by_count,open_access,primary_location,authorships,abstract_inverted_index', api_key: this.policy.openalexKey }).toString();
    return this.#source('openalex', async () => normaliseOpenAlex(await this.#json(u)));
  }
  s2(query, n) {
    const u = new URL('https://api.semanticscholar.org/graph/v1/paper/search');
    u.search = new URLSearchParams({ query, limit: String(n), fields: 'title,url,year,publicationDate,citationCount,openAccessPdf,externalIds,authors,venue,abstract' }).toString();
    return this.#source('semantic_scholar', async () => normaliseS2(await this.#json(u, this.policy.s2Key ? { 'x-api-key': this.policy.s2Key } : {})));
  }
  github(query, n) {
    const u = new URL('https://api.github.com/search/repositories');
    u.search = new URLSearchParams({ q: query, sort: 'stars', order: 'desc', per_page: String(n) }).toString();
    const h = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    if (this.policy.githubToken) h.authorization = 'Bearer ' + this.policy.githubToken;
    return this.#source('github', async () => normaliseGitHub(await this.#json(u, h), this.now()));
  }
  // profile: 'papers' | 'github'
  async search({ query, profile, num_results = 8 }) {
    const q = clip(query, 300); if (q.length < 2) throw Error('query_too_short');
    const n = Math.min(Math.max(1, num_results), 20);
    let parts;
    if (profile === 'papers') parts = await Promise.all([this.openalex(q, n), this.s2(q, n)]);
    else if (profile === 'github') parts = [await this.github(q, n)];
    else throw Error('unknown_profile');
    const results = profile === 'papers' ? mergePapers(parts.map(p => p.results)) : parts[0].results;
    const attempts = parts.map(p => p.attempt);
    const status = results.length ? (attempts.every(a => a.status === 'ok') ? 'ok' : 'partial') : 'degraded';
    return { status, profile, query: q, results: results.slice(0, n), attempts, checked_at: new Date(this.now()).toISOString(), limitations: profile === 'papers' ? ['Paper metadata from OpenAlex / Semantic Scholar; citation counts lag publication.', 'Abstracts are not full text; read the open-access copy before citing.'] : ['GitHub stars and activity are popularity signals, not quality.'] };
  }
}
