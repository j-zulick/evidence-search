import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { inflateRawSync } from 'node:zlib';
import { createResearchJobs, ToolGate, AGENT_TOOLS, DEFAULT_BUDGETS, jobSchemas, parseDraft } from '../src/research-jobs/jobs.mjs';
import { SqliteJobStore } from '../src/research-jobs/store.mjs';
import { locate, validateCitations, buildEvidence, assertNoSecretFields } from '../src/research-jobs/evidence.mjs';
import { applyModelMode } from '../src/model-mode.mjs';
import { toMarkdown, toJSON, toDocx, reportHash, crc32, safeExportName } from '../src/research-jobs/export.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'rj-'));
const PAGE = n => `Intro for page ${n}.\n\nThe measured throughput of system ${n} was 42 requests per second under load.\n\nUnrelated closing text ${n}.`;
// Fake gateway: records every tool call; planner returns `queries`; search returns 8 results/query; read returns PAGE.
function fakeGateway({ queries = ['q1', 'q2'], readDelay = 0, hangReads = false } = {}) {
  const calls = [];
  const call = async (client, tool, args, signal) => {
    calls.push({ client, tool, args });
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries, limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: Array.from({ length: 8 }, (_, i) => ({ url: `https://ex${i}.example.com/${encodeURIComponent(args.query)}`, title: 'T' + i, engines: ['brave'] })) };
    if (tool === 'read_page') {
      if (hangReads) await new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(Error('aborted'), { name: 'AbortError' })), { once: true }));
      if (readDelay) await new Promise(r => setTimeout(r, readDelay));
      const n = calls.filter(c => c.tool === 'read_page').length;
      return { status: 'ok', final_url: args.url, title: 'Page ' + n, text: PAGE(n), coverage: { mode: 'full_extracted_snapshot', truncated: false }, content_hash: 'h' + n, next_char: null, limitations: [] };
    }
    return { status: 'unknown_tool', error: true };
  };
  return { call, calls };
}
const chat = content => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
const goodDraft = JSON.stringify({ summary: 'S', findings: [
  { claim: 'System 1 handles 42 rps', citations: [{ source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }] },
  { claim: 'Paraphrased claim', citations: [{ source_id: 'S1', quote: 'throughput of system one was forty-two rps' }] }],
  contradictions: [{ description: 'none really', source_ids: ['S1', 'S2'] }], gaps: ['g'], uncertainty: 'u' });
const env = { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', PAGE_ANALYSIS_API_KEY: 'sk-supersecret' };

test('schemas: defaults are the maxima; budgets can only be lowered; unknown keys rejected', () => {
  assert.deepEqual(DEFAULT_BUDGETS, { max_seconds: 300, max_searches: 30, max_pages: 20, max_chars_per_page: 8000 });
  assert.throws(() => jobSchemas.research_start.parse({ objective: 'hello world', budgets: { max_pages: 21 } }));
  assert.throws(() => jobSchemas.research_start.parse({ objective: 'hello world', budgets: { max_seconds: 301 } }));
  assert.throws(() => jobSchemas.research_start.parse({ objective: 'hello world', callback_url: 'http://x' }));
  assert.throws(() => jobSchemas.research_progress.parse({ job_id: '../etc/passwd' }));
  assert.equal(jobSchemas.research_start.parse({ objective: 'hello world' }).language, 'en');
});

test('restricted role: gate refuses every tool outside search/read/plan, including job tools (no delegation)', async () => {
  assert.deepEqual([...AGENT_TOOLS].sort(), ['plan_research', 'read_page', 'research_search']);
  const g = new ToolGate({ call: async () => ({}), clientID: 'c', budgets: DEFAULT_BUDGETS, usage: { searches: 0, pages: 0, model_calls: 0 }, signal: new AbortController().signal, deadline: Date.now() + 9e6, now: Date.now });
  for (const t of ['google_search', 'analyze_page', 'search_and_read', 'research_start', 'read_evidence']) await assert.rejects(g.use(t, {}), /tool_not_permitted/);
});

test('budgets: searches and pages are hard caps; search budget still reads found pages', async () => {
  const gw = fakeGateway({ queries: ['a', 'b', 'c', 'd', 'e'] });
  const jobs = createResearchJobs({ env: {}, call: gw.call, stateDir: tmp() });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'budget test', budgets: { max_searches: 3, max_pages: 4, max_chars_per_page: 500 } }));
  const j = await jobs.wait(s.job_id);
  assert.equal(gw.calls.filter(c => c.tool === 'research_search').length, 3);
  assert.equal(gw.calls.filter(c => c.tool === 'read_page').length, 4);
  assert.ok(gw.calls.every(c => c.tool !== 'read_page' || c.args.max_chars === 500));
  assert.equal(j.status, 'completed'); assert.equal(j.stop_reason, 'page_budget');
  assert.ok(j.report.sources.every(x => x.cleaned_utf8_sha256 && x.coverage === 'complete'));
  assert.ok(j.warnings.includes('synthesis_unavailable:no_provider'));
  jobs.close();
});

