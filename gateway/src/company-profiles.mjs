// v1.6 — company and role research profiles.
// Fixed public, keyless APIs only (no caller-supplied URLs), normalised to the gateway's
// result shape. Every source degrades to an attempt record instead of failing the call.
//
// company: Wikidata (entity facts: official site, HQ, inception, employees, industry, ticker)
//          and SEC EDGAR (CIK and recent filings; US registrants only). EDGAR's fair-access
//          policy requires a declared User-Agent with contact details, so it runs only when
//          RESEARCH_SEC_USER_AGENT is set; otherwise it is reported as skipped.
// roles:   public job-board APIs that companies publish themselves: Greenhouse, Lever and
//          Ashby. The query names the board ("acme" or "acme: seo manager"); boards are tried
//          on every provider and the ones that answer are merged.

const UA = 'research-gateway-profiles/1 (+self-hosted)';
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const stripHtml = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
const iso = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

export function companyPolicy(env = {}) {
  return Object.freeze({
    secUserAgent: env.RESEARCH_SEC_USER_AGENT || null,
    timeoutMs: Number(env.RESEARCH_PROFILE_TIMEOUT_MS || 15000),
  });
}

// ---- roles query parsing -------------------------------------------------------------
// "acme" | "acme: seo manager" | "acme, globex: growth". Board slugs are lowercase
// [a-z0-9-], so a slug can never smuggle a path or host into the fixed API URLs.
export function parseRolesQuery(query) {
  const [boardsPart, ...rest] = String(query).split(':');
  const keywords = clip(rest.join(':'), 120).toLowerCase();
  const boards = [...new Set(boardsPart.split(',').map(b => b.trim().toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '')).filter(b => b.length >= 2 && b.length <= 60))].slice(0, 3);
  return { boards, keywords };
}

