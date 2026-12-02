// Answer engines: OpenRouter (ChatGPT, Perplexity, Gemini) with a daily dollar cap, Google AI Mode (browser route and
// imported pages), citation checks against the real page, the serp tool's answers action and the GEO report.
// Fictional brands and synthetic pages only.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { answerEnginePolicy, OpenRouterAnswerEngines, parseCompletion, claimFor, claimBefore, DAILY_USD_CEILING, OPENROUTER_CHAT_URL } from '../src/answers/openrouter-engines.mjs';
import { parseAiMode, isAiModePage } from '../src/answers/ai-mode.mjs';
import { checkCitations, excerptOnPage } from '../src/answers/check.mjs';
import { AnswerEngines, targetIn, answerClients } from '../src/answers/answers.mjs';
import { GoogleDirectSearch, googleDirectPolicy } from '../src/google-direct.mjs';
import { SerpStore } from '../src/search/store.mjs';
import { GeoTracker } from '../src/geo-tracker.mjs';
import { createPlatform, toolSchemas } from '../src/platform.mjs';

const KEY = 'sk-or-v1-answer-engines-never-leak';
const AIM = readFileSync(new URL('./fixtures/answers/ai-mode-synthetic.html', import.meta.url), 'utf8');
const tmp = () => mkdtempSync(join(tmpdir(), 'ans-'));

const ANSWER = 'Bright Kettle holds water at a set temperature for an hour. SteamCo spouts pour more slowly. Prices vary.';
const completion = (cost = 0.0123) => ({ model: 'openai/gpt-5-mini', usage: { cost, server_tool_use_details: { web_search_requests: 1 } },
  choices: [{ message: { content: ANSWER, annotations: [
    { type: 'url_citation', url_citation: { url: 'https://brightkettle.example/hold-mode', title: 'Hold mode', content: 'keep the water at the chosen temperature for up to sixty minutes', start_index: 0, end_index: 58 } },
    { type: 'url_citation', url_citation: { url: 'https://steamco.example/spout-design', title: 'Spout design', start_index: 60, end_index: 92 } },
    { type: 'url_citation', url_citation: { url: 'https://brightkettle.example/hold-mode', start_index: 0, end_index: 20 } },
    { type: 'file_citation', file_citation: {} }] } }] });
const okFetch = (calls, body = completion()) => async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); return new Response(JSON.stringify(body), { status: 200 }); };

