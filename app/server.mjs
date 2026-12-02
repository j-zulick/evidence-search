// SerpVet web app: a thin, dependency-free server in front of the gateway.
// The browser never sees the gateway token. All gateway calls go through /v1/call with a dedicated client id
// whose grants are limited to the job tools below (plus the `search` tool for the search page; plus `grounded_answer` when Gemini grounding is on;
// AI Overview audit page and device grid page: plus `serp`, used only with action audit / audit_report / compare). Per-user daily limits (UserLimits) sit in front of the gateway's own per-client quotas.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { gridArgs, gridView } from './grid.mjs';
import { RateLimiter, ResponseCache, siteSearchArgs, siteView, cacheKey, siteOrigin, openSearchXml, ROBOTS_TXT } from './site.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const JOB = /^rj_[a-f0-9]{24}$/;
const SRC = /^S\d{1,4}$/;
const FORMATS = { markdown: ['text/markdown; charset=utf-8', 'md'], json: ['application/json', 'json'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'], package: ['application/x-tar', 'tar'] };
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'partial']);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/grid': ['grid.html', 'text/html; charset=utf-8'],
  '/grid.js': ['grid.js', 'text/javascript; charset=utf-8'],
  '/favicon.ico': ['favicon.svg', 'image/svg+xml'],
};
// Public site mode (APP_MODE=public; site.mjs): only these files and /api/search, /api/usage, /healthz are served.
const SITE_STATIC = {
  '/': ['site/index.html', 'text/html; charset=utf-8'],
  '/about': ['site/about.html', 'text/html; charset=utf-8'],
  '/privacy': ['site/privacy.html', 'text/html; charset=utf-8'],
  '/terms': ['site/terms.html', 'text/html; charset=utf-8'],
  '/site.js': ['site/site.js', 'text/javascript; charset=utf-8'],
  '/site.css': ['site/site.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.svg', 'image/svg+xml'],
};
const APP_VERSION = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version;
// "site.js" / "site.css" in a page's own src and href attributes get ?v=<version> (other text is left alone).
export const versionAssets = (html, version) => html.replace(/(\s(?:src|href)=")(site\.(?:js|css))"/g, (_, a, f) => `${a}${f}?v=${encodeURIComponent(version)}"`);
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

// per-user daily limits for the web app. The user is the name your proxy puts in APP_USER_HEADER (for example
// nginx `proxy_set_header X-Remote-User $remote_user;` behind basic auth or SSO). With APP_PUBLIC=true, anonymous
// visitors are limited per IP address (X-Real-IP when APP_TRUST_PROXY=true). Counts reset at midnight UTC.
export class UserLimits {
  constructor({ header = null, publicMode = false, trustProxy = false, searches = 500, jobs = 30, now = Date.now } = {}) {
    this.header = header ? header.toLowerCase() : null; this.publicMode = publicMode; this.trustProxy = trustProxy;
    this.limits = { search: searches, job: jobs }; this.now = now; this.day = null; this.used = new Map();
  }
  static fromEnv(env = process.env) {
    const n = (v, d) => { const x = v === undefined || v === '' ? d : Number(v); if (!Number.isInteger(x) || x < 0) throw Error('invalid_app_limits'); return x; };
    return new UserLimits({ header: env.APP_USER_HEADER || null, publicMode: env.APP_PUBLIC === 'true', trustProxy: env.APP_TRUST_PROXY === 'true', searches: n(env.APP_DAILY_SEARCHES, 500), jobs: n(env.APP_DAILY_JOBS, 30) });
  }
  user(req) {
    const named = this.header && String(req.headers[this.header] || '').trim();
    if (named && /^[\w.@+-]{1,100}$/.test(named)) return 'u:' + named;
    if (this.publicMode) { const ip = (this.trustProxy && String(req.headers['x-real-ip'] || '').trim()) || req.socket?.remoteAddress || 'unknown'; return 'ip:' + ip.slice(0, 64); }
    return 'default';
  }
  #roll() { const d = new Date(this.now()).toISOString().slice(0, 10); if (d !== this.day) { this.day = d; this.used.clear(); } }
  resetsAt() { const t = new Date(this.now()); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1)).toISOString(); }
  take(req, kind) {
    this.#roll(); const u = this.user(req); const c = this.used.get(u) || { search: 0, job: 0 };
    if (c[kind] >= this.limits[kind]) return { status: 'user_quota_exceeded', kind, limit: this.limits[kind], resets_at: this.resetsAt() };
    c[kind]++; this.used.set(u, c); if (this.used.size > 100000) this.used.delete(this.used.keys().next().value); return null;
  }
  refund(req, kind) { this.#roll(); const c = this.used.get(this.user(req)); if (c && c[kind] > 0) c[kind]--; }
  usage(req) { this.#roll(); const u = this.user(req); const c = this.used.get(u) || { search: 0, job: 0 }; return { user: u.startsWith('ip:') ? 'anonymous' : u.replace(/^u:/, ''), used: { ...c }, limits: { ...this.limits }, resets_at: this.resetsAt() }; }
}

const SEARCH_MODES = { compare: 'both', both: 'both', google: 'google', others: 'open', open: 'open' };
const DOMAIN = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;
// A pasted page address (search box): http(s) only, no embedded credentials, bounded length; null when invalid.
export function readArgs(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw.length < 10 || raw.length > 2000 || /\s/.test(raw)) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
  return { tool: 'read', args: { url: u.href, max_chars: 4000 } };
}
// Validate /api/search query parameters into arguments for the gateway's `search` tool; null when invalid.
export function searchArgs(params) {
  const q = String(params.get('q') || '').trim();
  if (q.length < 2 || q.length > 300) return null;
  const sources = SEARCH_MODES[params.get('mode')] || 'both';
  const page = Math.min(10, Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1));
  const lang = /^[a-z]{2}$/.test(params.get('lang') || '') ? params.get('lang') : 'en';
  const time = ['day', 'week', 'month', 'year'].includes(params.get('time')) ? params.get('time') : null;
  const safe = { 0: 'off', 1: 'moderate', 2: 'strict' }[params.get('safe')] || 'moderate';
  const site = String(params.get('site') || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const exclude = String(params.get('exclude') || '').toLowerCase().split(/[\s,]+/).map(x => x.replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(x => DOMAIN.test(x)).slice(0, 10);
  const filetype = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt'].includes(params.get('filetype')) ? params.get('filetype') : null;
  return { tool: 'search', args: { query: q, sources, page, language: lang, safe, num: 10, ...(time ? { time_range: time } : {}), ...(DOMAIN.test(site) ? { site } : {}), ...(exclude.length ? { exclude_sites: exclude } : {}), ...(filetype ? { filetype } : {}) } };
}

export class GatewayClient {
  constructor({ url, token, fetchImpl = fetch, timeoutMs = 170000 }) { this.url = url.replace(/\/+$/, ''); this.token = token; this.fetch = fetchImpl; this.timeoutMs = timeoutMs; }
  async call(tool, args, signal) {
    const s = AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(signal ? [signal] : [])]);
    let res;
    try {
      res = await this.fetch(this.url + '/v1/call', { method: 'POST', signal: s, redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.token, host: 'localhost' }, body: JSON.stringify({ tool, arguments: args }) });
    } catch { return { status: 'gateway_unreachable', error: true, http: 502 }; }
    // 401/403 from the gateway mean OUR credential is wrong; never let the browser think its own login failed.
    // A 403 tool_not_allowed means the credential is fine but this app's client is not granted that tool.
    if (res.status === 403) { let b = null; try { b = await res.json(); } catch { /* no body */ } if (b?.error === 'tool_not_allowed') return { status: 'tool_not_granted', error: true, http: 403 }; }
    if (res.status === 401 || res.status === 403) return { status: 'gateway_auth_failed', error: true, http: 502 };
    if (res.status === 429) return { status: 'rate_limited', error: true, http: 429 };
    let body; try { body = await res.json(); } catch { return { status: 'gateway_bad_response', error: true, http: 502 }; }
    return body;
  }
}

