import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SearchService } from '../src/search.mjs';
import { htmlPolicy } from '../src/html-provider.mjs';
import { createPlatform } from '../src/platform.mjs';
const html = '<article class="result"><h3><a href="https://docs.searxng.org/dev/search_api.html">API</a></h3><p>Docs</p></article>';
function setup(t, { enabled = true, primary = [], status = 200 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'staged-html-')); let calls = 0, now = 1000000;
  const options = { url: 'https://fixture.example.org', stateDir: dir, intervalMs: 0, now: () => now,
    htmlPolicy: enabled ? htmlPolicy({ RESEARCH_HTML_ENABLED: 'true', RESEARCH_HTML_INSTANCES: 'https://one.example.org/base;https://two.example.org/' }) : null,
    fetcher: async value => new URL(value).pathname === '/config' ? Response.json({ version: 'fixture', engines: ['brave','bing'].map(name => ({ name, enabled: true, categories: ['general'], time_range_support: true })) }) : Response.json({ results: primary }),
    htmlTransport: async () => { calls++; return new Response(status === 200 ? html : null, { status, headers: { 'content-type': 'text/html', 'retry-after': '1800' } }); }
  };
  let service = new SearchService(options);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  return { get service() { return service; }, get calls() { return calls; },
    restart() { service.close(); service = new SearchService(options); }, advance(ms) { now += ms; } };
}
test('fallback requires both operator configuration and explicit client opt-in', async t => {
  const off = setup(t, { enabled: false }); await off.service.search({ query: 'test', allow_html_fallback: true }); assert.equal(off.calls, 0);
  const on = setup(t); await on.service.search({ query: 'test' }); assert.equal(on.calls, 0);
  const out = await on.service.search({ query: 'test', allow_html_fallback: true });
  assert.equal(on.calls, 2); assert.equal(out.status, 'partial'); assert.equal(out.primary_status, 'degraded');
  assert.equal(out.results[0].engines, null); assert.equal(out.results[0].provider, 'searxng_html');
  assert.equal(out.results[0].observations.length, 2);
});
test('useful primary results suppress fallback and retain strict attribution', async t => {
  const f = setup(t, { primary: [{ url: 'https://example.org/', engines: ['brave'] }] });
  const out = await f.service.search({ query: 'test', allow_html_fallback: true });
  assert.equal(f.calls, 0); assert.deepEqual(out.results[0].engines, ['brave']);
});
test('site constraints reject off-domain HTML candidates', async t => {
  const f = setup(t); const out = await f.service.search({ query: 'site:example.org test', allow_html_fallback: true });
  assert.equal(out.results.length, 0); assert.equal(out.status, 'degraded');
  assert.ok(out.html_fallback.limitations.includes('off_domain_html_results_rejected'));
});
test('explicit engine selection and later pages do not broaden into HTML', async t => {
  const f = setup(t);
  await f.service.search({ query: 'test', engines: ['brave'], allow_html_fallback: true });
  await f.service.search({ query: 'test', pageno: 2, allow_html_fallback: true });
  assert.equal(f.calls, 0);
});
test('fallback caches persist, isolate clients and coalesce within a client', async t => {
  const f = setup(t); const args = { query: 'test', allow_html_fallback: true };
  await Promise.all([f.service.search(args, 'a'), f.service.search(args, 'a')]); assert.equal(f.calls, 2);
  f.restart(); assert.equal((await f.service.search(args, 'a')).cache_hit, true); assert.equal(f.calls, 2);
  await f.service.search(args, 'b'); assert.equal(f.calls, 4);
  const plain = await f.service.search({ query: 'test' }, 'a'); assert.equal(plain.results.length, 0);
});
test('Retry-After cooldown persists across restart and recovers only after expiry', async t => {
  const f = setup(t, { status: 429 });
  await f.service.search({ query: 'first', allow_html_fallback: true }); assert.equal(f.calls, 2);
  f.restart(); const out = await f.service.search({ query: 'second', allow_html_fallback: true });
  assert.equal(f.calls, 2); assert.equal(out.html_fallback.attempts[0].outcome, 'cooldown');
  f.advance(1800001); await f.service.search({ query: 'third', allow_html_fallback: true }); assert.equal(f.calls, 4);
});
test('invalid effective configuration is rejected without network activity', () => {
  assert.equal(htmlPolicy({}), null);
  assert.throws(() => htmlPolicy({ RESEARCH_HTML_ENABLED: 'yes' }));
  assert.throws(() => htmlPolicy({ RESEARCH_HTML_ENABLED: 'true' }));
  assert.throws(() => htmlPolicy({ RESEARCH_HTML_ENABLED: 'true', RESEARCH_HTML_INSTANCES: 'http://localhost/' }));
});
test('pre-cancelled fallback never contacts HTML instances', async t => {
  const f = setup(t); const signal = AbortSignal.abort();
  const out = await f.service.search({ query: 'test', allow_html_fallback: true }, 'a', signal);
  assert.equal(f.calls, 0); assert.equal(out.status, 'degraded');
});
test('platform dispatch exposes opt-in results and preserves input validation', async t => {
  const f = setup(t);
  const platform = createPlatform({}, { searchService: f.service });
  const off = await platform.call('a', 'research_search', { query: 'test' });
  assert.equal(off.status, 'degraded'); assert.equal(f.calls, 0);
  const on = await platform.call('a', 'research_search', { query: 'test', allow_html_fallback: true });
  assert.equal(on.results[0].provider, 'searxng_html'); assert.equal(f.calls, 2);
  const invalid = await platform.call('a', 'research_search', { query: 'test', allow_html_fallback: 'true' });
  assert.equal(invalid.status, 'invalid_arguments'); assert.equal(f.calls, 2);
});
test('HTML status metrics survive restart and cache does not inflate wire counts', async t => {
  const f = setup(t); const args = { query: 'metrics', allow_html_fallback: true };
  assert.equal(f.service.status().html_fallback.enabled, true);
  await f.service.search(args);
  let state = f.service.status().html_fallback;
  assert.equal(state.counters.network_requests, 2);
  assert.equal(state.counters.fallback_calls, 1);
  assert.equal(state.counters.accepted_results, 1);
  f.restart(); await f.service.search(args);
  state = f.service.status().html_fallback;
  assert.equal(state.counters.network_requests, 2);
  assert.equal(state.counters.fallback_calls, 1);
  assert.ok(!JSON.stringify(state).includes('metrics"'));
});
test('HTML status exposes persistent cooldowns and skipped attempts', async t => {
  const f = setup(t, { status: 429 });
  await f.service.search({ query: 'first', allow_html_fallback: true });
  f.restart(); await f.service.search({ query: 'second', allow_html_fallback: true });
  const state = f.service.status().html_fallback;
  assert.equal(state.counters.network_requests, 2);
  assert.equal(state.counters.cooldown_skips, 2);
  assert.equal(state.counters.outcome_failed, 1);
  assert.equal(state.counters.outcome_blocked, 1);
  assert.equal(state.instances.filter(row => row.cooling_down).length, 2);
});
test('concurrent clients share primary/HTML spacing and queue budget', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'html-load-'));
  const starts = []; let active = 0, peak = 0;
  // Read the start time the service itself recorded for this request (its shared 'last_search' stamp), not the wall
  // clock when this fake network call happens to run: that lags by scheduler jitter on busy CI runners.
  const stamp = () => service.db.prepare("SELECT value FROM metadata WHERE k='last_search'").get()?.value;
  const fetcher = async value => {
    if (new URL(value).pathname === '/config') return Response.json({ version: 'fixture', engines: [{ name: 'brave', enabled: true, categories: ['general'] }] });
    starts.push(stamp()); return Response.json({ results: [] });
  };
  const service = new SearchService({ url: 'https://fixture.example.org', engines: ['brave'], stateDir: dir, intervalMs: 35, fetcher,
    htmlPolicy: { instances: ['https://one.example.org/'], defaultLanguage: 'en' },
    htmlTransport: async () => { starts.push(stamp()); active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--; return new Response(html, { headers: { 'content-type': 'text/html' } }); } });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const jobs = Array.from({ length: 8 }, (_, i) => service.search({ query: 'load ' + i, allow_html_fallback: true }, 'client' + i));
  const busy = await service.search({ query: 'overflow', allow_html_fallback: true }, 'overflow');
  assert.equal(busy.status, 'busy');
  const output = await Promise.all(jobs);
  assert.ok(output.every(row => row.results.length === 1)); assert.equal(peak, 1);
  assert.equal(starts.length, 16);
  // intervalMs is 35. Stamps are whole milliseconds and a timer may fire up to 1 ms early on that clock.
  for (let i = 1; i < starts.length; i++) {
    const gap = starts[i] - starts[i - 1];
    assert.ok(gap >= 34, `shared request spacing: request ${i} started ${gap} ms after the previous one`);
  }
  assert.equal(service.status().html_fallback.counters.network_requests, 8);
});
