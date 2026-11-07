import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createPlatform } from '../src/platform.mjs';
const base = () => ({ RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'mm-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false',
  PAGE_ANALYSIS_BASE_URL: 'https://paid.example/v1', PAGE_ANALYSIS_MODEL: 'big', PAGE_ANALYSIS_API_KEY: 'sk-should-not-leak' });
const fakeSearch = { status: () => ({}), close() {} };
async function status(env) { const p = createPlatform(env, { searchService: fakeSearch }); const s = await p.call('c1', 'research_status', {}); p.close(); return s; }
test('MODEL_MODE unset: behaviour unchanged (paid provider as configured), reported as unset/metered', async () => {
  const s = await status(base());
  assert.equal(s.model, 'big'); assert.deepEqual(s.model_mode, { mode: 'unset', cost: 'metered' });
});
test('MODEL_MODE=local: page analysis + jobs use the local model; paid key never appears', async () => {
  const s = await status({ ...base(), MODEL_MODE: 'local', LOCAL_LLM_URL: 'http://10.0.0.2:8080/v1', LOCAL_LLM_MODEL: 'qwen' });
  assert.equal(s.model, 'qwen'); assert.equal(s.model_mode.mode, 'local'); assert.equal(s.model_mode.cost, 'free');
  assert.ok(!JSON.stringify(s).includes('sk-should-not-leak'));
  assert.deepEqual(s.research_jobs.model, s.model_mode);
});
test('MODEL_MODE invalid: platform refuses to start (no silent paid fallback)', () => {
  assert.throws(() => createPlatform({ ...base(), MODEL_MODE: 'cheap' }, { searchService: fakeSearch }), /invalid_model_mode/);
});
