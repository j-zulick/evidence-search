// v1.1: MODEL_MODE=openrouter — config, status (no key), per-role models, fallbacks and attribution headers.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createPlatform } from '../src/platform.mjs';
import { applyModelMode, OPENROUTER_BASE_URL } from '../src/model-mode.mjs';
import { llmExtras, openRouterFallbacks } from '../src/llm-extras.mjs';
import { plannerPolicy, ResearchPlanner } from '../src/local-planner.mjs';
import { synthesisPolicy } from '../src/research-jobs/jobs.mjs';
import { loadConfig } from '../vendor/page-analysis/src/config.js';
import { Provider } from '../vendor/page-analysis/src/provider.js';

const KEY = 'sk-or-v1-should-never-leak';
const OR = { MODEL_MODE: 'openrouter', OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: 'vendor-a/model-large' };
const base = () => ({ RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'or-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false' });
const fakeSearch = { status: () => ({}), close() {} };

test('openrouter mode: routes every role to openrouter.ai, reports models and cost, never the key', async () => {
  const p = createPlatform({ ...base(), ...OR, OPENROUTER_SYNTHESIS_MODEL: 'vendor-b/reasoner', OPENROUTER_FALLBACK_MODELS: 'vendor-c/small, bad model!, vendor-d/mid' }, { searchService: fakeSearch });
  const s = await p.call('c1', 'research_status', {}); p.close();
  assert.equal(s.model_mode.mode, 'openrouter'); assert.equal(s.model_mode.endpoint_host, 'openrouter.ai'); assert.equal(s.model_mode.cost, 'metered');
  assert.deepEqual(s.model_mode.roles, { page_analysis: 'vendor-a/model-large', synthesis: 'vendor-b/reasoner', planner_fallback: 'vendor-a/model-large' });
  assert.deepEqual(s.model_mode.fallback_models, ['vendor-c/small', 'vendor-d/mid']);
  assert.ok(!JSON.stringify(s).includes(KEY));
});

test('openrouter mode refuses to start without a key or a valid model id (no silent fallback)', () => {
  assert.throws(() => applyModelMode({ MODEL_MODE: 'openrouter', OPENROUTER_MODEL: 'a/b' }), /openrouter_requires/);
  assert.throws(() => applyModelMode({ MODEL_MODE: 'openrouter', OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: 'has spaces' }), /openrouter_requires/);
  assert.throws(() => applyModelMode({ ...OR, OPENROUTER_PLANNER_MODEL: 'x y' }), /openrouter_invalid_OPENROUTER_PLANNER_MODEL/);
  assert.throws(() => createPlatform({ ...base(), MODEL_MODE: 'openrouter' }, { searchService: fakeSearch }), /openrouter_requires/);
});

test('openrouter mode drops a previously configured paid provider key', () => {
  const { env } = applyModelMode({ ...OR, PAGE_ANALYSIS_BASE_URL: 'https://paid.example/v1', PAGE_ANALYSIS_API_KEY: 'sk-other' });
  assert.equal(env.PAGE_ANALYSIS_BASE_URL, OPENROUTER_BASE_URL); assert.equal(env.PAGE_ANALYSIS_API_KEY, KEY);
});

test('llmExtras: headers + fallback list only for openrouter.ai', () => {
  const env = { OPENROUTER_APP_URL: 'https://example.org/evidence', OPENROUTER_APP_TITLE: 'Evidence Search☃', OPENROUTER_FALLBACK_MODELS: 'm/two,m/one,m/three,m/four' };
  assert.deepEqual(llmExtras('https://paid.example/v1', env, 'm/one'), { headers: {}, body: {} });
  const ex = llmExtras(OPENROUTER_BASE_URL, env, 'm/one');
  assert.deepEqual(ex.headers, { 'HTTP-Referer': 'https://example.org/evidence', 'X-Title': 'Evidence Search' });
  assert.deepEqual(ex.body, { models: ['m/one', 'm/two', 'm/three'] });
  assert.deepEqual(openRouterFallbacks({ OPENROUTER_FALLBACK_MODELS: 'a/b,a/c,a/d,a/e' }), ['a/b', 'a/c', 'a/d']);
  assert.deepEqual(llmExtras(OPENROUTER_BASE_URL, { OPENROUTER_APP_URL: 'http://insecure.example' }, 'm').headers, {});
});

test('per-role models reach the synthesis and planner requests, with extras', async () => {
  const { env } = applyModelMode({ ...OR, OPENROUTER_SYNTHESIS_MODEL: 'v/synth', OPENROUTER_PLANNER_MODEL: 'v/plan', OPENROUTER_APP_TITLE: 'ES', OPENROUTER_FALLBACK_MODELS: 'v/backup' });
  assert.equal(synthesisPolicy(env).model, 'v/synth');
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.startsWith('http://llm')) return new Response('down', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"queries":["q one"],"rationale":"r"}' } }] }), { status: 200 }); };
  const planner = new ResearchPlanner({ policy: plannerPolicy({ ...env, RESEARCH_PLANNER_URL: 'http://llm:8080/v1' }), fetchImpl });
  const r = await planner.plan('What changed in the standard?');
  assert.equal(r.planner, 'fallback_provider');
  const or = seen.find(x => x.url.startsWith(OPENROUTER_BASE_URL));
  assert.equal(or.body.model, 'v/plan'); assert.deepEqual(or.body.models, ['v/plan', 'v/backup']);
  assert.equal(or.headers['X-Title'], 'ES'); assert.equal(or.headers.authorization, 'Bearer ' + KEY);
  assert.ok(!seen[0].headers['X-Title'], 'local endpoint gets no OpenRouter headers');
});

test('page analysis provider sends OpenRouter extras', async () => {
  const { env } = applyModelMode({ ...OR, OPENROUTER_FALLBACK_MODELS: 'v/backup', OPENROUTER_APP_URL: 'https://example.org' });
  const config = loadConfig({ ...env, PAGE_ANALYSIS_DATA_DIR: mkdtempSync(join(tmpdir(), 'or-pa-')) });
  let sent;
  const provider = new Provider(config, { fetchImpl: async (url, init) => { sent = { url, init }; return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 }); } });
  try { await provider.complete({ final_url: 'https://example.org/', paragraphs: [{ id: 'p1', text: 'x' }] }, 'q', 'answer', 200, false); } catch {}
  assert.equal(sent.url, OPENROUTER_BASE_URL + '/chat/completions');
  assert.deepEqual(JSON.parse(sent.init.body).models, ['vendor-a/model-large', 'v/backup']);
  assert.equal(sent.init.headers['HTTP-Referer'], 'https://example.org');
});
