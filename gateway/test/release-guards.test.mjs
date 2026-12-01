import test from 'node:test'; import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { GoogleDirectSearch, googleDirectPolicy } from '../src/google-direct.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const evidenceModule = new URL('../../scripts/release-evidence.mjs', import.meta.url);

test('release evidence: required after 0.21.0 for releases, never for pre-releases; every line must be filled', { skip: !existsSync(evidenceModule) && 'scripts/ is not in the gateway image' }, async () => {
  const { needsEvidence, checkEvidence } = await import(evidenceModule.href);
  assert.equal(needsEvidence('0.21.0'), false); assert.equal(needsEvidence('0.20.9'), false);
  assert.equal(needsEvidence('0.21.1'), true); assert.equal(needsEvidence('0.22.0'), true); assert.equal(needsEvidence('1.0.0'), true);
  assert.equal(needsEvidence('0.22.0-rc.1'), false);
  assert.match(checkEvidence('0.22.0', undefined)[0], /missing docs\/release-evidence\/0\.22\.0\.md/);
  const full = 'Milestone: own index\nBaseline: 0 YaCy results, Dec 2\nMeasured: 7 YaCy results on rc.1, Dec 3\nResult: better\n';
  assert.deepEqual(checkEvidence('0.22.0', full), []);
  assert.deepEqual(checkEvidence('0.22.0', full.replace('Result: better', 'Result:')), ['docs/release-evidence/0.22.0.md: "Result:" line is missing or empty']);
  assert.deepEqual(checkEvidence('0.22.0-rc.1', undefined), []);
});

test('Google calls from the server: at most RESEARCH_GOOGLE_DIRECT_HOURLY_LIMIT in any hour, kept across a restart', async () => {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'gh-')), 'google', 'direct.json');
  let t = 1e12, calls = 0;
  const policy = googleDirectPolicy({ RESEARCH_GOOGLE_DIRECT_HOURLY_LIMIT: '2', RESEARCH_GOOGLE_DIRECT_INTERVAL_MS: '5000' });
  const mk = () => new GoogleDirectSearch({ policy, now: () => t, stateFile: file,
    fetchImpl: async () => { calls++; return json(200, { status: 'ok', params_applied: true, results: [{ url: 'https://a.example.org/', title: 'A', snippet: 'a' }] }); } });
  const g = mk();
  assert.equal((await g.search({ query: 'one' })).status, 'ok'); t += 6000;
  assert.equal((await g.search({ query: 'two' })).status, 'ok'); t += 6000;
  const third = await g.search({ query: 'three' });
  assert.equal(third.status, 'rate_limited'); assert.equal(third.reason, 'hourly_limit'); assert.ok(third.retry_after_s > 3000);
  assert.equal(calls, 2, 'the third search never reached Google');
  assert.equal(g.waitMs(), Infinity);
  const restarted = mk();   // a redeploy reads the same state volume
  assert.equal((await restarted.search({ query: 'four' })).reason, 'hourly_limit');
  assert.equal(restarted.status().used_last_hour, 2); assert.equal(restarted.status().hourly_limit, 2);
  t += 3600000;
  assert.equal((await restarted.search({ query: 'five' })).status, 'ok', 'an hour later the budget is back');
  assert.throws(() => googleDirectPolicy({ RESEARCH_GOOGLE_DIRECT_HOURLY_LIMIT: '0' }), /invalid_google_direct_configuration/);
});
