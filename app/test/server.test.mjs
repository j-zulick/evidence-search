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
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'evidence-search', ...h }, body: JSON.stringify(body) });
  return { base, post };
}

test('static files carry a strict CSP and no inline script is needed', async t => {
  const { base } = await serve(t, fakeGateway());
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-security-policy'), SECURITY_HEADERS['Content-Security-Policy']);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  const html = await r.text(); assert.ok(!/<script>[^<]/.test(html)); assert.ok(!/ on[a-z]+=/.test(html));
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