export function matchesKeywords(text, keywords) {
  if (!keywords) return true;
  const hay = String(text).toLowerCase();
  return keywords.split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

const remoteFrom = (...parts) => /\bremote\b/i.test(parts.filter(Boolean).join(' '));

export function normaliseGreenhouse(data, board) {
  return (data?.jobs || []).map(j => {
    const location = clip(j.location?.name, 200) || null;
    return {
      title: clip(j.title, 300), url: j.absolute_url, content: clip(stripHtml(j.content), 1400), engines: ['greenhouse'], published_date: iso(j.updated_at),
      meta: { kind: 'job', board, provider: 'greenhouse', company: clip(j.company_name, 200) || board, location, remote: remoteFrom(location), department: clip(j.departments?.[0]?.name, 200) || null, employment_type: null, job_id: String(j.id ?? '') },
    };
  }).filter(r => r.title && /^https:\/\//.test(r.url || ''));
}

export function normaliseLever(data, board) {
  return (Array.isArray(data) ? data : []).map(j => {
    const location = clip(j.categories?.location, 200) || null;
    return {
      title: clip(j.text, 300), url: j.hostedUrl, content: clip(j.descriptionPlain || stripHtml(j.description), 1400), engines: ['lever'], published_date: iso(j.createdAt),
      meta: { kind: 'job', board, provider: 'lever', company: board, location, remote: j.workplaceType === 'remote' || remoteFrom(location), department: clip(j.categories?.department || j.categories?.team, 200) || null, employment_type: clip(j.categories?.commitment, 80) || null, job_id: String(j.id ?? '') },
    };
  }).filter(r => r.title && /^https:\/\//.test(r.url || ''));
}

export function normaliseAshby(data, board) {
  return (data?.jobs || []).filter(j => j.isListed !== false).map(j => {
    const location = clip(j.location, 200) || null;
    return {
      title: clip(j.title, 300), url: j.jobUrl, content: clip(j.descriptionPlain || stripHtml(j.descriptionHtml), 1400), engines: ['ashby'], published_date: iso(j.publishedAt),
      meta: { kind: 'job', board, provider: 'ashby', company: board, location, remote: Boolean(j.isRemote) || remoteFrom(location), department: clip(j.department || j.team, 200) || null, employment_type: clip(j.employmentType, 80) || null, job_id: String(j.id ?? ''), salary: clip(j.compensation?.compensationTierSummary, 200) || null },
    };
  }).filter(r => r.title && /^https:\/\//.test(r.url || ''));
}

// ---- company -------------------------------------------------------------------------
const WD_PROPS = { P856: 'official_website', P159: 'headquarters', P571: 'inception', P1128: 'employees', P452: 'industry', P249: 'ticker', P414: 'exchange', P1454: 'legal_form', P2139: 'revenue' };

function claimValue(c) {
  const v = c?.mainsnak?.datavalue?.value;
  if (v == null) return null;
  if (typeof v === 'string') return v;
  if (v.time) return v.time.replace(/^\+/, '').slice(0, 10).replace(/(-00)+$/, ''); // year- or month-precision dates keep only what is known
  if (v.amount) return Number(v.amount);
  if (v.id) return { id: v.id };
  return null;
}

// Pick the most recent (preferred-rank first) value of a property.
function bestClaim(claims = []) {
  const ranked = [...claims].filter(c => c.rank !== 'deprecated').sort((a, b) => (b.rank === 'preferred') - (a.rank === 'preferred'));
  for (const c of ranked) { const v = claimValue(c); if (v !== null) return v; }
  return null;
}

// entity: one wbgetentities entity; labels: id -> label for referenced items.
export function normaliseWikidataEntity(entity, labels = {}) {
  if (!entity?.id) return null;
  const facts = {};
  for (const [p, name] of Object.entries(WD_PROPS)) {
    const v = bestClaim(entity.claims?.[p]);
    if (v === null) continue;
    facts[name] = v && typeof v === 'object' && v.id ? (labels[v.id] || v.id) : v;
  }
  const label = entity.labels?.en?.value || entity.id;
  const description = entity.descriptions?.en?.value || '';
  const summary = [description, facts.headquarters && `HQ: ${facts.headquarters}`, facts.inception && `Founded: ${String(facts.inception).slice(0, 4)}`, facts.employees && `Employees: ${facts.employees}`, facts.industry && `Industry: ${facts.industry}`].filter(Boolean).join(' · ');
  return {
    title: clip(label, 300), url: `https://www.wikidata.org/wiki/${entity.id}`, content: clip(summary, 1400), engines: ['wikidata'], published_date: iso(entity.modified),
    meta: { kind: 'company', wikidata_id: entity.id, description: clip(description, 300) || null, ...facts },
  };
}

// Business signals outrank a bare website, so a company beats its namesake city or album.
export const orgScore = r => ['industry', 'exchange', 'ticker', 'employees', 'revenue'].filter(k => r.meta[k] != null).length * 2 + ['headquarters', 'official_website'].filter(k => r.meta[k] != null).length;

export const padCik = cik => String(cik).replace(/\D/g, '').padStart(10, '0');

// Best EDGAR match for a name: exact title, then all query words present, then ticker.
export function matchSecCompany(tickers, query) {
  const rows = Object.values(tickers || {});
  const q = query.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const norm = t => String(t).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(inc|corp|corporation|co|company|ltd|plc|llc|holdings|group|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const qn = norm(q);
  return rows.find(r => norm(r.title) === qn)
    || rows.find(r => qn && qn.split(' ').every(w => norm(r.title).split(' ').includes(w)))
    || rows.find(r => String(r.ticker).toLowerCase() === q)
    || null;
}

const FORMS = new Set(['10-K', '10-Q', '8-K', '20-F', '40-F', 'S-1', 'DEF 14A', '6-K']);
export function normaliseSecSubmissions(sub, max = 8) {
  const r = sub?.filings?.recent; if (!r?.form) return [];
  const cik = padCik(sub.cik);
  const out = [];
  for (let i = 0; i < r.form.length && out.length < max; i++) {
    if (!FORMS.has(r.form[i])) continue;
    const acc = String(r.accessionNumber[i]);
    const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${r.primaryDocument[i]}`;
    out.push({
      title: clip(`${sub.name} — ${r.form[i]} (${r.filingDate[i]})`, 300), url, content: clip(r.primaryDocDescription?.[i] || r.form[i], 400), engines: ['sec_edgar'], published_date: iso(r.filingDate[i]),
      meta: { kind: 'filing', form: r.form[i], filed: r.filingDate[i], report_date: r.reportDate?.[i] || null, cik, company: sub.name, tickers: sub.tickers || [], sic: sub.sicDescription || null },
    });
  }
  return out;
}

export class CompanyProfiles {
  constructor({ policy = companyPolicy({}), fetcher = fetch, now = Date.now } = {}) { this.policy = policy; this.fetcher = fetcher; this.now = now; this.secTickers = null; this.secTickersAt = 0; }

  async #json(url, headers = {}, { notFoundOk = false } = {}) {
    const res = await this.fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(this.policy.timeoutMs), headers: { accept: 'application/json', 'user-agent': UA, ...headers } });
    if (notFoundOk && res.status === 404) return null;
    if (res.status === 429) throw Error('upstream_rate_limited');
    if (!res.ok) throw Error('upstream_http_' + res.status);
    return res.json();
  }
  async #source(name, fn) {
    try { const results = await fn(); return { attempt: { engine: name, status: results.length ? 'ok' : 'no_results', accepted: results.length }, results }; }
    catch (e) { const reason = /^(upstream_\w+)$/.test(e.message) ? e.message : e.name === 'TimeoutError' ? 'timeout' : 'upstream_unavailable'; return { attempt: { engine: name, status: 'failed', reason }, results: [] }; }
  }

  wikidata(query, n) {
    return this.#source('wikidata', async () => {
      const s = new URL('https://www.wikidata.org/w/api.php');
      s.search = new URLSearchParams({ action: 'wbsearchentities', search: query, language: 'en', type: 'item', limit: String(Math.min(n, 5)), format: 'json' }).toString();
      const hits = (await this.#json(s))?.search || [];
      if (!hits.length) return [];
      const g = new URL('https://www.wikidata.org/w/api.php');
      g.search = new URLSearchParams({ action: 'wbgetentities', ids: hits.map(h => h.id).join('|'), props: 'labels|descriptions|claims|info', languages: 'en', format: 'json' }).toString();
      const entities = (await this.#json(g))?.entities || {};
      // Resolve referenced item labels (HQ city, industry, exchange) in one call.
      const refs = new Set();
      for (const e of Object.values(entities)) for (const p of Object.keys(WD_PROPS)) { const v = bestClaim(e.claims?.[p]); if (v && typeof v === 'object' && v.id) refs.add(v.id); }
      let labels = {};
      if (refs.size) {
        const l = new URL('https://www.wikidata.org/w/api.php');
        l.search = new URLSearchParams({ action: 'wbgetentities', ids: [...refs].slice(0, 50).join('|'), props: 'labels', languages: 'en', format: 'json' }).toString();
        const le = (await this.#json(l))?.entities || {};
        labels = Object.fromEntries(Object.entries(le).map(([id, e]) => [id, e.labels?.en?.value || id]));
      }
      // Keep search order; organisations (with an official site or HQ) first.
      const rows = hits.map(h => normaliseWikidataEntity(entities[h.id], labels)).filter(Boolean);
      return rows.map((r, i) => [r, i]).sort(([a, ia], [b, ib]) => orgScore(b) - orgScore(a) || ia - ib).map(([r]) => r);
    });
  }

  sec(query, n) {
    if (!this.policy.secUserAgent) return Promise.resolve({ attempt: { engine: 'sec_edgar', status: 'skipped', reason: 'no_user_agent' }, results: [] });
    const h = { 'user-agent': this.policy.secUserAgent };
    return this.#source('sec_edgar', async () => {
      if (!this.secTickers || this.now() - this.secTickersAt > 86_400_000) { this.secTickers = await this.#json('https://www.sec.gov/files/company_tickers.json', h); this.secTickersAt = this.now(); }
      const hit = matchSecCompany(this.secTickers, query);
      if (!hit) return [];
      const sub = await this.#json(`https://data.sec.gov/submissions/CIK${padCik(hit.cik_str)}.json`, h);
      return normaliseSecSubmissions(sub, n);
    });
  }

  async jobBoard(provider, board) {
    return this.#source(provider, async () => {
      const b = encodeURIComponent(board);
      if (provider === 'greenhouse') { const d = await this.#json(`https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`, {}, { notFoundOk: true }); return d ? normaliseGreenhouse(d, board) : []; }
      if (provider === 'lever') { const d = await this.#json(`https://api.lever.co/v0/postings/${b}?mode=json`, {}, { notFoundOk: true }); return d ? normaliseLever(d, board) : []; }
      const d = await this.#json(`https://api.ashbyhq.com/posting-api/job-board/${b}?includeCompensation=true`, {}, { notFoundOk: true });
      return d ? normaliseAshby(d, board) : [];
    });
  }

  async company({ query, num_results = 8 }) {
    const q = clip(query, 300); if (q.length < 2) throw Error('query_too_short');
    const n = Math.min(Math.max(1, num_results), 20);
    const parts = await Promise.all([this.wikidata(q, n), this.sec(q, n)]);
    const results = [...parts[0].results.slice(0, 3), ...parts[1].results].slice(0, n);
    return this.#envelope('company', q, results, parts.map(p => p.attempt), ['Wikidata is community-edited: check the official site before citing a fact.', 'SEC EDGAR covers US registrants only; private companies have no filings.']);
  }

  async roles({ query, num_results = 20 }) {
    const { boards, keywords } = parseRolesQuery(query);
    if (!boards.length) throw Error('query_too_short');
    const n = Math.min(Math.max(1, num_results), 50);
    const parts = await Promise.all(boards.flatMap(b => ['greenhouse', 'lever', 'ashby'].map(p => this.jobBoard(p, b).then(r => ({ ...r, attempt: { ...r.attempt, board: b } })))));
    const seen = new Set();
    const results = parts.flatMap(p => p.results).filter(r => matchesKeywords(`${r.title} ${r.meta.department || ''} ${r.meta.location || ''}`, keywords)).filter(r => !seen.has(r.url) && seen.add(r.url))
      .sort((a, b) => (Date.parse(b.published_date || 0) || 0) - (Date.parse(a.published_date || 0) || 0));
    const env = this.#envelope('roles', clip(query, 300), results.slice(0, n), parts.map(p => p.attempt), ['Only boards the company hosts on Greenhouse, Lever or Ashby are covered; a board slug that does not exist returns no results.', 'Postings can close at any time; open the posting to confirm it is live.']);
    return { ...env, boards, keywords: keywords || null, total_matches: results.length };
  }

  #envelope(profile, query, results, attempts, limitations) {
    const tried = attempts.filter(a => a.status !== 'skipped');
    const status = results.length ? (tried.every(a => a.status === 'ok' || a.status === 'no_results') ? 'ok' : 'partial') : 'degraded';
    return { status, profile, query, results, attempts, checked_at: new Date(this.now()).toISOString(), limitations };
  }
}
