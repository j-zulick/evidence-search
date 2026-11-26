// Replays the real job in docs/examples/pep-779 through the web app, with no network and no credentials.
// Used for screenshots, the README GIF and browser tests:  node app/demo/replay-gateway.mjs  (serves on :8792)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EX = join(HERE, '..', '..', 'docs', 'examples', 'pep-779');
const report = JSON.parse(readFileSync(join(EX, 'report.json'), 'utf8')).report;
const liveS1 = JSON.parse(readFileSync(join(EX, 'verify-S1-live.json'), 'utf8'));
export const JOB_ID = report.job_id;

function replaySearch(tool, args) {
  const src = report.sources.filter(s => s.url).slice(0, 8);
  const rows = src.map((s, i) => {
    const g = i < 6 ? [1, 2, 4, 3, 6, 5][i] : null;
    const ranks = i === 0 ? { bing: 1, brave: 2 } : i === 1 ? { brave: 1 } : i === 2 ? { bing: 3 } : i >= 5 ? { bing: i - 1 } : {};
    return { url: s.url, title: s.title || s.url, snippet: (s.excerpt || s.snippet || '').slice(0, 200) || 'Saved source from the PEP 779 example.', google_rank: g, ranks,
      best_other_rank: Object.values(ranks).length ? Math.min(...Object.values(ranks)) : null, agreement: g != null && Object.keys(ranks).length ? 'both' : g != null ? 'google_only' : 'others_only' };
  });
  if (tool === 'compare_search') return { status: 'ok', query: args.query, page: args.page || 1, google: { status: 'ok', provider: 'browser', cached: false, left_out: { ai_overview: 1, ad: 2 } },
    others: { status: 'ok', engines: ['bing', 'brave'] }, summary: { both: rows.filter(r => r.agreement === 'both').length, google_only: rows.filter(r => r.agreement === 'google_only').length, others_only: rows.filter(r => r.agreement === 'others_only').length },
    results: rows.map((r, i) => ({ ...r, rank: i + 1 })) };
  if (tool === 'google_search') return { status: 'ok', engine: 'google', provider: 'browser', results: rows.filter(r => r.google_rank).sort((a, b) => a.google_rank - b.google_rank).map(r => ({ rank: r.google_rank, url: r.url, title: r.title, snippet: r.snippet })), left_out: { ai_overview: 1, ad: 2 } };
  return { status: 'ok', attempts: [{ engine: 'bing', status: 'ok' }, { engine: 'brave', status: 'ok' }], results: rows.filter(r => Object.keys(r.ranks).length).map(r => ({ url: r.url, title: r.title, content: r.snippet, engines: Object.keys(r.ranks), ranking: { observations: Object.entries(r.ranks).map(([engine, rank]) => ({ engine, rank })) } })) };
}

function replaySimple(args) {
  const c = replaySearch('compare_search', args);
  let rows = c.results.map(r => ({ rank: r.rank, title: r.title, url: r.url, snippet: r.snippet, google_rank: r.google_rank, other_ranks: r.ranks, agreement: r.agreement }));
  if (args.sources === 'google') rows = rows.filter(r => r.google_rank != null).map(r => ({ ...r, other_ranks: {}, agreement: undefined }));
  if (args.sources === 'open') rows = rows.filter(r => Object.keys(r.other_ranks).length).map(r => ({ ...r, google_rank: null, agreement: undefined }));
  const h = u => new URL(u).hostname.replace(/^www\./, '');
  if (args.site) rows = rows.filter(r => h(r.url) === args.site || h(r.url).endsWith('.' + args.site));
  if (args.exclude_sites) rows = rows.filter(r => !args.exclude_sites.some(s => h(r.url) === s || h(r.url).endsWith('.' + s)));
  rows = rows.map((r, i) => ({ ...r, rank: i + 1 }));
  return { status: rows.length ? 'ok' : 'no_results', query: args.query, sources: args.sources || 'both', page: args.page || 1,
    ...(args.sources !== 'open' ? { google: c.google } : {}), engines: args.sources === 'google' ? [] : c.others.engines, ...(args.sources === 'both' || !args.sources ? { summary: c.summary } : {}),
    left_out: args.sources === 'open' ? {} : c.google.left_out, results: rows };
}

