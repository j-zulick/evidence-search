

// AI Overview audit: capture Google's AI Overview as shown, then grade it with an independent check.
//   capture  - store the overview's text, cited links, provider, conditions and response hash (SERP store).
//   evaluate - split the text into claims; for each claim, read the pages the overview cites and look for support;
//              then, independently, search the claim with Google and the cited domains left out and read the top
//              results. Support is judged by exact match, word overlap, and (when configured) the NLI scorer; an
//              optional blind LLM judge (any non-Google model) only breaks ties and never sees that the claim came
//              from Google. The evaluator reads captures through a read-only view: it cannot change what it grades.
//   report   - per overview and over time: citation fidelity, support rate, verdicts and cited domains.
// Verdict per claim: supported_by_citation, supported_elsewhere_only, contradicted, unsupported, unchecked.
// Gemini grounded answers are never captured or evaluated here (the Gemini API terms forbid it).

// One Markdown table cell: backslashes and pipes escaped, line breaks folded.
const cell = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const STOP = new Set('a an and are as at be by can for from has have in is it its may more most not of on or so that the their there these this to was were what when which who will with you your'.split(' '));
const words = s => String(s || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)?.filter(w => w.length > 2 && !STOP.has(w)) || [];
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const norm = s => String(s || '').toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();

// Deterministic claim splitter: sentences of 25-400 characters, without headings or link-title fragments; at most `max`.
export function splitClaims(text, { max = 12 } = {}) {
  const out = [], seen = new Set();
  for (const part of String(text || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/u)) {
    const c = part.trim().replace(/^[-•*\d.)\s]+/, '');
    if (c.length < 25 || c.length > 400 || !/[.!?]$/.test(c) || words(c).length < 4) continue;
    const k = norm(c); if (seen.has(k)) continue; seen.add(k);
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

// The passage in `text` that best matches the claim: exact match first, else the window of 1-3 sentences with the
// highest share of the claim's content words.
export function bestPassage(claim, text) {
  const t = String(text || ''); if (!t) return { passage: null, overlap: 0, exact: false };
  const c = norm(claim).replace(/[.!?]$/, '');
  const i = norm(t).indexOf(c);
  if (c.length >= 25 && i >= 0) return { passage: claim, overlap: 1, exact: true };
  const cw = new Set(words(claim)); if (!cw.size) return { passage: null, overlap: 0, exact: false };
  const sents = t.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).slice(0, 3000);
  let best = { passage: null, overlap: 0, exact: false };
  for (let k = 0; k < sents.length; k++) for (let n = 1; n <= 3 && k + n <= sents.length; n++) {
    const p = sents.slice(k, k + n).join(' '); if (p.length > 1500) break;
    const pw = new Set(words(p)); let hit = 0; for (const w of cw) if (pw.has(w)) hit++;
    const overlap = hit / cw.size;
    if (overlap > best.overlap + 1e-9) best = { passage: p, overlap: Math.round(overlap * 1000) / 1000, exact: false };
  }
  return best;
}

const lexical = ({ overlap, exact }) => exact ? 'supported' : overlap >= 0.75 ? 'supported' : overlap >= 0.5 ? 'partial' : 'unsupported';

export function auditPolicy(env = {}) {
  const n = (v, d, min, max) => { const x = v === undefined || v === '' ? d : Number(v); if (!Number.isInteger(x) || x < min || x > max) throw Error('invalid_ai_overview_audit_configuration'); return x; };
  return { dailyLimit: n(env.RESEARCH_AIO_AUDIT_DAILY_LIMIT, 30, 0, 1000), maxClaims: n(env.RESEARCH_AIO_AUDIT_MAX_CLAIMS, 8, 1, 20),
    maxCitedPages: n(env.RESEARCH_AIO_AUDIT_MAX_CITED_PAGES, 4, 0, 10), independentReads: n(env.RESEARCH_AIO_AUDIT_INDEPENDENT_READS, 2, 0, 5) };
}

export class AiOverviewAudit {
  // store: SerpStore. read(url, signal) -> { text }. search(query, { exclude_domains }, signal) -> { results: [{url}] }.
  // score({ claim, passage }) -> { verdict, score, method } (NLI; optional). judge: same shape (blind LLM; optional).
  // guard(url, page, signal) -> { keep, text, record } (PageVet; optional). When set, the scorer and the judge only see
  // passages from the guard's cleaned text, and nothing from a page it keeps out; exact and overlap matching still use
  // the page as read.
  constructor({ store, read, search = null, score = null, judge = null, guard = null, policy = auditPolicy(), now = () => new Date() }) {
    this.store = store; this.read = read; this.search = search; this.score = score; this.judge = judge; this.guard = guard; this.policy = policy; this.now = now;
    this.day = null; this.used = 0;
  }
  status() { return { enabled: true, daily_limit: this.policy.dailyLimit, used_today: this.day === this.now().toISOString().slice(0, 10) ? this.used : 0, nli: Boolean(this.score), blind_judge: Boolean(this.judge) }; }

