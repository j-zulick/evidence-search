// Kagi Search API as an optional, paid registry provider (kind 'paid': only engines='all' or a named list asks it).
//
// API shape, from Kagi's official OpenAPI spec (https://kagi.com/api/docs/_spec/openapi.json, info.version "1",
// read 2026-11-26; overview at https://kagi.com/api/docs):
//   POST https://kagi.com/api/v1/search, header `Authorization: Bearer <key>`, JSON body { query, page (1-10),
//   limit, safe_search, lens: { time_relative }, filters: { after } }.
//   200 -> { meta, data: { search: [{ url, title, snippet, time, props }], news: [...], adjacent_question: [...], ... } }
//   401 missing/invalid key, 403 IP not authorized, 429 rate limited or usage limit exhausted (one code for both).
//   402 is not in the spec; it is mapped to quota_exhausted in case the service sends it.
// data.search (organic) becomes results. The typed blocks (adjacent_question, direct_answer, infobox, news,
// related_search, interesting_finds, ...) are reported as counts per block (`blocks` on the engine's entry), so a
// comparison can show which result features Kagi returned; their contents are not kept (storage terms unconfirmed).
//
// Storage: Kagi's API terms on keeping results are unconfirmed, so only URL, rank and title are kept; snippets,
// dates and props are dropped before the registry sees them.
//
// Off unless RESEARCH_KAGI_API_KEY_FILE (preferred) or RESEARCH_KAGI_API_KEY is set. A persisted daily cap
// (RESEARCH_KAGI_DAILY_LIMIT, default 100) bounds spend across restarts. After a 401/403 the provider stops calling
// Kagi for the life of the process. The key is held in a closure: never logged, returned or put on the provider object.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DailyUsage } from '../google-search.mjs';

export const KAGI_ENDPOINT = 'https://kagi.com/api/v1/search';
const RELATIVE = { day: 'day', week: 'week', month: 'month' };

const bad = () => Object.assign(Error('invalid_kagi_configuration'), { code: 'invalid_kagi_configuration' });

export function kagiPolicy(env = {}) {
  let key = null;
  if (env.RESEARCH_KAGI_API_KEY_FILE) { try { key = readFileSync(env.RESEARCH_KAGI_API_KEY_FILE, 'utf8').trim() || null; } catch { throw bad(); } }
  else if (env.RESEARCH_KAGI_API_KEY) key = String(env.RESEARCH_KAGI_API_KEY).trim() || null;
  const raw = env.RESEARCH_KAGI_DAILY_LIMIT;
  const dailyLimit = raw === undefined || raw === '' ? 100 : Number(raw);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 10000) throw bad();
  return { key, dailyLimit, endpoint: env.RESEARCH_KAGI_URL || KAGI_ENDPOINT };
}

// Pure: request body for one registry request.
export function kagiBody(req, now = Date.now()) {
  const num = Math.min(20, Math.max(1, req.num || 10));
  const body = { query: String(req.query).slice(0, 400), limit: num, safe_search: req.safe !== 'off' };
  if ((req.page || 1) > 1) body.page = Math.min(10, req.page);
  if (RELATIVE[req.time_range]) body.lens = { time_relative: RELATIVE[req.time_range] };
  else if (req.time_range === 'year') body.filters = { after: new Date(now - 365 * 864e5).toISOString().slice(0, 10) };
  return body;
}

// Pure: which typed blocks Kagi returned besides organic results, as counts ({ news: 3, infobox: 1 }); null if none.
export function kagiBlocks(json) {
  const data = json?.data; if (!data || typeof data !== 'object') return null;
  const out = {};
  for (const [name, v] of Object.entries(data)) {
    if (name === 'search' || !/^[a-z][a-z_]{0,39}$/.test(name)) continue;
    const n = Array.isArray(v) ? v.length : v && typeof v === 'object' ? 1 : 0;
    if (n) out[name] = n;
  }
  return Object.keys(out).length ? out : null;
}

// Pure: Kagi's organic results -> registry items, keeping only URL, title and rank.
export function kagiItems(json, num = 10) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(json?.data?.search) ? json.data.search : []) {
    const url = typeof r?.url === 'string' ? r.url.trim() : '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().replace(/\s+/g, ' ').slice(0, 300) : null, snippet: null, engine: 'kagi', rank: out.length + 1 });
    if (out.length >= num) break;
  }
  return out;
}

export function kagiProvider({ policy, fetchImpl = fetch, stateDir = null, now = Date.now, timeoutMs = 15000 } = {}) {
  const key = policy?.key || null;
  const dailyLimit = policy?.dailyLimit ?? 100;
  const endpoint = policy?.endpoint || KAGI_ENDPOINT;
  const usage = new DailyUsage({ file: stateDir ? join(stateDir, 'usage.json') : null, now });
  let authFailed = false;
  return {
    name: 'kagi', kind: 'paid',
    available: () => Boolean(key),
    status: () => ({ enabled: Boolean(key), used_today: usage.used('kagi'), daily_limit: dailyLimit, ...(authFailed ? { auth_failed: true } : {}) }),
    async run(req, { signal } = {}) {
      if (!key) return { status: 'not_configured', items: [] };
      if (authFailed) return { status: 'auth_failed', items: [] };
      if (usage.used('kagi') >= dailyLimit) return { status: 'daily_limit', items: [] };
      usage.add('kagi');   // counted before the call: a request that reaches Kagi may be billed even if the answer is lost
      let res;
      try {
        res = await fetchImpl(endpoint, { method: 'POST', redirect: 'error',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(kagiBody(req, now())), signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]) });
      } catch { return { status: signal?.aborted ? 'cancelled' : 'transport_error', items: [] }; }
      if (res.status === 401 || res.status === 403) { authFailed = true; return { status: 'auth_failed', items: [] }; }
      if (res.status === 402) return { status: 'quota_exhausted', items: [] };
      if (res.status === 429) return { status: 'rate_limited', items: [] };
      if (!res.ok) return { status: 'provider_error', items: [] };
      let j; try { j = await res.json(); } catch { return { status: 'bad_response', items: [] }; }
      const items = kagiItems(j, req.num || 10), blocks = kagiBlocks(j);
      return { status: items.length ? 'ok' : 'no_results', items, ...(blocks ? { blocks } : {}) };
    },
  };
}

// From the environment: null when no key is set (the provider is then not registered at all).
export function createKagi(env = {}) {
  const policy = kagiPolicy(env);
  if (!policy.key) return null;
  return kagiProvider({ policy, stateDir: env.RESEARCH_STATE_DIR ? join(env.RESEARCH_STATE_DIR, 'kagi') : null });
}
