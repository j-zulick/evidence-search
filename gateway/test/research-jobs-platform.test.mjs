// Runs inside the gateway image (needs the real platform/server modules).
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createPlatform, toolSchemas, descriptions } from '../src/platform.mjs';
import { loadClients } from '../src/server.mjs';

const JOB_TOOLS = ['research_start', 'research_progress', 'research_cancel', 'research_report', 'research_export'];
const fakeSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };

test('platform exposes the five job tools with descriptions; clients.json may grant them', () => {
  for (const t of JOB_TOOLS) { assert.ok(toolSchemas[t], t); assert.ok(descriptions[t], t); }
  const dir = mkdtempSync(join(tmpdir(), 'rjp-')), f = join(dir, 'clients.json');
  writeFileSync(f, JSON.stringify([{ id: 'claude-code', token_sha256: 'a'.repeat(64), tools: ['research_search', ...JOB_TOOLS] }]));
  assert.equal(loadClients(f)[0].tools.length, 6);
});

test('platform call routes job tools; status reports jobs; job ids are client-scoped', async () => {
  const p = createPlatform({ RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'rjp-')), RESEARCH_PLANNER_ENABLED: 'false' }, { searchService: fakeSearch });
  try {
    const s = await p.call('alpha', 'research_start', { objective: 'platform routing test', budgets: { max_seconds: 30, max_searches: 1, max_pages: 1 } });
    assert.equal(s.status, 'ok'); assert.match(s.job_id, /^rj_[a-f0-9]{24}$/);
    assert.equal((await p.call('beta', 'research_progress', { job_id: s.job_id })).status, 'job_not_found');
    const st = await p.call('alpha', 'research_status', {}); assert.equal(st.research_jobs.enabled, true); assert.equal(st.research_jobs.storage, 'local_sqlite');
    assert.equal((await p.call('alpha', 'research_progress', { job_id: 'nope' })).status, 'invalid_arguments');
    for (let i = 0; i < 200; i++) { const g = await p.call('alpha', 'research_progress', { job_id: s.job_id }); if (!['queued', 'running'].includes(g.state)) break; await new Promise(r => setTimeout(r, 20)); }
    const g = await p.call('alpha', 'research_progress', { job_id: s.job_id });
    assert.equal(g.state, 'failed'); assert.equal(g.stop_reason, 'no_readable_sources');   // fake search found nothing; planner disabled -> passthrough
  } finally { p.close(); }
});

test('jobs can be disabled by flag', async () => {
  const p = createPlatform({ RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'rjp-')), RESEARCH_JOBS_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false' }, { searchService: fakeSearch });
  try { assert.equal((await p.call('a', 'research_start', { objective: 'disabled test' })).status, 'jobs_disabled'); } finally { p.close(); }
});