test('domain policy: allow/block filters candidates before any read', async () => {
  const gw = fakeGateway({ queries: ['x'] });
  const jobs = createResearchJobs({ env: {}, call: gw.call, stateDir: tmp() });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'domain test', allow_domains: ['example.com'], block_domains: ['ex3.example.com'] }));
  await jobs.wait(s.job_id);
  const urls = gw.calls.filter(c => c.tool === 'read_page').map(c => c.args.url);
  assert.equal(urls.length, 7); assert.ok(!urls.some(u => u.includes('ex3.'))); jobs.close();
});

test('synthesis: exact quotes kept with locators, paraphrase dropped, key never published, contradictions need 2 known sources', async () => {
  const gw = fakeGateway({ queries: ['x'] }); let auth;
  const jobs = createResearchJobs({ env, call: gw.call, stateDir: tmp(), fetchImpl: async (u, o) => { auth = o.headers.authorization; return chat(goodDraft); } });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'synth test', budgets: { max_pages: 3 } }));
  const j = await jobs.wait(s.job_id);
  assert.equal(auth, 'Bearer sk-supersecret');
  assert.equal(j.status, 'completed'); assert.equal(j.report.findings.length, 1);
  const c = j.report.findings[0].citations[0];
  assert.equal(c.semantic_support, 'unreviewed'); assert.deepEqual(c.locators.paragraph, [1, 2]);
  assert.equal(j.report.unsupported[0].claim, 'Paraphrased claim');
  assert.equal(j.report.rejected_citations[0].reason, 'quote_not_found_exactly');
  assert.equal(j.report.contradictions.length, 1);
  assert.ok(!JSON.stringify(j.report).includes('sk-supersecret'));
  const r = await jobs.handle('c1', 'research_report', { job_id: s.job_id }); assert.equal(r.report_sha256, reportHash(r.report));
  jobs.close();
});

test('locators: utf16 vs codepoint vs utf8 bytes differ for astral characters; no normalisation', () => {
  const text = 'A😀 b\n\nné quote here please';
  const l = locate(text, 'quote here');
  assert.deepEqual(l.utf16, [text.indexOf('quote'), text.indexOf('quote') + 10]);
  assert.equal(l.codepoint[0], l.utf16[0] - 1);       // emoji = 2 UTF-16 units, 1 codepoint
  assert.equal(l.utf8_byte[0], Buffer.byteLength(text.slice(0, l.utf16[0])));
  assert.deepEqual(l.paragraph, [1, 2]);
  assert.equal(locate(text, 'QUOTE here'), null); assert.equal(locate(text, 'quote  here'), null);
});

test('cancel during reading: requested -> acknowledged -> settled; no synthesis published', async () => {
  const gw = fakeGateway({ queries: ['x'], hangReads: true }); let synthCalls = 0;
  const jobs = createResearchJobs({ env, call: gw.call, stateDir: tmp(), fetchImpl: async () => { synthCalls++; return chat(goodDraft); } });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'cancel test' }));
  while (!gw.calls.some(c => c.tool === 'read_page')) await new Promise(r => setTimeout(r, 5));
  const c = await jobs.handle('c1', 'research_cancel', { job_id: s.job_id });
  assert.equal(c.cancel_state, 'requested');
  const j = await jobs.wait(s.job_id);
  assert.equal(j.status, 'cancelled'); assert.equal(j.cancel_state, 'settled'); assert.equal(synthCalls, 0);
  assert.deepEqual(jobs.store.events(j.id).map(e => e.kind).filter(k => k.startsWith('cancel')), ['cancel_requested', 'cancel_acknowledged', 'cancel_settled']);
  assert.equal(j.report.findings.length, 0); assert.equal(j.report.status, 'cancelled');
  const again = await jobs.handle('c1', 'research_cancel', { job_id: s.job_id }); assert.equal(again.cancel_state, 'settled');   // idempotent, no duplicate events
  assert.equal(jobs.store.events(j.id).filter(e => e.kind === 'cancel_settled').length, 1);
  jobs.close();
});

