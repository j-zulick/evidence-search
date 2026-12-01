// Device grid page: reads ?q=&devices=&sessions=&location=&language=, asks /api/grid and draws the table.
// Every value from the gateway is written with textContent; nothing is parsed as HTML. Paths are relative, so the
// page works when the app is served under a prefix (for example /app behind nginx).
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = String(text); if (cls) e.className = cls; return e; };
  const short = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname); } catch { return String(u || ''); } };
  const form = $('grid-form'), status = $('g-status');

  function fromUrl() {
    const p = new URLSearchParams(location.search);
    $('g-q').value = p.get('q') || '';
    for (const [name, key] of [['devices', 'devices'], ['sessions', 'sessions']]) {
      const want = p.get(key); if (!want) continue;
      const set = new Set(want.split(','));
      for (const box of form.querySelectorAll(`input[name="${name}"]`)) box.checked = set.has(box.value);
    }
    return p;
  }
  function render(r) {
    const head = $('g-head'), body = $('g-body');
    head.replaceChildren(el('th', 'Page'));
    for (const c of r.conditions) head.appendChild(el('th', c.condition.replace(/\/any\/en$/, '') + (c.status === 'not_saved' ? ' (not saved)' : '')));
    body.replaceChildren();
    for (const p of r.pages) {
      const tr = el('tr', null, p.in_all ? 'all' : '');
      const td = el('td'); const a = el('a', short(p.url) + (p.url_exact === false ? ' (shown address)' : ''));
      try { const u = new URL(p.url); if (u.protocol === 'https:' || u.protocol === 'http:') { a.href = u.href; a.rel = 'noopener noreferrer'; a.target = '_blank'; } } catch {}
      a.title = p.title; td.appendChild(a); tr.appendChild(td);
      for (const rank of p.ranks) tr.appendChild(el('td', rank == null ? '–' : rank, rank == null ? 'miss' : rank <= 3 ? 'top' : ''));
      body.appendChild(tr);
    }
    $('g-caption').textContent = `"${r.query}": rank of each page under each condition. – = not in that list.`;
    const inAll = r.pages.filter(p => p.in_all).length;
    status.textContent = `${inAll} of ${r.pages.length} pages appear under every condition` + (typeof r.overlap_top === 'number' ? `; top-10 overlap ${r.overlap_top}.` : '.');
    $('g-notes').replaceChildren(...(r.notes || []).map(n => el('li', n)));
    $('g-table').hidden = false;
  }
  async function load(params) {
    if (!params.get('q')) return;
    status.textContent = 'Loading…'; $('g-table').hidden = true;
    try {
      const res = await fetch('api/grid?' + params, { headers: { 'x-requested-with': 'serpvet' } });
      const r = await res.json();
      if (!res.ok || r.error || !Array.isArray(r.pages)) { status.textContent = r.status === 'no_saved_searches' ? 'No saved searches for this query under these conditions yet.' : `Could not load the grid (${r.status || res.status}).`; return; }
      if (!r.pages.length) { status.textContent = 'The saved searches have no results to compare.'; return; }
      render(r);
    } catch { status.textContent = 'Could not reach the SerpVet app.'; }
  }
  form.addEventListener('submit', e => {
    e.preventDefault();
    const p = new URLSearchParams({ q: $('g-q').value.trim() });
    for (const name of ['devices', 'sessions']) p.set(name, [...form.querySelectorAll(`input[name="${name}"]:checked`)].map(b => b.value).join(','));
    const keep = new URLSearchParams(location.search);
    for (const k of ['location', 'language']) if (keep.get(k)) p.set(k, keep.get(k));
    history.replaceState(null, '', 'grid?' + p); load(p);
  });
  load(fromUrl());
})();
