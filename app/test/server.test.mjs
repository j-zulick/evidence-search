import test from 'node:test'; import assert from 'node:assert/strict';
import { createApp, GatewayClient, SECURITY_HEADERS } from '../server.mjs';

const ID = 'rj_' + 'a'.repeat(24);
function fakeGateway({ authFail = false } = {}) {
  const calls = []; let polls = 0;
  return {
    calls,
    async call(tool, args) {
      calls.push({ tool, args });
      if (authFail) return { status: 'gateway_auth_failed', error: true, http: 502 };
      if (tool === 'research_start') return { status: 'ok', job_id: ID, state: 'queued' };
      if (tool === 'research_progress') {
        polls++;
        const all = [{ seq: 1, kind: 'planned', data: { queries: ['q'] } }, { seq: 2, kind: 'read', data: { source_id: 'S1', url: 'https://a.example/' } }, { seq: 3, kind: 'completed', data: { stop_reason: 'completed' } }];
        const evs = all.filter(e => e.seq > args.after_seq).slice(0, polls >= 2 ? 3 : 1);
        return { status: 'ok', state: polls >= 2 ? 'completed' : 'running', usage: { searches: 1, pages: 1, model_calls: 1 }, events: evs };
      }
      if (tool === 'research_report') return { status: 'ok', report: { summary: 'S', findings: [] } };
      if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['q1', 'q2'] };
      if (tool === 'grounded_answer') return { status: 'ok', engine: 'google_grounded', answer: 'A.', sources: [{ index: 0, title: 't', uri: 'https://example.org/' }], search_suggestions_html: '<style>a{color:red}</style><a href="https://www.google.com/search?q=x">x</a>', queries_used: 1 };
      if (tool === 'research_cancel') return { status: 'ok', cancel_state: 'requested' };
      if (tool === 'verify_citation') return { status: 'ok', drift: 'unchanged', quote: { status: 'present_at_locator' } };
      if (tool === 'research_export') return args.format === 'docx' || args.format === 'package' ? { status: 'ok', encoding: 'base64', content: Buffer.from('PK-docx').toString('base64') } : { status: 'ok', encoding: 'utf8', content: '# Report' };
      return { status: 'unknown_tool', error: true };
    },
  };
}
async function serve(t, gw) {
  const srv = createApp({ gateway: gw, pollMs: 5, pingMs: 1000 });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'serpvet', ...h }, body: JSON.stringify(body) });
  return { base, post };
}

test('static files carry a strict CSP and no inline script is needed', async t => {
  const { base } = await serve(t, fakeGateway());
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-security-policy'), SECURITY_HEADERS['Content-Security-Policy']);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  const html = await r.text(); const lower = html.toLowerCase();
  for (const part of lower.split('<script').slice(1)) assert.match(part, /^[^>]*\ssrc=/, 'every script tag loads a file; no inline script');
  assert.ok(!/ on[a-z]+=/.test(html));
  assert.equal((await fetch(base + '/app.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(base + '/../server.mjs')).status, 404);
});

test('start validates input, forwards only allowed budgets, and requires the CSRF header and same-host origin', async t => {
  const gw = fakeGateway(); const { base, post } = await serve(t, gw);
  assert.equal((await post('/api/jobs', { objective: 'hi' })).status, 400);
  const ok = await post('/api/jobs', { objective: 'What changed in PEP 779?', max_pages: 8, max_seconds: 9999, evil: 1, idempotency_key: 'abcdefgh12' });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).job_id, ID);
  assert.deepEqual(gw.calls.at(-1), { tool: 'research_start', args: { objective: 'What changed in PEP 779?', budgets: { max_pages: 8 }, idempotency_key: 'abcdefgh12' } });
  const noHdr = await fetch(base + '/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"objective":"hello there"}' });
  assert.equal(noHdr.status, 403);
  assert.equal((await post('/api/jobs', { objective: 'hello there' }, { origin: 'https://evil.example' })).status, 403);
  const sameHost = new URL(base).host;
  assert.equal((await post('/api/jobs', { objective: 'hello there' }, { origin: 'https://' + sameHost.replace(/:\d+$/, '') })).status, 200);
});

