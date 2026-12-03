import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { funnelStage, longTail, parseCsv, normalizeRows, aiOverviewIndex, gscReport, reportMarkdown } from '../src/gsc-report.mjs';

test('funnel stage from wording; a row\'s own stage wins', () => {
  assert.equal(funnelStage('how to tell if a used truck has original paint'), 'top');
  assert.equal(funnelStage('clean carfax meaning'), 'top');
  assert.equal(funnelStage('f-150 vs silverado reliability'), 'middle');
  assert.equal(funnelStage('best years for used f-150'), 'middle');
  assert.equal(funnelStage('used f-150 lariat fx4 for sale'), 'bottom');
  assert.equal(funnelStage('certified used f-150 near me'), 'bottom');
  assert.equal(funnelStage('red pickup truck six seat crew'), 'bottom', 'no signal and five or more words: long-tail, treated as bottom');
  assert.equal(funnelStage('pickup truck'), 'middle');
  assert.equal(longTail('one two three four five'), true); assert.equal(longTail('one two'), false);
  const [r] = normalizeRows([{ period: 'current', query: 'pickup truck', clicks: '1', impressions: '10', stage: 'bottom' }]);
  assert.equal(gscReport([r]).queries[0].stage, 'bottom');
});

test('CSV: quoted fields, Search Console header names, two files as two periods', () => {
  const rows = parseCsv('Top queries,Clicks,Impressions,CTR,Position\r\n"trucks, used",3,100,3%,4.2\n"say ""hi""",1,10,10%,1\n');
  assert.deepEqual(rows.map(r => r['top queries']), ['trucks, used', 'say "hi"']);
  const n = normalizeRows(rows, 'previous');
  assert.deepEqual(n[0], { period: 'previous', query: 'trucks, used', device: 'all', clicks: 3, impressions: 100, position: 4.2, stage: null });
  assert.equal(normalizeRows(rows).length, 0, 'rows without a period are dropped');
});

test('report: groups by stage and AI Overview, CTR in points, impression-weighted position, unmatched queries listed', () => {
  const rows = normalizeRows([
    { period: 'previous', query: 'how to wax a truck', clicks: 100, impressions: 1000, position: 3 },
    { period: 'current', query: 'how to wax a truck', clicks: 60, impressions: 1200, position: 2 },
    { period: 'previous', query: 'truck wax for sale', clicks: 20, impressions: 200, position: 4 },
    { period: 'current', query: 'truck wax for sale', clicks: 30, impressions: 240, position: 4 },
    { period: 'previous', query: 'what is clear coat', clicks: 10, impressions: 100, position: 5 },
    { period: 'current', query: 'what is clear coat', clicks: 10, impressions: 100, position: 5 },
  ]);
  const looks = [{ query: 'How to wax a truck', device: 'desktop', blocks: { ai_overview: 1 } }, { query: 'how to wax a truck', device: 'mobile', blocks: {} },
    { query: 'truck wax for sale', device: 'desktop', blocks: { ads: 2 } }];
  assert.deepEqual(aiOverviewIndex(looks).get('how to wax a truck'), { looks: 2, ai_overview: 1 });
  const r = gscReport(rows, looks);
  const top = r.groups.find(g => g.stage === 'top' && g.ai_overview === true);
  assert.equal(top.change.impressions_pct, 20); assert.equal(top.change.clicks_pct, -40);
  assert.equal(top.previous.ctr, 10); assert.equal(top.current.ctr, 5); assert.equal(top.change.ctr_pts, -5);
  const bottom = r.groups.find(g => g.stage === 'bottom');
  assert.equal(bottom.ai_overview, false); assert.equal(bottom.change.clicks_pct, 50);
  assert.deepEqual(r.unmatched, ['what is clear coat']);
  assert.equal(r.all.previous.position, Math.round((3 * 1000 + 4 * 200 + 5 * 100) / 1300 * 10) / 10);
  const md = reportMarkdown(r);
  assert.match(md, /\| top \| yes \| 1 \| 1,000 → 1,200 \(\+20%\) \| 100 → 60 \(-40%\) \| 10% → 5% \(-5 pts\) \|/);
  assert.match(md, /Not looked at by SerpVet \(AI Overview unknown\): what is clear coat\./);
});

test('the synthetic example in docs reproduces its README table', () => {
  const dir = new URL('../../docs/examples/search-console-synthetic/', import.meta.url);
  let csv, looks, readme;
  try { csv = readFileSync(new URL('gsc-export.csv', dir), 'utf8'); looks = JSON.parse(readFileSync(new URL('serp-looks.json', dir), 'utf8')).looks; readme = readFileSync(new URL('README.md', dir), 'utf8'); }
  catch { return; }   // the gateway image has no docs folder
  const md = reportMarkdown(gscReport(normalizeRows(parseCsv(csv)), looks));
  for (const line of md.split('\n').filter(l => l.startsWith('| top') || l.startsWith('| bottom'))) assert.ok(readme.includes(line), `README is missing: ${line}`);
});

