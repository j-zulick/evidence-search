// routing-20261110 (goal A2): send the engine names `google` and `duckduckgo` to the private-browser
// tools (google_direct / duckduckgo_direct) instead of SearXNG, whose google/duckduckgo engines are
// CAPTCHA-blocked from this server. Automatic searches (incl. research jobs) may add duckduckgo_direct.
// Off unless RESEARCH_BROWSER_ROUTING=on -> with it off, research_search behaves exactly as before.
// Browser tools keep their own rate limits/daily caps/cooldowns; a limited engine is reported as an
// attempt and never blocks or delays the SearXNG part of the search.

import { relevance } from './research-jobs/source-type.mjs';

export const BROWSER_ENGINES = Object.freeze({ google: 'google', google_direct: 'google', duckduckgo: 'duckduckgo', duckduckgo_direct: 'duckduckgo' });
const LABEL = { google: 'google_direct', duckduckgo: 'duckduckgo_direct' };

export function engineRouterPolicy(env = {}) {
  const flag = env.RESEARCH_BROWSER_ROUTING ?? 'off';
  if (!['on', 'off'].includes(flag)) throw Error('invalid_browser_routing_configuration');
  if (flag === 'off') return null;
  const auto = String(env.RESEARCH_BROWSER_AUTO_ENGINES ?? 'duckduckgo').split(',').map(s => s.trim()).filter(Boolean);
  if (auto.some(e => !['google', 'duckduckgo'].includes(e))) throw Error('invalid_browser_routing_configuration');
  const ttl = env.RESEARCH_BROWSER_CACHE_MS === undefined ? 300000 : Number(env.RESEARCH_BROWSER_CACHE_MS);
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > 86400000) throw Error('invalid_browser_routing_configuration');
  // Fallback: browser engines asked only when the automatic search comes back weak (failed, or fewer than three
  // results that share a word with the query). Default google; an empty value turns it off.
  const fallback = String(env.RESEARCH_BROWSER_FALLBACK_ENGINES ?? 'google').split(',').map(s => s.trim()).filter(Boolean);
  if (fallback.some(e => !['google', 'duckduckgo'].includes(e))) throw Error('invalid_browser_routing_configuration');
  const wait = env.RESEARCH_BROWSER_FALLBACK_WAIT_S === undefined ? 25 : Number(env.RESEARCH_BROWSER_FALLBACK_WAIT_S);
  if (!Number.isInteger(wait) || wait < 0 || wait > 120) throw Error('invalid_browser_routing_configuration');
  return { auto: [...new Set(auto)], cacheMs: ttl, fallback: [...new Set(fallback)], fallbackWaitS: wait };
}

// A result is off topic when its title (three or more words) and address share no word with the query.
const offTopic = (r, query) => String(r?.title || '').trim().split(/\s+/).length >= 3 && relevance({ url: r.url, discovery: { query, title: r.title } }) === 0;
export const onTopicCount = (results, query) => (results || []).filter(r => r?.url && !offTopic(r, query)).length;
export const WEAK_BELOW = 3;

// URL identity for de-duplication across engines: drop fragment, tracking params, trailing slash, www.
export function urlKey(raw) {
  try {
    const u = new URL(raw); u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|msclkid$|ref$|ref_src$)/i.test(k)) u.searchParams.delete(k);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return `${host}${u.pathname.replace(/\/+$/, '') || '/'}${u.searchParams.toString() ? '?' + u.searchParams.toString() : ''}`;
  } catch { return String(raw); }
}

// Reciprocal-rank fusion over ranked lists [{results:[...]}]; engines of duplicates are merged.
export function fuseRRF(lists, limit, k = 60) {
  const acc = new Map();
  lists.forEach((list, li) => (list.results || []).forEach((r, i) => {
    if (!r?.url) return;
    const key = urlKey(r.url), add = 1 / (k + i + 1);
    const engines = Array.isArray(r.engines) ? r.engines : r.engine ? [r.engine] : [];
    const cur = acc.get(key);
    if (!cur) acc.set(key, { score: add, first: li * 1000 + i, item: { ...r, engines: [...engines] } });
    else { cur.score += add; for (const e of engines) if (!cur.item.engines.includes(e)) cur.item.engines.push(e); if (!cur.item.content && r.content) cur.item.content = r.content; }
  }));
  return [...acc.values()].sort((a, b) => b.score - a.score || a.first - b.first).slice(0, limit).map(x => x.item);
}

