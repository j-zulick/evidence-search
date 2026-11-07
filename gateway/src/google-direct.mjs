// Direct Google browser search (Phase 8E) through the private Camoufox service's /serp endpoint.
// Separate tool, alongside google_cse via SearXNG. Strict global rate limit, daily cap, long cooldown on CAPTCHA/consent walls.
// Optional: one Byparr clearance attempt per cooldown window; clearance cookies are reused for later searches.
export function googleDirectPolicy(env = {}) {
  const flag = env.RESEARCH_GOOGLE_DIRECT_ENABLED ?? 'true';
  if (!['true', 'false'].includes(flag)) throw Error('invalid_google_direct_configuration');
  if (flag === 'false') return null;
  const int = (v, d, min, max) => { const n = v === undefined ? d : Number(v); if (!Number.isInteger(n) || n < min || n > max) throw Error('invalid_google_direct_configuration'); return n; };
  const u = new URL(env.RESEARCH_CAMOUFOX_URL || 'http://172.17.0.1:8790');
  return { endpoint: u.href.replace(/\/+$/, ''), minIntervalMs: int(env.RESEARCH_GOOGLE_DIRECT_INTERVAL_MS, 20000, 5000, 3600000),
    dailyLimit: int(env.RESEARCH_GOOGLE_DIRECT_DAILY_LIMIT, 100, 1, 2000), cooldownMs: int(env.RESEARCH_GOOGLE_DIRECT_COOLDOWN_MS, 3600000, 60000, 86400000) };
}

export function cleanResults(raw, num) {
  const seen = new Set(), out = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    let u; try { u = new URL(r?.url); } catch { continue; }
    if (!['http:', 'https:'].includes(u.protocol)) continue;
    const h = u.hostname.toLowerCase();
    if (/(^|\.)google\.[a-z.]+$/.test(h) || h.endsWith('.googleusercontent.com') || h === 'webcache.googleusercontent.com') continue;
    if (seen.has(u.href)) continue; seen.add(u.href);
    out.push({ url: u.href, title: String(r.title || '').slice(0, 300) || null, content: String(r.snippet || '').slice(0, 600) || null, engine: 'google_direct', engines: ['google_direct'], provenance: 'camoufox_browser', rank: out.length + 1 });
    if (out.length >= num) break;
  }
  return out;
}

