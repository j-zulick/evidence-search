// v0.8: raw-bytes WARC. The exact HTTP response is saved next to the cleaned text and both hashes are checked.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { extractPage } from '../vendor/page-analysis/src/reader.js';
import { readWarc } from '../src/citations/warc.mjs';
import { checkIntegrity } from '../src/citations/verify.mjs';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';
import { SqliteJobStore } from '../src/research-jobs/store.mjs';

const HTML = '<!doctype html><html><head><title>Spec</title><script>x()</script></head><body><main><p>Verifiers SHALL require passwords to be a minimum of fifteen characters in length.</p></main></body></html>';
const sha = b => createHash('sha256').update(b).digest('hex');

test('extractPage returns the exact bytes only when asked', () => {
  const response = { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', etag: '"abc"', 'set-cookie': 'secret=1' }, body: Buffer.from(HTML) };
  assert.equal(extractPage(response, 'https://a.example/').raw, undefined);
  const r = extractPage(response, 'https://a.example/', { includeRaw: true });
  assert.equal(r.raw.http_status, 200); assert.ok(r.raw.body.equals(Buffer.from(HTML)));
  assert.deepEqual(r.raw.headers, { 'content-type': 'text/html; charset=utf-8', etag: '"abc"' });   // allow-listed headers only: no cookies
  assert.ok(!r.text.includes('x()'));
});

function harness(env = {}) {
  const asked = [];
  const call = async (_c, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['q'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [{ url: 'https://pages.nist.gov/sp', title: 'T', engines: ['brave'] }] };
    if (tool === 'read_page') {
      asked.push(args);
      const r = extractPage({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'last-modified': 'Sat, 07 Nov 2026 10:00:00 GMT' }, body: Buffer.from(HTML) }, args.url, { includeRaw: args.include_raw });
      return { status: 'ok', final_url: args.url, title: r.title, text: r.text, coverage: r.coverage, content_hash: r.content_hash, next_char: null, limitations: [], ...(r.raw ? { raw: { http_status: r.raw.http_status, headers: r.raw.headers, body_base64: r.raw.body.toString('base64') } } : {}) };
    }
    return { status: 'unknown_tool', error: true };
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: 'S', findings: [{ claim: 'c', citations: [{ source_id: 'S1', quote: 'Verifiers SHALL require passwords to be a minimum of fifteen characters' }] }], contradictions: [], gaps: [], uncertainty: 'u', follow_up_queries: [] }) } }] }) });
  const stateDir = mkdtempSync(join(tmpdir(), 'rawwarc-'));
  const jobs = createResearchJobs({ env: { RESEARCH_WARC_MIN_FREE: '0', PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', ...env }, call, stateDir, fetchImpl });
  return { jobs, asked, stateDir };
}

test('research jobs store the raw response in the WARC and the hash in the evidence record', async () => {
  const h = harness();
  const s = await h.jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'NIST password length rules', depth: 1, budgets: { max_pages: 1 } }));
  await h.jobs.wait(s.job_id);
  assert.equal(h.asked[0].include_raw, true);
  h.jobs.close();
  const store = new SqliteJobStore(join(h.stateDir, 'research-jobs', 'jobs.db'));
  const rec = store.evidence(s.job_id).find(e => e.source_id === 'S1');
  assert.equal(rec.hashes.raw_file_sha256, sha(Buffer.from(HTML)));
  const warc = readFileSync(join(h.stateDir, 'research-jobs', 'warc', s.job_id, 'S1.warc.gz'));
  const types = readWarc(warc).map(r => r.headers['WARC-Type']);
  assert.deepEqual(types, ['warcinfo', 'response', 'conversion', 'metadata']);
  const resp = readWarc(warc).find(r => r.headers['WARC-Type'] === 'response');
  assert.match(resp.block.toString(), /^HTTP\/1\.1 200[\s\S]*last-modified: Sat, 07 Nov 2026/i);
  const integ = checkIntegrity(rec, { warc });
  assert.equal(integ.raw_ok, true); assert.equal(integ.warc_ok, true); assert.deepEqual(integ.problems, []);
});

test('RESEARCH_WARC=off: no raw bytes requested', async () => {
  const h = harness({ RESEARCH_WARC: 'off' });
  const s = await h.jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'NIST password length rules', depth: 1, budgets: { max_pages: 1 } }));
  await h.jobs.wait(s.job_id);
  assert.equal(h.asked[0].include_raw, undefined);
  h.jobs.close();
});