test('plan preview calls plan_research with the question; depth is forwarded only when valid', async t => {
  const gw = fakeGateway(); const { base, post } = await serve(t, gw);
  const r = await post('/api/plan', { objective: 'What changed in PEP 779?' });
  assert.equal(r.status, 200); assert.deepEqual((await r.json()).queries, ['q1', 'q2']);
  assert.deepEqual(gw.calls.at(-1), { tool: 'plan_research', args: { question: 'What changed in PEP 779?' } });
  assert.equal((await fetch(base + '/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"objective":"hello there"}' })).status, 403);
  await post('/api/jobs', { objective: 'hello there friend', depth: 3 }); assert.equal(gw.calls.at(-1).args.depth, 3);
  await post('/api/jobs', { objective: 'hello there friend', depth: 9 }); assert.ok(!('depth' in gw.calls.at(-1).args));
});

test('ids are validated before any gateway call (no path traversal into tool args)', async t => {
  const gw = fakeGateway(); const { base, post } = await serve(t, gw);
  const n = gw.calls.length;
  assert.equal((await fetch(base + '/api/jobs/..%2F..%2Fetc/report')).status, 400);
  assert.equal((await post(`/api/jobs/${ID}/verify`, { source_id: '../x', quote: 'long enough quote here' })).status, 400);
  assert.equal((await post(`/api/jobs/${ID}/verify`, { source_id: 'S1', quote: 'short' })).status, 400);
  assert.equal(gw.calls.length, n);
});