test('parseCompletion: url_citation annotations become citations with the sentence each one covers', () => {
  const p = parseCompletion(completion());
  assert.equal(p.answer, ANSWER); assert.equal(p.cost_usd, 0.0123); assert.equal(p.web_search_requests, 1);
  assert.equal(p.citations.length, 2, 'one citation per URL; other annotation types ignored');
  assert.deepEqual(p.citations[0].claims, ['Bright Kettle holds water at a set temperature for an hour.']);
  assert.equal(p.citations[0].excerpt, 'keep the water at the chosen temperature for up to sixty minutes');
  assert.deepEqual(p.citations[1].claims, ['SteamCo spouts pour more slowly.']);
  // Perplexity-style top-level citations, no spans
  const q = parseCompletion({ choices: [{ message: { content: 'x' } }], citations: ['https://a.example/1', 'ftp://bad', 'https://a.example/1'] });
  assert.deepEqual(q.citations.map(c => c.url), ['https://a.example/1']); assert.equal(q.cost_usd, null);
  assert.equal(claimFor('One. Two [link](https://x.example) here [3]. Three.', 5, 20), 'Two link here.');
  // live shape (rc.1, Perplexity): annotations without spans, claims marked [n] after the sentence
  const px = parseCompletion({ choices: [{ message: { content: 'Bright Kettle keeps water hot for an hour.[1][3]\n- SteamCo spouts pour slowly.[2]\nNo source here.', annotations: [
    { type: 'url_citation', url_citation: { url: 'https://brightkettle.example/a', title: 'A', start_index: 0, end_index: 0 } },
    { type: 'url_citation', url_citation: { url: 'https://steamco.example/b', title: 'B' } },
    { type: 'url_citation', url_citation: { url: 'https://brightkettle.example/a', title: 'A again' } }] } }] });
  assert.deepEqual(px.citations.map(c => [c.url, c.claims]), [['https://brightkettle.example/a', ['Bright Kettle keeps water hot for an hour.']], ['https://steamco.example/b', ['- SteamCo spouts pour slowly.'.replace(/^- /, '')]]]);
  assert.equal(claimFor('short', 0, 3), null);
  // live shape (rc.2, Perplexity): decimals inside sentences, closing quotes before markers, markers out of order
  const live = 'Yes. **Kettle 3.14 is officially supported**: the notes say it is \u201cno longer experimental.\u201d[1][3]\n\nDetails:\n\n- It is **optional**, not the default.[1]\n- Support was **introduced in 2.13** and then **improved in 3.14**.[1][2]\n- Docs also note that **3.14 adds first-class support** for timers.[3][1]';
  const lp = parseCompletion({ choices: [{ message: { content: live, annotations: ['a', 'b', 'c'].map(x => ({ type: 'url_citation', url_citation: { url: `https://docs.example/${x}`, title: x } })) } }] });
  assert.deepEqual(lp.citations.map(c => c.claims), [
    ['Kettle 3.14 is officially supported: the notes say it is \u201cno longer experimental.\u201d', 'It is optional, not the default.', 'Support was introduced in 2.13 and then improved in 3.14.', 'Docs also note that 3.14 adds first-class support for timers.'],
    ['Support was introduced in 2.13 and then improved in 3.14.'],
    ['Kettle 3.14 is officially supported: the notes say it is \u201cno longer experimental.\u201d', 'Docs also note that 3.14 adds first-class support for timers.']]);
  assert.equal(claimFor('Version 3.14 shipped. It is stable now.', 2, 6), 'Version 3.14 shipped.', 'a decimal point is not a sentence end');
  assert.equal(claimBefore('x', 0), null);
});

test('policy: $2/day is a ceiling in code; Gemini never uses Google grounding; off without a key', () => {
  assert.equal(answerEnginePolicy({}), null);
  assert.equal(answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_ENGINES_ENABLED: 'false' }), null);
  const p = answerEnginePolicy({ OPENROUTER_API_KEY: KEY });
  assert.equal(p.dailyUsd, DAILY_USD_CEILING); assert.equal(DAILY_USD_CEILING, 2);
  assert.equal(p.engines.gemini.search, 'exa'); assert.equal(p.engines.chatgpt.search, 'native'); assert.equal(p.engines.perplexity.search, 'built_in');
  assert.equal(answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_ENGINES_DAILY_USD: '0.5' }).dailyUsd, 0.5);
  assert.throws(() => answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_ENGINES_DAILY_USD: '5' }), /invalid_answer_engines_configuration/);
  assert.throws(() => answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_GEMINI_SEARCH: 'native' }), /invalid_answer_engines_configuration/);
  assert.throws(() => answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_MODEL_CHATGPT: 'not a model' }), /invalid_answer_engines_configuration/);
});

test('ask: request shape per engine, reported cost charged, key never in the result', async () => {
  const calls = [];
  const e = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY }), fetchImpl: okFetch(calls) });
  const r = await e.ask({ engine: 'chatgpt', question: 'best gooseneck kettle' });
  assert.equal(r.status, 'ok'); assert.equal(r.citations.length, 2); assert.equal(r.cost_usd, 0.0123); assert.equal(r.cost_reported, true);
  assert.equal(calls[0].url, OPENROUTER_CHAT_URL); assert.equal(calls[0].headers.authorization, 'Bearer ' + KEY);
  assert.deepEqual(calls[0].body.tools, [{ type: 'openrouter:web_search', parameters: { engine: 'native', max_results: 5 } }]);
  assert.deepEqual(calls[0].body.usage, { include: true }); assert.equal(calls[0].body.max_tokens, 1500);
  assert.deepEqual(calls[0].body.reasoning, { effort: 'low', exclude: true }, 'reasoning kept short and out of the answer');
  await e.ask({ engine: 'gemini', question: 'q' }); assert.equal(calls[1].body.tools[0].parameters.engine, 'exa');
  await e.ask({ engine: 'perplexity', question: 'q' }); assert.equal(calls[2].body.tools, undefined, 'Perplexity searches on its own'); assert.equal(calls[2].body.reasoning, undefined);
  const err = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY }), fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Key limit exceeded for sk-or-v1-abcdefghijklmnop. Raise it in settings.' } }), { status: 402 }) });
  const r402 = await err.ask({ engine: 'gemini', question: 'q' });
  assert.equal(r402.status, 'answer_credits_exhausted'); assert.equal(r402.reason, 'Key limit exceeded for [key]. Raise it in settings.');
  const empty = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY }), fetchImpl: async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { cost: 0.02 } })) });
  const re = await empty.ask({ engine: 'chatgpt', question: 'q' }); assert.equal(re.status, 'empty_answer'); assert.equal(re.reason, 'finish_reason:length');
  assert.equal(e.budget().spent_usd_today, 0.0369); assert.equal(e.budget().calls_today, 3);
  assert.ok(!JSON.stringify(r).includes(KEY));
  assert.equal((await e.ask({ engine: 'bing', question: 'q' })).status, 'unknown_engine');
});

