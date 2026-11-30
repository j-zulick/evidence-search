// telemetry-20261110 (goal E6, Phase 7.7): metadata-only tracing over OTLP/HTTP JSON. No SDK dependency.
// Off unless RESEARCH_OTLP_ENDPOINT is set (e.g. http://127.0.0.1:4318 for an OpenTelemetry collector / Jaeger,
// or Langfuse's OTLP endpoint https://<langfuse>/api/public/otel with an auth header).
// Privacy contract (tested): spans carry ONLY allow-listed metadata — tool, engine names, reading tier, status codes,
// counts, durations, the URL *host*, and a salted hash of the client id. Never query text, URL paths/query strings,
// page text, claims, tokens or secrets. Export failures never affect requests (bounded queue, drop on overflow).
import { randomBytes, createHash } from 'node:crypto';

const ALLOWED = new Set(['tool', 'status', 'error_code', 'client', 'engine', 'engines', 'engine_status', 'tier', 'extractor', 'host',
  'results', 'attempts', 'pages', 'searches', 'chars', 'cache_hit', 'routing_mode', 'job_state', 'job_id', 'fallback', 'model_mode', 'http_status']);
const MAX_STR = 120;

export function telemetryPolicy(env = {}) {
  const ep = env.RESEARCH_OTLP_ENDPOINT;
  if (!ep) return null;
  let u; try { u = new URL(ep); } catch { throw Error('invalid_telemetry_configuration'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw Error('invalid_telemetry_configuration');
  const headers = {};
  for (const part of String(env.RESEARCH_OTLP_HEADERS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const i = part.indexOf('='); if (i < 1) throw Error('invalid_telemetry_configuration');
    headers[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  const n = (v, d, lo, hi) => { const x = v === undefined ? d : Number(v); if (!Number.isInteger(x) || x < lo || x > hi) throw Error('invalid_telemetry_configuration'); return x; };
  return { url: u.href.replace(/\/+$/, '') + (u.pathname.endsWith('/v1/traces') ? '' : '/v1/traces'), headers,
    service: String(env.RESEARCH_OTLP_SERVICE || 'research-gateway').slice(0, 60), salt: env.RESEARCH_OTLP_SALT || randomBytes(16).toString('hex'),
    batch: n(env.RESEARCH_OTLP_BATCH, 50, 1, 1000), flushMs: n(env.RESEARCH_OTLP_FLUSH_MS, 5000, 100, 600000), maxQueue: n(env.RESEARCH_OTLP_MAX_QUEUE, 2000, 10, 100000) };
}

export function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return null; } }

// Keep only allow-listed keys with primitive values; strings are clipped; anything URL-like is reduced to its host.
export function sanitize(attrs = {}) {
  const out = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (!ALLOWED.has(k) || v === undefined || v === null) continue;
    if (Array.isArray(v)) { out[k] = v.filter(x => typeof x === 'string').slice(0, 10).map(x => x.slice(0, 40)).join(','); continue; }
    if (typeof v === 'string') { out[k] = (k === 'host' ? (hostOf(v) || v) : /^[a-z]+:\/\//i.test(v) ? (hostOf(v) || '') : v).slice(0, MAX_STR); continue; }
    if (typeof v === 'number' && Number.isFinite(v)) { out[k] = v; continue; }
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

const otlpValue = v => typeof v === 'boolean' ? { boolValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) };

export class Tracer {
  constructor({ policy, fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.p = policy; this.fetch = fetchImpl; this.now = now; this.queue = []; this.timer = null;
    this.counters = { spans: 0, exported: 0, dropped: 0, export_errors: 0 };
  }
  get enabled() { return Boolean(this.p); }
  status() { return this.p ? { enabled: true, endpoint_host: hostOf(this.p.url), counters: { ...this.counters }, queued: this.queue.length } : { enabled: false }; }
  hashClient(id) { return this.p ? createHash('sha256').update(this.p.salt + '|' + String(id)).digest('hex').slice(0, 12) : null; }
  // Wrap an async operation in a span. `attrsFn(result, error)` returns extra metadata after it finishes.
  async span(name, attrs, fn, attrsFn = null, parent = null) {
    if (!this.p) return fn(null);
    const ctx = { traceId: parent?.traceId || randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex') };
    const start = this.now(); let result, error;
    try { result = await fn(ctx); return result; }
    catch (e) { error = e; throw e; }
    finally {
      let extra = {}; try { extra = attrsFn ? attrsFn(result, error) || {} : {}; } catch { extra = {}; }
      this.#push({ name: String(name).slice(0, 60), ctx, parentSpanId: parent?.spanId || null, start, end: this.now(),
        attrs: sanitize({ ...attrs, ...extra, ...(error ? { status: 'error', error_code: String(error?.code || error?.message || 'error').slice(0, 60) } : {}) }), error: Boolean(error) || /error|fail|blocked/.test(String(extra?.status || '')) });
    }
  }
  #push(s) {
    this.counters.spans++;
    if (this.queue.length >= this.p.maxQueue) { this.counters.dropped++; return; }
    this.queue.push(s);
    if (this.queue.length >= this.p.batch) void this.flush();
    else if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, this.p.flushMs); this.timer.unref?.(); }
  }
  toOTLP(spans) {
    const ns = ms => String(BigInt(Math.round(ms)) * 1000000n);
    return { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: this.p.service } }] },
      scopeSpans: [{ scope: { name: 'research-gateway/trace.mjs', version: '20261110' },
        spans: spans.map(s => ({ traceId: s.ctx.traceId, spanId: s.ctx.spanId, ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}), name: s.name, kind: 1,
          startTimeUnixNano: ns(s.start), endTimeUnixNano: ns(s.end), attributes: Object.entries(s.attrs).map(([key, v]) => ({ key: 'research.' + key, value: otlpValue(v) })),
          status: { code: s.error ? 2 : 1 } })) }] }] };
  }
  async flush() {
    if (!this.p || !this.queue.length) return;
    const batch = this.queue.splice(0, this.p.batch);
    try {
      const r = await this.fetch(this.p.url, { method: 'POST', headers: { 'content-type': 'application/json', ...this.p.headers }, body: JSON.stringify(this.toOTLP(batch)), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw Error('http_' + r.status);
      this.counters.exported += batch.length;
    } catch { this.counters.export_errors++; this.counters.dropped += batch.length; }
    if (this.queue.length >= this.p.batch) return this.flush();
  }
}

// Metadata extracted from a gateway tool result (whitelisted fields only).
export function resultMeta(tool, args, r) {
  const m = { status: r?.status ?? null };
  if (tool === 'research_search' || tool === 'google_search' || tool === 'duckduckgo_search') {
    m.results = Array.isArray(r?.results) ? r.results.length : 0;
    if (Array.isArray(r?.attempts)) { m.attempts = r.attempts.length; m.engines = r.attempts.map(a => a.engine); m.engine_status = r.attempts.map(a => `${a.engine}:${a.status}`); }
    if (r?.engine) m.engine = r.engine;
    m.cache_hit = Boolean(r?.cache_hit); if (r?.routing?.browser?.mode || r?.routing?.mode) m.routing_mode = r.routing.browser?.mode || r.routing.mode;
  } else if (tool === 'read_page' || tool === 'search_and_read') {
    m.host = args?.url ? hostOf(args.url) : null; m.extractor = r?.coverage?.extractor || null; m.http_status = r?.coverage?.http_status ?? null;
    m.chars = typeof r?.text === 'string' ? r.text.length : undefined; if (Array.isArray(r?.sources)) m.pages = r.sources.length;
  } else if (tool.startsWith('research_') || tool === 'verify_citation') {
    m.job_id = typeof r?.job_id === 'string' ? r.job_id.slice(0, 40) : undefined; m.job_state = r?.state || r?.job?.status || undefined;
  }
  return m;
}
