// The device grid: how one query ranked under each condition (device, session, location, language), page by page.
// Two forms of the same table:
//  - gridText(result): a plain-text table added to every serp compare answer, so any MCP client can show it;
//  - GRID_HTML: an MCP Apps view (resource ui://serpvet/device-grid, linked from the serp tool's _meta.ui.resourceUri)
//    that hosts supporting the MCP Apps extension render in a sandboxed frame. Hosts without it ignore the link.
// Titles and addresses come from search results, so the view writes them with textContent only, never as HTML.

export const GRID_URI = 'ui://serpvet/device-grid';

// Option B: the grid on the SerpVet web app's /grid page. Set RESEARCH_APP_URL to the app's public address (https only)
// and compare answers carry grid_url, which reopens the same comparison there. The page reads saved searches only.
export function appUrlFromEnv(env = {}) {
  const v = env.RESEARCH_APP_URL; if (!v) return null;
  let u; try { u = new URL(v); } catch { throw Error('invalid_app_url'); }
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw Error('invalid_app_url');
  return u.origin + u.pathname.replace(/\/+$/, '');
}
export function gridUrl(appUrl, { query, devices, sessions, location, language }) {
  if (!appUrl || !query) return null;
  const p = new URLSearchParams({ q: query, devices: (devices || []).join(','), sessions: (sessions || []).join(',') });
  if (location) p.set('location', location);
  if (language && language !== 'en') p.set('language', language);
  return `${appUrl}/grid?${p}`;
}
export const GRID_MIME = 'text/html;profile=mcp-app';

const isGrid = r => r && typeof r === 'object' && Array.isArray(r.conditions) && Array.isArray(r.pages) && r.conditions.length >= 2;
const shortUrl = u => { try { const x = new URL(u); const p = x.pathname.length > 40 ? x.pathname.slice(0, 39) + '…' : x.pathname; return x.hostname.replace(/^www\./, '') + (p === '/' ? '' : p); } catch { return String(u || '').slice(0, 60); } };
// backslashes first, so an escaped pipe can't be undone by a backslash already in the text
const cell = s => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

// A markdown table: one row per page (best rank first, at most `max`), one column per condition; "–" where the page
// wasn't in that condition's results. Returns null for anything that isn't a compare answer.
export function gridText(result, { max = 15 } = {}) {
  if (!isGrid(result)) return null;
  const cols = result.conditions.map(c => c.status === 'not_saved' ? `${c.condition} (not saved)` : c.condition);
  const lines = [`Device grid for "${cell(result.query ?? '')}": rank of each page under each condition (– = not in that list).`, '',
    `| Page | ${cols.map(cell).join(' | ')} |`, `|---|${cols.map(() => '---:').join('|')}|`];
  for (const p of result.pages.slice(0, max)) lines.push(`| ${cell(shortUrl(p.url))}${p.url_exact === false ? ' (shown address)' : ''} | ${(p.ranks || []).map(r => r == null ? '–' : r).join(' | ')} |`);
  if (result.pages.length > max) lines.push('', `${result.pages.length - max} more pages in the JSON answer.`);
  const inAll = result.pages.filter(p => p.in_all).length;
  lines.push('', `${inAll} of ${result.pages.length} pages appear under every condition.` + (typeof result.overlap_top === 'number' ? ` Top-10 overlap: ${result.overlap_top}.` : ''));
  if (typeof result.grid_url === 'string') lines.push(`Open this grid in the SerpVet app: ${result.grid_url}`);
  return lines.join('\n');
}

export const GRID_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SerpVet device grid</title>
<style>
  :root { color-scheme: light dark; --line: color-mix(in srgb, currentColor 18%, transparent); --muted: color-mix(in srgb, currentColor 60%, transparent); }
  body { font: 13px/1.4 system-ui, sans-serif; margin: 0; padding: 12px; }
  h1 { font-size: 14px; margin: 0 0 4px; } p { margin: 0 0 10px; color: var(--muted); }
  table { border-collapse: collapse; width: 100%; } th, td { border-bottom: 1px solid var(--line); padding: 4px 6px; text-align: right; }
  th:first-child, td:first-child { text-align: left; max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  th { font-weight: 600; } td.miss { color: var(--muted); } tr.all td:first-child { font-weight: 600; }
  td.top { background: color-mix(in srgb, #2f7d4f 22%, transparent); }
</style></head>
<body><h1 id="title">Device grid</h1><p id="note">Waiting for a serp compare result…</p>
<table id="grid" hidden><thead><tr id="head"></tr></thead><tbody id="body"></tbody></table>
<script>
(() => {
  const post = msg => window.parent.postMessage(Object.assign({ jsonrpc: '2.0' }, msg), '*');
  const $ = id => document.getElementById(id);
  const text = (el, s) => { el.textContent = s == null ? '' : String(s); return el; };
  const short = u => { try { const x = new URL(u); return x.hostname.replace(/^www\\./, '') + (x.pathname === '/' ? '' : x.pathname); } catch { return String(u || ''); } };
  function render(r) {
    if (!r || !Array.isArray(r.conditions) || !Array.isArray(r.pages)) return false;
    text($('title'), 'Device grid: ' + (r.query || ''));
    const inAll = r.pages.filter(p => p.in_all).length;
    text($('note'), inAll + ' of ' + r.pages.length + ' pages appear under every condition' + (typeof r.overlap_top === 'number' ? '; top-10 overlap ' + r.overlap_top : '') + '. – = not in that list.');
    const head = $('head'); head.replaceChildren(text(document.createElement('th'), 'Page'));
    for (const c of r.conditions) head.appendChild(text(document.createElement('th'), c.condition + (c.status === 'not_saved' ? ' (not saved)' : '')));
    const body = $('body'); body.replaceChildren();
    for (const p of r.pages.slice(0, 50)) {
      const tr = document.createElement('tr'); if (p.in_all) tr.className = 'all';
      const first = text(document.createElement('td'), short(p.url) + (p.url_exact === false ? ' (shown address)' : '')); first.title = p.title || ''; tr.appendChild(first);
      for (const rank of p.ranks || []) { const td = text(document.createElement('td'), rank == null ? '–' : rank); td.className = rank == null ? 'miss' : rank <= 3 ? 'top' : ''; tr.appendChild(td); }
      body.appendChild(tr);
    }
    $('grid').hidden = false; return true;
  }
  function fromToolResult(res) {
    if (!res) return null;
    if (res.structuredContent && typeof res.structuredContent === 'object') return res.structuredContent;
    for (const c of res.content || []) if (c && c.type === 'text') { try { const j = JSON.parse(c.text); if (j && j.conditions) return j; } catch {} }
    return null;
  }
  window.addEventListener('message', e => {
    if (e.source !== window.parent) return;   // only the host frame speaks to the view
    const m = e.data; if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
    if (m.id === 1 && (m.result || m.error)) { post({ method: 'ui/notifications/initialized', params: {} }); return; }
    if (typeof m.method === 'string' && m.method.endsWith('tool-result')) render(fromToolResult(m.params));
  });
  post({ id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appCapabilities: {}, clientInfo: { name: 'serpvet-device-grid', version: '1' } } });
})();
</script></body></html>`;
