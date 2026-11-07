// support-20261110 (D5): verify_citation semantic support via the CPU NLI service (+ optional local-LLM tie-break).
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';
import { supportPolicy, createSupportScorer, nliServiceScorer } from '../src/citations/nli-service.mjs';

const PAGE = n => `Intro for page ${n}.\n\nThe measured throughput of system ${n} was 42 requests per second under load.\n\nUnrelated closing text ${n}.`;
const QUOTE = 'The measured throughput of system 1 was 42 requests per second';
function gateway() {
  let reads = 0;
  return async (client, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['q1'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [0, 1].map(i => ({ url: `https://ex${i}.example.com/p`, title: 'T' + i, engines: ['brave'] })) };
    if (tool === 'read_page') { reads++; return { status: 'ok', final_url: args.url, title: 'P', text: PAGE(reads), coverage: { truncated: false }, content_hash: 'h', next_char: null, limitations: [] }; }
    return { status: 'unknown_tool', error: true };
  };
}
function fakeFetch(handlers) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    for (const [re, h] of handlers) if (re.test(url)) { const r = await h(JSON.parse(init.body)); return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body }; }
    throw new Error('unexpected fetch ' + url);
  };
  f.calls = calls; return f;
}
async function job(env, fetchImpl) {
  const jobs = createResearchJobs({ env, call: gateway(), stateDir: mkdtempSync(join(tmpdir(), 'sup-')), fetchImpl });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'support test', budgets: { max_pages: 2 } }));
  return { jobs, j: await jobs.wait(s.job_id) };
}
const verify = (jobs, j, extra = {}) => jobs.handle('c1', 'verify_citation', jobSchemas.verify_citation.parse({ job_id: j.id, source_id: 'S1', quote: QUOTE, ...extra }));

test('policy: off unless configured; validates URLs, model, timeout', () => {
  assert.equal(supportPolicy({}), null);
  assert.deepEqual(supportPolicy({ RESEARCH_SUPPORT_NLI_URL: 'http://172.17.0.1:8795' }), { nli: 'http://172.17.0.1:8795', llm: null, model: null, timeoutMs: 20000 });
  for (const bad of [{ RESEARCH_SUPPORT_NLI_URL: 'file:///x' }, { RESEARCH_SUPPORT_NLI_URL: 'http://u:p@h' }, { RESEARCH_SUPPORT_LLM_URL: 'http://h' }, { RESEARCH_SUPPORT_NLI_URL: 'http://h', RESEARCH_SUPPORT_TIMEOUT_MS: '5' }])
    assert.throws(() => supportPolicy(bad), /invalid_support_configuration/);
});

test('not configured: verify_citation support stays unreviewed; status says disabled', async () => {
  const f = fakeFetch([]);
  const { jobs, j } = await job({}, f);
  const r = await verify(jobs, j, { claim: 'System 1 handled 42 requests per second.' });
  assert.equal(r.support.verdict, 'unreviewed'); assert.equal(f.calls.length, 0);
  assert.deepEqual(jobs.status().support, { enabled: false });
  jobs.close();
});

test('configured: claim + cited quote (only) sent to the NLI service; verdict, score and method returned', async () => {
  const f = fakeFetch([[/:8795\/score$/, () => ({ body: { verdict: 'supported', entail: 0.97, contradict: 0.01, needs_llm: false, model: 'MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli' } })]]);
  const { jobs, j } = await job({ RESEARCH_SUPPORT_NLI_URL: 'http://172.17.0.1:8795/' }, f);
  const r = await verify(jobs, j, { claim: 'System 1 handled 42 requests per second.' });
  assert.deepEqual(r.support, { verdict: 'supported', score: 0.97, method: 'nli:MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli' });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].url, 'http://172.17.0.1:8795/score');
  assert.deepEqual(f.calls[0].body, { passage: QUOTE, claim: 'System 1 handled 42 requests per second.' }, 'only claim + quote leave the gateway');
  assert.deepEqual(jobs.status().support, { nli: true, llm_tiebreak: null });
  jobs.close();
});

test('no claim -> scorer not called (nothing to judge)', async () => {
  const f = fakeFetch([[/score$/, () => ({ body: { verdict: 'supported', entail: 1 } })]]);
  const { jobs, j } = await job({ RESEARCH_SUPPORT_NLI_URL: 'http://n:8795' }, f);
  const r = await verify(jobs, j); assert.equal(r.support.verdict, 'unreviewed'); assert.equal(f.calls.length, 0); jobs.close();
});

test('NLI service down / bad response -> unreviewed with error method; verification itself still ok', async () => {
  for (const h of [() => ({ status: 503, body: {} }), () => ({ body: { verdict: 'maybe' } })]) {
    const f = fakeFetch([[/score$/, h]]);
    const { jobs, j } = await job({ RESEARCH_SUPPORT_NLI_URL: 'http://n:8795' }, f);
    const r = await verify(jobs, j, { claim: 'x claim here' });
    assert.equal(r.status, 'ok'); assert.equal(r.verifiable, true);
    assert.equal(r.support.verdict, 'unreviewed'); assert.match(r.support.method, /^error:nli_/);
    jobs.close();
  }
});

test('borderline NLI -> local LLM tie-break (cascade); clear NLI -> no LLM call', async () => {
  const mk = needs => fakeFetch([
    [/:8795\/score$/, () => ({ body: { verdict: 'unsupported', entail: 0.45, needs_llm: needs, model: 'm' } })],
    [/:8080\/v1\/chat\/completions$/, b => { assert.ok(!JSON.stringify(b).includes('Intro for page'), 'whole page never sent'); return { body: { choices: [{ message: { content: '{"verdict":"partial","reason":"only one part"}' } }] } }; }],
  ]);
  const env = { RESEARCH_SUPPORT_NLI_URL: 'http://n:8795', RESEARCH_SUPPORT_LLM_URL: 'http://llm:8080/v1', RESEARCH_SUPPORT_LLM_MODEL: 'qwen3-1.7b' };
  let f = mk(true); let { jobs, j } = await job(env, f);
  let r = await verify(jobs, j, { claim: 'System 1 handled 42 rps and was cheap.' });
  assert.deepEqual(r.support, { verdict: 'partial', score: null, method: 'nli:m->llm:qwen3-1.7b' });
  assert.deepEqual(jobs.status().support, { nli: true, llm_tiebreak: 'qwen3-1.7b' }); jobs.close();
  f = mk(false); ({ jobs, j } = await job(env, f));
  r = await verify(jobs, j, { claim: 'System 1 handled 42 rps and was cheap.' });
  assert.equal(r.support.verdict, 'unsupported'); assert.equal(f.calls.filter(c => /chat/.test(c.url)).length, 0); jobs.close();
});

test('LLM key is sent as bearer but never reported in status', async () => {
  const s = createSupportScorer({ RESEARCH_SUPPORT_LLM_URL: 'http://llm/v1', RESEARCH_SUPPORT_LLM_MODEL: 'm', RESEARCH_SUPPORT_LLM_KEY: 'sk-secret-123' }, async () => ({}));
  assert.ok(!JSON.stringify(s.summary).includes('sk-secret'));
});

test('nliServiceScorer maps needs_llm to borderline', async () => {
  const sc = nliServiceScorer({ url: 'http://n', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ verdict: 'partial', entail: 0.6, needs_llm: true, model: 'x' }) }) });
  assert.deepEqual(await sc({ claim: 'a b c', passage: 'p' }), { verdict: 'partial', score: 0.6, method: 'nli:x', borderline: true });
});