test('SSE streams events with ids, state changes and done; Last-Event-ID resumes', async t => {
  const gw = fakeGateway(); const { base } = await serve(t, gw);
  const txt = await (await fetch(`${base}/api/jobs/${ID}/events`)).text();
  assert.match(txt, /id: 1\nevent: event\n/); assert.match(txt, /event: state\n/); assert.match(txt, /event: done\ndata: \{"state":"completed"/);
  assert.equal((txt.match(/event: event/g) || []).length, 3);
  const gw2 = fakeGateway(); const s2 = await serve(t, gw2);
  await (await fetch(`${s2.base}/api/jobs/${ID}/events`, { headers: { 'last-event-id': '2' } })).text();
  assert.equal(gw2.calls[0].args.after_seq, 2);
});

test('report, cancel, verify (live by default) and exports map to the right tools', async t => {
  const gw = fakeGateway(); const { base, post } = await serve(t, gw);
  assert.equal((await (await fetch(`${base}/api/jobs/${ID}/report`)).json()).report.summary, 'S');
  assert.equal((await (await post(`/api/jobs/${ID}/cancel`, {})).json()).cancel_state, 'requested');
  await post(`/api/jobs/${ID}/verify`, { source_id: 'S1', quote: 'a long enough exact quote', claim: 'c' });
  assert.deepEqual(gw.calls.at(-1).args, { job_id: ID, source_id: 'S1', quote: 'a long enough exact quote', check_live: true, claim: 'c' });
  const md = await fetch(`${base}/api/jobs/${ID}/export?format=markdown`);
  assert.equal(md.headers.get('content-disposition'), `attachment; filename="${ID}.md"`); assert.equal(await md.text(), '# Report');
  const dx = await fetch(`${base}/api/jobs/${ID}/export?format=docx`);
  assert.equal(Buffer.from(await dx.arrayBuffer()).toString(), 'PK-docx');
  const pk = await fetch(`${base}/api/jobs/${ID}/export?format=package`);
  assert.equal(pk.headers.get('content-type'), 'application/x-tar'); assert.equal(pk.headers.get('content-disposition'), `attachment; filename="${ID}.tar"`);
  assert.equal((await fetch(`${base}/api/jobs/${ID}/export?format=exe`)).status, 400);
});

test('gateway credential failures become 502 (the browser never re-prompts for login); oversized bodies are refused', async t => {
  const { post } = await serve(t, fakeGateway({ authFail: true }));
  const r = await post('/api/jobs', { objective: 'hello there' });
  assert.equal(r.status, 502); assert.ok(!r.headers.get('www-authenticate'));
  const big = await post('/api/jobs', { objective: 'x'.repeat(20000) });
  assert.equal(big.status, 413);
});

test('a job owned by another client is a 404, not a gateway error', async t => {
  const gw = fakeGateway(); gw.call = async () => ({ status: 'job_not_found', error: true });
  const { base } = await serve(t, gw);
  assert.equal((await fetch(`${base}/api/jobs/${ID}/report`)).status, 404);
  assert.match(await (await fetch(`${base}/api/jobs/${ID}/events`)).text(), /event: done\ndata: \{"state":"unknown","reason":"job_not_found"\}/);
});

test('GatewayClient sends the bearer token only to the gateway and maps 401 to gateway_auth_failed', async () => {
  let seen;
  const c = new GatewayClient({ url: 'http://gw:8788/', token: 't'.repeat(40), fetchImpl: async (u, o) => { seen = [u, o.headers.authorization]; return { status: 401, ok: false, json: async () => ({}) }; } });
  const r = await c.call('research_status', {});
  assert.deepEqual(seen, ['http://gw:8788/v1/call', 'Bearer ' + 't'.repeat(40)]);
  assert.equal(r.status, 'gateway_auth_failed'); assert.equal(r.http, 502);
});

// ---- search page and per-user limits ----
import { UserLimits, searchArgs, readArgs } from '../server.mjs';
function searchGateway() {
  const calls = [];
  return { calls, async call(tool, args) { calls.push({ tool, args }); return { status: 'ok', tool, results: [{ url: 'https://a.example/', title: 'A' }] }; } };
}
async function serveWith(t, gw, limits) {
  const srv = createApp({ gateway: gw, pollMs: 5, pingMs: 1000, limits });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (p, h = {}) => fetch(base + p, { headers: { 'x-requested-with': 'serpvet', ...h } });
  return { base, get };
}

test('searchArgs: every mode goes to the gateway search tool; filters validated (site, exclude, file type)', () => {
  const p = q => searchArgs(new URLSearchParams(q));
  assert.deepEqual(p('q=free threaded&mode=compare&page=2&lang=de&time=week&safe=0'), { tool: 'search', args: { query: 'free threaded', sources: 'both', page: 2, language: 'de', safe: 'off', num: 10, time_range: 'week' } });
  assert.equal(p('q=xy&mode=google').args.sources, 'google');
  assert.equal(p('q=xy&mode=others').args.sources, 'open');
  assert.equal(p('q=xy&safe=2').args.safe, 'strict');
  assert.deepEqual(p('q=xy&site=https://Docs.Python.org/3/&exclude=pinterest.com, quora.com bad..x&filetype=pdf').args,
    { query: 'xy', sources: 'both', page: 1, language: 'en', safe: 'moderate', num: 10, site: 'docs.python.org', exclude_sites: ['pinterest.com', 'quora.com'], filetype: 'pdf' });
  assert.equal(p('q=x'), null); assert.equal(p('q=' + 'a'.repeat(301)), null);
  const junk = p('q=xy&mode=evil&page=99&lang=xx-YY&time=decade&safe=9&site=not a site&filetype=exe');
  assert.deepEqual(junk.args, { query: 'xy', sources: 'both', page: 10, language: 'en', safe: 'moderate', num: 10 });
});

test('GET /api/search: needs the app header (CSRF), validates, forwards to the gateway', async t => {
  const gw = searchGateway(); const { base, get } = await serveWith(t, gw);
  assert.equal((await fetch(base + '/api/search?q=hello')).status, 403);
  assert.equal((await get('/api/search?q=h')).status, 400);
  const r = await get('/api/search?q=hello%20world&mode=google');
  assert.equal(r.status, 200); assert.equal((await r.json()).tool, 'search');
  assert.equal(gw.calls[0].args.sources, 'google');
  assert.equal(gw.calls[0].args.query, 'hello world');
  const evil = await get('/api/search?q=x', { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
});

test('per-user limits: named users via header, separate counts, 429 with reset time; jobs counted separately; /api/usage', async t => {
  const limits = new UserLimits({ header: 'X-Remote-User', searches: 2, jobs: 1 });
  const gw = searchGateway(); const { base, get } = await serveWith(t, gw, limits);
  const as = u => ({ 'x-remote-user': u });
  assert.equal((await get('/api/search?q=hello', as('alice'))).status, 200);
  assert.equal((await get('/api/search?q=hello', as('alice'))).status, 200);
  const over = await get('/api/search?q=hello', as('alice'));
  assert.equal(over.status, 429); const b = await over.json(); assert.equal(b.status, 'user_quota_exceeded'); assert.match(b.resets_at, /T00:00:00.000Z$/);
  assert.equal((await get('/api/search?q=hello', as('bob'))).status, 200, 'bob has his own count');
  const u = await (await get('/api/usage', as('alice'))).json();
  assert.deepEqual([u.user, u.used.search, u.limits.search], ['alice', 2, 2]);
  const post = body => fetch(base + '/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'serpvet', ...as('carol') }, body: JSON.stringify(body) });
  assert.equal((await post({ objective: 'first question here' })).status, 200);
  assert.equal((await post({ objective: 'second question here' })).status, 429);
  assert.equal(gw.calls.filter(c => c.tool === 'research_start').length, 1);
});

test('per-user limits: public mode counts anonymous visitors per IP (X-Real-IP only when the proxy is trusted)', () => {
  const req = (ip, real) => ({ headers: real ? { 'x-real-ip': real } : {}, socket: { remoteAddress: ip } });
  const open = new UserLimits({ publicMode: true, trustProxy: true, searches: 1 });
  assert.equal(open.take(req('127.0.0.1', '203.0.113.5'), 'search'), null);
  assert.equal(open.take(req('127.0.0.1', '203.0.113.5'), 'search').status, 'user_quota_exceeded');
  assert.equal(open.take(req('127.0.0.1', '203.0.113.6'), 'search'), null);
  const untrusted = new UserLimits({ publicMode: true, trustProxy: false, searches: 1 });
  assert.equal(untrusted.user(req('10.0.0.9', '203.0.113.5')), 'ip:10.0.0.9', 'X-Real-IP ignored unless trusted');
  assert.equal(new UserLimits({ header: 'x-remote-user' }).user({ headers: { 'x-remote-user': 'bad name<script>' }, socket: {} }), 'default', 'odd user names are not trusted');
  assert.throws(() => UserLimits.fromEnv({ APP_DAILY_SEARCHES: '-1' }), /invalid_app_limits/);
});

test('grounded answer: verbatim pass-through, suggestions served once in their own frame with a narrow CSP', async t => {
  const gw = fakeGateway(); const { base, post } = await serve(t, gw);
  assert.equal((await fetch(base + '/api/grounded', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"objective":"hello there"}' })).status, 403);
  assert.equal((await post('/api/grounded', { objective: 'hi' })).status, 400);
  const r = await post('/api/grounded', { objective: 'When did the trail reopen?' });
  assert.equal(r.status, 200);
  const g = await r.json();
  assert.deepEqual(gw.calls.at(-1), { tool: 'grounded_answer', args: { question: 'When did the trail reopen?' } });
  assert.equal(g.answer, 'A.'); assert.ok(!('search_suggestions_html' in g)); assert.match(g.suggestions_url, /^api\/grounded\/suggestions\/[a-f0-9]{32}$/);
  const s = await fetch(base + '/' + g.suggestions_url);
  assert.equal(s.status, 200); assert.match(s.headers.get('content-security-policy'), /style-src 'unsafe-inline'/); assert.doesNotMatch(s.headers.get('content-security-policy'), /script-src/);
  assert.match(await s.text(), /<style>a\{color:red\}<\/style>/);
  assert.equal((await fetch(base + '/' + g.suggestions_url)).status, 404, 'served once, then forgotten');
  assert.match(SECURITY_HEADERS['Content-Security-Policy'], /frame-src 'self'/);
});

test('grounded answer counts against the per-user search limit', async t => {
  const gw = fakeGateway(); const srv = createApp({ gateway: gw, pollMs: 5, pingMs: 1000, limits: new UserLimits({ searches: 1 }) });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const post = body => fetch(`http://127.0.0.1:${srv.address().port}/api/grounded`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'serpvet' }, body: JSON.stringify(body) });
  assert.equal((await post({ objective: 'When did the trail reopen?' })).status, 200);
  const over = await post({ objective: 'When did the trail reopen?' });
  assert.equal(over.status, 429); assert.equal((await over.json()).status, 'user_quota_exceeded');
  assert.equal(gw.calls.filter(c => c.tool === 'grounded_answer').length, 1);
});

// ---- AI Overview audit page ----
import { auditArgs } from '../server.mjs';
import { readFileSync } from 'node:fs';
const EVAL = { status: 'ok', evaluation_id: 7, overview_id: 3, query: 'best gooseneck kettle', captured_at: '2026-11-26T12:00:00.000Z', provider: 'browser', method: 'split:sentences match:exact+overlap',
  summary: { claims: 2, checked: 2, supported_by_citation: 1, supported_elsewhere_only: 1, unsupported: 0, contradicted: 0, unchecked: 0, citation_fidelity: 0.5, support_rate: 1 },
  claims: [{ claim: 'Gooseneck kettles pour slowly and precisely.', verdict: 'supported_by_citation', citation: { url: 'https://coffee.example/guide', verdict: 'supported', method: 'exact', quote: 'Gooseneck kettles pour slowly and precisely.' }, elsewhere: null }] };
function auditGateway({ granted = true, store = true, evaluations = [EVAL] } = {}) {
  const calls = [];
  return { calls, async call(tool, args) {
    calls.push({ tool, args });
    if (tool !== 'serp') return { status: 'unknown_tool', error: true };
    if (!granted) return { status: 'tool_not_granted', error: true, http: 403 };
    if (!store) return { status: 'serp_store_disabled', error: true };
    if (args.action === 'audit') return { ...EVAL, query: args.query };
    if (args.action === 'audit_report') return evaluations.length ? { status: 'ok', format: 'json', evaluations } : { status: 'no_evaluations', error: true };
    return { status: 'invalid_arguments', error: true };
  } };
}
async function serveAudit(t, gw, limits) {
  const srv = createApp({ gateway: gw, pollMs: 5, pingMs: 1000, limits });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hdr = { 'x-requested-with': 'serpvet' };
  return { base,
    get: (p, h = {}) => fetch(base + p, { headers: { ...hdr, ...h } }),
    post: (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...hdr, ...h }, body: JSON.stringify(body) }) };
}

test('audit page: POST /api/audit runs serp action audit; GET /api/audits reads audit_report as JSON; CSRF and validation first', async t => {
  const gw = auditGateway(); const { base, get, post } = await serveAudit(t, gw);
  assert.equal((await fetch(base + '/api/audit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"query":"best kettle"}' })).status, 403);
  assert.equal((await fetch(base + '/api/audits?query=best%20kettle')).status, 403);
  assert.equal((await post('/api/audit', { query: 'x' })).status, 400);
  assert.equal((await post('/api/audit', { query: 'best kettle', overview_id: -1 })).status, 400);
  assert.equal((await get('/api/audits?query=')).status, 400);
  assert.equal(gw.calls.length, 0, 'nothing reaches the gateway before validation');
  const r = await post('/api/audit', { query: '  best gooseneck kettle ', evil: 1 });
  assert.equal(r.status, 200); const a = await r.json();
  assert.equal(a.evaluation_id, 7); assert.equal(a.summary.citation_fidelity, 0.5);
  assert.deepEqual(gw.calls.at(-1), { tool: 'serp', args: { query: 'best gooseneck kettle', action: 'audit' } });
  await post('/api/audit', { query: 'best gooseneck kettle', overview_id: 3, device: 'mobile' });
  assert.deepEqual(gw.calls.at(-1).args, { query: 'best gooseneck kettle', action: 'audit', overview_id: 3, devices: ['mobile'] });
  const past = await get('/api/audits?query=best%20gooseneck%20kettle');
  assert.equal(past.status, 200); assert.equal((await past.json()).evaluations.length, 1);
  assert.deepEqual(gw.calls.at(-1), { tool: 'serp', args: { query: 'best gooseneck kettle', action: 'audit_report', format: 'json' } });
  const st = await (await get('/api/audits/status')).json();
  assert.deepEqual([st.enabled, st.reason], [true, null]);
  assert.deepEqual(auditArgs({ query: 'ab', device: 'watch' }), { query: 'ab', action: 'audit' });
  // no past audits is an empty list, not an error; no AI Overview shown is a 200 with its status
  const { get: get2 } = await serveAudit(t, auditGateway({ evaluations: [] }));
  assert.deepEqual(await (await get2('/api/audits?query=quiet%20kettle')).json(), { status: 'ok', evaluations: [] });
  const gw3 = auditGateway(); gw3.call = async () => ({ status: 'no_ai_overview', query: 'quiet kettle' });
  const { post: post3 } = await serveAudit(t, gw3);
  const none = await post3('/api/audit', { query: 'quiet kettle' });
  assert.equal(none.status, 200); assert.equal((await none.json()).status, 'no_ai_overview');
});

test('audit page: not enabled when the app token is not granted serp (or the SERP store is off); nothing is counted', async t => {
  const limits = new UserLimits({ searches: 5 });
  const gw = auditGateway({ granted: false }); const { get, post } = await serveAudit(t, gw, limits);
  const st = await (await get('/api/audits/status')).json();
  assert.deepEqual([st.enabled, st.reason], [false, 'not_granted']);
  const r = await post('/api/audit', { query: 'best gooseneck kettle' });
  assert.equal(r.status, 403); assert.equal((await r.json()).status, 'tool_not_granted');
  assert.equal(gw.calls.filter(c => c.args.action === 'audit').length, 0, 'known not granted: no gateway call');
  const past = await get('/api/audits?query=best%20kettle');
  assert.equal(past.status, 403); assert.equal((await past.json()).status, 'tool_not_granted');
  assert.equal((await (await get('/api/usage')).json()).used.search, 0, 'a refused audit is not counted');
  const { get: g2 } = await serveAudit(t, auditGateway({ store: false }));
  const s2 = await (await g2('/api/audits/status')).json();
  assert.deepEqual([s2.enabled, s2.reason], [false, 'store_disabled']);
  // unknown grant state: a refused first audit is refunded
  const l3 = new UserLimits({ searches: 5 }); const { get: g3, post: p3 } = await serveAudit(t, auditGateway({ granted: false }), l3);
  assert.equal((await p3('/api/audit', { query: 'best gooseneck kettle' })).status, 403);
  assert.equal((await (await g3('/api/usage')).json()).used.search, 0);
});

test('GatewayClient: a 403 tool_not_allowed is tool_not_granted (403), any other 403 is still gateway_auth_failed', async () => {
  const mk = body => new GatewayClient({ url: 'http://gw:8788', token: 't'.repeat(40), fetchImpl: async () => ({ status: 403, ok: false, json: async () => body }) });
  const r = await mk({ error: 'tool_not_allowed' }).call('serp', {});
  assert.deepEqual([r.status, r.http], ['tool_not_granted', 403]);
  const r2 = await mk({ error: 'insufficient_scope' }).call('serp', {});
  assert.deepEqual([r2.status, r2.http], ['gateway_auth_failed', 502]);
});

test('audit page: a new audit counts against the per-user search limit (shared with search); reading past audits does not', async t => {
  const limits = new UserLimits({ header: 'X-Remote-User', searches: 2 });
  const gw = auditGateway(); const { get, post } = await serveAudit(t, gw, limits);
  const as = { 'x-remote-user': 'alice' };
  assert.equal((await post('/api/audit', { query: 'best gooseneck kettle' }, as)).status, 200);
  for (let i = 0; i < 3; i++) assert.equal((await get('/api/audits?query=best%20gooseneck%20kettle', as)).status, 200);
  gw.call = async (tool, args) => { gw.calls.push({ tool, args }); return { status: 'ok', results: [] }; };
  assert.equal((await get('/api/search?q=kettle', as)).status, 200);
  const over = await post('/api/audit', { query: 'best gooseneck kettle' }, as);
  assert.equal(over.status, 429); assert.equal((await over.json()).status, 'user_quota_exceeded');
  assert.equal(gw.calls.filter(c => c.args?.action === 'audit').length, 1);
  assert.equal((await post('/api/audit', { query: 'best gooseneck kettle' }, { 'x-remote-user': 'bob' })).status, 200, 'bob has his own count');
});

test('audit page: hostile claim, quote, query and URL text pass through as data; the client renders text only and never with innerHTML', async t => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const hostile = { ...EVAL, query: evil, method: evil, claims: [{ claim: evil, verdict: '<b>bad</b>', citation: { url: 'javascript:alert(3)', quote: evil, method: evil }, elsewhere: { url: 'https://x.example/"><svg onload=alert(4)>', quote: evil } }] };
  const gw = auditGateway({ evaluations: [hostile] }); gw.call = async (tool, args) => args.action === 'audit' ? hostile : { status: 'ok', format: 'json', evaluations: [hostile] };
  const { get, post } = await serveAudit(t, gw);
  const r = await post('/api/audit', { query: evil.slice(0, 120) });
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await r.json()).claims[0].citation.quote, evil, 'JSON carries the text unchanged; the browser never parses it as HTML');
  const p = await get('/api/audits?query=' + encodeURIComponent(evil.slice(0, 120)));
  assert.equal(p.headers.get('content-type'), 'application/json; charset=utf-8');
  const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const audit = js.slice(js.indexOf('// ---- AI Overview audit page'), js.indexOf('// ---- routing'));
  assert.match(audit, /safeHref\(d\.url\)/, 'source links go through safeHref (http/https only)');
  assert.match(audit, /el\('td', \{ text: c\.claim \}\)/); assert.match(audit, /el\('q', \{ class: 'quote', text: clip\(d\.quote/);
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['tab-audit', 'audit-view', 'audit-form', 'audit-q', 'audit-claims', 'audit-history']) assert.match(html, new RegExp(`id="${id}"`));
});