test('budget: refuses before the cap, keeps the reserve when no cost is reported, survives a restart, resets daily', async () => {
  const dir = tmp(), stateFile = join(dir, 'b.json');
  let t = Date.parse('2026-12-02T10:00:00Z');
  const policy = answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_ENGINES_DAILY_USD: '0.12', RESEARCH_ANSWER_ENGINES_RESERVE_USD: '0.05' });
  const calls = [];
  const noCost = { choices: [{ message: { content: 'An answer.' } }] };
  const a = new OpenRouterAnswerEngines({ policy, fetchImpl: okFetch(calls, noCost), now: () => t, stateFile });
  assert.equal((await a.ask({ engine: 'chatgpt', question: 'q' })).status, 'ok');
  assert.equal((await a.ask({ engine: 'chatgpt', question: 'q' })).status, 'ok');
  const refused = await a.ask({ engine: 'chatgpt', question: 'q' });
  assert.equal(refused.status, 'answer_budget_exhausted'); assert.equal(calls.length, 2, 'no request once the next reserve would pass the cap');
  assert.equal(refused.budget.spent_usd_today, 0.1);
  const b = new OpenRouterAnswerEngines({ policy, fetchImpl: okFetch(calls, noCost), now: () => t, stateFile });
  assert.equal((await b.ask({ engine: 'gemini', question: 'q' })).status, 'answer_budget_exhausted', 'a restart does not re-arm the budget');
  t += 86400000;
  assert.equal((await b.ask({ engine: 'gemini', question: 'q' })).status, 'ok', 'a new UTC day starts at zero');
  // a failed call keeps its reserve charged
  const c = new OpenRouterAnswerEngines({ policy, fetchImpl: async () => new Response('{}', { status: 502 }), now: () => t });
  assert.equal((await c.ask({ engine: 'chatgpt', question: 'q' })).status, 'answer_failed'); assert.equal(c.budget().spent_usd_today, 0.05);
  const d = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY, RESEARCH_ANSWER_ENGINES_DAILY_CALLS: '1' }), fetchImpl: okFetch([]), now: () => t });
  await d.ask({ engine: 'chatgpt', question: 'q' }); assert.equal((await d.ask({ engine: 'chatgpt', question: 'q' })).status, 'answer_budget_exhausted', 'daily call limit');
});

