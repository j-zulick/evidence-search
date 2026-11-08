import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url';
import { classifyRoute, decideAlerts, runMonitor, pickProbe } from '../engine-monitor.mjs';
import { normaliseVerdict, compare, collectCitations, runRotCheck } from '../citation-rot-monitor.mjs';
import { loadToken, gatewayCaller } from '../gateway-client.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIVE_VERIFY = JSON.parse(readFileSync(join(HERE, '..', '..', '..', 'docs', 'examples', 'pep-779', 'verify-S1-live.json'), 'utf8'));

test('classifyRoute: healthy, captcha (incl. SearXNG unresponsive_engines), cooldown, zero, bad links, auth, errors', () => {
  assert.equal(classifyRoute({ status: 'ok', results: [{ url: 'https://a.org' }] }).state, 'healthy');
  assert.equal(classifyRoute({ status: 'captcha' }).state, 'captcha');
  assert.equal(classifyRoute({ status: 'partial', results: [], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] }).state, 'captcha');
  assert.equal(classifyRoute({ status: 'cooling_down' }).state, 'cooldown');
  assert.equal(classifyRoute({ status: 'ok', results: [] }).state, 'zero_results');
  assert.equal(classifyRoute({ status: 'ok', results: [{ url: 'https://www.google.com/url?q=x' }, { url: 'https://a.org' }] }).state, 'bad_links');
  assert.equal(classifyRoute(null, Object.assign(Error('x'), { http: 403 })).state, 'auth_error');
  assert.equal(classifyRoute(null, Object.assign(Error('x'), { http: 429 })).state, 'rate_limited');
  assert.equal(classifyRoute({ status: 'invalid_arguments', error: true }).state, 'error');
});

test('alerts: immediate for captcha/error; zero results only when repeated; cooldown only when persisting', () => {
  let d = decideAlerts({ a: { state: 'zero_results' }, b: { state: 'cooldown' }, c: { state: 'healthy' } });
  assert.equal(d.alerts.length, 0);
  d = decideAlerts({ a: { state: 'zero_results' }, b: { state: 'cooldown' }, c: { state: 'captcha' } }, d.history);
  assert.deepEqual(d.alerts.map(x => x.state).sort(), ['captcha', 'cooldown_persisting', 'zero_results_repeated']);
});

test('runMonitor uses the live argument shapes (num for browser tools, num_results for research_search)', async () => {
  const calls = [];
  const call = async (tool, args) => { calls.push([tool, args]); return { status: 'ok', results: [{ url: 'https://x.org/' }] }; };
  const out = await runMonitor({ call, searxngEngines: ['brave'], now: 0 });
  assert.deepEqual(calls.map(c => c[0]), ['google_search', 'duckduckgo_search', 'research_search']);
  assert.deepEqual(Object.keys(calls[0][1]).sort(), ['num', 'query']);
  assert.deepEqual(calls[2][1], { query: pickProbe(0), engines: ['brave'], num_results: 5 });
  assert.equal(out.ok, true);
});

test('normaliseVerdict reads the real verify_citation reply', () => {
  const v = normaliseVerdict(LIVE_VERIFY);
  assert.equal(v.label, 'unchanged'); assert.equal(v.quote, 'present_at_locator'); assert.equal(v.support.verdict, 'unsupported');
  assert.equal(normaliseVerdict({ ...LIVE_VERIFY, integrity: { ...LIVE_VERIFY.integrity, problems: ['warc_digest_mismatch'] } }).label, 'integrity_failed');
  assert.equal(normaliseVerdict({ ...LIVE_VERIFY, drift: 'page_gone' }).label, 'page_gone');
  assert.equal(normaliseVerdict({ status: 'job_not_found', error: true }).label, 'unknown');
});

test('compare flags worsening only', () => {
  assert.equal(compare({ label: 'unchanged' }, { label: 'unchanged' }), null);
  assert.equal(compare({ label: 'quote_removed' }, { label: 'unchanged' }), null);
  assert.equal(compare({ label: 'unchanged' }, { label: 'quote_removed' }).kind, 'worsened');
  assert.equal(compare(undefined, { label: 'page_gone' }).kind, 'first_check_problem');
});

test('collectCitations + runRotCheck: live schema args, alerts on worsening, oldest-checked first, missing jobs reported', async () => {
  const report = { findings: [{ claim: 'c1', citations: [{ source_id: 'S1', quote: 'quote one is long enough', locators: { utf16: [5, 30] } }, { source_id: 'S2', quote: 'quote two is long enough', locators: { utf16: [9, 33] } }] }] };
  const seen = [];
  const call = async (tool, a) => {
    if (tool === 'research_report') return a.job_id === 'rj_' + 'a'.repeat(24) ? { status: 'ok', report } : { status: 'job_not_found', error: true };
    seen.push(a); assert.equal(a.check_live, true);
    return { ...LIVE_VERIFY, drift: a.source_id === 'S2' ? 'quote_removed' : 'unchanged' };
  };
  const { items, missing } = await collectCitations(call, ['rj_' + 'a'.repeat(24), 'rj_' + 'b'.repeat(24)]);
  assert.equal(items.length, 2); assert.equal(missing[0].error, 'job_not_found');
  const state = { [items[1].key]: { label: 'unchanged', checked_at: '2026-10-01T00:00:00Z' } };
  const out = await runRotCheck({ call, items, state, pauseMs: 0 });
  assert.deepEqual(Object.keys(seen[0]).sort(), ['check_live', 'claim', 'job_id', 'quote', 'source_id']);
  assert.deepEqual(out.alerts.map(a => [a.source_id, a.kind]), [['S2', 'worsened']]);
  assert.equal(out.durability.still_live_pct, 50);
});

test('gateway client: https unless local, bearer header, owner-only token file', async () => {
  assert.throws(() => gatewayCaller({ baseUrl: 'http://example.org/', token: 't' }), /https/);
  assert.doesNotThrow(() => gatewayCaller({ baseUrl: 'http://127.0.0.1:8788/', token: 't' }));
  let seen;
  const call = gatewayCaller({ baseUrl: 'https://gw.example/research', token: 'secret', fetcher: async (u, o) => { seen = { u: String(u), o }; return { ok: false, status: 403, json: async () => ({}) }; } });
  await assert.rejects(call('research_status'), e => e.http === 403);
  assert.equal(seen.u, 'https://gw.example/research/v1/call'); assert.equal(seen.o.headers.authorization, 'Bearer secret');
  const f = join(mkdtempSync(join(tmpdir(), 'tok-')), 't'); writeFileSync(f, 'abc\n'); chmodSync(f, 0o644);
  assert.throws(() => loadToken({ env: { RESEARCH_TOKEN_FILE: f } }), /owner_only/);
  chmodSync(f, 0o600); assert.equal(loadToken({ env: { RESEARCH_TOKEN_FILE: f } }), 'abc');
});