test('POST /api/read: a pasted page address is validated and read; a failed source keeps its HTTP status', async t => {
  assert.deepEqual(readArgs(' https://docs.example.org/guide?x=1 '), { tool: 'read', args: { url: 'https://docs.example.org/guide?x=1', max_chars: 4000 } });
  for (const bad of ['', 'free threaded python', 'ftp://files.example.org/a', 'javascript:alert(1)', 'https://user:pw@site.example/', 'http://localhost/', 'https://a.example/ b', 'https://a.example/' + 'x'.repeat(2000)])
    assert.equal(readArgs(bad), null, bad.slice(0, 40));
  const calls = [];
  const gw = { async call(tool, args) { calls.push({ tool, args }); return args.url.includes('gone') ? { status: 'page_http_error', error: true, http_status: 404 } : { status: 'ok', final_url: args.url, title: 'Guide', text: 'Hello', fetched_at: '2026-11-26T10:00:00.000Z', next_char: null }; } };
  const { base } = await serveWith(t, gw);
  const post = (body, h = {}) => fetch(base + '/api/read', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'serpvet', ...h }, body: JSON.stringify(body) });
  assert.equal((await fetch(base + '/api/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/read', { headers: { 'x-requested-with': 'serpvet' } })).status, 405);
  assert.equal((await post({ url: 'not a url' })).status, 400);
  const ok = await post({ url: 'https://docs.example.org/guide' });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).title, 'Guide');
  assert.deepEqual(calls[0], { tool: 'read', args: { url: 'https://docs.example.org/guide', max_chars: 4000 } });
  const gone = await post({ url: 'https://docs.example.org/gone' });
  assert.equal(gone.ok, false); assert.equal((await gone.json()).http_status, 404);
});
