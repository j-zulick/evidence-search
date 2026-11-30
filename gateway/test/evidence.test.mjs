// Release evidence-20261109: durable citations (WARC + verify_citation) and MODEL_MODE wiring.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createResearchJobs, jobSchemas, synthesisPolicy } from '../src/research-jobs/jobs.mjs';
import { plannerPolicy } from '../src/local-planner.mjs';
import { verifyWarc } from '../src/citations/warc.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'ev-'));
const PAGE = n => `Intro for page ${n}.\n\nThe measured throughput of system ${n} was 42 requests per second under load.\n\nUnrelated closing text ${n}.`;
function gateway({ live = n => ({ status: 'ok', text: PAGE(n) }) } = {}) {
  const calls = []; let reads = 0;
  const call = async (client, tool, args) => {
    calls.push({ client, tool, args });
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['q1'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [0, 1].map(i => ({ url: `https://ex${i}.example.com/p`, title: 'T' + i, engines: ['brave'] })) };
    if (tool === 'read_page') {
      if (calls.filter(c => c.tool === 'research_search').length && !args.__live && reads < 2) { reads++; return { status: 'ok', final_url: args.url, title: 'P', text: PAGE(reads), coverage: { truncated: false }, content_hash: 'h', next_char: null, limitations: [] }; }
      return live(1, args);
    }
    return { status: 'unknown_tool', error: true };
  };
  return { call, calls };
}
const QUOTE = 'The measured throughput of system 1 was 42 requests per second';
async function runJob(gw, extra = {}) {
  const state = tmp();
  // RESEARCH_WARC_MIN_FREE=0: capture regardless of how full the test machine's disk is.
  const jobs = createResearchJobs({ call: gw.call, stateDir: state, ...extra, env: { RESEARCH_WARC_MIN_FREE: '0', ...(extra.env || {}) } });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'evidence test', budgets: { max_pages: 2 } }));
  const job = await jobs.wait(s.job_id);
  return { jobs, job, state };
}

test('reads are archived as valid WARC files whose text hash matches the evidence record', async () => {
  const { jobs, job, state } = await runJob(gateway());
  assert.equal(job.status, 'completed');
  const src = job.report.sources[0];
  assert.ok(src.warc_sha256, 'report lists warc hash');
  const p = join(state, 'research-jobs', 'warc', job.id, 'S1.warc.gz');
  assert.ok(existsSync(p));
  const v = verifyWarc(readFileSync(p)); assert.equal(v.ok, true, v.problems.join());
  const conv = v.records.find(r => r.headers['WARC-Type'] === 'conversion');
  assert.equal(conv.block.toString('utf8'), PAGE(1));
  jobs.close();
});

test('verify_citation: intact snapshot, exact quote at locator, no live check by default', async () => {
  const { jobs, job } = await runJob(gateway());
  const r = await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: QUOTE }));
  assert.equal(r.status, 'ok'); assert.equal(r.archived, true); assert.equal(r.verifiable, true);
  assert.equal(r.integrity.cleaned_ok, true); assert.equal(r.integrity.warc_ok, true); assert.equal(r.integrity.warc_matches_evidence, true);
  assert.equal(r.quote.status, 'present_at_locator'); assert.equal(r.drift, 'not_checked'); assert.equal(r.support.verdict, 'unreviewed');
  jobs.close();
});

test('verify_citation live: unchanged / quote removed / gone / blocked — live read goes through the gateway read_page (same SSRF guard)', async () => {
  const cases = [
    [() => ({ status: 'ok', text: PAGE(1) }), 'unchanged'],
    [() => ({ status: 'ok', text: 'Rewritten page without the figure.' }), 'quote_removed'],
    [() => ({ status: 'http_error', coverage: { http_status: 404 } }), 'page_gone'],
    [() => ({ status: 'blocked_url' }), 'blocked_now'],
  ];
  for (const [live, want] of cases) {
    const gw = gateway({ live });
    const { jobs, job } = await runJob(gw);
    const before = gw.calls.length;
    const r = await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: QUOTE, check_live: true }));
    assert.equal(r.drift, want, want);
    const liveCalls = gw.calls.slice(before);
    assert.equal(liveCalls.length, 1); assert.equal(liveCalls[0].tool, 'read_page'); assert.equal(liveCalls[0].client, 'c1');
    if (want === 'page_gone') { assert.equal(r.verifiable, true); assert.equal(r.evidence_available.local_snapshot, true); }
    jobs.close();
  }
});

