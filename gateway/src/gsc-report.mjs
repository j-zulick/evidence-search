// Joins a Search Console performance export (two periods) with SerpVet's looks at the same queries, and splits the
// change in impressions, clicks and CTR by funnel stage and by whether Google showed an AI Overview.
// Used by scripts/gsc-report.mjs; the example in docs/examples/search-console-synthetic runs it on synthetic data.

// Funnel stage from the query's wording. A row's own `stage` column wins over these rules.
const BOTTOM = /\b(for sale|price|prices|pricing|cost|buy|near me|financ\w*|lease|leasing|quote|deal|deals|discount|coupon|order|in stock|dealer|dealers)\b/i;
const MIDDLE = /\b(best|top|review|reviews|vs|versus|compare|comparison|alternatives?)\b/i;
const TOP = /^(how|what|why|when|which|who|can|does|do|is|are|should)\b|\b(meaning|what is|how to|guide|definition|ideas)\b/i;
export function funnelStage(query) {
  const q = String(query || '');
  if (BOTTOM.test(q)) return 'bottom';
  if (MIDDLE.test(q)) return 'middle';
  if (TOP.test(q)) return 'top';
  return q.trim().split(/\s+/).length >= 5 ? 'bottom' : 'middle';
}
export const longTail = query => String(query || '').trim().split(/\s+/).length >= 5;

// Minimal CSV reader (quoted fields, commas and doubled quotes inside quotes); returns objects keyed by lowercased header.
export function parseCsv(text) {
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); field = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some(x => x !== '')) rows.push(row); }
  const [head = [], ...body] = rows;
  const keys = head.map(h => h.trim().toLowerCase());
  return body.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

// Accepts Search Console's own header names ("Top queries", "Query", "Clicks", "Impressions", "Position", "Device").
const pick = (r, ...names) => { for (const n of names) if (r[n] !== undefined && r[n] !== '') return r[n]; return undefined; };
export function normalizeRows(rows, period = null) {
  return rows.map(r => ({
    period: period || pick(r, 'period'),
    query: String(pick(r, 'query', 'top queries', 'queries') || '').trim().toLowerCase(),
    device: String(pick(r, 'device') || 'all').toLowerCase(),
    clicks: Number(pick(r, 'clicks') || 0), impressions: Number(pick(r, 'impressions') || 0),
    position: Number(pick(r, 'position') || 0), stage: pick(r, 'stage') || null,
  })).filter(r => r.query && (r.period === 'previous' || r.period === 'current') && Number.isFinite(r.clicks) && Number.isFinite(r.impressions));
}

// looks: [{ query, device, blocks: { ai_overview: n, ... } }] (from serp history, or the example's serp-looks.json).
export function aiOverviewIndex(looks = []) {
  const seen = new Map();
  for (const l of looks) {
    const q = String(l?.query || '').trim().toLowerCase(); if (!q) continue;
    const s = seen.get(q) || { looks: 0, ai_overview: 0 };
    s.looks++; if (Number(l?.blocks?.ai_overview || 0) > 0) s.ai_overview++;
    seen.set(q, s);
  }
  return seen;
}

const sum = (rows, k) => rows.reduce((a, r) => a + r[k], 0);
const pct = (a, b) => a ? Math.round((b - a) / a * 1000) / 10 : null;
function totals(rows) {
  const out = {};
  for (const p of ['previous', 'current']) {
    const rs = rows.filter(r => r.period === p), imp = sum(rs, 'impressions'), clicks = sum(rs, 'clicks');
    out[p] = { impressions: imp, clicks, ctr: imp ? Math.round(clicks / imp * 10000) / 100 : null,
      position: imp ? Math.round(rs.reduce((a, r) => a + r.position * r.impressions, 0) / imp * 10) / 10 : null };
  }
  return { ...out, change: { impressions_pct: pct(out.previous.impressions, out.current.impressions), clicks_pct: pct(out.previous.clicks, out.current.clicks),
    ctr_pts: out.previous.ctr == null || out.current.ctr == null ? null : Math.round((out.current.ctr - out.previous.ctr) * 100) / 100 } };
}

// The report: totals per (stage, AI Overview seen) group, per long-tail split, and per query.
export function gscReport(rows, looks = []) {
  const aio = aiOverviewIndex(looks);
  const tagged = rows.map(r => { const a = aio.get(r.query); return { ...r, stage: r.stage || funnelStage(r.query), long_tail: longTail(r.query),
    ai_overview: a ? a.ai_overview > 0 : null }; });
  const groupBy = keyFn => { const m = new Map(); for (const r of tagged) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  const groups = [...groupBy(r => `${r.stage}|${r.ai_overview}`)].map(([k, rs]) => { const [stage, a] = k.split('|');
    return { stage, ai_overview: a === 'null' ? null : a === 'true', queries: new Set(rs.map(r => r.query)).size, ...totals(rs) }; })
    .sort((x, y) => ['top', 'middle', 'bottom'].indexOf(x.stage) - ['top', 'middle', 'bottom'].indexOf(y.stage) || String(y.ai_overview).localeCompare(String(x.ai_overview)));
  // length within each stage: a long informational question and a long purchase query behave differently
  const tail = ['top', 'middle', 'bottom'].flatMap(stage => [true, false].map(t => { const rs = tagged.filter(r => r.stage === stage && r.long_tail === t);
    return rs.length ? { stage, long_tail: t, queries: new Set(rs.map(r => r.query)).size, ...totals(rs) } : null; })).filter(Boolean);
  const queries = [...groupBy(r => r.query)].map(([q, rs]) => ({ query: q, stage: rs[0].stage, long_tail: rs[0].long_tail, ai_overview: rs[0].ai_overview, ...totals(rs) }));
  return { groups, long_tail: tail, queries, unmatched: queries.filter(q => q.ai_overview === null).map(q => q.query), all: totals(tagged) };
}

const f = n => n == null ? '–' : n.toLocaleString('en-US');
const sp = n => n == null ? '–' : `${n > 0 ? '+' : ''}${n}`;
export function reportMarkdown(r) {
  const aio = a => a === null ? 'not looked at' : a ? 'yes' : 'no';
  const lines = ['| Funnel stage | AI Overview seen | Queries | Impressions | Clicks | CTR |', '|---|---|---:|---:|---:|---:|'];
  for (const g of r.groups) lines.push(`| ${g.stage} | ${aio(g.ai_overview)} | ${g.queries} | ${f(g.previous.impressions)} → ${f(g.current.impressions)} (${sp(g.change.impressions_pct)}%) | ${f(g.previous.clicks)} → ${f(g.current.clicks)} (${sp(g.change.clicks_pct)}%) | ${g.previous.ctr}% → ${g.current.ctr}% (${sp(g.change.ctr_pts)} pts) |`);
  lines.push('', '| Funnel stage | Query length | Queries | Impressions | Clicks | CTR |', '|---|---|---:|---:|---:|---:|');
  for (const t of r.long_tail) lines.push(`| ${t.stage} | ${t.long_tail ? 'long-tail (5+ words)' : 'shorter'} | ${t.queries} | ${sp(t.change.impressions_pct)}% | ${sp(t.change.clicks_pct)}% | ${sp(t.change.ctr_pts)} pts |`);
  lines.push('', `All queries: impressions ${sp(r.all.change.impressions_pct)}%, clicks ${sp(r.all.change.clicks_pct)}%, CTR ${sp(r.all.change.ctr_pts)} pts.`);
  if (r.unmatched.length) lines.push(`Not looked at by SerpVet (AI Overview unknown): ${r.unmatched.join('; ')}.`);
  return lines.join('\n');
}
