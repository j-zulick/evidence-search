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