export const ddgRegion = lang => { const l = String(lang || 'en').toLowerCase(); return l === 'en' || l.startsWith('en-') ? 'us-en' : /^[a-z]{2}$/.test(l) ? `${l}-${l}` : 'wt-wt'; };
const twoLetter = lang => (String(lang || 'en').toLowerCase().match(/^[a-z]{2}/) || ['en'])[0];

export class EngineRouter {
  constructor({ search, google = null, ddg = null, policy = null, openOnly = new Set(), now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    this.openOnly = openOnly; this.searchService = search; this.tools = { google, duckduckgo: ddg }; this.policy = policy; this.now = now; this.sleep = sleep;
    this.cache = new Map(); this.counters = { routed: 0, browser_calls: 0, browser_ok: 0, browser_limited: 0, cache_hits: 0, fallbacks: 0 };
  }
  status() {
    const base = this.searchService.status();
    return this.policy ? { ...base, browser_routing: { enabled: true, auto_engines: this.policy.auto.map(e => LABEL[e]), fallback_engines: (this.policy.fallback || []).map(e => LABEL[e]), available: Object.entries(this.tools).filter(([, t]) => t).map(([n]) => LABEL[n]), counters: { ...this.counters } } }
      : { ...base, browser_routing: { enabled: false } };
  }
  async #browser(name, args, signal) {
    const tool = this.tools[name], engine = LABEL[name];
    if (!tool) return { engine, status: 'engine_unavailable', results: [] };
    if (args.time_range) return { engine, status: 'time_range_not_supported', results: [] };
    if (args.pageno && args.pageno > 1) return { engine, status: 'page_not_supported', results: [] };
    const num = Math.min(10, args.num_results || 8);
    const key = JSON.stringify([name, args.query, args.language, args.safesearch, num]);
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) { this.counters.cache_hits++; return { ...hit.value, cache_hit: true }; }
    this.counters.browser_calls++;
    const r = name === 'google' ? await tool.search({ query: args.query.slice(0, 300), num, language: twoLetter(args.language) }, { signal })
      : await tool.search({ query: args.query.slice(0, 300), num, region: ddgRegion(args.language) }, { signal });
    const out = { engine, status: r?.status || 'engine_unavailable', results: Array.isArray(r?.results) ? r.results : [], ...(r?.retry_after_s ? { retry_after_s: r.retry_after_s } : {}) };
    if (out.status === 'ok' || out.status === 'no_results') { this.counters.browser_ok++; if (this.policy.cacheMs) this.cache.set(key, { until: this.now() + this.policy.cacheMs, value: out }); }
    else this.counters.browser_limited++;
    if (this.cache.size > 500) for (const [k, v] of this.cache) if (v.until <= this.now()) this.cache.delete(k);
    return out;
  }
  async search(args, clientID, signal) {
    // Open-only clients (RESEARCH_OPEN_ONLY_CLIENTS) get SearXNG's open engines only: no browser engine, no fallback.
    if (this.openOnly.has(clientID)) {
      const named = Array.isArray(args.engines) ? args.engines.filter(e => !Object.hasOwn(BROWSER_ENGINES, e)) : null;
      if (named && !named.length) return { status: 'open_engines_only', error: true, reason: 'engine_not_open', results: [] };
      return this.searchService.search(named ? { ...args, engines: named } : args, clientID, signal);
    }
    if (!this.policy) return this.searchService.search(args, clientID, signal);
    const explicit = Array.isArray(args.engines) && args.engines.length ? args.engines : null;
    let browser, rest;
    if (explicit) {
      browser = [...new Set(explicit.filter(e => Object.hasOwn(BROWSER_ENGINES, e)).map(e => BROWSER_ENGINES[e]))];
      rest = explicit.filter(e => !Object.hasOwn(BROWSER_ENGINES, e));
      if (!browser.length) return this.searchService.search(args, clientID, signal);
    } else {
      // Automatic: SearXNG's own routing (blocked engines removed in query-routing.mjs) + available browser engines.
      browser = this.policy.auto.filter(e => this.tools[e]);
      rest = null;
      const canFallback = (this.policy.fallback || []).some(e => this.tools[e] && !browser.includes(e));
      if ((!browser.length && !canFallback) || args.time_range || (args.pageno || 1) > 1) return this.searchService.search(args, clientID, signal);
    }
    this.counters.routed++;
    const searxArgs = explicit ? (rest.length ? { ...args, engines: rest } : null) : args;
    const [sx, ...br] = await Promise.all([
      searxArgs ? this.searchService.search(searxArgs, clientID, signal) : Promise.resolve(null),
      ...browser.map(name => this.#browser(name, args, signal).catch(() => ({ engine: LABEL[name], status: 'engine_unavailable', results: [] }))),
    ]);
    // Fallback (automatic searches only): when what came back is weak, ask the fallback browser engines. A rate-limited
    // engine is waited for once (it allows about one search every 20 s), so a research job gets its answer.
    let fallback = null;
    if (!explicit) {
      const first = fuseRRF([...(sx ? [{ results: sx.results || [] }] : []), ...br.map(b => ({ results: b.results }))], 20);
      const good = onTopicCount(first, args.query);
      const names = (this.policy.fallback || []).filter(e => this.tools[e] && !browser.includes(e));
      if (good < WEAK_BELOW && names.length) {
        this.counters.fallbacks++;
        const extra = [];
        for (const name of names) {
          let b = await this.#browser(name, args, signal).catch(() => ({ engine: LABEL[name], status: 'engine_unavailable', results: [] }));
          if (b.status === 'rate_limited' && b.retry_after_s && b.retry_after_s <= this.policy.fallbackWaitS) {
            await this.sleep(b.retry_after_s * 1000 + 250);
            b = await this.#browser(name, args, signal).catch(() => ({ engine: LABEL[name], status: 'engine_unavailable', results: [] }));
          }
          extra.push(b);
        }
        fallback = { reason: sx && sx.status !== 'ok' && !(sx.results || []).length ? 'open_engines_failed' : 'few_on_topic_results', on_topic_before: good, engines: names.map(e => LABEL[e]) };
        br.push(...extra); browser = [...browser, ...names];
      }
    }
    const fellBack = fallback && br.slice(-fallback.engines.length).some(b => b.results.length >= WEAK_BELOW);
    // When the fallback answered, its results lead and the open engines' off-topic results are left out.
    const sxResults = (sx?.results || []).filter(r => !fellBack || !offTopic(r, args.query));
    if (fallback) fallback.open_results_left_out = (sx?.results || []).length - sxResults.length;
    const brLists = br.map(b => ({ results: b.results }));
    const lists = fellBack ? [...brLists.slice(-fallback.engines.length), ...(sx ? [{ results: sxResults }] : []), ...brLists.slice(0, -fallback.engines.length)]
      : [...(sx ? [{ results: sxResults }] : []), ...brLists];
    const results = fuseRRF(lists, args.num_results || 8);
    const browserAttempts = br.map(b => ({ engine: b.engine, status: b.status, results: b.results.length, provenance: 'camoufox_browser', ...(b.retry_after_s ? { retry_after_s: b.retry_after_s } : {}), ...(b.cache_hit ? { cache_hit: true } : {}) }));
    const attempts = [...(sx?.attempts || []), ...browserAttempts];
    const allOk = (!sx || sx.status === 'ok') && br.every(b => b.status === 'ok' || b.status === 'no_results');
    return {
      ...(sx || {}),
      status: results.length ? (allOk ? 'ok' : 'partial') : (sx?.status && sx.status !== 'ok' ? sx.status : 'degraded'),
      query: args.query, results, attempts,
      routing: { ...(sx?.routing || {}), browser: { mode: explicit ? 'explicit' : 'automatic', engines: browser.map(e => LABEL[e]), searxng_engines: explicit ? rest : 'automatic', ...(fallback ? { fallback } : {}) } },
      checked_at: new Date(this.now()).toISOString(), cache_hit: false,
      limitations: [...new Set([...(sx?.limitations || []), 'Results labelled google_direct/duckduckgo_direct come from a private browser; those engines are rate limited and may be skipped (see attempts).'])],
    };
  }
}

export function createEngineRouter({ env, search, google, ddg, openOnly = new Set() }) {
  return new EngineRouter({ search, google, ddg, policy: engineRouterPolicy(env), openOnly });
}