test('cancel during synthesis: late model answer is never published', async () => {
  const gw = fakeGateway({ queries: ['x'] }); let release;
  const gate = new Promise(r => { release = r; });
  const jobs = createResearchJobs({ env, call: gw.call, stateDir: tmp(), fetchImpl: async () => { await gate; return chat(goodDraft); } });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'late publish', budgets: { max_pages: 2 } }));
  while (gw.calls.filter(c => c.tool === 'read_page').length < 2) await new Promise(r => setTimeout(r, 5));
  await new Promise(r => setTimeout(r, 30));
  await jobs.handle('c1', 'research_cancel', { job_id: s.job_id }); release();
  const j = await jobs.wait(s.job_id);
  assert.equal(j.status, 'cancelled'); assert.equal(j.report.findings.length, 0); assert.equal(j.report.sources.length, 2);
  jobs.close();
});

test('cancel before start settles immediately', () => {
  const st = new SqliteJobStore(':memory:');
  const { job } = st.admit({ client: 'c', inputHash: 'h', input: { objective: 'x' }, budgets: DEFAULT_BUDGETS });
  const j = st.requestCancel(job.id); assert.equal(j.status, 'cancelled'); assert.equal(j.cancel_state, 'settled');
  assert.equal(st.start(job.id), false);
});

test('idempotency key: same input returns same job; different input conflicts', async () => {
  const gw = fakeGateway({ queries: ['x'] });
  const jobs = createResearchJobs({ env: {}, call: gw.call, stateDir: tmp() });
  const a = jobSchemas.research_start.parse({ objective: 'idem test', idempotency_key: 'key-12345' });
  const r1 = await jobs.handle('c1', 'research_start', a), r2 = await jobs.handle('c1', 'research_start', a);
  assert.equal(r1.job_id, r2.job_id); assert.equal(r2.created, false);
  await assert.rejects(jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'other objective', idempotency_key: 'key-12345' })), /idempotency_conflict/);
  const r3 = await jobs.handle('c2', 'research_start', a); assert.notEqual(r3.job_id, r1.job_id);   // keys are per client
  await jobs.wait(r1.job_id); await jobs.wait(r3.job_id); jobs.close();
});

test('admission: per-client and global backpressure; client isolation', async () => {
  const gw = fakeGateway({ queries: ['x'], hangReads: true });
  const jobs = createResearchJobs({ env: {}, call: gw.call, stateDir: tmp() });
  const p = o => jobSchemas.research_start.parse({ objective: o });
  const a = await jobs.handle('c1', 'research_start', p('job one')), b = await jobs.handle('c1', 'research_start', p('job two'));
  await assert.rejects(jobs.handle('c1', 'research_start', p('job three')), /backpressure/);
  const c = await jobs.handle('c2', 'research_start', p('job four'));
  await assert.rejects(jobs.handle('c3', 'research_start', p('job five')), /backpressure/);   // global 3
  assert.equal((await jobs.handle('c2', 'research_progress', { job_id: a.job_id })).status, 'job_not_found');
  assert.equal((await jobs.handle('c2', 'research_cancel', { job_id: a.job_id })).status, 'job_not_found');
  for (const [cl, id] of [['c1', a.job_id], ['c1', b.job_id], ['c2', c.job_id]]) await jobs.handle(cl, 'research_cancel', { job_id: id });
  for (const id of [a.job_id, b.job_id, c.job_id]) await jobs.wait(id);
  jobs.close();
});

test('progress: budget left, events paging, report not ready while running', async () => {
  const gw = fakeGateway({ queries: ['x'], hangReads: true });
  const jobs = createResearchJobs({ env: {}, call: gw.call, stateDir: tmp() });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'progress test', budgets: { max_searches: 5 } }));
  while (!gw.calls.some(c => c.tool === 'read_page')) await new Promise(r => setTimeout(r, 5));
  const p = await jobs.handle('c1', 'research_progress', { job_id: s.job_id });
  assert.equal(p.state, 'running'); assert.equal(p.budget_left.searches, 4); assert.equal(p.storage, 'local_sqlite');
  const last = p.events.at(-1).seq; assert.deepEqual((await jobs.handle('c1', 'research_progress', { job_id: s.job_id, after_seq: last })).events, []);
  assert.equal((await jobs.handle('c1', 'research_report', { job_id: s.job_id })).status, 'not_ready');
  await jobs.handle('c1', 'research_cancel', { job_id: s.job_id }); await jobs.wait(s.job_id); jobs.close();
});

