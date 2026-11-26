// v1.2 simple mode: five tools that cover the whole flow, built on the full tool set.
//   search   - Google and the open engines in one list (or either alone). Links only; AI Overview and ads left out.
//   read     - clean text of one page, PDF or image.
//   research - ask a question, get a cited answer. Waits for the result (up to wait_seconds), else returns a job_id.
//   verify   - is a quote still on the saved page (and the live page), and does it support the claim?
//   status   - what is working right now, in one short summary.
// The 23 detailed tools stay available to clients granted them; the "simple" client preset grants only these five.
import { urlKey } from './google-results.mjs';

const host = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const domain = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;

export function simpleSchemas(z) {
  return {
    search: z.object({
      query: z.string().trim().min(2).max(300).describe('What to search for.'),
      sources: z.enum(['both', 'google', 'open']).default('both').describe('both = Google next to the open engines (default); google = Google only; open = open engines only (Brave, Bing, DuckDuckGo, …).'),
      num: z.number().int().min(1).max(10).default(10),
      page: z.number().int().min(1).max(10).default(1),
      time_range: z.enum(['day', 'week', 'month', 'year']).optional(),
      site: z.string().trim().toLowerCase().regex(domain).optional().describe('Only results from this site, e.g. python.org'),
      exclude_sites: z.array(z.string().trim().toLowerCase().regex(domain)).max(10).optional().describe('Leave out results from these sites.'),
      filetype: z.enum(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt']).optional(),
      language: z.string().regex(/^[a-z]{2}$/).default('en'),
      safe: z.enum(['moderate', 'strict', 'off']).default('moderate'),
      engines: z.union([z.enum(['free', 'all']), z.array(z.string().trim().min(1).max(40)).min(1).max(8)]).optional().describe('Merge these engines into one record per page: free, all (adds paid fallbacks) or a list of engine names. Setting engines, device, location or session returns each page once with its rank on every engine and the capture tags.'),
      device: z.enum(['desktop', 'mobile', 'tablet']).optional().describe('Search as this device sees it. Engines that cannot do that are listed in left_out.'),
      location: z.string().trim().min(2).max(80).optional().describe('Search as seen from this place (only engines that support it).'),
      session: z.enum(['signed_out', 'signed_in']).optional().describe('signed_out (default) or signed_in (only engines with a signed-in profile).'),
    }).strict(),
    read: z.object({ url: z.string().min(1).max(4096), max_chars: z.number().int().min(500).max(12000).default(6000), start_char: z.number().int().min(0).max(2097152).default(0) }).strict(),
    research: z.object({
      question: z.string().trim().min(5).max(2000).describe('The question to answer with cited sources.'),
      depth: z.number().int().min(1).max(3).default(2).describe('1 = quick, 2 = default (one follow-up round), 3 = thorough.'),
      wait_seconds: z.number().int().min(0).max(300).default(120).describe('How long to wait for the answer. 0 = start and return a job_id at once.'),
      job_id: z.string().regex(/^rj_[a-f0-9]{24}$/).optional().describe('Check on (or collect) a job started earlier instead of starting a new one.'),
    }).strict(),
    verify: z.object({
      job_id: z.string().regex(/^rj_[a-f0-9]{24}$/), source_id: z.string().regex(/^S\d{1,4}$/), quote: z.string().min(12).max(600),
      claim: z.string().max(1500).optional(), check_live: z.boolean().default(true),
    }).strict(),
    status: z.object({}).strict(),
  };
}

export const simpleDescriptions = {
  search: 'Search Google and the open web together (default) or either one alone. Returns links, titles and snippets only: no AI Overview, no ads. Each result shows its Google rank and its rank on the other engines. Filters: time_range, site, exclude_sites, filetype, language, safe. Optional engines, device, location and session return each page once with its rank on every engine and the capture tags.',
  read: 'Read one web page, PDF or image and return its clean text (saved as evidence). Use start_char to continue a long page.',
  research: 'Answer a question with cited sources: searches, reads the best pages and returns findings where every claim quotes a saved page. Waits up to wait_seconds; if not finished, returns job_id - call research again with that job_id to collect the answer.',
  verify: 'Re-check one citation from a research answer: is the quote still in the saved copy and on the live page, and does it support the claim?',
  status: 'What is working right now: search engines, Google, reading and research, in one short summary.',
};

function withOperators(a) {
  return [a.query, a.site ? `site:${a.site}` : '', ...(a.exclude_sites || []).map(s => `-site:${s}`), a.filetype ? `filetype:${a.filetype}` : ''].filter(Boolean).join(' ');
}
function keep(a) {   // post-filter: engines that ignore operators still honour the request
  return url => {
    const h = host(url); if (!h) return false;
    if (a.site && !(h === a.site || h.endsWith('.' + a.site))) return false;
    if ((a.exclude_sites || []).some(s => h === s || h.endsWith('.' + s))) return false;
    if (a.filetype && !new URL(url).pathname.toLowerCase().endsWith('.' + a.filetype)) return false;
    return true;
  };
}
const SAFE = { moderate: '1', strict: '2', off: '0' };

export function createSimpleTools({ call, registry = null, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now }) {
  // Rebuild S1: engines / device / location / session switch search to the provider registry (one record per page).
  async function unified(id, a, signal) {
    if (!registry) return { status: 'engines_unavailable', error: true };
    const ok = keep(a);
    let r;
    try {
      r = await registry.search({ query: withOperators(a), engines: a.engines, device: a.device, location: a.location, language: a.language,
        session: a.session, num: a.num, page: a.page, safe: a.safe, ...(a.time_range ? { time_range: a.time_range } : {}) }, { signal, clientID: id });
    } catch (e) { return { status: e?.code || 'search_failed', error: true }; }
    const results = r.results.filter(x => ok(x.url)).map((x, i) => ({ ...x, fused_rank: (a.page - 1) * a.num + i + 1 }));
    return { ...r, query: a.query, page: a.page, status: results.length ? r.status : (r.status === 'ok' || r.status === 'partial' ? 'no_results' : r.status), results };
  }
  async function search(id, a, signal) {
    if (a.engines !== undefined || a.device !== undefined || a.location !== undefined || a.session !== undefined) return unified(id, a, signal);
    const query = withOperators(a), ok = keep(a);
    if (a.sources === 'google') {
      const r = await call(id, 'google_search', { query, num: a.num, page: a.page, language: a.language, safe: a.safe === 'off' ? 'off' : 'active', ...(a.time_range ? { time_range: a.time_range } : {}) }, signal);
      const results = (r.results || []).filter(x => ok(x.url)).map((x, i) => ({ rank: (a.page - 1) * a.num + i + 1, title: x.title, url: x.url, snippet: x.snippet ?? x.content ?? null, google_rank: x.rank, other_ranks: {}, found_by: ['google'], ...(x.google_url ? { google_url: x.google_url } : {}) }));
      return { status: r.error ? r.status : results.length ? 'ok' : 'no_results', query: a.query, sources: 'google', page: a.page, google: { status: r.status, provider: r.provider || null, cached: Boolean(r.cached) }, left_out: r.left_out || {}, results, ...(r.hint ? { hint: r.hint } : {}) };
    }
    if (a.sources === 'open') {
      const r = await call(id, 'research_search', { query, pageno: a.page, language: a.language, safesearch: SAFE[a.safe], num_results: Math.min(20, a.num * 2), ...(a.time_range ? { time_range: a.time_range === 'week' ? 'month' : a.time_range } : {}) }, signal);
      const seen = new Set(), results = [];
      for (const x of r.results || []) {
        const k = urlKey(x.url); if (!k || seen.has(k) || !ok(x.url)) continue; seen.add(k);
        const obs = x.ranking?.observations?.length ? x.ranking.observations : (x.engines || []).map(e => ({ engine: e, rank: x.source_rank || results.length + 1 }));
        const other = Object.fromEntries(obs.filter(o => !/^google/i.test(o.engine)).map(o => [o.engine, o.rank]));
        results.push({ rank: (a.page - 1) * a.num + results.length + 1, title: x.title, url: x.url, snippet: x.content ?? x.snippet ?? null, google_rank: null, other_ranks: other, found_by: Object.keys(other) });
        if (results.length >= a.num) break;
      }
      return { status: results.length ? 'ok' : (r.error ? r.status : 'no_results'), query: a.query, sources: 'open', page: a.page, engines: [...new Set(results.flatMap(x => x.found_by))], left_out: {}, results };
    }
    const r = await call(id, 'compare_search', { query, num: a.num, page: a.page, language: a.language, safesearch: SAFE[a.safe], ...(a.time_range ? { time_range: a.time_range } : {}) }, signal);
    const results = (r.results || []).filter(x => ok(x.url)).slice(0, a.num).map((x, i) => ({ rank: (a.page - 1) * a.num + i + 1, title: x.title, url: x.url, snippet: x.snippet ?? null, google_rank: x.google_rank ?? null, other_ranks: x.ranks || {},
      found_by: [...(x.google_rank != null ? ['google'] : []), ...Object.keys(x.ranks || {})], agreement: x.agreement, ...(x.google_url ? { google_url: x.google_url } : {}) }));
    return { status: results.length ? (r.status === 'partial' ? 'partial' : 'ok') : (r.status === 'failed' ? 'failed' : 'no_results'), query: a.query, sources: 'both', page: a.page,
      google: { status: r.google?.status ?? 'unknown', provider: r.google?.provider ?? null, cached: Boolean(r.google?.cached), ...(r.google?.hint ? { hint: r.google.hint } : {}) },
      engines: r.others?.engines || [], summary: r.summary, left_out: r.google?.left_out || {}, results };
  }

  function answer(rep) {
    const r = rep.report || {};
    const sources = Object.fromEntries((r.sources || []).map(s => [s.source_id, { title: s.title || null, url: s.url, captured_at: s.captured_at }]));
    return { status: 'ok', job_id: r.job_id, question: r.objective, summary: r.summary || null,
      findings: (r.findings || []).map(f => ({ claim: f.claim, citations: (f.citations || []).map(c => ({ source_id: c.source_id, url: c.url, quote: c.quote, support: c.semantic_support?.label || null })) })),
      sources, gaps: r.gaps || [], contradictions: r.contradictions || [], limitations: r.limitations || [], report_sha256: rep.report_sha256,
      next: 'verify any citation with verify(job_id, source_id, quote); export with research_export if granted.' };
  }
  async function research(id, a, signal) {
    let jobId = a.job_id;
    if (!jobId) {
      const s = await call(id, 'research_start', { objective: a.question, depth: a.depth }, signal);
      if (s.error || !s.job_id) return s;
      jobId = s.job_id;
    }
    const deadline = now() + a.wait_seconds * 1000;
    for (;;) {
      const p = await call(id, 'research_progress', { job_id: jobId, after_seq: 1e9 }, signal);
      if (p.error) return p;
      if (p.report_ready) return answer(await call(id, 'research_report', { job_id: jobId }, signal));
      if (['failed', 'cancelled'].includes(p.state)) return { status: p.state, job_id: jobId, stop_reason: p.stop_reason, warnings: p.warnings };
      if (now() >= deadline || signal?.aborted) return { status: 'running', job_id: jobId, state: p.state, elapsed_seconds: p.elapsed_seconds, usage: p.usage, next: 'call research with this job_id to collect the answer' };
      await sleep(Math.min(2000, Math.max(200, deadline - now())));
    }
  }
  async function status(id, signal) {
    const s = await call(id, 'research_status', {}, signal);
    if (s.error) return s;
    const g = s.google || {}, sr = s.search || {};
    const providers = Object.fromEntries(Object.entries(g.providers || {}).filter(([, v]) => v.configured).map(([k, v]) => [k, { used_today: v.used_today, daily_limit: v.daily_limit }]));
    return { status: 'ok', version: s.version,
      search: { engines: sr.engines || sr.configured_engines || null, cooling_down: sr.cooldowns || sr.cooling_down || null },
      google: { providers, cached_queries: g.cache_entries ?? 0 },
      reading: { formats: s.page_formats, firecrawl: Boolean(s.firecrawl?.enabled), browser: Boolean(s.camoufox?.enabled) },
      research: { enabled: Boolean(s.research_jobs?.enabled), model: s.model_mode ?? s.model ?? null },
      crawler: Boolean(s.crawler?.enabled) };
  }
  return {
    async handle(id, name, args, signal) {
      if (name === 'search') return search(id, args, signal);
      if (name === 'read') return call(id, 'read_page', { url: args.url, max_chars: args.max_chars, start_char: args.start_char }, signal);
      if (name === 'research') return research(id, args, signal);
      if (name === 'verify') return call(id, 'verify_citation', args, signal);
      if (name === 'status') return status(id, signal);
      return { status: 'unknown_tool', error: true };
    },
  };
}
