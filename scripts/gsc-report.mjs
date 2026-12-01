#!/usr/bin/env node
// Search Console × SerpVet report: how impressions, clicks and CTR moved by funnel stage and AI Overview presence.
//   node scripts/gsc-report.mjs --csv export.csv --looks looks.json            (one CSV with a period column)
//   node scripts/gsc-report.mjs --previous sep.csv --current nov.csv --looks looks.json
// CSV columns: query (or "Top queries"), clicks, impressions, position; optional device, stage, period.
// looks.json: { "looks": [{ query, device, blocks: { ai_overview: n } }] } or a bare array.
// Add --json for the full report. Example: docs/examples/search-console-synthetic.
import { readFileSync } from 'node:fs';
import { parseCsv, normalizeRows, gscReport, reportMarkdown } from '../gateway/src/gsc-report.mjs';

const args = process.argv.slice(2), opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const read = p => readFileSync(p, 'utf8');
let rows = [];
if (opt('--csv')) rows = normalizeRows(parseCsv(read(opt('--csv'))));
else if (opt('--previous') && opt('--current')) rows = [...normalizeRows(parseCsv(read(opt('--previous'))), 'previous'), ...normalizeRows(parseCsv(read(opt('--current'))), 'current')];
else { console.error('usage: gsc-report.mjs (--csv FILE | --previous FILE --current FILE) [--looks FILE] [--json]'); process.exit(2); }
if (!rows.length) { console.error('no usable rows: need query, clicks, impressions and two periods'); process.exit(1); }
let looks = [];
if (opt('--looks')) { const j = JSON.parse(read(opt('--looks'))); looks = Array.isArray(j) ? j : j.looks || []; }
const report = gscReport(rows, looks);
console.log(args.includes('--json') ? JSON.stringify(report, null, 1) : reportMarkdown(report));
