// telemetry-20261110 (E6): metadata-only OTLP tracing. Offline; fake exporter endpoint.
import test from 'node:test'; import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Tracer, telemetryPolicy, sanitize, resultMeta, hostOf } from '../src/trace.mjs';

const SECRET_QUERY = 'confidential merger target acme corp';
const PAGE_TEXT = 'Full page body that must never leave the gateway.';
const capture = () => { const posts = []; const f = async (url, init) => { posts.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; }; f.posts = posts; return f; };

test('policy: off by default; validates endpoint, headers and numbers', () => {
  assert.equal(telemetryPolicy({}), null);
  const p = telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'http://127.0.0.1:4318', RESEARCH_OTLP_HEADERS: 'Authorization=Basic%20abc,x-scope=research' });
  assert.equal(p.url, 'http://127.0.0.1:4318/v1/traces'); assert.deepEqual(p.headers, { Authorization: 'Basic abc', 'x-scope': 'research' });
  assert.equal(telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'https://lf.example/api/public/otel/v1/traces' }).url, 'https://lf.example/api/public/otel/v1/traces');
  for (const bad of [{ RESEARCH_OTLP_ENDPOINT: 'ftp://x' }, { RESEARCH_OTLP_ENDPOINT: 'http://u:p@x' }, { RESEARCH_OTLP_ENDPOINT: 'http://x', RESEARCH_OTLP_HEADERS: 'nokey' }, { RESEARCH_OTLP_ENDPOINT: 'http://x', RESEARCH_OTLP_BATCH: '0' }])
    assert.throws(() => telemetryPolicy(bad), /invalid_telemetry_configuration/);
});

test('disabled tracer is a pure pass-through', async () => {
  const t = new Tracer({ policy: null });
  assert.equal(await t.span('x', {}, async () => 42), 42); assert.deepEqual(t.status(), { enabled: false }); assert.equal(t.hashClient('c'), null);
});

test('sanitize keeps only allow-listed metadata; URLs reduced to host', () => {
  const s = sanitize({ tool: 'read_page', host: 'https://news.example.com/private/path?token=abc', query: SECRET_QUERY, text: PAGE_TEXT, url: 'https://a.example/x',
    engines: ['brave', 'duckduckgo_direct', 42], status: 'https://evil.example/leak?x=1', results: 3, cache_hit: false, claim: 'c', nested: { a: 1 } });
  assert.deepEqual(s, { tool: 'read_page', host: 'news.example.com', engines: 'brave,duckduckgo_direct', status: 'evil.example', results: 3, cache_hit: false });
});

test('resultMeta: search / read / job results expose metadata only', () => {
  const sr = resultMeta('research_search', { query: SECRET_QUERY }, { status: 'partial', results: [{ url: 'https://x/a', title: SECRET_QUERY, content: PAGE_TEXT }], attempts: [{ engine: 'brave', status: 'ok' }, { engine: 'duckduckgo_direct', status: 'rate_limited' }], routing: { browser: { mode: 'automatic' } }, cache_hit: false });
  assert.deepEqual(sr, { status: 'partial', results: 1, attempts: 2, engines: ['brave', 'duckduckgo_direct'], engine_status: ['brave:ok', 'duckduckgo_direct:rate_limited'], cache_hit: false, routing_mode: 'automatic' });
  const rp = resultMeta('read_page', { url: 'https://docs.example.org/secret/path?q=1' }, { status: 'ok', text: PAGE_TEXT, coverage: { extractor: 'camoufox', http_status: 200 } });
  assert.deepEqual(sanitize(rp), { status: 'ok', host: 'docs.example.org', extractor: 'camoufox', http_status: 200, chars: PAGE_TEXT.length });
  assert.deepEqual(sanitize(resultMeta('research_progress', {}, { status: 'ok', job_id: 'J123', state: 'running' })), { status: 'ok', job_id: 'J123', job_state: 'running' });
});

