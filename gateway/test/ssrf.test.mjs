// Phase 7.2 gateway release ssrf-20261108: browser tiers must never return content that ended on a non-public address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FirecrawlFallbackReader } from '../src/firecrawl-fallback.mjs';
import { ClearanceReader } from '../src/byparr-clearance.mjs';
import { assertPublicURL, isPublicURL } from '../src/url-guard.mjs';
import { createPlatform } from '../src/platform.mjs';
import { mkdtempSync } from 'node:fs';

const thin = { text: 'x', title: 't', coverage: { http_status: 200 }, limitations: [] };
const base = { read: async () => thin };
const okBody = 'public body '.repeat(80);
const fakeResolver = async (h) => ({ 'pub.example': [{ address: '93.184.216.34', family: 4 }], 'rebind.example': [{ address: '172.17.0.1', family: 4 }] }[h] || []);
const check = (u) => isPublicURL(u, { resolver: fakeResolver });

test('url-guard: literal private, mapped v6, metadata, ports, credentials, rebinding name are refused', async () => {
  for (const u of ['http://169.254.169.254/x', 'http://[::ffff:172.17.0.1]/', 'http://127.0.0.1/', 'http://10.0.0.2/', 'http://pub.example:8090/', 'http://u:p@pub.example/', 'http://rebind.example/', 'ftp://pub.example/', 'http://localhost/'])
    assert.equal(await check(u), false, u);
  assert.equal(await check('https://pub.example/a'), true);
  await assert.rejects(assertPublicURL('http://169.254.169.254/', { resolver: fakeResolver }), e => e.code === 'blocked_url');
});
test('Firecrawl result whose final_url is private -> blocked_url, content not returned', async () => {
  const fc = { read: async () => ({ status: 'ok', extractor: 'firecrawl', final_url: 'http://169.254.169.254/metadata/v1/hostname', markdown: okBody }) };
  const r = new FirecrawlFallbackReader(base, fc, { urlCheck: check });
  await assert.rejects(r.read('https://pub.example/'), e => e.code === 'blocked_url');
});
test('Camoufox result whose final_url is private -> blocked_url', async () => {
  const cf = { read: async () => ({ status: 'ok', extractor: 'camoufox', final_url: 'http://172.17.0.1:18081/x', markdown: okBody }) };
  await assert.rejects(new FirecrawlFallbackReader(base, null, { camoufox: cf, urlCheck: check }).read('https://pub.example/'), e => e.code === 'blocked_url');
});
test('Camoufox reporting blocked_url (non-public hop) -> blocked_url, not silently degraded', async () => {
  const cf = { read: async () => ({ status: 'failed', outcome: 'blocked_url' }) };
  await assert.rejects(new FirecrawlFallbackReader(base, null, { camoufox: cf, urlCheck: check }).read('https://pub.example/'), e => e.code === 'blocked_url');
});
test('public final_url still returned (no regression)', async () => {
  const fc = { read: async () => ({ status: 'ok', extractor: 'firecrawl', final_url: 'https://pub.example/b', markdown: okBody }) };
  const r = await new FirecrawlFallbackReader(base, fc, { urlCheck: check }).read('https://pub.example/');
  assert.equal(r.coverage.extractor, 'firecrawl'); assert.equal(r.final_url, 'https://pub.example/b');
});
const blocked = { ...thin, limitations: ['blocked_by_site'] };
const inner = { read: async () => blocked };
test('Byparr is never called for a URL that now resolves private (rebinding between tiers)', async () => {
  let solves = 0; const mgr = { readWithClearance: async () => ({ status: 'failed' }), solve: async () => { solves++; return { status: 'ok', html: '<p>' + okBody + '</p>', final_url: 'http://rebind.example/' }; } };
  const r = await new ClearanceReader(inner, mgr, { urlCheck: check }).read('http://rebind.example/');
  assert.equal(solves, 0); assert.ok(r.limitations.includes('byparr_clearance_unavailable:blocked_url'));
});
test('Byparr solve that ended on a private URL -> content not returned', async () => {
  const mgr = { readWithClearance: async () => ({ status: 'failed' }), solve: async () => ({ status: 'ok', html: '<p>PRIVATE ' + okBody + '</p>', final_url: 'http://169.254.169.254/metadata/v1/hostname', http_status: 200 }) };
  const r = await new ClearanceReader(inner, mgr, { urlCheck: check }).read('https://pub.example/');
  assert.ok(!String(r.text).includes('PRIVATE')); assert.ok(r.limitations.includes('byparr_clearance_unavailable:non_public_final_url'));
});
test('Byparr cookie reuse that ended on a private URL -> content not returned', async () => {
  const mgr = { readWithClearance: async () => ({ status: 'ok', text: 'PRIVATE ' + okBody, final_url: 'http://10.0.0.2:8090/' }), solve: async () => ({ status: 'failed', outcome: 'x' }) };
  const r = await new ClearanceReader(inner, mgr, { urlCheck: check }).read('https://pub.example/');
  assert.ok(!String(r.text).includes('PRIVATE'));
});
test('Byparr public solve still works (no regression)', async () => {
  const mgr = { readWithClearance: async () => ({ status: 'failed' }), solve: async () => ({ status: 'ok', html: '<title>T</title><p>' + okBody + '</p>', final_url: 'https://pub.example/', http_status: 200 }) };
  const r = await new ClearanceReader(inner, mgr, { urlCheck: check }).read('https://pub.example/');
  assert.equal(r.coverage.clearance, 'byparr');
});
test('platform wires the DNS-backed public-URL check into every browser tier', async () => {
  let captured; const p = createPlatform({ RESEARCH_STATE_DIR: mkdtempSync('/tmp/w-'), RESEARCH_CAMOUFOX_ENABLED: 'true', RESEARCH_BYPARR_ENABLED: 'true', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false' },
    { searchService: { search: async () => ({}), status: () => ({}), close() {} }, pageFactory: (c, s, reader) => { captured = reader; return { call: async () => ({ status: 'ok' }) }; } });
  await p.call('wiring', 'read_evidence', { analysis_id: 'analysis_' + '0'.repeat(32), evidence_id: 'e1' });
  assert.ok(captured instanceof ClearanceReader); assert.equal(captured.urlCheck, isPublicURL);
  assert.ok(captured.inner instanceof FirecrawlFallbackReader); assert.equal(captured.inner.urlCheck, isPublicURL);
  p.close();
});
test('read_page reports the source HTTP status beside the error code', async () => {
  let captured; const p = createPlatform({ RESEARCH_STATE_DIR: mkdtempSync('/tmp/w-'), RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false' },
    { searchService: { search: async () => ({}), status: () => ({}), close() {} }, pageFactory: (c, s, reader) => { captured = reader; return { call: async () => ({ status: 'ok' }) }; } });
  await p.call('http-status', 'read_evidence', { analysis_id: 'analysis_' + '0'.repeat(32), evidence_id: 'e1' });
  captured.read = async () => { throw Object.assign(new Error('Source returned a failed response.'), { code: 'page_http_error', http_status: 404 }); };
  const gone = await p.call('http-status', 'read_page', { url: 'https://pub.example/listing' });
  assert.deepEqual([gone.status, gone.http_status, gone.error], ['page_http_error', 404, true]);
  captured.read = async () => { throw Object.assign(new Error('x'), { code: 'blocked_url' }); };
  const blocked = await p.call('http-status', 'read_page', { url: 'https://pub.example/listing' });
  assert.equal(blocked.status, 'blocked_url'); assert.equal('http_status' in blocked, false);
  p.close();
});