// Google now wraps result links as https://www.google.com/goto?url=<opaque token> (seen Nov 6, 2026; older form /url?q=<target>).
// Resolve them to the real destination BEFORE cleanResults(), which drops google.* hosts. Only google.* redirect links are
// requested (one hop, redirect:manual); the destination itself is never fetched here. Unresolvable links are dropped as before.
// Real Google domains only: google.com, google.de, google.co.uk, google.com.au (optionally www.) — not google.com.evil.example.
const GOOGLE_HOST = /^(www\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const ANY_GOOGLE = /(^|\.)google\.[a-z.]+$/;   // broad match, used only to refuse google-ish destinations
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0';
export function isGoogleRedirect(href) {
  try { const u = new URL(href); return GOOGLE_HOST.test(u.hostname.toLowerCase()) && ['/goto', '/url'].includes(u.pathname); } catch { return false; }
}
function plainTarget(v) {
  try { const t = new URL(v); return ['http:', 'https:'].includes(t.protocol) && !ANY_GOOGLE.test(t.hostname.toLowerCase()) ? t.href : null; } catch { return null; }
}
export async function resolveGoogleLinks(raw, { fetchImpl = fetch, signal, timeoutMs = 8000, max = 10 } = {}) {
  const items = (Array.isArray(raw) ? raw : []).slice(0, Math.max(1, max));
  const stats = { resolved: 0, decoded: 0, unresolved: 0 };
  const out = await Promise.all(items.map(async r => {
    if (!isGoogleRedirect(r?.url)) return r;
    const u = new URL(r.url);
    for (const k of ['q', 'url']) { const t = plainTarget(u.searchParams.get(k)); if (t) { stats.decoded++; return { ...r, url: t }; } }
    try {
      const s = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
      const res = await fetchImpl(u.href, { method: 'GET', redirect: 'manual', signal: s, headers: { 'user-agent': UA, accept: 'text/html', referer: 'https://www.google.com/' } });
      try { await res.body?.cancel?.(); } catch {}
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      const t = loc ? plainTarget(new URL(loc, u).href) : null;
      if (t) { stats.resolved++; return { ...r, url: t }; }
    } catch {}
    stats.unresolved++; return r;   // left as google.* -> removed by cleanResults
  }));
  return { results: out, stats };
}

export class GoogleDirectSearch {
  constructor({ policy, clearance = null, fetchImpl = fetch, now = Date.now }) {
    this.policy = policy; this.clearance = clearance; this.fetch = fetchImpl; this.now = now; this.last = 0; this.day = null; this.used = 0; this.cooldownUntil = 0; this.lastClearanceTry = 0; this.busy = false;
    this.counters = { calls: 0, ok: 0, captcha: 0, rate_limited: 0, failed: 0, clearance_attempts: 0, links_resolved: 0, links_unresolved: 0 };
  }
  status() { return { enabled: true, used_today: this.used, daily_limit: this.policy.dailyLimit, cooling_down: this.cooldownUntil > this.now(), counters: { ...this.counters } }; }
  async search({ query, num = 10, language = 'en' }, { signal } = {}) {
    this.counters.calls++;
    const q = String(query || '').trim().slice(0, 300); if (!q) return { status: 'invalid_arguments', error: true };
    const fail = (status, extra = {}) => ({ status, engine: 'google_direct', results: [], ...extra });
    if (this.cooldownUntil > this.now()) { this.counters.rate_limited++; return fail('engine_cooldown', { retry_after_s: Math.ceil((this.cooldownUntil - this.now()) / 1000) }); }
    const day = new Date(this.now()).toISOString().slice(0, 10); if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used >= this.policy.dailyLimit) { this.counters.rate_limited++; return fail('daily_limit'); }
    if (this.busy || this.now() - this.last < this.policy.minIntervalMs) { this.counters.rate_limited++; return fail('rate_limited', { retry_after_s: Math.max(1, Math.ceil((this.policy.minIntervalMs - (this.now() - this.last)) / 1000)) }); }
    this.busy = true; this.last = this.now(); this.used++;
    try {
      const jar = this.clearance?.cached('google.com');
      const r = await this.#serp(q, num, language, jar, signal);
      if (r.status === 'captcha' && this.clearance && this.now() - this.lastClearanceTry > this.policy.cooldownMs) {
        this.lastClearanceTry = this.now(); this.counters.clearance_attempts++;
        const s = await this.clearance.solve('https://www.google.com/search?q=' + encodeURIComponent(q) + '&hl=' + language, { signal });
        const jar2 = this.clearance.cached('google.com');
        if (s.status === 'ok' && jar2) { const r2 = await this.#serp(q, num, language, jar2, signal); if (r2.status === 'ok') return await this.#ok(r2, q, 'byparr', signal); }
      }
      if (r.status === 'captcha') { this.counters.captcha++; this.cooldownUntil = this.now() + this.policy.cooldownMs; return fail('engine_blocked', { reason: 'captcha_or_consent' }); }
      if (r.status !== 'ok') { this.counters.failed++; return fail('engine_unavailable', { reason: r.status }); }
      return await this.#ok(r, q, null, signal);
    } finally { this.busy = false; }
  }
  async #ok(r, q, clearance, signal) { this.counters.ok++;
    const { results: raw, stats } = await resolveGoogleLinks(r.results, { fetchImpl: this.fetch, signal });
    this.counters.links_resolved += stats.resolved + stats.decoded; this.counters.links_unresolved += stats.unresolved;
    const results = cleanResults(raw, 10);
    return { status: results.length ? 'ok' : 'no_results', engine: 'google_direct', provenance: 'camoufox_browser', clearance, query: q, fetched_at: new Date(this.now()).toISOString(), results }; }
  async #serp(query, num, hl, jar, signal) {
    try {
      const s = AbortSignal.any([AbortSignal.timeout(70000), ...(signal ? [signal] : [])]);
      const res = await this.fetch(this.policy.endpoint + '/serp', { method: 'POST', signal: s, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, num: Math.min(10, Math.max(1, num)), hl, ...(jar ? { cookies: jar.cookies, user_agent: jar.userAgent } : {}) }) });
      const b = await res.json().catch(() => ({}));
      if (res.status === 429 || b.status === 'busy') return { status: 'busy' };
      return b.status ? b : { status: 'bad_response' };
    } catch (e) { return { status: signal?.aborted ? 'cancelled' : 'transport_error' }; }
  }
}
export function createGoogleDirect(env, clearance) { const p = googleDirectPolicy(env); return p ? new GoogleDirectSearch({ policy: p, clearance }) : null; }
