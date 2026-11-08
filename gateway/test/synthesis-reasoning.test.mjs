// Regression: reasoning models reject temperature != 1 (HTTP 400 "Unsupported value: 'temperature'"),
// which made every research job's synthesis fail against such a provider.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createResearchJobs, jobSchemas, synthesisPolicy } from '../src/research-jobs/jobs.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'rj-reason-'));
const base = { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', PAGE_ANALYSIS_API_KEY: 'sk-secret' };
const PAGE = 'Intro.\n\nThe measured throughput of system 1 was 42 requests per second under load.\n\nEnd.';
const call = async (_c, tool, args) => {
  if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['x'], limitations: [] };
  if (tool === 'research_search') return { status: 'ok', results: [{ url: 'https://a.example.com/1', title: 'A', engines: ['brave'] }] };
  if (tool === 'read_page') return { status: 'ok', final_url: args.url, title: 'A', text: PAGE, coverage: { mode: 'full_extracted_snapshot', truncated: false }, content_hash: 'h', next_char: null, limitations: [] };
  return { status: 'unknown_tool', error: true };
};
const draft = JSON.stringify({ summary: 'S', findings: [{ claim: 'System 1 handles 42 rps', citations: [{ source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }] }], contradictions: [], gaps: [], uncertainty: 'u' });

async function runWith(env) {
  let body;
  const fetchImpl = async (_u, o) => {
    body = JSON.parse(o.body);
    if ('temperature' in body && body.reasoning_effort) return { ok: false, status: 400, json: async () => ({}) };   // what the real API does
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: draft } }] }) };
  };
  const jobs = createResearchJobs({ env, call, stateDir: tmp(), fetchImpl });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'reasoning model synthesis', budgets: { max_pages: 1 } }));
  const j = await jobs.wait(s.job_id); jobs.close();
  return { j, body };
}

test('reasoning model: no temperature is sent, larger token cap, synthesis succeeds', async () => {
  const { j, body } = await runWith({ ...base, PAGE_ANALYSIS_REASONING_EFFORT: 'high', PAGE_ANALYSIS_TOKEN_FIELD: 'max_completion_tokens' });
  assert.ok(!('temperature' in body));
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.max_completion_tokens, 16000);
  assert.equal(j.status, 'completed'); assert.equal(j.report.findings.length, 1);
  assert.ok(!j.warnings.some(w => w.startsWith('synthesis_failed')));
});

test('non-reasoning model keeps a low temperature and the 4,000-token cap', async () => {
  const { j, body } = await runWith(base);
  assert.equal(body.temperature, 0.1); assert.equal(body.max_tokens, 4000); assert.ok(!('reasoning_effort' in body));
  assert.equal(j.report.findings.length, 1);
});

test('RESEARCH_SYNTHESIS_REASONING_EFFORT overrides the provider effort for job synthesis only', () => {
  const p = synthesisPolicy({ ...base, PAGE_ANALYSIS_REASONING_EFFORT: 'high', RESEARCH_SYNTHESIS_REASONING_EFFORT: 'low' });
  assert.equal(p.reasoning, 'low');
  assert.equal(synthesisPolicy({ ...base, RESEARCH_SYNTHESIS_REASONING_EFFORT: 'bogus' }).reasoning, null);
  assert.equal(synthesisPolicy({ ...base, PAGE_ANALYSIS_REASONING_EFFORT: 'low', RESEARCH_SYNTHESIS_MAX_OUTPUT_TOKENS: '8000' }).maxOutputTokens, 8000);
  assert.equal(synthesisPolicy({ ...base, RESEARCH_SYNTHESIS_MAX_OUTPUT_TOKENS: '8000' }).maxOutputTokens, 4000);   // non-reasoning cap stays 4,000
});