test('restart recovery: running job of a previous process fails as interrupted; cancel-requested settles', () => {
  const dir = tmp(), path = join(dir, 'j.db');
  const a = new SqliteJobStore(path, { instance: 'old' });
  const j1 = a.admit({ client: 'c', inputHash: '1', input: {}, budgets: DEFAULT_BUDGETS }).job; a.start(j1.id);
  const j2 = a.admit({ client: 'c', inputHash: '2', input: {}, budgets: DEFAULT_BUDGETS }).job; a.start(j2.id); a.requestCancel(j2.id); a.close();
  const b = new SqliteJobStore(path, { instance: 'new' });
  assert.equal(b.recover(), 2);
  assert.equal(b.get(j1.id).stop_reason, 'interrupted_by_restart'); assert.equal(b.get(j2.id).cancel_state, 'settled');
  assert.equal(b.complete(j1.id, { status: 'completed', stopReason: 'x' }), false, 'no late publish after recovery');
});

test('exports: markdown/json/docx deterministic; tamper detected; docx is a valid zip with the content', async () => {
  const gw = fakeGateway({ queries: ['x'] });
  const fixed = Date.UTC(2026, 10, 7, 12);
  const jobs = createResearchJobs({ env, call: gw.call, stateDir: tmp(), now: () => fixed, fetchImpl: async () => chat(goodDraft) });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'Export <test> & "quotes"', budgets: { max_pages: 2 } }));
  await jobs.wait(s.job_id);
  const md = await jobs.handle('c1', 'research_export', { job_id: s.job_id, format: 'markdown' });
  assert.match(md.content, /> The measured throughput of system 1 was 42 requests per second/); assert.equal(md.filename, s.job_id + '.md');
  const js = await jobs.handle('c1', 'research_export', { job_id: s.job_id, format: 'json' });
  assert.equal(JSON.parse(js.content).report_sha256, js.report_sha256);
  const d1 = await jobs.handle('c1', 'research_export', { job_id: s.job_id, format: 'docx' }), d2 = await jobs.handle('c1', 'research_export', { job_id: s.job_id, format: 'docx' });
  assert.equal(d1.sha256, d2.sha256, 'deterministic');
  const buf = Buffer.from(d1.content, 'base64'); assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const entries = {}; let o = 0;
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const crc = buf.readUInt32LE(o + 14), cs = buf.readUInt32LE(o + 18), nl = buf.readUInt16LE(o + 26), name = buf.toString('utf8', o + 30, o + 30 + nl);
    const raw = inflateRawSync(buf.subarray(o + 30 + nl, o + 30 + nl + cs)); assert.equal(crc32(raw), crc, name); entries[name] = raw.toString('utf8'); o += 30 + nl + cs;
  }
  assert.ok(entries['word/document.xml'].includes('System 1 handles 42 rps'));
  assert.ok(entries['word/document.xml'].includes('Export &lt;test&gt; &amp; &quot;quotes&quot;'));
  assert.ok(entries['[Content_Types].xml'] && entries['word/_rels/document.xml.rels'].includes('TargetMode="External"'));
  jobs.store.db.prepare("UPDATE jobs SET report=replace(report,'42 rps','43 rps') WHERE id=?").run(s.job_id);
  await assert.rejects(jobs.handle('c1', 'research_export', { job_id: s.job_id, format: 'markdown' }), /report_tampered/);
  assert.throws(() => safeExportName('../../x', 'md')); assert.throws(() => safeExportName(s.job_id, 'sh'));
  jobs.close();
});