test('parseAiMode: answer text and sources from the page structure; the threads panel is never read', () => {
  assert.ok(isAiModePage(AIM)); assert.ok(!isAiModePage('<html><div id="search"></div></html>'));
  const p = parseAiMode(AIM);
  assert.equal(p.status, 'ok');
  assert.match(p.answer, /^Most pour-over guides recommend water between 90 and 96 degrees Celsius, which is why/);
  assert.doesNotMatch(p.answer, /Highlight|AI Mode reply|Private earlier thread|\+1|Brew Guide/);
  assert.ok(!JSON.stringify(p).includes('private-history.example'));
  const by = Object.fromEntries(p.sources.map(s => [s.url, s]));
  assert.deepEqual(Object.keys(by).sort(), ['https://brewguide.example/water-temperature', 'https://brightkettle.example/hold-mode', 'https://review-site.example/best-kettles', 'https://shop.example/kettles', 'https://steamco.example/spout-design']);
  assert.equal(by['https://brewguide.example/water-temperature'].inline, true); assert.equal(by['https://brewguide.example/water-temperature'].listed, true);
  assert.match(by['https://brewguide.example/water-temperature'].claims[0], /^Most pour-over guides recommend water between 90 and 96 degrees Celsius, which is why variable-temperature gooseneck kettles are popular with home brewers \(see the water guide\)\.$/);
  assert.equal(by['https://brightkettle.example/hold-mode'].claims[0], 'Hold mode. Bright Kettle models keep the water at the chosen temperature for up to sixty minutes after it boils.');
  assert.equal(by['https://steamco.example/spout-design'].inline, true, 'google.com/url?q= links unwrapped');
  assert.equal(by['https://review-site.example/best-kettles'].inline, false); assert.equal(by['https://review-site.example/best-kettles'].title, 'Best kettles of the year');
  assert.equal(parseAiMode('<html><body>nothing</body></html>').status, 'not_ai_mode_page');
  const amp = parseAiMode('<html><a href="?udm=50">AI Mode</a><div data-container-id="main-col"><div>Tom &amp; Jerry wrote &amp;lt;b&amp;gt; literally, not as a tag.</div></div></html>');
  assert.equal(amp.answer, 'Tom & Jerry wrote &lt;b&gt; literally, not as a tag.', 'entities decoded once');
});

const PAGES = {
  'https://brightkettle.example/hold-mode': 'Hold mode. Bright Kettle models keep the water at the chosen temperature for up to sixty minutes after it boils. Then they switch off.',
  'https://steamco.example/spout-design': 'Our kettles are made of steel. Shipping is free on orders over fifty dollars.',
};
const read = async url => { if (url.includes('gone')) throw Object.assign(Error('page_http_error'), { code: 'page_http_error', http_status: 404 }); if (url.includes('locked')) throw Object.assign(Error('x'), { code: 'page_http_error', http_status: 403 }); if (!PAGES[url]) throw Object.assign(Error('x'), { code: 'fetch_failed' }); return { text: PAGES[url], content_hash: 'h-' + url.length }; };

test('checkCitations: claim vs live page, excerpt with the verify path, gone and blocked pages', async () => {
  const cites = [
    { url: 'https://brightkettle.example/hold-mode', excerpt: 'keep the water at the chosen temperature for up to sixty minutes', claims: ['Bright Kettle models keep the water at the chosen temperature for up to sixty minutes after it boils.'] },
    { url: 'https://steamco.example/spout-design', claims: ['A narrow spout lets you pour slowly and evenly over the coffee bed.'] },
    { url: 'https://gone.example/a', claims: ['x is y and z today.'] }, { url: 'https://locked.example/a', claims: [] }, { url: 'https://brightkettle.example/hold-mode?x', claims: [] },
  ];
  const r = await checkCitations(cites, { read });
  assert.deepEqual(r.checked.map(c => c.verdict), ['supported', 'unsupported', 'page_gone', 'blocked', 'unreachable']);
  assert.equal(r.checked[0].excerpt_on_page, 'present'); assert.equal(r.checked[0].method, 'exact'); assert.equal(r.checked[0].content_sha256, 'h-38');
  assert.equal(r.summary.citation_fidelity, 0.5); assert.equal(r.summary.page_gone, 1);
  const s = await checkCitations([{ url: 'https://steamco.example/spout-design', claims: ['Shipping is free on big orders.'] }], { read, score: async () => ({ verdict: 'partial', method: 'nli' }) });
  assert.equal(s.checked[0].verdict, 'partial'); assert.equal(s.checked[0].method, 'nli');
  const g = await checkCitations([{ url: 'https://steamco.example/spout-design', claims: ['A narrow spout pours slowly.'] }], { read, score: async () => { throw Error('model must not see guarded-out pages'); }, guard: async () => ({ keep: false }) });
  assert.equal(g.checked[0].verdict, 'unsupported');
  assert.equal(excerptOnPage('alpha beta gamma delta epsilon zeta eta theta iota kappa', 'ALPHA beta gamma delta epsilon zeta eta theta [...] nothing like this at all here ok'), 'partly_present');
  assert.equal(excerptOnPage('x', null), null);
});

