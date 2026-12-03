// Keyword lists for tracked sets: plain text (one keyword per line), CSV or TSV, including Ahrefs and Semrush exports
// and Bing Webmaster Tools' AI Performance export (its grounding queries, the searches Copilot ran, with their citations).
// Every row keeps the keyword as written, its normalised form and whatever metrics the file had (volume, difficulty,
// CPC, parent topic, traffic potential, intent); a missing metric stays null, never 0. Rows are kept as imported, and
// the queries to run are deduplicated on the normalised keyword.
const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const num = v => { if (v == null) return null; const t = String(v).replace(/[,\s$%]/g, ''); if (!t || t === '-' || t.toLowerCase() === 'n/a') return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

// A CSV/TSV line split honouring double quotes.
function cells(line, sep) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim());
}

const COLUMNS = {
  keyword: /^(keyword|keywords|query|search term|term|grounding query|grounding queries)$/i,
  citations: /^(citations|total citations)$/i,
  volume: /^(volume|search volume|avg\.? monthly searches|monthly volume)$/i,
  difficulty: /^(kd|keyword difficulty|difficulty|kd %)$/i,
  cpc: /^(cpc|cpc \(usd\)|cpc \$)$/i,
  parent_topic: /^(parent topic|parent keyword)$/i,
  traffic_potential: /^(traffic potential|tp)$/i,
  intent: /^(intent|intents|search intent)$/i,
};

export function parseKeywords(content) {
  const text = String(content || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').filter(l => l.trim());
  if (!lines.length) return { format: 'empty', provider: null, rows: [], queries: [] };
  const first = lines[0];
  const sep = first.includes('\t') ? '\t' : first.includes(',') || first.includes(';') ? (first.split(';').length > first.split(',').length ? ';' : ',') : null;
  let rows = [], format = 'text', provider = null;
  const header = sep ? cells(first, sep) : null;
  const col = header ? Object.fromEntries(Object.entries(COLUMNS).map(([k, re]) => [k, header.findIndex(h => re.test(h))])) : null;
  if (header && col.keyword >= 0) {
    format = sep === '\t' ? 'tsv' : 'csv';
    provider = header.some(h => /^grounding quer(y|ies)$/i.test(h)) ? 'bing_ai_performance' : header.some(h => /^parent topic$/i.test(h) || /^traffic potential$/i.test(h)) ? 'ahrefs' : header.some(h => /^keyword difficulty$/i.test(h) || /^intent$/i.test(h)) ? 'semrush' : null;
    for (const line of lines.slice(1)) {
      const c = cells(line, sep), raw = c[col.keyword];
      if (!raw) continue;
      const get = k => col[k] >= 0 ? c[col[k]] : undefined;
      rows.push({ raw, normalized: norm(raw), volume: num(get('volume')), difficulty: num(get('difficulty')), cpc: num(get('cpc')),
        parent_topic: get('parent_topic') ? get('parent_topic') : null, traffic_potential: num(get('traffic_potential')), intent: get('intent') ? get('intent') : null,
        ...(col.citations >= 0 ? { citations: num(get('citations')) } : {}) });
    }
  } else {
    rows = lines.map(l => (sep ? cells(l, sep)[0] : l).trim()).filter(l => l && !l.startsWith('#'))
      .map(raw => ({ raw, normalized: norm(raw), volume: null, difficulty: null, cpc: null, parent_topic: null, traffic_potential: null, intent: null }));
  }
  rows = rows.filter(r => r.normalized.length >= 2 && r.normalized.length <= 300).slice(0, 10000);
  // one query per normalised keyword: the row with the highest volume (or, for Bing grounding queries, citations), else the first seen
  const weight = r => r.volume ?? r.citations ?? -1, best = new Map();
  for (const r of rows) { const b = best.get(r.normalized); if (!b || weight(r) > weight(b)) best.set(r.normalized, r); }
  const queries = [...best.values()]
    .sort((a, b) => weight(b) - weight(a)).map(r => r.raw);
  return { format, provider, rows, queries };
}
