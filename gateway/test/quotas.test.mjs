import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { QuotaStore, validateLimits } from '../src/quotas.mjs';
import { createHttpService, loadClients } from '../src/server.mjs';
import { apply, parseArgs, PRESETS } from '../bin/clients.mjs';
import { toolSchemas } from '../src/platform.mjs';

const TOKEN = 'a'.repeat(43), TOKEN2 = 'b'.repeat(43);
const sha = t => createHash('sha256').update(t).digest('hex');

test('validateLimits: shape, integers, known tools only', () => {
  const tools = Object.keys(toolSchemas);
  assert.ok(validateLimits(undefined, tools));
  assert.ok(validateLimits({ per_day: 10, per_minute: 5, tools: { google_search: 2 } }, tools));
  assert.ok(!validateLimits({ per_day: -1 }, tools));
  assert.ok(!validateLimits({ per_day: 1.5 }, tools));
  assert.ok(!validateLimits({ tools: { nope: 1 } }, tools));
  assert.ok(!validateLimits({ extra: 1 }, tools));
});

test('QuotaStore: total and per-tool daily limits, default limit, reset at UTC midnight, survives restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'q-')); let t = Date.UTC(2026, 10, 13, 23, 59, 0);
  try {
    const file = join(dir, 'quotas.json');
    const q = new QuotaStore({ file, defaultPerDay: 3, now: () => t });
    const alice = { id: 'alice', limits: { tools: { google_search: 1 } } };
    assert.equal(q.take(alice, 'google_search'), null);
    assert.deepEqual(q.take(alice, 'google_search'), { error: 'quota_exceeded', scope: 'daily_tool', tool: 'google_search', limit: 1, used: 1, resets_at: '2026-11-14T00:00:00.000Z' });
    assert.equal(q.take(alice, 'research_search'), null); assert.equal(q.take(alice, 'research_search'), null);
    assert.equal(q.take(alice, 'research_search').scope, 'daily_total', 'default per_day 3 applies');
    assert.equal(q.retryAfterS(), 60);
    q.flush();
    const q2 = new QuotaStore({ file, defaultPerDay: 3, now: () => t });
    assert.equal(q2.usage(alice).used.total, 3, 'restart keeps the day\'s counts');
    t += 120000;   // next UTC day
    assert.equal(q2.take(alice, 'google_search'), null);
    assert.equal(q2.usage({ id: 'bob' }).used.total, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function serve(clients, quotas) {
  const calls = [];
  const platform = { async call(id, tool, args) { calls.push([id, tool]); return { status: 'ok', tool }; }, mcp() { throw Error('unused'); } };
  const srv = createHttpService({ clients, platform, quotas });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (path, token, body) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', host: 'localhost' }, body: JSON.stringify(body) });
  return { srv, calls, post, get: (path, token) => fetch(base + path, { headers: { authorization: 'Bearer ' + token } }) };
}

test('HTTP: per-client daily limits answer 429 with Retry-After and a clear body; other clients unaffected; /v1/usage', async () => {
  const clients = [
    { id: 'demo', token_sha256: sha(TOKEN), tools: ['research_search', 'google_search'], limits: { per_day: 2, tools: { google_search: 1 } } },
    { id: 'owner', token_sha256: sha(TOKEN2), tools: ['research_search', 'google_search'] },
  ];
  const { srv, calls, post, get } = await serve(clients, new QuotaStore());
  try {
    assert.equal((await post('/v1/call', TOKEN, { tool: 'google_search', arguments: {} })).status, 200);
    const r2 = await post('/v1/call', TOKEN, { tool: 'google_search', arguments: {} });
    assert.equal(r2.status, 429); assert.ok(Number(r2.headers.get('retry-after')) > 0);
    assert.equal((await r2.json()).scope, 'daily_tool');
    assert.equal((await post('/v1/call', TOKEN, { tool: 'research_search', arguments: {} })).status, 200);
    const r4 = await post('/v1/call', TOKEN, { tool: 'research_search', arguments: {} });
    assert.equal(r4.status, 429); assert.equal((await r4.json()).scope, 'daily_total');
    for (let i = 0; i < 3; i++) assert.equal((await post('/v1/call', TOKEN2, { tool: 'google_search', arguments: {} })).status, 200);
    const u = await (await get('/v1/usage', TOKEN)).json();
    assert.deepEqual([u.client, u.used.total, u.limits.per_day, u.used.tools.google_search], ['demo', 2, 2, 1]);
    assert.equal(calls.filter(c => c[0] === 'demo').length, 2, 'refused calls never reach the platform');
    assert.equal((await post('/search', TOKEN, { query: 'x' })).status, 429, 'Tavily /search counts against the same daily total');
  } finally { srv.close(); }
});

test('HTTP: per-client per_minute overrides the default rate window', async () => {
  const clients = [{ id: 'slow', token_sha256: sha(TOKEN), tools: ['research_search'], limits: { per_minute: 2 } }];
  const { srv, post } = await serve(clients, new QuotaStore());
  try {
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await post('/v1/call', TOKEN, { tool: 'research_search', arguments: {} })).status);
    assert.deepEqual(codes, [200, 200, 429]);
  } finally { srv.close(); }
});

test('clients admin: add with preset and limits prints the token once and stores only its hash; limits; revoke; validation', () => {
  const o = parseArgs(['add', 'alice', '--preset', 'search', '--per-day', '300', '--tool-limit', 'google_search=40']);
  const { clients, output } = apply([], o, { token: TOKEN });
  assert.equal(clients[0].token_sha256, sha(TOKEN)); assert.ok(!JSON.stringify(clients).includes(TOKEN)); assert.ok(output.includes(TOKEN));
  assert.deepEqual(clients[0].tools, PRESETS.search); assert.deepEqual(clients[0].limits, { per_day: 300, tools: { google_search: 40 } });
  const l = apply(clients, parseArgs(['limits', 'alice', '--per-minute', '10', '--tool-limit', 'research_start=5']));
  assert.deepEqual(l.clients[0].limits, { per_day: 300, tools: { google_search: 40, research_start: 5 }, per_minute: 10 });
  assert.throws(() => apply(clients, parseArgs(['add', 'alice'])), /exists/);
  assert.throws(() => apply([], parseArgs(['add', 'Bad Id'])), /client id/);
  assert.throws(() => apply([], parseArgs(['add', 'x', '--tool-limit', 'nope=1'])), /invalid limits/);
  assert.equal(apply(clients, parseArgs(['revoke', 'alice'])).clients.length, 0);
  assert.ok(PRESETS.search.every(t => Object.hasOwn(toolSchemas, t)) && PRESETS.research.every(t => Object.hasOwn(toolSchemas, t)));
});

test('loadClients accepts up to 500 clients with limits and rejects bad limits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lc-'));
  try {
    const { writeFileSync } = await import('node:fs');
    const many = Array.from({ length: 40 }, (_, i) => ({ id: 'u' + i, token_sha256: sha('t' + i), tools: ['research_search'], limits: { per_day: 10 } }));
    writeFileSync(join(dir, 'c.json'), JSON.stringify(many)); assert.equal(loadClients(join(dir, 'c.json')).length, 40);
    writeFileSync(join(dir, 'bad.json'), JSON.stringify([{ id: 'a', token_sha256: sha('a'), tools: ['research_search'], limits: { per_day: 'lots' } }]));
    assert.throws(() => loadClients(join(dir, 'bad.json')), /invalid_clients/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
