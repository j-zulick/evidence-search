import test from 'node:test'; import assert from 'node:assert/strict';
import { z } from 'zod';
import { simpleSchemas, createSimpleTools, wilson, lookStats } from '../src/simple-tools.mjs';
import { SerpStore } from '../src/search/store.mjs';

const S = simpleSchemas(z);
const res = (urls) => urls.map((u, i) => ({ url: u, url_key: u.replace(/^https?:\/\//, ''), title: u, fused_rank: i + 1 }));

test('wilson interval', () => {
  assert.deepEqual(wilson(3, 5), [0.231, 0.882]);
  assert.deepEqual(wilson(0, 3), [0, 0.562]);
  assert.equal(wilson(0, 0), null);
});

test('serp capture with looks: every look saved, AI Overview presence as a rate, rank spread per page', async () => {
  const store = new SerpStore({ file: ':memory:' });
  const looks = [
    { results: res(['https://a.example/1', 'https://b.example/2', 'https://c.example/3']), left_out: { ai_overview: 1 } },
    { results: res(['https://b.example/2', 'https://a.example/1', 'https://d.example/4']), left_out: { ai_overview: 0 } },
    { results: res(['https://a.example/1', 'https://b.example/2', 'https://c.example/3']), left_out: { ai_overview: 1 } },
  ];
  let i = 0;
  const registry = { search: async (q) => ({ status: 'ok', query: q.query, request: { engines: ['google'], device: q.device, session: q.session, location: null, language: 'en' }, engines: ['google'], coverage: null, fetched_at: new Date().toISOString(), ...looks[i++] }) };
  const tools = createSimpleTools({ call: async () => ({}), registry, store: () => store, sleep: async () => {} });
  const r = await tools.handle('c1', 'serp', S.serp.parse({ query: 'acme roadster', action: 'capture', devices: ['desktop'], sessions: ['signed_out'], looks: 3 }));
  assert.equal(r.status, 'ok');
  assert.equal(r.looks.completed, 3);
  assert.equal(r.looks.search_ids.length, 3);
  assert.deepEqual(r.looks.ai_overview, { shown: 2, of: 3, rate: 0.667, interval_95: wilson(2, 3) });
  assert.equal(r.looks.in_every_look, 2, 'a.example and b.example were in all three');
  const a = r.looks.pages.find(p => p.url === 'https://a.example/1');
  assert.deepEqual([a.best, a.worst, a.ranks], [1, 2, [1, 2, 1]]);
  assert.equal(store.history('c1', { query: 'acme roadster', limit: 10 }).length, 3);
  assert.equal(lookStats([{ status: 'search_failed' }]).completed, 0);
  assert.throws(() => S.serp.parse({ query: 'q', action: 'capture', looks: 6 }), 'at most five looks');
});
