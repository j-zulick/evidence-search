import test from 'node:test'; import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { tavilySearch, toSearchArgs, tavilySchema } from '../src/tavily-compat.mjs';
import { createHttpService } from '../src/server.mjs';

const results = [
  { url: 'https://docs.python.org/3/whatsnew/3.14.html', title: 'What’s new', content: 'short', engines: ['brave'] },
  { url: 'https://spam.example/x', title: 'Spam', content: 'buy now', engines: ['bing'] },
  { url: 'https://peps.python.org/pep-0779/', title: 'PEP 779', content: 'Criteria for supported status', engines: ['brave', 'bing'], published_date: '2025-06-01' },
];
function fakePlatform() {
  const calls = [];
  return { calls, async call(client, tool, args) {
    calls.push({ client, tool, args });
    if (tool === 'research_search') return { status: 'ok', results };
    if (tool === 'search_and_read') return { status: 'ok', sources: results.slice(0, args.num_read).map(r => ({ url: r.url, status: 'ok', final_url: r.url, text: 'FULL TEXT of ' + r.url + ' '.repeat(10) })) };
    return { status: 'unknown_tool', error: true };
  } };
}
const ALL = ['research_search', 'search_and_read'];

test('maps Tavily options onto research_search (site: for one domain, news category, time ranges, over-fetch when filtering)', () => {
  const p = o => toSearchArgs(tavilySchema.parse({ query: 'python 3.14', ...o }));
  assert.deepEqual(p({}), { query: 'python 3.14', num_results: 5 });
  assert.deepEqual(p({ include_domains: ['python.org'], max_results: 4 }), { query: 'python 3.14 site:python.org', num_results: 8 });
  assert.equal(p({ topic: 'news' }).categories, 'news');
  assert.equal(p({ time_range: 'w' }).time_range, 'month');
  assert.equal(p({ days: 1 }).time_range, 'day');
  assert.equal(p({ days: 400 }).time_range, 'year');
});

test('returns the Tavily response shape; domain filters applied; answer/images honestly unsupported', async () => {
  const pf = fakePlatform();
  const r = await tavilySearch({ platform: pf, clientID: 'c', tools: ALL, body: { query: 'free threaded python', max_results: 5, exclude_domains: ['spam.example'], include_answer: true, include_images: true, country: 'us' } });
  assert.equal(r.code, 200);
  const b = r.payload;
  assert.deepEqual(Object.keys(b).slice(0, 7), ['query', 'follow_up_questions', 'answer', 'images', 'results', 'response_time', 'request_id']);
  assert.equal(b.answer, null); assert.deepEqual(b.images, []);
  assert.deepEqual(b.results.map(x => x.url), [results[0].url, results[2].url]);
  assert.ok(b.results[0].score > b.results[1].score && b.results[1].score > 0);
  assert.equal(b.results[0].raw_content, null); assert.equal(b.results[1].published_date, '2025-06-01');
  assert.ok(b.evidence_search.notes.includes('include_answer_not_supported_answer_is_null'));
  assert.equal(pf.calls.length, 1);
});

test('include_raw_content and advanced depth read the pages through search_and_read', async () => {
  const pf = fakePlatform();
  const r = await tavilySearch({ platform: pf, clientID: 'c', tools: ALL, body: { query: 'free threaded python', max_results: 2, include_raw_content: true, search_depth: 'advanced' } });
  assert.deepEqual(pf.calls.map(c => c.tool), ['research_search', 'search_and_read']);
  assert.equal(pf.calls[1].args.num_read, 2);
  assert.match(r.payload.results[0].raw_content, /^FULL TEXT of https:\/\/docs\.python\.org/);
  // advanced: a short search snippet is replaced by the start of the page text that was actually read
  assert.match(r.payload.results[0].content, /^FULL TEXT/);
  assert.match(r.payload.results[1].content, /^FULL TEXT of https:\/\/spam\.example/);
  const basic = await tavilySearch({ platform: fakePlatform(), clientID: 'c', tools: ALL, body: { query: 'free threaded python', max_results: 2 } });
  assert.equal(basic.payload.results[0].content, 'short');   // basic depth never reads pages
});

test('grants are enforced: no research_search -> 403; raw content without search_and_read is skipped with a note', async () => {
  assert.equal((await tavilySearch({ platform: fakePlatform(), clientID: 'c', tools: ['read_page'], body: { query: 'abc def' } })).code, 403);
  const pf = fakePlatform();
  const r = await tavilySearch({ platform: pf, clientID: 'c', tools: ['research_search'], body: { query: 'abc def', include_raw_content: true } });
  assert.equal(pf.calls.length, 1); assert.ok(r.payload.evidence_search.notes.includes('raw_content_requires_search_and_read_grant'));
  assert.equal((await tavilySearch({ platform: pf, clientID: 'c', tools: ALL, body: { query: 'x' } })).code, 400);
  assert.equal((await tavilySearch({ platform: pf, clientID: 'c', tools: ALL, body: { query: 'abc def', include_domains: ['../etc'] } })).code, 400);
});

test('HTTP: POST /search uses the same bearer auth, JSON requirement and per-client grants as /v1/call', async t => {
  const token = randomBytes(32).toString('hex');
  const clients = [{ id: 'agent', token_sha256: createHash('sha256').update(token).digest('hex'), tools: ['research_search'] }];
  const srv = createHttpService({ clients, platform: fakePlatform() });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}/search`;
  const post = (h, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  assert.equal((await post({}, { query: 'abc def' })).status, 401);
  assert.equal((await post({ authorization: 'Bearer ' + 'x'.repeat(64) }, { query: 'abc def' })).status, 401);
  const ok = await post({ authorization: 'Bearer ' + token }, { query: 'free threaded python', max_results: 2 });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).results.length, 2);
  assert.equal((await fetch(url, { method: 'GET', headers: { authorization: 'Bearer ' + token } })).status, 405);
});
