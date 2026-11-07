import test from 'node:test';
import assert from 'node:assert/strict';
import { FirecrawlFallbackReader } from '../src/firecrawl-fallback.mjs';
const fcOk = { read: async () => ({ status: 'ok', markdown: 'quote '.repeat(200), title: 'T', final_url: 'https://a.example/f', truncated: false, total_chars: 1200, returned_chars: 1200 }) };
const fcFail = { read: async () => ({ status: 'failed', outcome: 'http_500' }) };
const err = code => Object.assign(Error(code), { code });
test('native good: no escalation', async () => {
  let called = false; const r = new FirecrawlFallbackReader({ read: async () => ({ text: 'x'.repeat(1000), limitations: [] }) }, { read: async () => { called = true; } });
  assert.equal((await r.read('https://a.example/')).text.length, 1000); assert.equal(called, false);
});
test('native thin: firecrawl result with provenance', async () => {
  const out = await new FirecrawlFallbackReader({ read: async () => ({ text: 'short', limitations: [] }) }, fcOk).read('https://a.example/');
  assert.equal(out.coverage.extractor, 'firecrawl'); assert.equal(out.coverage.escalation, 'native_thin'); assert.match(out.content_hash, /^[0-9a-f]{64}$/);
});
test('native error escalates; blocked_url never does', async () => {
  const out = await new FirecrawlFallbackReader({ read: async () => { throw err('extraction_failed'); } }, fcOk).read('https://a.example/');
  assert.equal(out.coverage.escalation, 'native_extraction_failed');
  let called = false;
  await assert.rejects(new FirecrawlFallbackReader({ read: async () => { throw err('blocked_url'); } }, { read: async () => { called = true; } }).read('http://10.0.0.1/'), /blocked_url/);
  assert.equal(called, false);
});
test('firecrawl failure keeps native result, labelled', async () => {
  const out = await new FirecrawlFallbackReader({ read: async () => ({ text: 'short', limitations: [] }) }, fcFail).read('https://a.example/');
  assert.equal(out.text, 'short'); assert.ok(out.limitations.includes('firecrawl_fallback_unavailable:http_500'));
  await assert.rejects(new FirecrawlFallbackReader({ read: async () => { throw err('read_error'); } }, fcFail).read('https://a.example/'), /read_error/);
});
test('nonstandard ports are not sent to firecrawl', async () => {
  let called = false;
  const out = await new FirecrawlFallbackReader({ read: async () => ({ text: 'short', limitations: [] }) }, { read: async () => { called = true; } }).read('https://a.example:8443/');
  assert.equal(called, false); assert.equal(out.text, 'short');
});
