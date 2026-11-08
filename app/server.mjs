// Evidence Search web app: a thin, dependency-free server in front of the gateway.
// The browser never sees the gateway token. All gateway calls go through /v1/call with a dedicated client id
// whose grants are limited to the job tools below.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  '/favicon.ico': ['favicon.svg', 'image/svg+xml'],
};
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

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
    if (res.status === 401 || res.status === 403) return { status: 'gateway_auth_failed', error: true, http: 502 };
    if (res.status === 429) return { status: 'rate_limited', error: true, http: 429 };
    let body; try { body = await res.json(); } catch { return { status: 'gateway_bad_response', error: true, http: 502 }; }
    return body;
  }
}

export function createApp({ gateway, pollMs = 1500, pingMs = 10000, staticDir = join(HERE, 'public'), maxBody = 16384 }) {
  const files = Object.fromEntries(Object.entries(STATIC).map(([p, [f, t]]) => [p, [readFileSync(join(staticDir, f)), t]]));
  const send = (res, code, data, extra = {}) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra });
    res.end(JSON.stringify(data));
  };
  const NOT_FOUND = new Set(['job_not_found', 'not_found', 'unknown_job', 'source_not_found']);
  const fromGateway = (res, r) => send(res, r?.http || (r?.error ? (NOT_FOUND.has(r.status) ? 404 : r.status === 'invalid_arguments' ? 400 : 502) : 200), stripHttp(r));
  // CSRF: state-changing requests need our custom header, and any Origin must be this host.
  const sameOrigin = req => {
    if (req.headers['x-requested-with'] !== 'evidence-search') return false;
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

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const path = url.pathname;
      if (req.method === 'GET' && files[path]) { const [b, t] = files[path]; res.writeHead(200, { 'content-type': t, 'cache-control': 'no-cache', ...SECURITY_HEADERS }); return res.end(b); }
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, { status: 'alive' });
      if (path === '/api/plan') {   // plan preview: the queries the planner would run, before starting a job
        if (req.method !== 'POST') return send(res, 405, { status: 'method_not_allowed' });
        if (!sameOrigin(req)) return send(res, 403, { status: 'csrf_rejected' });
        const b = await readJSON(req);
        const question = typeof b.objective === 'string' ? b.objective.trim() : '';
        if (question.length < 5 || question.length > 2000) return send(res, 400, { status: 'invalid_objective' });
        return fromGateway(res, await gateway.call('plan_research', { question }));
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
  createApp({ gateway }).listen(port, bind, () => process.stderr.write(`evidence-search app on ${bind}:${port}; token not logged\n`));
}