// Google's Search Suggestions HTML for a grounded answer is shown in its own frame (it carries inline styles,
// which the app's CSP forbids). It is held in memory only until the asker's browser loads it once, or 10 minutes.
export const SUGGESTIONS_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
// AI Overview audit page: the gateway's `serp` tool with action audit (capture now, or grade a saved overview_id) and
// audit_report (format json). A new audit counts as a search against the per-user limit; reading past audits does not.
const AUDIT_REFUSED = { daily_limit: 429, serp_store_disabled: 503, tool_not_granted: 403 };   // nothing ran: the search is not counted
export function auditArgs(b) {
  const query = typeof b?.query === 'string' ? b.query.trim() : '';
  if (query.length < 2 || query.length > 300) return null;
  const args = { query, action: 'audit' };
  if (b.overview_id !== undefined) { if (!Number.isInteger(b.overview_id) || b.overview_id < 1 || b.overview_id > 2 ** 31) return null; args.overview_id = b.overview_id; }
  if (['desktop', 'mobile', 'tablet'].includes(b.device)) args.devices = [b.device];
  return args;
}
export function createApp({ gateway, pollMs = 1500, pingMs = 10000, staticDir = join(HERE, 'public'), maxBody = 16384, limits = new UserLimits(), now = () => Date.now(), site = null }) {
  const suggestions = new Map();   // id -> { html, expires }
  // Whether this app's gateway client may call `serp`: learned from the gateway (a cheap audit_report read), kept 10 minutes.
  let serpGrant = { enabled: null, reason: null, at: 0 };
  const noteSerp = r => {
    if (r?.status === 'tool_not_granted') serpGrant = { enabled: false, reason: 'not_granted', at: now() };
    else if (r?.status === 'serp_store_disabled') serpGrant = { enabled: false, reason: 'store_disabled', at: now() };
    else if (r && !(r.error && ['gateway_unreachable', 'gateway_auth_failed', 'gateway_bad_response', 'rate_limited'].includes(r.status))) serpGrant = { enabled: true, reason: null, at: now() };
  };
  const auditReply = (res, r, refund = null) => {
    noteSerp(r);
    if (r?.status === 'no_evaluations') return send(res, 200, { status: 'ok', evaluations: [] });
    if (Object.hasOwn(AUDIT_REFUSED, r?.status ?? '')) { refund?.(); return send(res, AUDIT_REFUSED[r.status], { ...stripHttp(r), error: true }); }
    return fromGateway(res, r);   // ok, or no_ai_overview / ai_overview_not_readable (200: the look happened)
  };
  const files = Object.fromEntries(Object.entries(site ? SITE_STATIC : STATIC).map(([p, [f, t]]) => [p, [readFileSync(join(staticDir, f)), t]]));
  // The public pages ask for site.js and site.css under the app's version, so a browser's cached copy (kept an hour)
  // is never used against a newer page after a release.
  if (site) for (const [p, [b, t]] of Object.entries(files)) if (t.startsWith('text/html')) files[p] = [Buffer.from(versionAssets(b.toString('utf8'), APP_VERSION)), t];
  const send = (res, code, data, extra = {}) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra });
    res.end(JSON.stringify(data));
  };
  const NOT_FOUND = new Set(['job_not_found', 'not_found', 'unknown_job', 'source_not_found']);
  const fromGateway = (res, r) => send(res, r?.http || (r?.error ? (NOT_FOUND.has(r.status) ? 404 : r.status === 'invalid_arguments' ? 400 : 502) : 200), stripHttp(r));
  // CSRF: state-changing requests need our custom header, and any Origin must be this host.
  const sameOrigin = req => {
    if (req.headers['x-requested-with'] !== 'serpvet') return false;
    const o = req.headers.origin; if (!o) return true;
    try { return new URL(o).hostname === String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, ''); } catch { return false; }
  };
  const readJSON = req => new Promise((ok, bad) => {
    let n = 0; const chunks = [];
    let over = false;
    req.on('data', c => { if (over) return; n += c.length; if (n > maxBody) { over = true; chunks.length = 0; bad(Object.assign(Error('too_large'), { code: 413 })); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { bad(Object.assign(Error('bad_json'), { code: 400 })); } });
    req.on('error', bad);
  });

  async function events(req, res, id) {
    let after = Number.parseInt(req.headers['last-event-id'] || new URL(req.url, 'http://x').searchParams.get('after') || '0', 10);
    if (!Number.isInteger(after) || after < 0) after = 0;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive', ...SECURITY_HEADERS });
    const ac = new AbortController(); let closed = false;
    req.on('close', () => { closed = true; ac.abort(); });
    const write = (event, data, eid) => { if (!closed) res.write((eid != null ? `id: ${eid}\n` : '') + `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    let lastPing = Date.now(), lastState = null, failures = 0;
    while (!closed) {
      const p = await gateway.call('research_progress', { job_id: id, after_seq: after }, ac.signal);
      if (closed) break;
      if (p?.error) {
        failures++;
        write('upstream', { status: p.status, attempt: failures });
        if (p.status === 'invalid_arguments' || NOT_FOUND.has(p.status) || failures >= 20) { write('done', { state: 'unknown', reason: p.status }); break; }
      } else {
        failures = 0;
        const evs = Array.isArray(p.events) ? p.events : [];
        for (const e of evs) { after = Math.max(after, e.seq || 0); write('event', e, e.seq); }
        const summary = { state: p.state, usage: p.usage || null, remaining: p.remaining || null, stop_reason: p.stop_reason || null, cancel_state: p.cancel_state || null, warnings: p.warnings || [] };
        const key = JSON.stringify(summary);
        if (key !== lastState) { write('state', summary, after); lastState = key; }
        if (TERMINAL.has(p.state)) { write('done', summary, after); break; }
      }
      if (Date.now() - lastPing >= pingMs) { res.write(': ping\n\n'); lastPing = Date.now(); }
      await new Promise(r => { const t = setTimeout(r, pollMs); ac.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
    }
    res.end();
  }

  // Public site: static pages, /healthz, /api/usage and /api/search (open engines and YaCy only); nothing else.
  async function siteRequest(req, res, url, path) {
    if (req.method === 'GET' && files[path]) { const [b, t] = files[path]; res.writeHead(200, { 'content-type': t, 'cache-control': path.startsWith('/site.') || path.startsWith('/favicon') ? 'public, max-age=3600' : 'no-cache', ...SECURITY_HEADERS }); return res.end(b); }
    if (req.method === 'GET' && path === '/healthz') return send(res, 200, { status: 'alive', mode: 'public' });
    if (req.method === 'GET' && path === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600', ...SECURITY_HEADERS }); return res.end(ROBOTS_TXT); }
    if (req.method === 'GET' && path === '/opensearch.xml') {
      const origin = siteOrigin(req, site.origin); if (!origin) return send(res, 404, { status: 'not_found' });
      res.writeHead(200, { 'content-type': 'application/opensearchdescription+xml; charset=utf-8', 'cache-control': 'public, max-age=3600', ...SECURITY_HEADERS });
      return res.end(openSearchXml(origin));
    }
    if (!path.startsWith('/api/')) return send(res, 404, { status: 'not_found' });
    const wait = site.rate.take(limits.user(req));
    if (wait) return send(res, 429, { status: 'rate_limited', retry_after_s: wait }, { 'retry-after': String(wait) });
    if (path === '/api/usage' && req.method === 'GET') return send(res, 200, limits.usage(req));
    if (path !== '/api/search') return send(res, 404, { status: 'not_available_on_public_site' });
    if (req.method !== 'GET') return send(res, 405, { status: 'method_not_allowed' });
    if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
    const args = siteSearchArgs(url.searchParams);
    if (!args) return send(res, 400, { status: 'invalid_query' });
    const key = cacheKey(args), hit = site.cache.get(key);
    if (hit) return send(res, 200, { ...hit, cached: true });
    const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
    const r = await gateway.call('search', args);
    if (r?.error && ['gateway_unreachable', 'gateway_auth_failed', 'gateway_bad_response', 'rate_limited', 'tool_not_granted'].includes(r.status)) { limits.refund(req, 'search'); return send(res, r.http === 429 ? 429 : 502, { status: r.status === 'rate_limited' ? 'busy' : 'search_unavailable', error: true }); }
    const view = siteView(r);
    if (view.error) { limits.refund(req, 'search'); return send(res, 502, { status: 'search_unavailable', error: true }); }
    site.cache.set(key, view);
    return send(res, 200, { ...view, cached: false });
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const path = url.pathname;
      if (site) return await siteRequest(req, res, url, path);
      if (req.method === 'GET' && files[path]) { const [b, t] = files[path]; res.writeHead(200, { 'content-type': t, 'cache-control': 'no-cache', ...SECURITY_HEADERS }); return res.end(b); }
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, { status: 'alive' });
      if (path === '/api/usage' && req.method === 'GET') return send(res, 200, limits.usage(req));
      if (path === '/api/search') {   // search page: links first, no AI; compare = Google next to the other engines
        if (req.method !== 'GET') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const s = searchArgs(url.searchParams);
        if (!s) return send(res, 400, { status: 'invalid_query' });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
        return fromGateway(res, await gateway.call(s.tool, s.args));
      }
      if (path === '/api/grid') {   // device grid page: saved searches only (serp compare), so no Google call
        if (req.method !== 'GET') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const args = gridArgs(url.searchParams);
        if (!args) return send(res, 400, { status: 'invalid_grid_query' });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
        const r = await gateway.call('serp', args);
        return fromGateway(res, gridView(r));
      }
      if (path === '/api/read') {   // a pasted page address: read and check that page instead of searching
        if (req.method !== 'POST') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const r = readArgs((await readJSON(req)).url);
        if (!r) return send(res, 400, { status: 'invalid_url' });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
        return fromGateway(res, await gateway.call(r.tool, r.args));
      }
      if (path === '/api/plan') {   // plan preview: the queries the planner would run, before starting a job
        if (req.method !== 'POST') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const b = await readJSON(req);
        const question = typeof b.objective === 'string' ? b.objective.trim() : '';
        if (question.length < 5 || question.length > 2000) return send(res, 400, { status: 'invalid_objective' });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
        return fromGateway(res, await gateway.call('plan_research', { question }));
      }
      if (path === '/api/grounded') {   // Google-grounded answer, shown verbatim beside the report
        if (req.method !== 'POST') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const b = await readJSON(req);
        const question = typeof b.objective === 'string' ? b.objective.trim() : '';
        if (question.length < 5 || question.length > 2000) return send(res, 400, { status: 'invalid_objective' });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);   // a grounded answer counts as a search
        const r = await gateway.call('grounded_answer', { question });
        if (r?.error) return fromGateway(res, r);
        const { search_suggestions_html: html, ...rest } = r;
        for (const [k, v] of suggestions) if (v.expires < now()) suggestions.delete(k);
        let suggestions_url = null;
        if (html && suggestions.size < 200) { const sid = randomBytes(16).toString('hex'); suggestions.set(sid, { html, expires: now() + 600000 }); suggestions_url = 'api/grounded/suggestions/' + sid; }
        return send(res, 200, { ...rest, suggestions_url });
      }
      if (path === '/api/audits/status' && req.method === 'GET') {   // is the audit page enabled for this app's gateway client?
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        if (serpGrant.enabled === null || now() - serpGrant.at > 600000) noteSerp(await gateway.call('serp', { query: 'audit page availability check', action: 'audit_report', format: 'json' }));
        return send(res, 200, { status: 'ok', enabled: serpGrant.enabled, reason: serpGrant.reason });
      }
      if (path === '/api/audits') {   // past audits for a query, newest first
        if (req.method !== 'GET') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const query = String(url.searchParams.get('query') || '').trim();
        if (query.length < 2 || query.length > 300) return send(res, 400, { status: 'invalid_query' });
        return auditReply(res, await gateway.call('serp', { query, action: 'audit_report', format: 'json' }));
      }
      if (path === '/api/audit') {   // run a new audit (or grade a saved overview_id); counts as a search
        if (req.method !== 'POST') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const args = auditArgs(await readJSON(req));
        if (!args) return send(res, 400, { status: 'invalid_query' });
        if (serpGrant.enabled === false && now() - serpGrant.at <= 600000) return send(res, serpGrant.reason === 'not_granted' ? 403 : 503, { status: serpGrant.reason === 'not_granted' ? 'tool_not_granted' : 'serp_store_disabled', error: true });
        const over = limits.take(req, 'search'); if (over) return send(res, 429, over);
        return auditReply(res, await gateway.call('serp', args), () => limits.refund(req, 'search'));
      }
      const sm = /^\/api\/grounded\/suggestions\/([a-f0-9]{32})$/.exec(path);
      if (sm && req.method === 'GET') {
        const v = suggestions.get(sm[1]); suggestions.delete(sm[1]);
        if (!v || v.expires < now()) return send(res, 404, { status: 'not_found' });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'Content-Security-Policy': SUGGESTIONS_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        return res.end('<!doctype html><meta charset="utf-8"><base target="_blank">' + v.html);
      }
      const m = /^\/api\/jobs(?:\/([^/]+))?(?:\/(events|cancel|report|verify|export))?$/.exec(path);
      if (!m) return send(res, 404, { status: 'not_found' });
      const [, id, action] = m;
      if (id !== undefined && !JOB.test(id)) return send(res, 400, { status: 'invalid_job_id' });
      if (req.method === 'POST' && !sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });

      if (!id && !action && req.method === 'POST') {
        const b = await readJSON(req);
        const objective = typeof b.objective === 'string' ? b.objective.trim() : '';
        if (objective.length < 5 || objective.length > 2000) return send(res, 400, { status: 'invalid_objective' });
        const budgets = {};
        if (Number.isInteger(b.max_pages) && b.max_pages >= 1 && b.max_pages <= 20) budgets.max_pages = b.max_pages;
        if (Number.isInteger(b.max_seconds) && b.max_seconds >= 30 && b.max_seconds <= 300) budgets.max_seconds = b.max_seconds;
        const args = { objective, budgets };
        if (Number.isInteger(b.depth) && b.depth >= 1 && b.depth <= 3) args.depth = b.depth;
        if (typeof b.idempotency_key === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(b.idempotency_key)) args.idempotency_key = b.idempotency_key;
        const over = limits.take(req, 'job'); if (over) return send(res, 429, over);
        return fromGateway(res, await gateway.call('research_start', args));
      }
      if (id && !action && req.method === 'GET') return fromGateway(res, await gateway.call('research_progress', { job_id: id, after_seq: 0 }));
      if (id && action === 'events' && req.method === 'GET') return events(req, res, id);
      if (id && action === 'report' && req.method === 'GET') return fromGateway(res, await gateway.call('research_report', { job_id: id }));
      if (id && action === 'cancel' && req.method === 'POST') return fromGateway(res, await gateway.call('research_cancel', { job_id: id }));
      if (id && action === 'verify' && req.method === 'POST') {
        const b = await readJSON(req);
        if (!SRC.test(b.source_id || '') || typeof b.quote !== 'string' || b.quote.length < 12 || b.quote.length > 600) return send(res, 400, { status: 'invalid_citation' });
        const args = { job_id: id, source_id: b.source_id, quote: b.quote, check_live: b.check_live !== false };
        if (typeof b.claim === 'string' && b.claim.length <= 1500) args.claim = b.claim;
        return fromGateway(res, await gateway.call('verify_citation', args));
      }
      if (id && action === 'export' && req.method === 'GET') {
        const format = url.searchParams.get('format');
        if (!FORMATS[format]) return send(res, 400, { status: 'invalid_format' });
        const r = await gateway.call('research_export', { job_id: id, format });
        if (r?.error || typeof r?.content !== 'string') return fromGateway(res, r?.error ? r : { status: 'export_failed', error: true });
        const body = r.encoding === 'base64' ? Buffer.from(r.content, 'base64') : Buffer.from(r.content, 'utf8');
        res.writeHead(200, { 'content-type': FORMATS[format][0], 'content-disposition': `attachment; filename="${id}.${FORMATS[format][1]}"`, 'cache-control': 'no-store', ...SECURITY_HEADERS });
        return res.end(body);
      }
      return send(res, 405, { status: 'method_not_allowed' });
    } catch (e) {
      if (!res.headersSent) send(res, e.code === 413 ? 413 : e.code === 400 ? 400 : 500, { status: e.code === 413 ? 'too_large' : e.code === 400 ? 'bad_json' : 'internal_error' }, e.code === 413 ? { connection: 'close' } : {});
    }
  });
}
const stripHttp = r => { if (r && typeof r === 'object' && 'http' in r) { const { http: _h, ...rest } = r; return rest; } return r; };

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const tokenFile = process.env.GATEWAY_TOKEN_FILE || '/run/secrets/app.token';
  const token = readFileSync(tokenFile, 'utf8').trim();
  const gateway = new GatewayClient({ url: process.env.GATEWAY_URL || 'http://127.0.0.1:8788', token });
  const port = Number(process.env.PORT || 8792), bind = process.env.BIND || '127.0.0.1';
  const publicSite = process.env.APP_MODE === 'public';   // the public site: one search box, open engines and YaCy only (site.mjs)
  if (process.env.APP_MODE && !['public', 'app'].includes(process.env.APP_MODE)) throw Error('invalid APP_MODE (app or public)');
  const limits = UserLimits.fromEnv(publicSite ? { ...process.env, APP_PUBLIC: 'true', APP_USER_HEADER: '', APP_DAILY_SEARCHES: process.env.APP_DAILY_SEARCHES || '200', APP_DAILY_JOBS: '0' } : process.env);
  createApp({ gateway, limits, ...(publicSite ? { site: { rate: RateLimiter.fromEnv(), cache: ResponseCache.fromEnv(), origin: process.env.APP_SITE_ORIGIN || null } } : {}) })
    .listen(port, bind, () => process.stderr.write(`serpvet ${publicSite ? 'public site' : 'app'} on ${bind}:${port}; token not logged\n`));
}