  // features: a serp_features answer (or any { query, snapshots:[{ ai_overview, provider, coverage, raw_sha256 }] }).
  capture(client, features, { device = 'desktop', session = 'signed_out', location = null, language = 'en' } = {}) {
    const snap = (features?.snapshots || []).filter(s => s?.ai_overview && (s.ai_overview.text || s.ai_overview.references?.length)).at(-1);
    if (!snap) return { status: features?.snapshots?.some(s => s?.present?.ai_overview) ? 'ai_overview_not_readable' : 'no_ai_overview', query: features?.query ?? null };
    const id = this.store.saveAiOverview(client, { query: features.query, provider: snap.provider, coverage: snap.coverage, device, session, location, language,
      captured_at: snap.captured_at, text: snap.ai_overview.text, references: snap.ai_overview.references, raw_sha256: snap.ai_overview_raw_sha256 || snap.raw_sha256 || null });
    return { status: 'ok', overview_id: id, query: features.query, provider: snap.provider, claims: splitClaims(snap.ai_overview.text, { max: this.policy.maxClaims }).length,
      references: snap.ai_overview.references.length };
  }

  // passage: from the page as read (mechanical verdict). mp: the passage a model may see (same, or from guarded text).
  async #judgeOne(claim, passage, mp = passage) {
    let r = lexical(passage);
    let method = passage.exact ? 'exact' : 'overlap';
    if (this.score && mp?.passage) {
      try { const s = await this.score({ claim, passage: mp.passage }); if (s?.verdict && s.verdict !== 'unreviewed') { r = s.verdict; method = s.method || 'nli'; }
        if (s?.borderline && this.judge) { const j = await this.judge({ claim, passage: mp.passage }); if (j?.verdict && j.verdict !== 'unreviewed') { r = j.verdict; method += '->' + (j.method || 'judge'); } } }
      catch { /* keep the mechanical verdict */ }
    } else if (this.judge && mp?.passage && r === 'partial') {
      try { const j = await this.judge({ claim, passage: mp.passage }); if (j?.verdict && j.verdict !== 'unreviewed') { r = j.verdict; method += '->' + (j.method || 'judge'); } } catch {}
    }
    return { verdict: r, method };
  }
  // Read one page and, with a guard, attach the text a model may see (null when the guard keeps the page out).
  async #readPage(url, signal, counts) {
    const p = await this.read(url, signal);
    const out = { url, text: p?.text || '' };
    if (this.guard && out.text) {
      let g; try { g = await this.guard(url, p, signal); } catch { g = { keep: false, text: null, record: { status: 'unavailable' } }; }
      out.model_text = g.keep ? (g.text || '') : null;
      if (counts) counts[g.record?.status === 'ok' ? 'pages_guarded' : g.keep ? 'pages_unguarded' : 'pages_kept_out']++;
    }
    return out;
  }
  async #check(claim, pages) {
    let best = null, contra = null;
    for (const p of pages) {
      if (!p.text) continue;
      const passage = bestPassage(claim, p.text);
      const mp = this.guard ? (p.model_text ? bestPassage(claim, p.model_text) : null) : passage;
      const j = await this.#judgeOne(claim, passage, mp);
      const row = { url: p.url, verdict: j.verdict, method: j.method, overlap: passage.overlap, quote: passage.passage ? passage.passage.slice(0, 300) : null };
      if (j.verdict === 'supported') return { support: row };
      if (j.verdict === 'contradicted' && !contra) contra = row;
      if (j.verdict === 'partial' && (!best || passage.overlap > best.overlap)) best = row;
    }
    return { support: null, partial: best, contradiction: contra };
  }

  async evaluate(client, overviewId, { independent = true, signal } = {}) {
    const day = this.now().toISOString().slice(0, 10); if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used >= this.policy.dailyLimit) return { status: 'daily_limit', error: true };
    const view = this.store.readOnlyCaptures(client);
    const o = view.get(overviewId);
    if (!o) return { status: 'not_found', error: true };
    this.used++;
    const guardCounts = this.guard ? { pages_guarded: 0, pages_unguarded: 0, pages_kept_out: 0 } : null;
    const claims = splitClaims(o.text, { max: this.policy.maxClaims });
    const cited = [];
    for (const r of o.references.slice(0, this.policy.maxCitedPages)) {
      if (signal?.aborted) break;
      try { const p = await this.#readPage(r.url, signal, guardCounts); cited.push({ ...p, status: p.text ? 'read' : 'empty' }); }
      catch (e) { cited.push({ url: r.url, text: '', status: e?.code || 'read_failed' }); }
    }
    const citedDomains = [...new Set(o.references.map(r => r.domain || hostOf(r.url)).filter(Boolean))];
    const rows = [];
    for (const claim of claims) {
      if (signal?.aborted) break;
      const c = await this.#check(claim, cited);
      let verdict = c.support ? 'supported_by_citation' : null, elsewhere = null;
      if (!verdict && independent && this.search && this.policy.independentReads > 0) {
        try {
          const s = await this.search(claim, { exclude_domains: citedDomains }, signal);
          const urls = (s?.results || []).map(x => x.url).filter(u => u && !citedDomains.some(d => (hostOf(u) || '').endsWith(d))).slice(0, this.policy.independentReads);
          const pages = [];
          for (const u of urls) { try { pages.push(await this.#readPage(u, signal, guardCounts)); } catch { pages.push({ url: u, text: '' }); } }
          const e = await this.#check(claim, pages);
          elsewhere = e.support || e.contradiction || e.partial || null;
          if (e.support) verdict = 'supported_elsewhere_only';
          else if (e.contradiction && !c.partial) verdict = 'contradicted';
        } catch { /* independent check unavailable: the citation verdict stands */ }
      }
      if (!verdict) verdict = c.contradiction && !c.partial ? 'contradicted' : cited.some(p => p.text) || elsewhere ? 'unsupported' : 'unchecked';
      rows.push({ claim, verdict, citation: c.support || c.partial || c.contradiction || null, elsewhere });
    }
    const count = v => rows.filter(r => r.verdict === v).length;
    const checked = rows.filter(r => r.verdict !== 'unchecked').length;
    const rate = (a, b) => b ? Math.round(a / b * 1000) / 1000 : null;
    const summary = { claims: rows.length, checked, supported_by_citation: count('supported_by_citation'), supported_elsewhere_only: count('supported_elsewhere_only'),
      unsupported: count('unsupported'), contradicted: count('contradicted'), unchecked: count('unchecked'),
      citation_fidelity: rate(count('supported_by_citation'), checked), support_rate: rate(count('supported_by_citation') + count('supported_elsewhere_only'), checked),
      cited_pages_read: cited.filter(p => p.text).length, cited_pages: cited.length, cited_domains: citedDomains, ...(guardCounts ? { guard: guardCounts } : {}) };
    const method = ['split:sentences', 'match:exact+overlap', this.score ? 'nli' : null, this.judge ? 'blind_judge:tiebreak' : null, this.guard && (this.score || this.judge) ? 'model_input:pagevet_guarded' : null, independent && this.search ? 'independent:search_excluding_google_and_cited' : null].filter(Boolean).join(' ');
    const evaluation_id = this.store.saveEvaluation(client, overviewId, { method, claims: rows, summary, evaluated_at: this.now().toISOString() });
    return { status: 'ok', evaluation_id, overview_id: overviewId, query: o.query, captured_at: o.captured_at, provider: o.provider, method, summary, claims: rows,
      notes: ['Verdicts judge each claim against the cited pages first, then against independent sources found without Google.',
        'Word overlap and NLI are signals; a human should read any claim marked contradicted or unsupported before quoting this audit.'] };
  }

  report(client, { query = null, limit = 20, format = 'markdown' } = {}) {
    const evs = this.store.evaluations(client, { query, limit });
    if (!evs.length) return { status: 'no_evaluations', error: true };
    const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
    if (format === 'json') return { status: 'ok', format: 'json', evaluations: evs };
    const lines = [`# AI Overview audit${query ? `: ${query}` : ''}`, '', `${evs.length} evaluation(s), newest first.`, '',
      '| Captured | Query | Device / session | Claims | Supported by citation | Supported elsewhere only | Unsupported | Contradicted | Citation fidelity | Support rate |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...evs.map(e => `| ${e.captured_at.slice(0, 16).replace('T', ' ')} | ${cell(e.query)} | ${e.device} / ${e.session} | ${e.summary.claims} | ${e.summary.supported_by_citation} | ${e.summary.supported_elsewhere_only} | ${e.summary.unsupported} | ${e.summary.contradicted} | ${pct(e.summary.citation_fidelity)} | ${pct(e.summary.support_rate)} |`)];
    const last = evs[0];
    lines.push('', `## Latest: ${last.query}`, '', '| Claim | Verdict | Evidence |', '|---|---|---|',
      ...last.claims.map(c => `| ${cell(c.claim.slice(0, 160))} | ${c.verdict.replace(/_/g, ' ')} | ${(c.citation || c.elsewhere) ? `${(c.citation || c.elsewhere).url}${(c.citation || c.elsewhere).quote ? ` — "${cell((c.citation || c.elsewhere).quote.slice(0, 100))}"` : ''}` : '–'} |`),
      '', `_Method: ${last.method}. Citation fidelity = claims supported by a page the overview cites, out of claims checked. Support rate also counts claims supported only by independent sources. AI Overviews vary between looks; compare several captures before drawing conclusions._`);
    return { status: 'ok', format: 'markdown', content: lines.join('\n') + '\n', evaluations: evs.length };
  }
}