test('spans export as OTLP JSON with no query/page/secret content; client id is salted-hashed', async () => {
  const f = capture();
  const t = new Tracer({ policy: telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'http://collector:4318', RESEARCH_OTLP_SALT: 's1', RESEARCH_OTLP_BATCH: '3' }), fetchImpl: f });
  const parent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  await t.span('tool.research_search', { tool: 'research_search', client: t.hashClient('codex') }, async () => ({ status: 'ok', results: [{ title: SECRET_QUERY }], attempts: [{ engine: 'brave', status: 'ok' }] }), r => resultMeta('research_search', { query: SECRET_QUERY }, r));
  await t.span('tool.read_page', { tool: 'read_page' }, async () => ({ status: 'blocked_url', text: '' }), r => resultMeta('read_page', { url: 'http://169.254.169.254/latest' }, r), parent);
  await assert.rejects(t.span('tool.boom', { tool: 'x' }, async () => { throw Object.assign(Error('kaput ' + SECRET_QUERY), { code: 'read_timeout' }); }));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(f.posts.length, 1); assert.equal(f.posts[0].url, 'http://collector:4318/v1/traces');
  const raw = JSON.stringify(f.posts[0].body);
  for (const leak of [SECRET_QUERY, PAGE_TEXT, 'codex', '/latest']) assert.ok(!raw.includes(leak), leak);
  const spans = f.posts[0].body.resourceSpans[0].scopeSpans[0].spans;
  assert.deepEqual(spans.map(s => s.name), ['tool.research_search', 'tool.read_page', 'tool.boom']);
  assert.deepEqual(spans.map(s => s.status.code), [1, 2, 2]);
  assert.equal(spans[1].traceId, parent.traceId); assert.equal(spans[1].parentSpanId, parent.spanId);
  const attrs = Object.fromEntries(spans[2].attributes.map(a => [a.key, a.value]));
  assert.deepEqual(attrs['research.error_code'], { stringValue: 'read_timeout' });
  assert.equal(Object.fromEntries(spans[0].attributes.map(a => [a.key, a.value]))['research.client'].stringValue, t.hashClient('codex'));
  writeFileSync(process.env.OTLP_SAMPLE_OUT || '/dev/null', JSON.stringify(f.posts[0].body));
  assert.deepEqual(t.status().counters, { spans: 3, exported: 3, dropped: 0, export_errors: 0 });
});

test('exporter failures and overflow never throw into requests', async () => {
  let calls = 0;
  const t = new Tracer({ policy: telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'http://c:4318', RESEARCH_OTLP_BATCH: '2', RESEARCH_OTLP_MAX_QUEUE: '10' }), fetchImpl: async () => { calls++; throw Error('ECONNREFUSED'); } });
  for (let i = 0; i < 4; i++) assert.equal(await t.span('s', { tool: 't' }, async () => i), i);
  await new Promise(r => setTimeout(r, 10));
  assert.ok(calls >= 1); assert.equal(t.status().counters.export_errors >= 1, true); assert.equal(t.status().counters.exported, 0);
  const t2 = new Tracer({ policy: telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'http://c:4318', RESEARCH_OTLP_BATCH: '1000', RESEARCH_OTLP_MAX_QUEUE: '10', RESEARCH_OTLP_FLUSH_MS: '600000' }), fetchImpl: async () => ({ ok: true }) });
  for (let i = 0; i < 15; i++) await t2.span('s', {}, async () => 0);
  assert.equal(t2.status().queued, 10); assert.equal(t2.status().counters.dropped, 5);
});

test('status never reveals headers/salt', () => {
  const t = new Tracer({ policy: telemetryPolicy({ RESEARCH_OTLP_ENDPOINT: 'https://lf.example/api/public/otel', RESEARCH_OTLP_HEADERS: 'Authorization=Basic%20c2VjcmV0', RESEARCH_OTLP_SALT: 'pepper' }) });
  const s = JSON.stringify(t.status()); assert.ok(!s.includes('c2VjcmV0') && !s.includes('pepper')); assert.equal(t.status().endpoint_host, 'lf.example');
  assert.equal(hostOf('not a url'), null);
});
