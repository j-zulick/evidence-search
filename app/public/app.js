// Evidence Search web client. No framework, no inline script (strict CSP), everything rendered with textContent.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const JOB = /^rj_[a-f0-9]{24}$/;
  const HDR = { 'content-type': 'application/json', 'x-requested-with': 'evidence-search' };
  const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'partial']);
  let current = null, es = null, watchdog = null, backoff = 1000;

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) n.append(k);
    return n;
  };
  const safeHref = u => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; } };
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const store = {
    get() { try { return JSON.parse(localStorage.getItem('es-history') || '[]').filter(h => JOB.test(h.id)).slice(0, 10); } catch { return []; } },
    add(id, q) { try { const h = [{ id, q: String(q).slice(0, 140), at: Date.now() }, ...this.get().filter(x => x.id !== id)].slice(0, 10); localStorage.setItem('es-history', JSON.stringify(h)); } catch { /* storage unavailable */ } },
  };

  function renderHistory() {
    const ul = $('history'); ul.replaceChildren();
    const h = store.get();
    if (!h.length) { ul.append(el('li', { class: 'muted', text: 'No jobs yet.' })); return; }
    for (const x of h) {
      const a = el('a', { href: '#job=' + x.id, text: x.q || x.id });
      ul.append(el('li', {}, a, el('span', { class: 'muted small', text: ' · ' + new Date(x.at).toLocaleString() })));
    }
  }

  async function api(path, opts = {}) {
    const r = await fetch(path, { ...opts, headers: { ...(opts.body ? HDR : { 'x-requested-with': 'evidence-search' }), ...(opts.headers || {}) } });
    let body = null; try { body = await r.json(); } catch { /* non-JSON */ }
    if (!r.ok || body?.error) throw Object.assign(new Error(body?.status || ('http_' + r.status)), { body, httpStatus: r.status });
    return body;
  }

  // ---- job lifecycle
  async function start(e) {
    e.preventDefault();
    const q = $('objective').value.trim(), err = $('form-error');
    err.hidden = true;
    if (q.length < 5) { err.textContent = 'Please enter a question of at least 5 characters.'; err.hidden = false; $('objective').focus(); return; }
    $('start-btn').disabled = true;
    try {
      const key = 'ui' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      const r = await api('api/jobs', { method: 'POST', body: JSON.stringify({ objective: q, max_pages: Number($('pages').value), depth: Number($('depth').value), idempotency_key: key }) });
      store.add(r.job_id, q); renderHistory();
      location.hash = 'job=' + r.job_id;
    } catch (x) {
      err.textContent = x.message === 'rate_limited' ? 'Too many requests. Wait a minute and try again.' : 'Could not start the job (' + x.message + ').';
      err.hidden = false;
    } finally { $('start-btn').disabled = false; }
  }

  async function previewPlan() {
    const q = $('objective').value.trim(), err = $('form-error');
    err.hidden = true;
    if (q.length < 5) { err.textContent = 'Please enter a question of at least 5 characters.'; err.hidden = false; $('objective').focus(); return; }
    $('plan-btn').disabled = true; $('plan-btn').textContent = 'Planning…';
    try {
      const p = await api('api/plan', { method: 'POST', body: JSON.stringify({ objective: q }) });
      $('plan-list').replaceChildren(...(p.queries || []).map(x => el('li', { text: x })));
      const who = { local: 'the local model', fallback_provider: 'the fallback model', passthrough: 'no planner (your question as-is)' }[p.planner] || p.planner;
      $('plan-note').textContent = `The first round will search these queries (planned by ${who}). Follow-up rounds add queries for gaps the draft finds.`;
      $('plan').hidden = false;
    } catch (x) { err.textContent = 'Could not preview the plan (' + x.message + ').'; err.hidden = false; }
    finally { $('plan-btn').disabled = false; $('plan-btn').textContent = 'Preview plan'; }
  }

  function openJob(id) {
    if (!JOB.test(id)) return;
    if (current === id && es) return;
    closeStream();
    current = id;
    $('job').hidden = false; $('report').hidden = true;
    $('job-id').textContent = id; $('log').replaceChildren(); $('usage').textContent = '';
    setState('connecting');
    connect(0);
  }
  function closeStream() { if (es) { es.close(); es = null; } clearTimeout(watchdog); }
  function connect(after) {
    closeStream();
    const id = current;
    es = new EventSource('api/jobs/' + id + '/events' + (after ? '?after=' + after : ''));
    const kick = () => { clearTimeout(watchdog); watchdog = setTimeout(() => { if (current === id) { closeStream(); setTimeout(() => connect(lastSeq), backoff); backoff = Math.min(backoff * 2, 15000); } }, 25000); };
    kick();
    es.addEventListener('event', m => { kick(); backoff = 1000; const e = JSON.parse(m.data); lastSeq = Math.max(lastSeq, e.seq || 0); logEvent(e); });
    es.addEventListener('state', m => { kick(); const s = JSON.parse(m.data); setState(s.state, s); });
    es.addEventListener('upstream', () => { kick(); setState('waiting for gateway'); });
    es.addEventListener('done', m => { const s = JSON.parse(m.data); closeStream(); setState(s.state, s); if (s.state !== 'unknown') loadReport(id); });
    es.onerror = () => { /* EventSource retries by itself; the watchdog handles stalls */ };
  }
  let lastSeq = 0;
  function setState(state, s) {
    const p = $('job-state'); p.textContent = state; p.dataset.state = state;
    $('cancel-btn').hidden = !(state === 'queued' || state === 'running');
    if (s?.usage) $('usage').textContent = `${s.usage.searches ?? 0} searches · ${s.usage.pages ?? 0} pages read · ${s.usage.model_calls ?? 0} model calls` + (s.cancel_state ? ` · cancel ${s.cancel_state}` : '');
  }
  const KIND = { planned: 'Planned queries', search: 'Searched', follow_up: 'Follow-up queries', read: 'Read', synthesizing: 'Writing report', completed: 'Done', cancelled: 'Cancelled', failed: 'Failed', wayback_started: 'Archiving', wayback: 'Archived', wayback_finished: 'Archive done' };
  function logEvent(e) {
    const d = e.data || {};
    let detail = '';
    if (Array.isArray(d.queries)) detail = d.queries.join(' · ');
    else if (d.query) detail = `“${d.query}”` + (d.results != null ? ` → ${d.results} results` : '');
    else if (d.url) detail = (d.source_id ? d.source_id + ' ' : '') + host(d.url);
    else if (d.stop_reason) detail = d.stop_reason;
    $('log').append(el('li', { 'data-kind': e.kind }, el('span', { class: 'k', text: KIND[e.kind] || e.kind }), el('span', { class: 'd', text: detail })));
  }
  async function cancel() {
    $('cancel-btn').disabled = true;
    try { await api('api/jobs/' + current + '/cancel', { method: 'POST', body: '{}' }); } catch { /* state stream shows the outcome */ }
    finally { $('cancel-btn').disabled = false; }
  }

  // ---- report
  async function loadReport(id) {
    let r;
    try { r = (await api('api/jobs/' + id + '/report')).report; } catch { return; }
    if (current !== id || !r) return;
    $('report').hidden = false;
    for (const [a, f] of [['exp-md', 'markdown'], ['exp-json', 'json'], ['exp-docx', 'docx'], ['exp-package', 'package']]) $(a).href = `api/jobs/${id}/export?format=${f}`;
    $('summary').textContent = r.summary || (r.status === 'cancelled' ? 'Cancelled: no report was published. Saved evidence is listed below.' : 'No summary was produced.');
    const src = Object.fromEntries((r.sources || []).map(s => [s.source_id, s]));
    const ol = $('findings'); ol.replaceChildren();
    (r.findings || []).forEach(f => {
      const cites = el('ul', { class: 'cites' });
      for (const c of f.citations || []) cites.append(citation(id, f.claim, c, src[c.source_id]));
      ol.append(el('li', { class: 'finding' }, el('p', { class: 'claim', text: f.claim }), cites));
    });
    list('contradictions', (r.contradictions || []).map(c => `${c.description} (${(c.source_ids || []).join(', ')})`));
    list('unsupported', (r.unsupported || []).map(u => u.claim));
    list('gaps', r.gaps || []);
    const so = $('sources'); so.replaceChildren();
    for (const s of r.sources || []) {
      const href = safeHref(s.url);
      const name = el(href ? 'a' : 'span', href ? { href, rel: 'noopener noreferrer', target: '_blank', text: s.title || s.url } : { text: s.title || s.url });
      const meta = [s.source_id, host(s.url), s.source_type?.type === 'primary' ? 'primary source' : null, s.renderer, s.failure ? 'failed: ' + s.failure : (s.warc_sha256 ? 'WARC ' + s.warc_sha256.slice(0, 10) + '…' : null)].filter(Boolean).join(' · ');
      so.append(el('li', { id: 'src-' + s.source_id }, name, el('div', { class: 'muted small', text: meta })));
    }
    $('limitations').textContent = (r.limitations || []).join(' · ');
    $('report-h').focus?.();
  }
  function list(name, items) {
    $(name + '-wrap').hidden = !items.length;
    $(name).replaceChildren(...items.map(t => el('li', { text: t })));
  }
  const DRIFT = {
    unchanged: ['ok', 'Live page unchanged'], changed_quote_present: ['info', 'Page changed · quote still there'],
    quote_removed: ['bad', 'Quote removed from live page'], extraction_changed: ['warn', 'Page layout changed'],
    page_gone: ['bad', 'Page gone · snapshot kept'], blocked_now: ['warn', 'Blocked now · snapshot kept'],
    unreachable_now: ['warn', 'Unreachable now · snapshot kept'], not_checked: ['muted', 'Live page not checked'],
  };
  const SUPPORT = { supported: ['ok', 'Supports the claim'], unsupported: ['warn', 'May not fully support the claim'], contradicted: ['bad', 'Contradicts the claim'], unreviewed: ['muted', 'Support not scored'] };
  function badge(kind, text, title) { return el('span', { class: 'badge ' + kind, text, title }); }
  function citation(id, claim, c, s) {
    const badges = el('div', { class: 'badges' }, badge('ok', '✓ Exact quote in saved copy', 'Matched character-for-character in the hashed capture'));
    const btn = el('button', { type: 'button', class: 'ghost small', text: 'Re-check live' });
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Checking…';
      try {
        const v = await api('api/jobs/' + id + '/verify', { method: 'POST', body: JSON.stringify({ source_id: c.source_id, quote: c.quote, claim, check_live: true }) });
        badges.replaceChildren();
        const integ = v.integrity?.problems?.length ? badge('bad', 'Snapshot integrity failed', v.integrity.problems.join('; ')) : badge('ok', '✓ Snapshot intact', 'Text hash and WARC digests valid');
        const q = v.quote?.status === 'present_at_locator' ? badge('ok', '✓ Quote at saved position') : v.quote?.status === 'moved' ? badge('info', 'Quote moved in snapshot') : badge('bad', 'Quote missing from snapshot');
        const [dk, dt] = DRIFT[v.drift] || ['muted', String(v.drift)];
        const sv = v.support?.verdict || 'unreviewed';
        const [sk, st] = SUPPORT[sv] || ['muted', sv];
        badges.append(integ, q, badge(dk, dt), badge(sk, st + (typeof v.support?.score === 'number' ? ` (${v.support.score.toFixed(2)})` : ''), v.support?.method || ''));
        btn.textContent = 'Checked ' + new Date(v.checked_at || Date.now()).toLocaleTimeString();
      } catch (x) { btn.disabled = false; btn.textContent = 'Retry check'; badges.append(badge('warn', 'Check failed: ' + x.message)); }
    });
    const href = safeHref(c.url || s?.url);
    const cite = el('div', { class: 'cite-meta small' },
      el('a', { href: '#src-' + c.source_id, text: c.source_id }), document.createTextNode(' · '),
      href ? el('a', { href, rel: 'noopener noreferrer', target: '_blank', text: host(href) }) : document.createTextNode(''),
      document.createTextNode(c.locators?.utf16 ? ` · chars ${c.locators.utf16[0]}–${c.locators.utf16[1]}` : ''));
    return el('li', { class: 'cite' }, el('blockquote', { text: c.quote }), cite, el('div', { class: 'actions' }, badges, btn));
  }

  // ---- routing
  function route() {
    const m = /^#job=(rj_[a-f0-9]{24})$/.exec(location.hash);
    if (m) openJob(m[1]);
  }
  document.addEventListener('DOMContentLoaded', () => {
    $('ask-form').addEventListener('submit', start);
    $('cancel-btn').addEventListener('click', cancel);
    $('plan-btn').addEventListener('click', previewPlan);
    window.addEventListener('hashchange', route);
    window.addEventListener('online', () => { if (current && !es) connect(lastSeq); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && current && !es && $('report').hidden) connect(lastSeq); });
    renderHistory(); route();
  });
})();