test('Generative AI report export: detected, totalled by its dimension, blank rows skipped (synthetic)', async () => {
  const { detectExport, generativeAiReport, generativeAiMarkdown } = await import('../src/gsc-report.mjs');
  const pages = parseCsv('Top pages,Impressions\nhttps://dealer.example/guides/original-paint,"1,200"\nhttps://dealer.example/inventory,300\nhttps://dealer.example/blank,\n');
  assert.equal(detectExport(pages), 'generative_ai');
  assert.equal(detectExport(parseCsv('Query,Clicks,Impressions\na,1,2\n')), 'performance');
  assert.equal(detectExport(parseCsv('Foo,Bar\n1,2\n')), null);
  const r = generativeAiReport(pages);
  assert.equal(r.dimension, 'page'); assert.equal(r.impressions, 1500); assert.equal(r.skipped_rows, 1);
  assert.deepEqual(r.top[0], { page: 'https://dealer.example/guides/original-paint', impressions: 1200, share: 80 });
  assert.match(generativeAiMarkdown(r), /1,500 across 2 pages/);
  const days = generativeAiReport(parseCsv('Date,Impressions\n2026-11-02,55\n2026-11-01,40\n'));
  assert.deepEqual(days.top.map(d => d.date), ['2026-11-01', '2026-11-02']);
  assert.equal(generativeAiReport(parseCsv('Impressions\n5\n')).status, 'unknown_export');
});

test('track action=search_console: both exports through the tool, AI Overview column from saved overviews (synthetic)', async () => {
  const { z } = await import('zod');
  const { SerpStore } = await import('../src/search/store.mjs');
  const { simpleSchemas, createSimpleTools } = await import('../src/simple-tools.mjs');
  const store = new SerpStore({ file: ':memory:' });
  store.saveAiOverview('c1', { query: 'what does lariat mean on a ford f-150', device: 'desktop', provider: 'synthetic', text: 'Lariat is a trim level.', references: [] });
  const tools = createSimpleTools({ call: async () => ({}), store: () => store });
  const run = args => tools.handle('c1', 'track', simpleSchemas(z).track.parse({ action: 'search_console', ...args }));
  const prev = 'Query,Clicks,Impressions,Position\nwhat does lariat mean on a ford f-150,204,2562,3.6\nused f-150 lariat fx4 for sale,50,900,5\n';
  const cur = 'Query,Clicks,Impressions,Position\nwhat does lariat mean on a ford f-150,145,3206,3.5\nused f-150 lariat fx4 for sale,70,950,4.8\n';
  const p = await run({ content: cur, previous_content: prev });
  assert.equal(p.status, 'ok'); assert.equal(p.export, 'performance');
  const q = Object.fromEntries(p.queries.map(x => [x.query, x]));
  assert.equal(q['what does lariat mean on a ford f-150'].ai_overview, true);
  assert.equal(q['used f-150 lariat fx4 for sale'].ai_overview, null, 'no saved overview: not looked at, never "no"');
  assert.equal(p.all.current.clicks, 215); assert.match(p.markdown, /Funnel stage/);
  const other = await createSimpleTools({ call: async () => ({}), store: () => store }).handle('c2', 'track', simpleSchemas(z).track.parse({ action: 'search_console', content: cur, previous_content: prev }));
  assert.equal(other.queries.every(x => x.ai_overview === null), true, 'another client never sees c1\'s overviews');
  const g = await run({ content: 'Country,Impressions\nUnited States,900\nCanada,100\n' });
  assert.equal(g.export, 'generative_ai'); assert.equal(g.dimension, 'country'); assert.equal(g.impressions, 1000);
  assert.equal((await run({ content: 'Foo,Bar\n1,2\n' })).status, 'unknown_export');
  assert.equal((await run({ content: cur })).status, 'no_usable_rows');
  assert.equal((await run({})).status, 'invalid_arguments');
});

test('Generative AI export joined with the Performance export by page and by date; labelled combined (synthetic)', async () => {
  const { z } = await import('zod');
  const { simpleSchemas, createSimpleTools } = await import('../src/simple-tools.mjs');
  const tools = createSimpleTools({ call: async () => ({}), store: () => null });
  const run = args => tools.handle('c1', 'track', simpleSchemas(z).track.parse({ action: 'search_console', ...args }));
  const ai = 'Top pages,Impressions\nhttps://www.dealer.example/guides/original-paint/,1200\nhttps://dealer.example/new-page,50\n';
  const perf = 'Top pages,Clicks,Impressions,CTR,Position\nhttps://dealer.example/guides/original-paint,120,4800,2.5%,3.9\nhttps://dealer.example/inventory,90,2000,4.5%,6.1\n';
  const r = await run({ content: perf, ai_content: ai });
  assert.equal(r.status, 'ok'); assert.equal(r.surface, 'search'); assert.match(r.measures, /AI Overviews \+ AI Mode combined/);
  assert.deepEqual(r.top[0], { page: 'https://www.dealer.example/guides/original-paint/', impressions: 1200, share: 96, web_impressions: 4800, web_clicks: 120, ai_to_web_impressions: 0.25 });
  assert.equal(r.top[1].web_impressions, null); assert.equal(r.unmatched, 1);
  assert.match(r.markdown, /AI ÷ Web impressions/);
  const d = await run({ content: 'Date,Clicks,Impressions\n2026-11-01,10,400\n', ai_content: 'Date,Impressions\n2026-11-01,40\n' });
  assert.equal(d.top[0].ai_to_web_impressions, 0.1);
  const x = await run({ content: 'Query,Clicks,Impressions\na,1,2\n', ai_content: ai });
  assert.match(x.joined, /no page column/);
  assert.equal((await run({ content: ai, ai_content: ai })).status, 'unknown_export');
  const disc = await run({ content: ai, ai_report: 'discover' });
  assert.match(disc.measures, /Discover/);
});
