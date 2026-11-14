// v1.1: compare_search - the same query on Google and on the other engines, merged into one list that shows where each
// result ranks on each side ("Google #2, Bing #1, Brave #5"). No model: ranks come straight from the engines.
// The merged order uses reciprocal-rank fusion over every engine (Google counted once), so results that both sides rank
// highly come first. Results are matched by page, not by exact URL spelling (http/https, www., tracking, trailing slash).
import { urlKey, cleanUrl } from './google-results.mjs';

const GOOGLE_FAMILY = e => /^google/i.test(String(e || ''));
const SEARX_TIME = { day: 'day', week: 'month', month: 'month', year: 'year' };   // SearXNG has no "week"; month is the nearest wider window

export function compareSchema(z) {
  return z.object({
    query: z.string().trim().min(2).max(300),
    num: z.number().int().min(1).max(10).default(10),
    page: z.number().int().min(1).max(10).default(1),
    language: z.string().regex(/^[a-z]{2}$/).default('en'),
    country: z.string().regex(/^[a-z]{2}$/).optional(),
    time_range: z.enum(['day', 'week', 'month', 'year']).optional(),
    safesearch: z.enum(['0', '1', '2']).default('1'),
    engines: z.array(z.string().min(1).max(60)).min(1).max(4).optional(),
    google: z.boolean().default(true),
    google_prefer: z.enum(['auto', 'free', 'api']).default('auto'),
  }).strict();
}

// observations for one result from the other engines: [{engine, rank}] (rank-fusion output, or the single source rank)
function observations(r, index) {
  if (Array.isArray(r?.ranking?.observations) && r.ranking.observations.length) return r.ranking.observations.map(o => ({ engine: o.engine, rank: o.rank }));
  const engines = Array.isArray(r?.engines) && r.engines.length ? r.engines : (r?.engine ? [r.engine] : ['searxng']);
  return engines.map(engine => ({ engine, rank: r.source_rank || r.rank || index + 1 }));
}

export function mergeRanks({ google = [], others = [], num = 10, page = 1 }) {
  const rows = new Map();
  const row = (url, seed) => {
    const k = urlKey(url); if (!k) return null;
    if (!rows.has(k)) rows.set(k, { url: cleanUrl(url) || url, title: seed.title || null, snippet: seed.snippet || seed.content || null, google_rank: null, ranks: {}, ...(seed.google_url ? { google_url: seed.google_url } : {}) });
    const x = rows.get(k);
    if (!x.title && seed.title) x.title = seed.title;
    if (!x.snippet && (seed.snippet || seed.content)) x.snippet = seed.snippet || seed.content;
    return x;
  };
  for (const g of google) { const x = row(g.url, g); if (x && x.google_rank == null) { x.google_rank = g.rank; if (g.google_url && !x.google_url) x.google_url = g.google_url; } }
  others.forEach((r, i) => {
    const obs = observations(r, i).filter(o => !GOOGLE_FAMILY(o.engine));
    if (!obs.length) return;
    const x = row(r.url, r); if (!x) return;
    for (const o of obs) if (x.ranks[o.engine] == null || o.rank < x.ranks[o.engine]) x.ranks[o.engine] = o.rank;
  });
  const offset = (page - 1) * num;
  const out = [...rows.values()].map(x => {
    const other = Object.values(x.ranks);
    const best = other.length ? Math.min(...other) : null;
    const score = (x.google_rank != null ? 1 / (60 + x.google_rank - offset) : 0) + other.reduce((s, r) => s + 1 / (60 + r - offset), 0);
    const agreement = x.google_rank != null && other.length ? 'both' : x.google_rank != null ? 'google_only' : 'others_only';
    return { ...x, best_other_rank: best, other_engines: other.length, agreement, rank_gap: x.google_rank != null && best != null ? best - x.google_rank : null, score: Number(score.toFixed(6)) };
  }).sort((a, b) => b.score - a.score || (a.google_rank ?? 99) - (b.google_rank ?? 99) || a.url.localeCompare(b.url));
  out.forEach((x, i) => { x.rank = offset + i + 1; });
  const topG = new Set(out.filter(x => x.google_rank != null && x.google_rank <= offset + num).map(x => x.url));
  const topO = new Set(out.filter(x => x.best_other_rank != null && x.best_other_rank <= offset + num).map(x => x.url));
  const both = [...topG].filter(u => topO.has(u)).length;
  return { results: out, summary: { google_results: google.length, other_results: others.length, both: out.filter(x => x.agreement === 'both').length,
    google_only: out.filter(x => x.agreement === 'google_only').length, others_only: out.filter(x => x.agreement === 'others_only').length,
    top_overlap: topG.size && topO.size ? Number((both / Math.min(topG.size, topO.size)).toFixed(2)) : null } };
}

export async function compareSearch({ args, google, searchOthers, signal }) {
  const othersArgs = { query: args.query, language: args.language, safesearch: args.safesearch, pageno: args.page, num_results: Math.min(20, args.num * 2),
    ...(args.time_range ? { time_range: SEARX_TIME[args.time_range] } : {}), ...(args.engines ? { engines: args.engines.filter(e => !GOOGLE_FAMILY(e)) } : {}) };
  if (othersArgs.engines && !othersArgs.engines.length) delete othersArgs.engines;
  const [g, o] = await Promise.all([
    args.google && google ? google.search({ query: args.query, num: args.num, language: args.language, country: args.country, page: args.page, time_range: args.time_range, safe: args.safesearch === '0' ? 'off' : 'active', prefer: args.google_prefer }, { signal }).catch(() => ({ status: 'engine_unavailable', results: [] }))
      : Promise.resolve({ status: args.google ? 'engine_unavailable' : 'not_requested', results: [] }),
    searchOthers(othersArgs, signal).catch(e => ({ status: e?.message || 'search_failed', results: [] })),
  ]);
  const merged = mergeRanks({ google: g.status === 'ok' ? g.results : [], others: Array.isArray(o.results) ? o.results : [], num: args.num, page: args.page });
  const gOk = g.status === 'ok' || g.status === 'no_results', oOk = ['ok', 'partial', 'no_results'].includes(o.status);
  return {
    status: merged.results.length ? (gOk && oOk ? 'ok' : 'partial') : (gOk || oOk ? 'no_results' : 'failed'),
    query: args.query, page: args.page, fetched_at: new Date().toISOString(),
    google: { status: g.status, provider: g.provider || null, cached: Boolean(g.cached), ...(g.attempts ? { attempts: g.attempts } : {}), ...(g.left_out ? { left_out: g.left_out } : {}), ...(g.hint ? { hint: g.hint } : {}) },
    others: { status: o.status, engines: [...new Set((o.results || []).flatMap(r => observations(r, 0).map(x => x.engine)).filter(e => !GOOGLE_FAMILY(e)))], ...(o.attempts ? { attempts: o.attempts.map(a => ({ engine: a.engine, status: a.status })) } : {}) },
    summary: merged.summary,
    results: merged.results.slice(0, args.num * 2),
    notes: ['Ranks come from each engine as returned; no AI summary or AI Overview is included.', 'agreement: both = found by Google and at least one other engine; rank_gap = best other rank minus Google rank.'],
  };
}
