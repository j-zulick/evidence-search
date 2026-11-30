// Regressions found on the live deployment (Nov 8, 2026):
//  1. a small local model (Qwen3 1.7B) returned two JSON objects back to back -> the greedy parser failed (invalid_plan);
//  2. the paid fallback was a reasoning model, which rejects temperature != 1 and max_tokens (HTTP 400).
import test from 'node:test'; import assert from 'node:assert/strict';
import { plannerPolicy, parsePlan, ResearchPlanner } from '../src/local-planner.mjs';

test('parsePlan takes the first JSON object that has queries, ignoring a trailing second object and stray think tags', () => {
  const live = '</think>\n\n{"queries":["What did PEP 779 change?", "PEP 779 Python 3.14"]}\n\n{"rationale":"These cover it"}';
  assert.deepEqual(parsePlan(live).queries, ['What did PEP 779 change?', 'PEP 779 Python 3.14']);
  assert.deepEqual(parsePlan('{"note":1} then {"queries":["x {y} z"]}').queries, ['x {y} z']);
  assert.deepEqual(parsePlan('{"queries":["a \\"quoted\\" }"],"rationale":"r"}').queries, ['a "quoted" }']);
  assert.equal(parsePlan('{"queries":'), null);
  assert.equal(parsePlan('{"rationale":"only"}'), null);
});

test('reasoning fallback: no temperature, max_completion_tokens, low effort; local still gets temperature + max_tokens', async () => {
  const policy = plannerPolicy({ RESEARCH_PLANNER_URL: 'http://llm:8080/v1', PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'r',
    PAGE_ANALYSIS_API_KEY: 'sk-secret', PAGE_ANALYSIS_REASONING_EFFORT: 'high', PAGE_ANALYSIS_TOKEN_FIELD: 'max_completion_tokens' });
  const bodies = [];
  const p = new ResearchPlanner({ policy, fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body); bodies.push([u, b]);
    if (u.startsWith('http://llm:')) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'no json here' } }] }) };
    if ('temperature' in b || 'max_tokens' in b) return { ok: false, status: 400, json: async () => ({}) };   // what the real API does
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"queries":["q1","q2"]}' } }] }) };
  } });
  const r = await p.plan('question');
  assert.equal(r.planner, 'fallback_provider'); assert.deepEqual(r.queries, ['q1', 'q2']);
  const [, local] = bodies[0], [, fb] = bodies[1];
  assert.equal(local.temperature, 0.2); assert.equal(local.max_tokens, 400);
  assert.ok(!('temperature' in fb)); assert.ok(!('max_tokens' in fb));
  assert.equal(fb.max_completion_tokens, 2000); assert.equal(fb.reasoning_effort, 'low');
  assert.deepEqual(r.limitations, ['local_planner_unavailable:invalid_plan']);
});

test('non-reasoning fallback keeps the old request shape', () => {
  const policy = plannerPolicy({ PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm' });
  assert.equal(policy.fallback.reasoning, null); assert.equal(policy.fallback.tokenField, 'max_tokens');
});

test('an unreachable local planner is labelled unreachable, not TypeError (live run, 30 Nov 2026)', async () => {
  const policy = plannerPolicy({ RESEARCH_PLANNER_URL: 'http://llm:8080/v1', PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm' });
  const p = new ResearchPlanner({ policy, fetchImpl: async u => {
    if (u.startsWith('http://llm:')) throw new TypeError('fetch failed');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"queries":["q1"]}' } }] }) };
  } });
  const r = await p.plan('question');
  assert.equal(r.planner, 'fallback_provider');
  assert.deepEqual(r.limitations, ['local_planner_unavailable:unreachable']);
});