// AI Overview audit page: a synthetic, offline audit (fictional brands, .example domains) for any query.
function syntheticAudit(query, id, capturedAt) {
  const claims = [
    { claim: 'Gooseneck kettles pour slowly and precisely, which suits pour-over coffee.', verdict: 'supported_by_citation', citation: { url: 'https://coffee.example/guide', verdict: 'supported', method: 'exact', overlap: 1, quote: 'Gooseneck kettles pour slowly and precisely, which suits pour-over coffee.' }, elsewhere: null },
    { claim: 'Most electric models hold a set temperature for about 30 minutes.', verdict: 'supported_elsewhere_only', citation: { url: 'https://brightkettle.example/pro', verdict: 'partial', method: 'overlap', overlap: 0.5, quote: 'It holds temperature for 60 minutes.' }, elsewhere: { url: 'https://hold.example/review', verdict: 'supported', method: 'overlap', overlap: 0.83, quote: 'In our tests, most electric models hold a set temperature for about 30 minutes before switching off.' } },
    { claim: 'The Brightkettle Pro boils a full litre in under two minutes.', verdict: 'supported_by_citation', citation: { url: 'https://brightkettle.example/pro', verdict: 'supported', method: 'exact', overlap: 1, quote: 'The Brightkettle Pro boils a full litre in under two minutes.' }, elsewhere: null },
    { claim: 'Stovetop kettles never need descaling at all.', verdict: 'contradicted', citation: null, elsewhere: { url: 'https://scale.example/care', verdict: 'contradicted', method: 'nli', overlap: 0.6, quote: 'Every kettle collects limescale; stovetop kettles need descaling too.' } },
  ];
  if (/[<>]/.test(query)) for (const c of claims) { c.claim = query + ' ' + c.claim; for (const r of [c.citation, c.elsewhere]) if (r) { r.quote = query; r.url = c.verdict === 'contradicted' ? 'javascript:alert(1)' : r.url; } }
  return { status: 'ok', evaluation_id: id, overview_id: id, query, captured_at: capturedAt, evaluated_at: capturedAt, provider: 'browser', device: 'desktop', session: 'signed_out',
    method: 'split:sentences match:exact+overlap independent:search_excluding_google_and_cited',
    summary: { claims: 4, checked: 4, supported_by_citation: 2, supported_elsewhere_only: 1, unsupported: 0, contradicted: 1, unchecked: 0, citation_fidelity: 0.5, support_rate: 0.75, cited_pages_read: 2, cited_pages: 2, cited_domains: ['coffee.example', 'brightkettle.example'] }, claims };
}

export function replayGateway({ stepMs = 450 } = {}) {
  const started = new Map();
  const audits = new Map([['best gooseneck kettle', [{ ...syntheticAudit('best gooseneck kettle', 1, '2026-11-20T09:00:00.000Z'), summary: { ...syntheticAudit('', 1, '').summary, supported_by_citation: 1, supported_elsewhere_only: 1, unsupported: 1, citation_fidelity: 0.25, support_rate: 0.5 } }]]]);
  let auditSeq = 1;
  const timeline = [
    { kind: 'planned', data: { planner: 'local', queries: [report.objective] } },
    { kind: 'search', data: { round: 1, query: report.objective, status: 'ok', results: 10 } },
    ...report.sources.map(s => ({ kind: 'read', data: { source_id: s.source_id, url: s.url, coverage: s.coverage } })),
    { kind: 'completed', data: { stop_reason: report.stop_reason } },
  ].map((e, i) => ({ seq: i + 1, at: new Date(0).toISOString(), ...e }));
  return {
    async call(tool, args) {
      const t0 = started.get(JOB_ID);
      // v1.1 search page: a fixed, offline comparison built from the example's own sources (no network).
      if (tool === 'search') return replaySimple(args);
      if (tool === 'compare_search' || tool === 'google_search' || tool === 'research_search') return replaySearch(tool, args);
      if (tool === 'serp' && args.action === 'audit') {
        const k = args.query.trim().toLowerCase(), a = syntheticAudit(args.query, ++auditSeq, new Date().toISOString());
        audits.set(k, [a, ...(audits.get(k) || [])]); return a;
      }
      if (tool === 'serp' && args.action === 'audit_report') {
        const evs = (audits.get(args.query.trim().toLowerCase()) || []).map(({ status: _s, evaluation_id, ...e }) => ({ id: evaluation_id, ...e }));
        return evs.length ? { status: 'ok', format: 'json', evaluations: evs } : { status: 'no_evaluations', error: true };
      }
      if (tool === 'research_start') { started.set(JOB_ID, Date.now()); return { status: 'ok', job_id: JOB_ID, state: 'queued', created: true }; }
      if (args?.job_id && args.job_id !== JOB_ID) return { status: 'not_found', error: true };
      if (tool === 'research_progress') {
        const n = t0 == null ? timeline.length : Math.min(timeline.length, Math.floor((Date.now() - t0) / stepMs));
        const done = n >= timeline.length;
        const reads = timeline.slice(0, n).filter(e => e.kind === 'read').length;
        return { status: 'ok', state: done ? 'completed' : n ? 'running' : 'queued', stop_reason: done ? report.stop_reason : null,
          usage: { searches: n >= 2 ? 1 : 0, pages: reads, model_calls: done ? 1 : 0 }, events: timeline.slice(0, n).filter(e => e.seq > (args.after_seq || 0)) };
      }
      if (tool === 'research_report') return { status: 'ok', report };
      if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['PEP 779 free-threaded Python 3.14 supported', 'Python 3.14 free-threaded build optional or default', 'PEP 779 Steering Council acceptance phase II'] };
      if (tool === 'research_cancel') return { status: 'ok', cancel_state: 'requested' };
      if (tool === 'verify_citation') {
        if (args.source_id === liveS1.source_id) return liveS1;
        return { ...liveS1, source_id: args.source_id, url: report.sources.find(s => s.source_id === args.source_id)?.url, support: { verdict: 'supported', score: 0.97, method: liveS1.support.method } };
      }
      if (tool === 'research_export') return { status: 'ok', encoding: 'utf8', content: args.format === 'json' ? JSON.stringify({ report }, null, 2) : readFileSync(join(EX, 'report.md'), 'utf8') };
      return { status: 'unknown_tool', error: true };
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.PORT || 8792);
  createApp({ gateway: replayGateway(), pollMs: 400 }).listen(port, '127.0.0.1', () => process.stderr.write(`replay demo on http://127.0.0.1:${port}/  (job ${JOB_ID})\n`));
}