test('AnswerEngines.run: API answers are not labelled with conditions they never had; saved with checks; target cited or named', async () => {
  const store = new SerpStore({ file: ':memory:' });
  const openrouter = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY }), fetchImpl: okFetch([]) });
  const ae = new AnswerEngines({ openrouter, store: () => store, readFor: () => read });
  const r = await ae.run('c1', { query: 'best gooseneck kettle', engines: ['chatgpt', 'google_ai_mode'], device: 'mobile', target_domain: 'brightkettle.example', competitors: ['steamco.example'] });
  assert.equal(r.status, 'partial');
  const [chat, aim] = r.answers;
  assert.equal(chat.conditions_applied, false); assert.equal(aim.status, 'engine_unavailable');
  assert.equal(chat.citation_check.partial, 1, 'claim words partly on the page'); assert.equal(chat.citations[0].check.verdict, 'partial'); assert.equal(chat.citations[0].check.excerpt_on_page, 'present');
  assert.equal(chat.visibility.target.cited, true); assert.equal(chat.visibility.target.mentioned, false);
  assert.deepEqual(r.summary.target_cited_by, ['chatgpt']);
  const saved = store.answers('c1', { query: 'best gooseneck kettle' });
  assert.equal(saved.length, 1); assert.equal(saved[0].engine, 'chatgpt'); assert.equal(saved[0].device, 'desktop', 'saved without the mobile label'); assert.equal(saved[0].checks.length, 2);
  assert.equal(store.status().answers, 1);
  assert.equal(targetIn({ answer: 'Try Bright Kettle or brightkettle.example.', citations: [] }, { target_domain: 'brightkettle.example', brands: ['Bright Kettle'] }).target.mentioned, true);
  assert.equal(targetIn({ answer: 'notbrightkettle.examples', citations: [] }, { target_domain: 'brightkettle.example' }).target.mentioned, false);
});

test('RESEARCH_ANSWER_CLIENTS: only listed clients may spend; none = nobody; unset = any client with the grant', async () => {
  assert.equal(answerClients({}), null); assert.equal(answerClients({ RESEARCH_ANSWER_CLIENTS: ' ' }), null);
  assert.equal(answerClients({ RESEARCH_ANSWER_CLIENTS: 'none' }).size, 0);
  assert.deepEqual([...answerClients({ RESEARCH_ANSWER_CLIENTS: 'serpvet-bench, web-app' })], ['serpvet-bench', 'web-app']);
  assert.throws(() => answerClients({ RESEARCH_ANSWER_CLIENTS: 'Bad Id' }), /invalid_answer_clients/);
  const calls = [];
  const openrouter = new OpenRouterAnswerEngines({ policy: answerEnginePolicy({ OPENROUTER_API_KEY: KEY }), fetchImpl: okFetch(calls) });
  const ae = new AnswerEngines({ openrouter, readFor: () => read, allowClients: answerClients({ RESEARCH_ANSWER_CLIENTS: 'serpvet-bench' }) });
  const no = await ae.run('public-site', { query: 'q', engines: ['chatgpt', 'google_ai_mode'] });
  assert.equal(no.status, 'answer_engines_not_allowed'); assert.deepEqual(no.answers.map(a => a.status), ['answer_engines_not_allowed', 'answer_engines_not_allowed']);
  assert.equal(calls.length, 0, 'no OpenRouter call for a client off the list');
  assert.equal((await ae.run('serpvet-bench', { query: 'q', engines: ['chatgpt'], check_citations: false })).status, 'ok');
  assert.equal(ae.status().clients, 'allowlist');
});

