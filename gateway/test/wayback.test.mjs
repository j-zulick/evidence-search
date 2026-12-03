import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';
import { waybackPolicy, safeToArchive, WaybackArchiver } from '../src/citations/wayback.mjs';

const PAGE = n => `Intro ${n}.\n\nThe measured throughput of system ${n} was 42 requests per second under load.\n\nEnd ${n}.`;
const urls = ['https://ex0.example.com/p', 'https://ex1.example.com/p?session=abc', 'https://ex2.example.com/q'];
function gw() { let reads = 0; return async (c, tool, args) => {
  if (tool === 'plan_research') return { status: 'ok', queries: ['q'] };
  if (tool === 'research_search') return { status: 'ok', results: urls.map((u, i) => ({ url: u, title: 'T' + i, engines: ['brave'] })) };
  if (tool === 'read_page') { reads++; return { status: 'ok', final_url: args.url, title: 'P', text: PAGE(reads), coverage: {}, next_char: null, limitations: [] }; }
}; }
// fake synthesis cites S1 and S2 only (S2 has a session= query param -> must be skipped)
const draft = JSON.stringify({ summary: 's', findings: [
  { claim: 'a', citations: [{ source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }] },
  { claim: 'b', citations: [{ source_id: 'S2', quote: 'The measured throughput of system 2 was 42 requests per second' }] }] });
function ia({ fail = false } = {}) {
  const calls = [];
  const f = async (u, init = {}) => {
    calls.push({ u, method: init.method || 'GET', auth: init.headers?.authorization, body: init.body });
    if (u.endsWith('/chat/completions')) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: draft } }] }) };
    if (u === 'https://web.archive.org/save') return { ok: true, status: 200, json: async () => ({ job_id: 'spn2-' + calls.length }) };
    if (u.startsWith('https://web.archive.org/save/status/')) return { ok: true, status: 200, json: async () => fail ? { status: 'error', status_ext: 'error:blocked-url' } : { status: 'success', timestamp: '20261107050000', original_url: 'https://ex0.example.com/p' } };
    throw new Error('unexpected ' + u);
  };
  return { f, calls };
}
const synthEnv = { PAGE_ANALYSIS_BASE_URL: 'http://m/v1', PAGE_ANALYSIS_MODEL: 'm' };
async function finished(env, fetchImpl) {
  const jobs = createResearchJobs({ env: { ...synthEnv, ...env }, call: gw(), fetchImpl, stateDir: mkdtempSync(join(tmpdir(), 'wb-')), waybackSleep: async () => {} });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'wayback test', budgets: { max_pages: 3 } }));
  const job = await jobs.wait(s.job_id); return { jobs, job };
}
const waitIdle = async (jobs, id) => { for (let i = 0; i < 200; i++) { const p = await jobs.handle('c1', 'research_progress', { job_id: id, after_seq: 0 }); if (p.events.some(e => e.kind === 'wayback_finished')) return p; await new Promise(r => setTimeout(r, 5)); } throw Error('timeout'); };

