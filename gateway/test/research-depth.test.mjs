// v0.5: configurable research depth (follow-up rounds driven by the draft's follow_up_queries).
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';

const env = { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', PAGE_ANALYSIS_API_KEY: 'sk-secret' };
const PAGE = n => `Intro ${n}.\n\nThe measured throughput of system ${n} was 42 requests per second under load.\n\nEnd.`;
function setup(followUps) {
  const searched = []; let reads = 0, synth = 0;
  const call = async (_c, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['first query'], limitations: [] };
    if (tool === 'research_search') { searched.push(args.query); return { status: 'ok', results: [{ url: `https://ex.example.com/${encodeURIComponent(args.query)}`, title: 'T', engines: ['brave'] }] }; }
    if (tool === 'read_page') { reads++; return { status: 'ok', final_url: args.url, title: 'P', text: PAGE(reads), coverage: { mode: 'full_extracted_snapshot', truncated: false }, content_hash: 'h' + reads, next_char: null, limitations: [] }; }
    return { status: 'unknown_tool', error: true };
  };
  const fetchImpl = async () => {
    const f = followUps[Math.min(synth, followUps.length - 1)]; synth++;
    const draft = { summary: 'S', findings: [{ claim: 'c', citations: [{ source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }] }], contradictions: [], gaps: [], uncertainty: 'u', follow_up_queries: f };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(draft) } }] }) };
  };
  const jobs = createResearchJobs({ env, call, stateDir: mkdtempSync(join(tmpdir(), 'depth-')), fetchImpl });
  return { jobs, searched, synthCount: () => synth };
}
async function runJob(jobs, extra) {
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'depth test objective', budgets: { max_pages: 10 }, ...extra }));
  const j = await jobs.wait(s.job_id);
  const p = await jobs.handle('c1', 'research_progress', jobSchemas.research_progress.parse({ job_id: s.job_id }));
  return { j, kinds: p.events.map(e => e.kind), follow: p.events.filter(e => e.kind === 'follow_up') };
}

test('depth defaults to 2 (one follow-up round, the previous behaviour)', async () => {
  assert.equal(jobSchemas.research_start.parse({ objective: 'hello world' }).depth, 2);
  assert.throws(() => jobSchemas.research_start.parse({ objective: 'hello world', depth: 4 }));
  const t = setup([['gap a'], ['gap b'], []]);
  const { follow } = await runJob(t.jobs);
  assert.equal(follow.length, 1); assert.deepEqual(t.searched, ['first query', 'gap a']); assert.equal(t.synthCount(), 2);
  t.jobs.close();
});

test('depth 1 never follows up; depth 3 runs two rounds with new queries only', async () => {
  const one = setup([['gap a']]);
  assert.equal((await runJob(one.jobs, { depth: 1 })).follow.length, 0); assert.equal(one.synthCount(), 1); one.jobs.close();
  const three = setup([['gap a'], ['gap b', 'GAP A'], ['gap c']]);
  const r = await runJob(three.jobs, { depth: 3 });
  assert.deepEqual(r.follow.map(e => e.data.round), [2, 3]);
  assert.deepEqual(three.searched, ['first query', 'gap a', 'gap b']);   // 'GAP A' was already asked
  assert.equal(r.j.status, 'completed'); three.jobs.close();
});

test('stops early when the draft only repeats earlier queries', async () => {
  const t = setup([['first query'], ['x']]);
  const r = await runJob(t.jobs, { depth: 3 });
  assert.equal(r.follow.length, 0); assert.deepEqual(t.searched, ['first query']); t.jobs.close();
});