test('Google AI Mode from the server shares the hourly Google cap and cools down on a captcha', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z'); const bodies = [];
  const html = AIM.replace('<div data-xid="aim-threads-view">', '<div data-xid="x">');
  const fetchImpl = async (url, init) => { const b = JSON.parse(init.body); bodies.push(b); return new Response(JSON.stringify(b.mode === 'ai_mode' ? { status: 'ok', mode: 'ai_mode', device: 'desktop', device_applied: true, html, page: { location_shown: { place: 'Pittsburgh, PA', basis: 'based on your ip address' } } } : { status: 'captcha' }), { status: 200 }); };
  const g = new GoogleDirectSearch({ policy: { ...googleDirectPolicy({ RESEARCH_GOOGLE_DIRECT_HOURLY_LIMIT: '2', RESEARCH_GOOGLE_DIRECT_INTERVAL_MS: '5000' }) }, fetchImpl, now: () => t });
  const a = await g.aiMode({ query: 'gooseneck kettle temperature', location: 'Pittsburgh,Pennsylvania,United States' });
  assert.equal(a.status, 'ok'); assert.equal(a.engine, 'google_ai_mode'); assert.equal(a.sources.length, 5); assert.equal(a.location_shown.place, 'Pittsburgh, PA');
  assert.equal(bodies[0].mode, 'ai_mode'); assert.match(bodies[0].uule, /^w\+CAIQICI/); assert.equal(bodies[0].want_html, true);
  assert.equal((await g.aiMode({ query: 'again' })).status, 'rate_limited', 'pacing interval');
  t += 6000;
  assert.equal((await g.aiMode({ query: 'second' })).status, 'ok');
  t += 6000;
  const third = await g.aiMode({ query: 'third' });
  assert.equal(third.status, 'rate_limited'); assert.equal(third.reason, 'hourly_limit');
  assert.equal((await g.search({ query: 'plain search' })).status, 'rate_limited', 'the results route sees the same hourly count');
  assert.equal(g.status().used_last_hour, 2);
  t += 3600000;
  const blocked = new GoogleDirectSearch({ policy: googleDirectPolicy({}), fetchImpl: async () => new Response(JSON.stringify({ status: 'captcha' })), now: () => t });
  assert.equal((await blocked.aiMode({ query: 'q' })).status, 'engine_blocked'); assert.equal(blocked.status().cooling_down, true);
  const old = new GoogleDirectSearch({ policy: googleDirectPolicy({}), fetchImpl: async () => new Response(JSON.stringify({ status: 'ok', html: '<html></html>' })), now: () => t });
  assert.equal((await old.aiMode({ query: 'q' })).reason, 'browser service predates AI Mode');
  assert.equal((await new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => t }).aiMode({ query: 'q', session: 'signed_in' })).status, 'session_not_supported');
});

test('importAiMode: a pane capture is saved as an answer; signed-in needs the dedicated account; other pages refused', async () => {
  const store = new SerpStore({ file: ':memory:' });
  const ae = new AnswerEngines({ store: () => store, readFor: () => read });
  const base = { query: 'gooseneck kettle temperature', devices: ['desktop'], sessions: ['signed_in'], capture_method: 'browser_pane' };
  assert.match((await ae.importAiMode('c1', { ...base, html: AIM })).reason, /dedicated test account/);
  const r = await ae.importAiMode('c1', { ...base, account: 'dedicated_test', html_gz_b64: gzipSync(AIM).toString('base64'), target_domain: 'brightkettle.example' });
  assert.equal(r.status, 'ok'); assert.equal(r.condition, 'desktop/signed_in'); assert.equal(r.provenance, 'imported_html'); assert.equal(r.account, 'dedicated test account');
  assert.equal(r.visibility.target.cited, true); assert.equal(r.citation_check.checked, 5);
  const saved = store.answers('c1', { engine: 'google_ai_mode' });
  assert.equal(saved[0].source, 'import:browser_pane:dedicated_test'); assert.equal(saved[0].session, 'signed_in');
  assert.ok(!JSON.stringify(saved).includes('Private earlier thread'));
  assert.equal((await ae.importAiMode('c1', { ...base, sessions: ['signed_out'], html: '<html><body><div id="search">results</div></body></html>' })).status, 'not_ai_mode_page');
});

