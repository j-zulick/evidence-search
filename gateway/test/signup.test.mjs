import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SignupStore, signupPolicy, addInvite } from '../src/signup.mjs';
import { createHttpService } from '../src/server.mjs';
import { createPlatform } from '../src/platform.mjs';
import { PRESETS, apply } from '../bin/clients.mjs';
import { writeFileSync } from 'node:fs';

const tmp = t => { const d = mkdtempSync(join(tmpdir(), 'signup-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('policy: off by default; open sign-up can never grant research or all', () => {
  assert.equal(signupPolicy({}, PRESETS), null);
  assert.throws(() => signupPolicy({ RESEARCH_SIGNUP: 'open', RESEARCH_SIGNUP_PRESET: 'research' }, PRESETS), /simple_or_search/);
  assert.throws(() => signupPolicy({ RESEARCH_SIGNUP: 'open', RESEARCH_SIGNUP_PRESET: 'all' }, PRESETS), /simple_or_search/);
  assert.throws(() => signupPolicy({ RESEARCH_SIGNUP: 'maybe' }, PRESETS), /invalid_signup_mode/);
  assert.throws(() => signupPolicy({ RESEARCH_SIGNUP: 'open', RESEARCH_SIGNUP_MAX: '9999' }, PRESETS), /invalid_signup_limits/);
  assert.equal(signupPolicy({ RESEARCH_SIGNUP: 'invite', RESEARCH_SIGNUP_PRESET: 'research' }, PRESETS).preset, 'research', 'invite mode may grant research');
});

test('open sign-up: creates a hashed client, rejects bad and taken names, caps per IP and in total', t => {
  const dir = tmp(t);
  const policy = signupPolicy({ RESEARCH_SIGNUP: 'open', RESEARCH_STATE_DIR: dir, RESEARCH_SIGNUP_MAX: '2' }, PRESETS);
  const s = new SignupStore({ policy, presets: PRESETS, operatorIds: ['u-admin'], token: () => 'T'.repeat(43) });
  const r = s.signup({ name: 'Alice' }, '1.1.1.1');
  assert.equal(r.code, 201);
  assert.deepEqual({ id: r.payload.client_id, preset: r.payload.preset, limits: r.payload.limits }, { id: 'u-alice', preset: 'simple', limits: { per_day: 100 } });
  const saved = JSON.parse(readFileSync(join(dir, 'signup-clients.json'), 'utf8'));
  assert.equal(saved[0].token_sha256, createHash('sha256').update('T'.repeat(43)).digest('hex'));
  assert.doesNotMatch(JSON.stringify(saved), /TTTT/, 'token never stored');
  assert.equal(s.signup({ name: 'a' }, '1.1.1.1').code, 400);
  assert.equal(s.signup({ name: '../etc' }, '1.1.1.1').code, 400);
  assert.equal(s.signup({ name: 'alice' }, '1.1.1.1').code, 409);
  assert.equal(s.signup({ name: 'admin' }, '1.1.1.1').code, 409, 'operator ids reserved');
  assert.equal(s.signup({ name: 'bob' }, '2.2.2.2').code, 201);
  assert.equal(s.signup({ name: 'carol' }, '3.3.3.3').code, 503, 'RESEARCH_SIGNUP_MAX reached');
  for (let i = 0; i < 5; i++) s.signup({ name: 'x' }, '9.9.9.9');
  assert.equal(s.signup({ name: 'dave' }, '9.9.9.9').code, 429, '5 per IP per hour');
  const again = new SignupStore({ policy, presets: PRESETS });
  assert.equal(again.clients().length, 2, 'survives restart');
  assert.equal(again.revoke('u-alice').code, 200);
  assert.equal(again.revoke('u-alice').code, 404);
});

test('invite sign-up: code required, preset and limit from the invite, uses and expiry enforced', t => {
  const dir = tmp(t);
  let now = Date.parse('2026-11-18T00:00:00Z');
  const policy = signupPolicy({ RESEARCH_SIGNUP: 'invite', RESEARCH_STATE_DIR: dir }, PRESETS);
  const { invites, code } = addInvite([], { preset: 'research', perDay: 40, uses: 2, days: 1, now, code: 'invite-code-1' });
  writeFileSync(policy.invitesFile, JSON.stringify(invites));
  assert.doesNotMatch(JSON.stringify(invites), /invite-code-1/, 'invite stored hashed');
  const s = new SignupStore({ policy, presets: PRESETS, now: () => now });
  assert.equal(s.signup({ name: 'nocode' }, 'a').payload.error, 'invalid_invite');
  const r = s.signup({ name: 'first', invite: code }, 'b');
  assert.equal(r.code, 201);
  assert.equal(r.payload.preset, 'research');
  assert.deepEqual(r.payload.limits, { per_day: 40 });
  assert.equal(s.signup({ name: 'second', invite: code }, 'c').code, 201);
  assert.equal(s.signup({ name: 'third', invite: code }, 'd').payload.error, 'invite_used_up');
  const two = addInvite(JSON.parse(readFileSync(policy.invitesFile, 'utf8')), { now, code: 'late' });
  writeFileSync(policy.invitesFile, JSON.stringify(two.invites));
  now += 15 * 86_400_000;
  assert.equal(s.signup({ name: 'late', invite: 'late' }, 'e').payload.error, 'invite_expired');
});

test('clients.mjs invite prints the code once and stores only its hash', () => {
  const r = apply([], { cmd: 'invite', preset: 'search', perDay: 50, uses: 3, days: 7, toolLimits: {} });
  const code = /Code \(shown once\): (\S+)/.exec(r.output)[1];
  assert.equal(r.clients.length, 1);
  assert.equal(r.clients[0].code_sha256, createHash('sha256').update(code).digest('hex'));
  assert.deepEqual({ p: r.clients[0].preset, u: r.clients[0].max_uses, d: r.clients[0].per_day }, { p: 'search', u: 3, d: 50 });
  assert.throws(() => apply([], { cmd: 'invite', preset: 'nope', toolLimits: {} }), /unknown preset/);
});

test('HTTP: sign up, use the token at once without restart, then self-revoke', async t => {
  const dir = tmp(t);
  const noSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };
  const platform = createPlatform({ RESEARCH_STATE_DIR: dir, RESEARCH_JOBS_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false' }, { searchService: noSearch });
  const policy = signupPolicy({ RESEARCH_SIGNUP: 'open', RESEARCH_STATE_DIR: dir }, PRESETS);
  const signup = new SignupStore({ policy, presets: PRESETS, operatorIds: ['ops'] });
  const server = createHttpService({ clients: [{ id: 'ops', token_sha256: 'a'.repeat(64), tools: ['research_status'] }], platform, signup });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise(r => server.close(r)); platform.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, token, ct = 'application/json') => fetch(url + path, { method: 'POST', headers: { 'content-type': ct, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });

  assert.equal((await post('/v1/signup', { name: 'zed' }, null, 'text/plain')).status, 415);
  const res = await post('/v1/signup', { name: 'zed' });
  assert.equal(res.status, 201);
  const { token, tools } = await res.json();
  assert.deepEqual(tools, PRESETS.simple);
  const st = await post('/v1/call', { tool: 'status', arguments: {} }, token);
  assert.equal(st.status, 200, 'new client works immediately');
  assert.equal((await post('/v1/call', { tool: 'research_start', arguments: {} }, token)).status, 403, 'only the preset tools');
  assert.equal((await post('/v1/signup/revoke', {}, token)).status, 200);
  assert.equal((await post('/v1/call', { tool: 'status', arguments: {} }, token)).status, 401, 'revoked token refused');
  assert.ok(existsSync(join(dir, 'signup-clients.json')));
});

test('HTTP: sign-up route is absent when sign-up is off', async t => {
  const dir = tmp(t);
  const noSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };
  const platform = createPlatform({ RESEARCH_STATE_DIR: dir, RESEARCH_JOBS_ENABLED: 'false' }, { searchService: noSearch });
  const server = createHttpService({ clients: [{ id: 'ops', token_sha256: 'a'.repeat(64), tools: ['research_status'] }], platform });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise(r => server.close(r)); platform.close(); });
  const r = await fetch('http://127.0.0.1:' + server.address().port + '/v1/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"zed"}' });
  assert.equal(r.status, 401, 'falls through to auth: no sign-up surface');
});
