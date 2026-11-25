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

  // ---- v1.4: Google-grounded answer (verbatim; never mixed into the verified report)
  async function askGrounded() {
    const q = $('objective').value.trim(), err = $('form-error');
    err.hidden = true;
    if (q.length < 5) { err.textContent = 'Please enter a question of at least 5 characters.'; err.hidden = false; $('objective').focus(); return; }
    $('grounded-btn').disabled = true; $('grounded-btn').textContent = 'Asking Google…';
    try {
      const g = await api('api/grounded', { method: 'POST', body: JSON.stringify({ objective: q }) });
      $('grounded-answer').textContent = g.answer || 'No answer was returned.';
      $('grounded-sources').replaceChildren(...(g.sources || []).map(s => { const href = safeHref(s.uri); return el('li', {}, el(href ? 'a' : 'span', href ? { href, rel: 'noopener noreferrer', target: '_blank', text: s.title || s.uri } : { text: s.title || s.uri })); }));
      const f = $('grounded-suggestions');
      if (g.suggestions_url) { f.src = g.suggestions_url; f.hidden = false; } else { f.removeAttribute('src'); f.hidden = true; }
      $('grounded-meta').textContent = [g.model, g.queries_used != null ? g.queries_used + ' Google search quer' + (g.queries_used === 1 ? 'y' : 'ies') : null, g.grounded ? null : 'answered without searching'].filter(Boolean).join(' · ');
      $('grounded').hidden = false;
    } catch (x) {
      err.textContent = x.message === 'grounding_disabled' ? 'Google-grounded answers are not configured on this server.' : x.message === 'grounding_budget_exhausted' ? 'Today\'s Google grounding budget is used up.' : 'Could not get a grounded answer (' + x.message + ').';
      err.hidden = false;
    } finally { $('grounded-btn').disabled = false; $('grounded-btn').textContent = 'Ask Google (grounded)'; }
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

  // ---- search page (v1.1): links first, no AI. Everything is rendered with textContent.
  const ENGINE_NAMES = { google: 'Google', google_direct: 'Google', bing: 'Bing', brave: 'Brave', duckduckgo: 'DuckDuckGo', duckduckgo_direct: 'DuckDuckGo', yacy: 'YaCy', wikipedia: 'Wikipedia', 'google cse': 'Google CSE', qwant: 'Qwant', startpage: 'Startpage', arxiv: 'arXiv', 'semantic scholar': 'Semantic Scholar' };
  const engineName = e => ENGINE_NAMES[e] || String(e).replace(/(^|[ _])\w/g, m => m.toUpperCase()).replace(/_/g, ' ');
  let lastSearch = null;
  const searchState = () => ({ q: $('q').value.trim(), mode: $('mode').value, time: $('time').value, lang: $('lang').value, safe: $('safe').value, filetype: $('filetype').value, site: $('site').value.trim(), exclude: $('exclude').value.trim() });
  function setSearchForm(st) {
    if (st.q != null) $('q').value = st.q;
    for (const k of ['mode', 'time', 'lang', 'safe', 'filetype']) if (st[k] != null && [...$(k).options].some(o => o.value === st[k])) $(k).value = st[k];
    for (const k of ['site', 'exclude']) if (st[k] != null) $(k).value = st[k];
    if (st.time || st.filetype || st.site || st.exclude || (st.lang && st.lang !== 'en') || (st.safe && st.safe !== '1')) $('more-filters').open = true;
  }
  function submitSearch(e, page = 1) {
    e?.preventDefault?.();
    const st = searchState(), err = $('search-error'); err.hidden = true;
    if (st.q.length < 2) { err.textContent = 'Type at least 2 characters.'; err.hidden = false; $('q').focus(); return; }
    const params = new URLSearchParams({ q: st.q, mode: st.mode, page: String(page), lang: st.lang, safe: st.safe, ...(st.time ? { time: st.time } : {}), ...(st.filetype ? { filetype: st.filetype } : {}), ...(st.site ? { site: st.site } : {}), ...(st.exclude ? { exclude: st.exclude } : {}) });
    const h = '#search?' + params;
    if (location.hash !== h) location.hash = h; else runSearch(params);
  }
  async function runSearch(params) {
    const box = $('search-results'), list = $('results'), meta = $('search-meta'), err = $('search-error');
    err.hidden = true; $('search-btn').disabled = true; meta.textContent = 'Searching…'; box.hidden = false; list.replaceChildren();
    const page = Number(params.get('page') || '1'), mode = params.get('mode') || 'compare';
    try {
      const r = await api('api/search?' + params);
      lastSearch = { params, r };
      renderResults(r, mode, page);
    } catch (x) {
      meta.textContent = '';
      err.textContent = x.message === 'user_quota_exceeded' ? 'Daily search limit reached for your account. It resets at midnight UTC.'
        : x.message === 'rate_limited' ? 'Too many searches right now. Wait a minute and try again.'
        : x.body?.hint || ('Search failed (' + x.message + ').');
      err.hidden = false;
    } finally { $('search-btn').disabled = false; }
  }
  function rankBadges(r) {
    const wrap = el('div', { class: 'ranks' });
    if (r.google_rank != null) wrap.append(badge('info', 'Google #' + r.google_rank, 'Position in Google\'s organic results'));
    for (const [e, n] of Object.entries(r.other_ranks || {}).sort((a, b) => a[1] - b[1])) wrap.append(badge('muted', engineName(e) + ' #' + n, 'Position on ' + engineName(e)));
    const label = { both: ['ok', 'Google and others agree'], google_only: ['warn', 'Only Google'], others_only: ['muted', 'Not in Google\'s results'] }[r.agreement];
    if (label) wrap.append(badge(label[0], label[1]));
    return wrap;
  }
  const LEFT = { ai_overview: 'AI Overview', aiOverview: 'AI Overview', ad: 'ads', ads: 'ads', people_also_ask: 'People also ask', peopleAlsoAsk: 'People also ask', related_questions: 'People also ask',
    answer_block: 'answer boxes', answerBox: 'answer box', answer_box: 'answer box', knowledgeGraph: 'knowledge panel', knowledge_graph: 'knowledge panel', topStories: 'top stories', top_stories: 'top stories', shopping_results: 'shopping ads' };
  function leftOutText(lo) {
    if (!lo) return '';
    const merged = new Map();
    for (const [k, v] of Object.entries(lo)) if (v && LEFT[k]) merged.set(LEFT[k], (merged.get(LEFT[k]) || 0) + v);
    return [...merged].map(([label, n]) => label === 'AI Overview' ? label : n + ' ' + label).join(', ');
  }
  function renderResults(r, mode, page) {
    const list = $('results'), meta = $('search-meta');
    const items = Array.isArray(r.results) ? r.results : [];
    list.replaceChildren();
    for (const x of items) {
      const href = safeHref(x.url); if (!href) continue;
      const a = el('a', { href, rel: 'noopener noreferrer', text: x.title || host(href) });
      list.append(el('li', { class: 'result' }, el('h3', {}, a), el('div', { class: 'where', text: host(href) + decodeURI(new URL(href).pathname).replace(/\/$/, '') }),
        x.snippet ? el('p', { text: x.snippet }) : null, rankBadges(x)));
    }
    if (!list.children.length) list.append(el('li', { class: 'muted', text: 'No results. Try other words, a wider time range, fewer filters, or another source.' }));
    const bits = [];
    if (r.google) bits.push(r.google.status === 'ok' ? 'Google via ' + (r.google.provider === 'browser' ? 'private browser' : r.google.provider) + (r.google.cached ? ' (cached)' : '') : 'Google unavailable' + (r.google.hint ? ': ' + r.google.hint : ''));
    if (r.engines?.length) bits.push((r.sources === 'open' ? 'engines: ' : 'others: ') + r.engines.map(engineName).join(', '));
    if (r.summary) bits.push(r.summary.both + ' in both · ' + r.summary.google_only + ' only Google · ' + r.summary.others_only + ' only others');
    const lo = leftOutText(r.left_out); if (lo) bits.push('left out: ' + lo);
    meta.textContent = bits.join(' · ');
    $('page-no').textContent = 'Page ' + page;
    $('prev-btn').disabled = page <= 1;
    $('next-btn').disabled = page >= 10 || !items.length;
  }
  function changePage(delta) { const p = Number(lastSearch?.params.get('page') || '1') + delta; if (p >= 1 && p <= 10) submitSearch(null, p); }
  function researchThis() { $('objective').value = $('q').value.trim(); location.hash = 'research'; setTimeout(() => $('objective').focus(), 0); }

  // ---- routing: #search[?q=…] (default) · #research · #job=<id>
  function show(view) {
    const s = view === 'search';
    $('search-view').hidden = !s; $('research-view').hidden = s;
    $('tab-search').toggleAttribute('aria-current', s); $('tab-research').toggleAttribute('aria-current', !s);
    if (s) $('tab-search').setAttribute('aria-current', 'page'); else $('tab-research').setAttribute('aria-current', 'page');
  }
  function route() {
    const h = location.hash;
    const m = /^#job=(rj_[a-f0-9]{24})$/.exec(h);
    if (m) { show('research'); openJob(m[1]); return; }
    if (h === '#research') { show('research'); return; }
    show('search');
    if (h.startsWith('#search?')) {
      const params = new URLSearchParams(h.slice(8));
      setSearchForm({ q: params.get('q'), mode: params.get('mode'), time: params.get('time') || '', lang: params.get('lang'), safe: params.get('safe'), filetype: params.get('filetype') || '', site: params.get('site') || '', exclude: params.get('exclude') || '' });
      if ((params.get('q') || '').trim().length >= 2) runSearch(params);
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    $('ask-form').addEventListener('submit', start);
    $('cancel-btn').addEventListener('click', cancel);
    $('plan-btn').addEventListener('click', previewPlan);
    $('search-form').addEventListener('submit', e => submitSearch(e, 1));
    $('prev-btn').addEventListener('click', () => changePage(-1));
    $('next-btn').addEventListener('click', () => changePage(1));
    $('research-this').addEventListener('click', researchThis);
    $('grounded-btn').addEventListener('click', askGrounded);
    window.addEventListener('hashchange', route);
    window.addEventListener('online', () => { if (current && !es) connect(lastSeq); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && current && !es && $('report').hidden) connect(lastSeq); });
    renderHistory(); route();
  });
})();