test('output contract: secret-like keys refused; draft parser tolerates think tags only', () => {
  assert.throws(() => assertNoSecretFields({ a: [{ api_key: 1 }] }), /secret_field/);
  for (const k of ['token', 'auth_token', 'access-token', 'password', 'client_secret', 'Authorization', 'cookie', 'apiKey']) assert.throws(() => assertNoSecretFields({ x: { [k]: 1 } }), /secret_field/, k);
  // token counts are not credentials: the model summary in every report carries them (MODEL_MODE set)
  assert.doesNotThrow(() => assertNoSecretFields({ model: { context_tokens: 32768, max_output_tokens: 4000 }, usage: { tokens: 10 } }));
  assert.doesNotThrow(() => assertNoSecretFields({ model: applyModelMode({ MODEL_MODE: 'local' }).summary }));
  assert.equal(parseDraft('<think>{"x":1}</think>{"summary":"ok"}').summary, 'ok'); assert.equal(parseDraft('nope'), null);
  const ev = [buildEvidence({ sourceId: 'S1', requestedUrl: 'https://a.example/', page: { status: 'ok', text: 'exact sentence that is long enough here', coverage: {} }, capturedAt: 't', maxChars: 100 })];
  const v = validateCitations({ findings: [{ claim: 'c', citations: [{ source_id: 'S9', quote: 'exact sentence that is long' }, { source_id: 'S1', quote: 'short' }] }] }, ev);
  assert.deepEqual(v.rejected_citations.map(r => r.reason), ['unknown_source', 'quote_too_short']); assert.equal(v.findings.length, 0);
  assert.equal(buildEvidence({ sourceId: 'S2', requestedUrl: 'u', page: { status: 'blocked_url' }, capturedAt: 't', maxChars: 1 }).coverage, 'blocked');
});

test('pages whose title shares no word with the query are not read; the skip is recorded', async () => {
  // Synthetic version of a live answer (30 Nov): an engine answered a five-word question with dictionary pages for one word.
  const reads = [];
  const call = async (client, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['what does the fx4 package include'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [
      { url: 'https://dictionary.example/does', title: 'DOES Definition & Meaning - Dictionary', engines: ['bing'] },
      { url: 'https://trucks.example.com/fx4-package', title: 'FX4 package: what it includes', engines: ['bing'] },
      { url: 'https://short.example/x', title: 'T1', engines: ['bing'] }] };
    if (tool === 'read_page') { reads.push(args.url); return { status: 'ok', final_url: args.url, title: 'P', text: PAGE(reads.length), coverage: { truncated: false }, content_hash: 'h' + reads.length, next_char: null, limitations: [] }; }
    return { status: 'unknown_tool', error: true };
  };
  const jobs = createResearchJobs({ env: {}, call, stateDir: tmp() });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'What does the FX4 package include?' }));
  const j = await jobs.wait(s.job_id);
  assert.deepEqual(reads.sort(), ['https://short.example/x', 'https://trucks.example.com/fx4-package'], 'a one-word title proves nothing, so it is still read');
  assert.ok(j.warnings.includes('skipped_off_topic:1'));
  const ev = await jobs.handle('c1', 'research_progress', { job_id: s.job_id });
  const skipped = (ev.events || []).map(e => e.data ?? e.payload ?? e.detail ?? e).find(d => d && d.reason === 'no_query_word_in_title_or_address');
  assert.ok(skipped, 'skip event recorded'); assert.equal(skipped.count, 1); assert.deepEqual(skipped.urls, ['https://dictionary.example/does']);
  jobs.close();
});

test('synthesis: a cut-off or non-JSON reply is retried once with a shorter-answer note (live: synthesis_failed:invalid_json)', async () => {
  const bodies = [];
  const cut = { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: goodDraft.slice(0, 60) } }] }) };
  let jobs = createResearchJobs({ env, call: fakeGateway({ queries: ['x'] }).call, stateDir: tmp(), fetchImpl: async (u, o) => { bodies.push(JSON.parse(o.body)); return bodies.length === 1 ? cut : chat(goodDraft); } });
  let s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'retry test', depth: 1, budgets: { max_pages: 3 } }));
  let j = await jobs.wait(s.job_id);
  assert.equal(bodies.length, 2); assert.equal(bodies[0].messages.length, 2); assert.equal(bodies[1].messages.length, 3);
  assert.match(bodies[1].messages[2].content, /ONLY the JSON object/);
  assert.equal(j.report.findings.length, 1); assert.equal(j.usage.model_calls, 3, 'the plan plus two write-up tries, all counted');
  assert.ok(j.warnings.includes('synthesis_retried:output_cut_off'), JSON.stringify(j.warnings));
  jobs.close();
  // still broken after the retry: reported as failed with the reason, after exactly two calls
  let n = 0;
  jobs = createResearchJobs({ env, call: fakeGateway({ queries: ['x'] }).call, stateDir: tmp(), fetchImpl: async () => { n++; return chat('Sorry, here is the answer in prose.'); } });
  s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'retry test 2', depth: 1, budgets: { max_pages: 3 } }));
  j = await jobs.wait(s.job_id);
  assert.equal(n, 2); assert.ok(j.warnings.includes('synthesis_failed:invalid_json')); assert.equal(j.report.findings.length, 0);
  jobs.close();
});
