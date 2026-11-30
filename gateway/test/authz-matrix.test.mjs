// Phase 7.1 route/auth matrix. Runs against the REAL gateway HTTP service + platform code from the image,
// in a throwaway container with --network none, fake tokens and real per-client SQLite evidence stores.
// node --test --test-reporter=tap authz-matrix.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { createHttpService } from '../src/server.mjs';
import { createPlatform, toolSchemas } from '../src/platform.mjs';
import { AnalysisService } from '../vendor/page-analysis/src/service.js';

const tok = () => randomBytes(32).toString('base64url');
const sha = t => createHash('sha256').update(t).digest('hex');
const T = { full: tok(), limited: tok(), revoked: tok(), wrong: tok() };
const ALL = Object.keys(toolSchemas);
const LIMITED = ['research_search', 'read_page', 'search_and_read', 'research_status', 'plan_research']; // = live claude-test grant
const clients = [{ id: 'client-full', token_sha256: sha(T.full), tools: ALL }, { id: 'client-limited', token_sha256: sha(T.limited), tools: LIMITED }];
const stores = {};
const fakeProvider = { ready: () => true, identity: () => 'fake' };
const fakeSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };
const env = { RESEARCH_STATE_DIR: mkdtempSync('/tmp/authz-'), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false' };
const platform = createPlatform(env, { searchService: fakeSearch, pageFactory: (config, store, reader) => { stores[config.namespace] = store; return new AnalysisService({ config, store, reader, provider: fakeProvider }); } });
const server = createHttpService({ clients, platform, maxPerMinute: 1000 });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); platform.close(); });