test('verify_citation: tampered WARC detected; other clients cannot see the job; unknown source/quote handled', async () => {
  const { jobs, job, state } = await runJob(gateway());
  const p = join(state, 'research-jobs', 'warc', job.id, 'S1.warc.gz');
  const raw = gunzipSync(readFileSync(p)); const i = raw.indexOf(Buffer.from('42 requests')); raw[i] = 0x34 ^ 0x01; writeFileSync(p, gzipSync(raw));
  const r = await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: QUOTE }));
  assert.equal(r.integrity.warc_ok, false);
  assert.equal((await jobs.handle('c2', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: QUOTE }))).status, 'job_not_found');
  assert.equal((await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S99', quote: QUOTE }))).status, 'source_not_found');
  const missing = await jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: job.id, source_id: 'S1', quote: 'this sentence never appeared' }));
  assert.equal(missing.quote.status, 'missing'); assert.equal(missing.verifiable, false);
  assert.throws(() => jobSchemas.verify_citation.parse({ job_id: job.id, source_id: '../x', quote: QUOTE }));
  jobs.close();
});

test('RESEARCH_WARC=off disables archiving without affecting the job', async () => {
  const gw = gateway(); const state = tmp();
  const jobs = createResearchJobs({ env: { RESEARCH_WARC: 'off' }, call: gw.call, stateDir: state });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'evidence test', budgets: { max_pages: 2 } }));
  const job = await jobs.wait(s.job_id);
  assert.equal(job.status, 'completed'); assert.equal(job.report.sources[0].warc_sha256, null);
  assert.equal(existsSync(join(state, 'research-jobs', 'warc', job.id, 'S1.warc.gz')), false);
  jobs.close();
});

test('MODEL_MODE wiring: synthesis limits from env; model summary on report; planner paid fallback can be switched off', async () => {
  const p = synthesisPolicy({ PAGE_ANALYSIS_BASE_URL: 'http://m/v1', PAGE_ANALYSIS_MODEL: 'x', RESEARCH_SYNTHESIS_MAX_INPUT_CHARS: '9000', RESEARCH_SYNTHESIS_MAX_OUTPUT_TOKENS: '1024' });
  assert.equal(p.maxInputChars, 9000); assert.equal(p.maxOutputTokens, 1024);
  const d = synthesisPolicy({ PAGE_ANALYSIS_BASE_URL: 'http://m/v1', PAGE_ANALYSIS_MODEL: 'x' });
  assert.equal(d.maxInputChars, 60000); assert.equal(d.maxOutputTokens, 4000);
  assert.equal(synthesisPolicy({ PAGE_ANALYSIS_BASE_URL: 'http://m/v1', PAGE_ANALYSIS_MODEL: 'x', RESEARCH_SYNTHESIS_MAX_INPUT_CHARS: '999999' }).maxInputChars, 60000);
  const paid = { PAGE_ANALYSIS_BASE_URL: 'https://paid/v1', PAGE_ANALYSIS_MODEL: 'big', PAGE_ANALYSIS_API_KEY: 'k' };
  assert.ok(plannerPolicy(paid).fallback); assert.equal(plannerPolicy({ ...paid, RESEARCH_PLANNER_FALLBACK: 'off' }).fallback, null);
  let body;
  const fetchImpl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: 's', findings: [{ claim: 'c', citations: [{ source_id: 'S1', quote: QUOTE }] }] }) } }] }) }; };
  const summary = { mode: 'local', model: 'qwen', cost: 'free' };
  const { jobs, job } = await runJob(gateway(), { env: { PAGE_ANALYSIS_BASE_URL: 'http://m/v1', PAGE_ANALYSIS_MODEL: 'qwen', RESEARCH_SYNTHESIS_MAX_OUTPUT_TOKENS: '1024' }, fetchImpl, modelSummary: summary });
  assert.equal(body.max_tokens, 1024);
  assert.deepEqual(job.report.model, summary);
  assert.equal(job.report.findings.length, 1);
  assert.deepEqual(jobs.status().model, summary);
  jobs.close();
});

test('WARC capture is skipped with a warning when free disk is below RESEARCH_WARC_MIN_FREE', async () => {
  const { job } = await runJob(gateway(), { env: { RESEARCH_WARC_MIN_FREE: '1' } });
  assert.ok(job.warnings.includes('warc_skipped:low_disk'));
});