test('GEO: answer engines per query, report section and CSV columns', async () => {
  const store = new SerpStore({ file: ':memory:' });
  const geo = new GeoTracker({ root: tmp(), store });
  let t = Date.parse('2026-12-02T10:00:00Z'); geo.now = () => t;
  const set = { name: 'kettles', target_domain: 'brightkettle.example', competitors: ['steamco.example'], queries: [{ query: 'best gooseneck kettle' }, { query: 'quiet kettle' }],
    track_pages: [], top_n: 5, serp_features: false, serp_samples: 1, language: 'en', devices: ['desktop', 'mobile'], session: 'signed_out', answer_engines: ['chatgpt', 'perplexity'], check_citations: true, brands: ['Bright Kettle'] };
  const asked = [];
  const answers = async a => { asked.push(a); return { answers: [
    { engine: 'chatgpt', status: 'ok', citations: [{ url: 'https://brightkettle.example/a' }, { url: 'https://x.example/b' }], visibility: { target: { cited: a.query === 'best gooseneck kettle', mentioned: true }, competitors: { 'steamco.example': { cited: false } }, cited_domains: ['brightkettle.example', 'x.example'] }, citation_check: { checked: 2, supported: 1, partial: 0, unsupported: 1, unreachable: 0, page_gone: 0, blocked: 0, citation_fidelity: 0.5 }, answer_id: 1 },
    { engine: 'perplexity', status: 'answer_budget_exhausted' }] }; };
  const search = async () => ({ status: 'ok', results: [{ url: 'https://brightkettle.example/p', engines: ['bing'] }] });
  const run = await geo.run('c1', { set }, { search, read: async () => ({ text: '' }), answers });
  assert.equal(asked.length, 2, 'once per query, not once per device'); assert.equal(asked[0].brands[0], 'Bright Kettle'); assert.equal(asked[0].device, 'desktop');
  assert.equal(run.summary.answers.chatgpt.target_citation_share, 0.5); assert.equal(run.summary.answers.chatgpt.target_mention_share, 1);
  assert.equal(run.summary.answers.chatgpt.citation_support_rate, 0.5); assert.equal(run.summary.answers.perplexity.queries_failed, 2);
  const rep = geo.report('c1', { name: 'kettles' });
  assert.match(rep.content, /## Answer engines/); assert.match(rep.content, /\| ChatGPT \| 2 of 2 \| 50% \| 100% \| 0% \| 4 \| 50% \|/);
  assert.match(rep.content, /\| best gooseneck kettle \| cited; 2 links, 1\/2 supported \| answer_budget_exhausted \|/);
  const csv = geo.report('c1', { name: 'kettles', format: 'csv' });
  assert.match(csv.content.split('\n')[0], /chatgpt_status,chatgpt_target_cited,chatgpt_target_named,chatgpt_citations,chatgpt_supported,perplexity_status/);
});

test('platform: serp answers is a core-tool action; disabled without a key; status reports it', async () => {
  const env = { RESEARCH_STATE_DIR: tmp(), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false' };
  const p = createPlatform(env, { searchService: { status: () => ({}), close() {} } });
  assert.ok(toolSchemas.serp.safeParse({ query: 'q', action: 'answers', answer_engines: ['google_ai_mode', 'gemini'] }).success);
  assert.ok(!toolSchemas.serp.safeParse({ query: 'q', action: 'answers', answer_engines: ['bard'] }).success);
  const r = await p.call('c1', 'serp', { query: 'best gooseneck kettle', action: 'answers' });
  assert.equal(r.status, 'failed'); assert.deepEqual(r.answers.map(a => a.status), ['answer_engines_disabled', 'answer_engines_disabled', 'answer_engines_disabled']);
  const s = await p.call('c1', 'research_status', {});
  assert.deepEqual(s.answer_engines.engines, []); assert.equal(s.answer_engines.openrouter.enabled, false);
  const st = await p.call('c1', 'status', {}); assert.deepEqual(st.answer_engines.engines, []);
  const withKey = createPlatform({ ...env, RESEARCH_STATE_DIR: tmp(), OPENROUTER_API_KEY: KEY }, { searchService: { status: () => ({}), close() {} } });
  const s2 = await withKey.call('c1', 'research_status', {});
  assert.deepEqual(s2.answer_engines.engines, ['chatgpt', 'perplexity', 'gemini']); assert.equal(s2.answer_engines.openrouter.daily_usd_cap, 2);
  assert.ok(!JSON.stringify(s2).includes(KEY));
  p.close?.(); withKey.close?.();
});
