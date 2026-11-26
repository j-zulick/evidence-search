// v0.8 change tracking: page_changes compares a saved snapshot with the live page.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { diffText, paragraphs } from '../src/research-jobs/diff.mjs';
import { createResearchJobs, jobSchemas } from '../src/research-jobs/jobs.mjs';

test('diffText: reflow is not a change; edits are reported by paragraph', () => {
  assert.deepEqual(paragraphs('a  b\n\n\n c '), ['a b', 'c']);
  assert.equal(diffText('One.\n\nTwo  words.', 'One.\n\nTwo\twords.').status, 'unchanged');
  const d = diffText('Intro.\n\nMinimum is 8 characters.\n\nEnd.', 'Intro.\n\nMinimum is 15 characters.\n\nNew section.\n\nEnd.');
  assert.equal(d.status, 'changed'); assert.deepEqual(d.removed, ['Minimum is 8 characters.']); assert.deepEqual(d.added, ['Minimum is 15 characters.', 'New section.']);
  assert.deepEqual(d.counts, { before: 3, after: 4, added: 2, removed: 1, kept: 2 }); assert.equal(d.similarity, 0.571);
  const big = Array.from({ length: 2000 }, (_, i) => 'p' + i).join('\n\n');
  assert.equal(diffText(big, big + '\n\nextra').counts.added, 1);   // large pages fall back to set diff
});

function harness(live, first = 'Intro.\n\nThe limit is 8 characters in the current rules.\n\nEnd.', firstNext = null) {
  let reads = 0;
  const call = async (_c, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['q'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [{ url: 'https://a.example/doc', title: 'T', engines: ['brave'] }] };
    if (tool === 'read_page') { reads++; const t = reads === 1 ? first : live(); return typeof t === 'string' ? { status: 'ok', final_url: args.url, title: 'P', text: t, coverage: { mode: 'full_extracted_snapshot' }, content_hash: 'h', next_char: reads === 1 ? firstNext : null, limitations: [] } : t; }
    return { status: 'unknown_tool', error: true };
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: 'S', findings: [{ claim: 'c', citations: [{ source_id: 'S1', quote: 'The limit is 8 characters in the current rules' }] }], contradictions: [], gaps: [], uncertainty: 'u', follow_up_queries: [] }) } }] }) });
  return createResearchJobs({ env: { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', RESEARCH_WARC: 'off' }, call, stateDir: mkdtempSync(join(tmpdir(), 'chg-')), fetchImpl });
}
async function check(live, first, firstNext) {
  const jobs = harness(live, first, firstNext);
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'limit rules', depth: 1, budgets: { max_pages: 1 } }));
  await jobs.wait(s.job_id);
  const r = await jobs.handle('c1', 'page_changes', jobSchemas.page_changes.parse({ job_id: s.job_id, source_id: 'S1' }));
  const other = await jobs.handle('c2', 'page_changes', jobSchemas.page_changes.parse({ job_id: s.job_id, source_id: 'S1' }));
  const missing = await jobs.handle('c1', 'page_changes', jobSchemas.page_changes.parse({ job_id: s.job_id, source_id: 'S9' }));
  jobs.close(); return { r, other, missing };
}

test('page_changes: unchanged, changed, gone, and per-client isolation', async () => {
  const same = await check(() => 'Intro.\n\nThe limit is 8 characters in the current rules.\n\nEnd.');
  assert.equal(same.r.change, 'unchanged'); assert.equal(same.r.similarity, 1); assert.equal(same.r.live_sha256, same.r.saved_sha256);
  assert.equal(same.other.status, 'job_not_found'); assert.equal(same.missing.status, 'source_not_found');
  const edited = await check(() => 'Intro.\n\nThe limit is 15 characters in the current rules.\n\nEnd.');
  assert.equal(edited.r.change, 'changed'); assert.deepEqual(edited.r.removed, ['The limit is 8 characters in the current rules.']);
  const gone = await check(() => ({ status: 'page_http_error', error: true, coverage: { http_status: 404 } }));
  assert.equal(gone.r.change, 'page_gone');
  const blocked = await check(() => ({ status: 'blocked_url', error: true }));
  assert.equal(blocked.r.change, 'blocked_now');
});

test('page_changes: only 404/410 count as gone; a refused or failing source is not a removed page', async () => {
  const gone410 = await check(() => ({ status: 'page_http_error', error: true, http_status: 410 }));
  assert.deepEqual([gone410.r.change, gone410.r.http_status], ['page_gone', 410]);
  const refused = await check(() => ({ status: 'page_http_error', error: true, http_status: 403 }));
  assert.deepEqual([refused.r.change, refused.r.http_status], ['blocked_now', 403]);
  const limited = await check(() => ({ status: 'page_http_error', error: true, http_status: 429 }));
  assert.equal(limited.r.change, 'blocked_now');
  const down = await check(() => ({ status: 'page_http_error', error: true, http_status: 503 }));
  assert.deepEqual([down.r.change, down.r.http_status], ['unreachable_now', 503]);
  const unknown = await check(() => ({ status: 'page_http_error', error: true }));
  assert.equal(unknown.r.change, 'unreachable_now', 'no status code means no evidence the page is gone');
  assert.equal('http_status' in unknown.r, false);
});

test('page_changes on a truncated snapshot compares only the saved window', async () => {
  const first = 'Intro.\n\nThe limit is 8 characters in the current rules.\n\nPartial tail para';
  const r = await check(() => 'Intro.\n\nThe limit is 8 characters in the current rules.\n\nPartial tail paragraph now continues.\n\nNew later section.', first, 5000);
  assert.equal(r.r.change, 'unchanged');
  const e = await check(() => 'Intro.\n\nThe limit is 12 characters in the current rules.\n\nPartial tail paragraph.', first, 5000);
  assert.equal(e.r.change, 'changed');
});