test('policy: off by default; keys required; validation', () => {
  assert.deepEqual([waybackPolicy({}).enabled, waybackPolicy({}).configured], [false, false]);
  assert.equal(waybackPolicy({ RESEARCH_WAYBACK: 'on', WAYBACK_ACCESS_KEY: 'a', WAYBACK_SECRET_KEY: 'b' }).auth, 'LOW a:b');
  assert.throws(() => waybackPolicy({ RESEARCH_WAYBACK: 'yes' })); assert.throws(() => waybackPolicy({ RESEARCH_WAYBACK_INTERVAL_MS: '10' }));
});
test('safeToArchive refuses credentials, sensitive params, odd ports, IPs and internal names', () => {
  assert.ok(safeToArchive('https://docs.example.org/a?page=2').ok);
  for (const u of ['https://u:p@x.org/', 'https://x.org/?token=1', 'https://x.org/?api_key=1', 'https://x.org/?sig=1', 'https://x.org:8443/', 'http://10.0.0.1/', 'https://intranet.local/', 'ftp://x.org/', 'https://[::1]/'])
    assert.equal(safeToArchive(u).ok, false, u);
});
const isArchiveOrg = (u) => { const h = new URL(u).hostname; return h === 'archive.org' || h.endsWith('.archive.org'); };
test('disabled by default: research_archive refuses and sends nothing', async () => {
  const { f, calls } = ia(); const { jobs, job } = await finished({}, f);
  const r = await jobs.handle('c1', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id }));
  assert.equal(r.status, 'wayback_disabled'); assert.ok(!calls.some(c => isArchiveOrg(c.u))); jobs.close();
});
test('enabled without keys: refuses', async () => {
  const { f } = ia(); const { jobs, job } = await finished({ RESEARCH_WAYBACK: 'on' }, f);
  assert.equal((await jobs.handle('c1', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id }))).status, 'wayback_not_configured'); jobs.close();
});
test('enabled + keys: only cited, safe sources are archived; result reaches verify_citation; second call is idempotent', async () => {
  const { f, calls } = ia(); const env = { RESEARCH_WAYBACK: 'on', WAYBACK_ACCESS_KEY: 'ak', WAYBACK_SECRET_KEY: 'sk' };
  const { jobs, job } = await finished(env, f);
  assert.equal(job.report.findings.length, 2);
  const r = await jobs.handle('c1', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id }));
  assert.equal(r.status, 'ok'); assert.equal(r.queued, 1); assert.deepEqual(r.skipped, [{ source_id: 'S2', reason: 'sensitive_query_parameter' }]);
  const p = await waitIdle(jobs, job.id);
  const ev = p.events.find(e => e.kind === 'wayback'); assert.equal(ev.data.status, 'archived'); assert.equal(ev.data.source_id, 'S1');
  const saves = calls.filter(c => c.u === 'https://web.archive.org/save');
  assert.equal(saves.length, 1); assert.equal(saves[0].auth, 'LOW ak:sk'); assert.match(saves[0].body, /url=https%3A%2F%2Fex0\.example\.com%2Fp/);
  const sentHost = (c) => { const u = new URLSearchParams(String(c.body || '')).get('url'); return u ? new URL(u).hostname : null; };
  assert.ok(!calls.some(c => isArchiveOrg(c.u) && sentHost(c) === 'ex2.example.com'), 'uncited source not sent to archive.org');
  const v = await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }));
  assert.equal(v.evidence_available.wayback, 'https://web.archive.org/web/20261107050000/https://ex0.example.com/p'); assert.equal(v.integrity.cleaned_ok, true);
  const again = await jobs.handle('c1', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id }));
  assert.equal(again.status, 'nothing_to_archive');
  assert.equal((await jobs.handle('c2', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id }))).status, 'job_not_found');
  jobs.close();
});
test('archive errors are recorded, never thrown; scope=all includes uncited safe sources', async () => {
  const { f } = ia({ fail: true }); const env = { RESEARCH_WAYBACK: 'on', WAYBACK_ACCESS_KEY: 'ak', WAYBACK_SECRET_KEY: 'sk' };
  const { jobs, job } = await finished(env, f);
  const r = await jobs.handle('c1', 'research_archive', jobSchemas.research_archive.parse({ job_id: job.id, scope: 'all' }));
  assert.equal(r.queued, 2);
  const p = await waitIdle(jobs, job.id);
  assert.deepEqual(p.events.filter(e => e.kind === 'wayback').map(e => e.data.status), ['failed', 'failed']);
  jobs.close();
});
test('archiver spaces requests and honours daily limit', async () => {
  let t = 1e12; const slept = [];
  const a = new WaybackArchiver({ policy: waybackPolicy({ RESEARCH_WAYBACK: 'on', WAYBACK_ACCESS_KEY: 'a', WAYBACK_SECRET_KEY: 'b', RESEARCH_WAYBACK_DAILY_LIMIT: '2' }), now: () => t,
    sleep: async ms => { slept.push(ms); t += ms; }, fetchImpl: async u => ({ ok: true, status: 200, json: async () => u.endsWith('/save') ? { job_id: 'j' } : { status: 'success', timestamp: '1', original_url: 'https://x.org/' } }) });
  assert.equal((await a.archive('https://x.org/')).status, 'archived');
  assert.equal((await a.archive('https://y.org/')).status, 'archived');
  assert.ok(slept.includes(10000 - 5000) || slept.some(ms => ms >= 4000), 'second submit waited for the interval');
  assert.equal((await a.archive('https://z.org/')).status, 'daily_limit');
});