async function req(path, { method = 'POST', token, body = {}, host, origin, ctype = 'application/json' } = {}) {
  const headers = { ...(ctype ? { 'content-type': ctype } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...(origin ? { origin } : {}), ...(host ? { host } : {}) };
  const r = await fetch(base + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch {}
  return { code: r.status, body: j };
}
const mcp = (token, method, params = {}) => req('/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params }, ctype: 'application/json' }).then(async r => r);
async function mcpCall(token, method, params) {
  const r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { code: r.status, body: await r.json().catch(() => null) };
}

// --- 1. Route x credential matrix (expected HTTP codes) ---
const creds = { none: undefined, malformed: 'not a token!', short: 'abc', wrong: T.wrong, revoked: T.revoked, full: T.full, limited: T.limited };
const routes = [
  ['GET /healthz', 'GET', '/healthz', { none: 200, malformed: 200, short: 200, wrong: 200, revoked: 200, full: 200, limited: 200 }],
  ['POST /v1/call', 'POST', '/v1/call', { none: 401, malformed: 401, short: 401, wrong: 401, revoked: 401, full: 200, limited: 200 }],
  ['GET /mcp', 'GET', '/mcp', { none: 401, malformed: 401, short: 401, wrong: 401, revoked: 401, full: 405, limited: 405 }],
  ['POST /v1/call?x=1', 'POST', '/v1/call?x=1', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['POST /v1/jobs', 'POST', '/v1/jobs', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['GET /v1/jobs/x', 'GET', '/v1/jobs/job_x', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['GET /evidence', 'GET', '/evidence', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['GET /state/clients', 'GET', '/state/clients/client-full/research.sqlite', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['POST /admin', 'POST', '/admin', { none: 401, wrong: 401, full: 404, limited: 404 }],
  ['GET /healthz/../v1/call (client normalizes to /v1/call)', 'GET', '/healthz/../v1/call', { none: 401, full: 405 }],
];
for (const [label, method, path, exp] of routes) for (const [c, code] of Object.entries(exp)) {
  test(`route ${label} cred=${c} -> ${code}`, async () => {
    const r = await req(path, { method, token: creds[c], body: { tool: 'research_status', arguments: {} } });
    assert.equal(r.code, code);
    if (code === 401) assert.deepEqual(r.body, { error: 'unauthorized' }); // no route/tool/client enumeration before auth
  });
}
test('healthz leaks nothing beyond liveness', async () => { const r = await req('/healthz', { method: 'GET' }); assert.deepEqual(Object.keys(r.body).sort(), ['status', 'upstream_health', 'version']); });
test('Host header not allow-listed -> 403 even with valid token (DNS-rebinding defence)', async () => {
  const code = await new Promise((res, rej) => { const q = http.request(base + '/v1/call', { method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', authorization: 'Bearer ' + T.full } }, r => { r.resume(); res(r.statusCode); }); q.on('error', rej); q.end('{"tool":"research_status"}'); });
  assert.equal(code, 403);
});
test('raw path traversal is not routed', async () => {
  const code = await new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port: server.address().port, path: '/healthz/../v1/call', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + T.full } }, r => { r.resume(); res(r.statusCode); }); q.on('error', rej); q.end('{"tool":"research_status"}'); });
  assert.equal(code, 404);
});
test('foreign Origin -> 403 even with valid token', async () => { const r = await req('/v1/call', { token: T.full, origin: 'https://evil.example', body: { tool: 'research_status' } }); assert.equal(r.code, 403); });
test('token in query string is not accepted', async () => { const r = await req('/v1/call?access_token=' + T.full, { body: { tool: 'research_status' } }); assert.equal(r.code, 401); });
test('lowercase "bearer" scheme rejected', async () => { const r = await fetch(base + '/v1/call', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'bearer ' + T.full }, body: '{"tool":"research_status"}' }); assert.equal(r.status, 401); });

// --- 2. Tool grants per token, both transports ---
for (const tool of ALL) {
  const allowed = LIMITED.includes(tool);
  test(`limited token /v1/call ${tool} -> ${allowed ? 'allowed' : '403'}`, async () => {
    const r = await req('/v1/call', { token: T.limited, body: { tool, arguments: {} } });
    if (allowed) assert.equal(r.code, 200); else { assert.equal(r.code, 403); assert.deepEqual(r.body, { error: 'tool_not_allowed' }); }
  });
  test(`limited token MCP tools/call ${tool} -> ${allowed ? 'allowed' : '403'}`, async () => {
    const r = await mcpCall(T.limited, 'tools/call', { name: tool, arguments: {} });
    assert.equal(r.code, allowed ? 200 : 403);
  });
}
test('MCP tools/list shows only granted tools', async () => {
  const init = await mcpCall(T.limited, 'tools/list', {});
  assert.equal(init.code, 200);
  const names = (init.body?.result?.tools || []).map(t => t.name).sort();
  assert.deepEqual(names, [...LIMITED].sort());
});
test('unknown tool name rejected', async () => { const r = await req('/v1/call', { token: T.full, body: { tool: 'shell', arguments: {} } }); assert.equal(r.code, 403); });
test('prototype-ish tool names rejected', async () => { for (const tool of ['__proto__', 'constructor', 'toString']) assert.equal((await req('/v1/call', { token: T.full, body: { tool } })).code, 403); });

// --- 3. Cross-client evidence isolation (real SQLite stores) ---
test('client-limited cannot read client-full evidence or saved pages; client-full can', async () => {
  // create both namespaces through the real platform, then seed client-full's store
  await platform.call('client-full', 'read_evidence', { analysis_id: 'analysis_' + '0'.repeat(32), evidence_id: 'e1' });
  await platform.call('client-limited', 'read_evidence', { analysis_id: 'analysis_' + '0'.repeat(32), evidence_id: 'e1' });
  const s = stores['client-full']; assert.ok(s && stores['client-limited'] && s !== stores['client-limited']);
  const page = s.savePage({ source_url: 'https://example.com/', final_url: 'https://example.com/', title: 't', content_hash: 'h', reader_version: 'v', text: 'secret evidence text', paragraphs: [{ id: 'p1', text: 'secret evidence text' }] });
  const an = s.saveAnalysis(page, 'k', { page_id: page.page_id, answer: 'a', status: 'answered', evidence: [{ id: 'e1', paragraph_id: 'p1', excerpt: 'secret evidence' }] });
  const own = await platform.call('client-full', 'read_evidence', { analysis_id: an.analysis_id, evidence_id: 'e1' });
  assert.equal(own.status, 'ok'); assert.match(own.passage, /secret evidence/);
  const other = await platform.call('client-limited', 'read_evidence', { analysis_id: an.analysis_id, evidence_id: 'e1' });
  assert.equal(other.status, 'not_found'); assert.ok(!JSON.stringify(other).includes('secret'));
  const otherPage = await platform.call('client-limited', 'ask_saved_page', { page_id: page.page_id, question: 'what is the secret?' });
  assert.equal(otherPage.status, 'not_found'); assert.ok(!JSON.stringify(otherPage).includes('secret'));
  // over HTTP with a token that IS granted read_evidence but belongs to a different client: issue a temporary second full client
});
test('HTTP: a second fully-granted client still cannot read another client\'s evidence', async () => {
  const t2 = tok(); const c2 = [...clients, { id: 'client-full-2', token_sha256: sha(t2), tools: ALL }];
  const srv = createHttpService({ clients: c2, platform, maxPerMinute: 1000 }); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const s = stores['client-full']; const page = s.savePage({ source_url: 'https://example.org/', final_url: 'https://example.org/', title: 't', content_hash: 'h2', reader_version: 'v', text: 'other secret', paragraphs: [{ id: 'p1', text: 'other secret' }] });
  const an = s.saveAnalysis(page, 'k2', { page_id: page.page_id, answer: 'a', status: 'answered', evidence: [{ id: 'e1', paragraph_id: 'p1', excerpt: 'other secret' }] });
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/v1/call`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t2 }, body: JSON.stringify({ tool: 'read_evidence', arguments: { analysis_id: an.analysis_id, evidence_id: 'e1' } }) });
  const j = await r.json(); srv.close();
  assert.equal(r.status, 200); assert.equal(j.status, 'not_found'); assert.ok(!JSON.stringify(j).includes('secret'));
});
test('client id cannot be smuggled through arguments', async () => {
  const r = await req('/v1/call', { token: T.limited, body: { tool: 'research_status', arguments: { client: 'client-full' } } });
  assert.equal(r.code, 200); assert.equal(r.body.status, 'invalid_arguments');
});
test('body size limit 16 KiB', async () => { const r = await req('/v1/call', { token: T.full, body: { tool: 'research_search', arguments: { query: 'x'.repeat(20000) } } }); assert.equal(r.code, 413); });
test('a results-page import may send up to 1 MiB; nothing else may exceed 16 KiB', async () => {
  const imp = n => req('/v1/call', { token: T.full, body: { tool: 'serp', arguments: { action: 'import', query: 'q', html_gz_b64: 'A'.repeat(n) } } });
  assert.notEqual((await imp(20000)).code, 413, 'a 20 KB import passes the size check');
  const big = await fetch(base + '/v1/call', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + T.full }, body: JSON.stringify({ tool: 'serp', arguments: { action: 'import', query: 'q', html_gz_b64: 'A'.repeat(1_100_000) } }) });
  assert.equal(big.status, 413);
  assert.equal(big.headers.get('connection'), 'close', 'an unread body never leaves a reusable connection behind');
  await big.text();
  const disguised = await req('/v1/call', { token: T.full, body: { tool: 'research_search', arguments: { action: 'import', query: 'x'.repeat(20000) } } });
  assert.equal(disguised.code, 413, 'action=import on another tool does not lift the cap');
});
test('batch JSON-RPC rejected', async () => { const r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + T.full }, body: '[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]' }); assert.equal(r.status, 400); });
test('non-JSON content type rejected', async () => { const r = await req('/v1/call', { token: T.full, ctype: 'text/plain', body: { tool: 'research_status' } }); assert.equal(r.code, 415); });
