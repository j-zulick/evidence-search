// Evidence records + exact-quote citation validation (Phase 3.7 / 3.8).
// Record shape follows the N03 evidence contract (n03.evidence/1.0.1): separate requested/final/canonical URLs,
// mandatory capture time with nullable publication time, discovery metadata, backend/renderer, hash domains,
// and distinct locator domains (utf16, codepoint, utf8_byte, paragraph) with no silent offset conversion.
// Unknown metadata stays null. Exact quotation membership is NOT a semantic-support verdict.
import { createHash } from 'node:crypto';

export const EVIDENCE_SCHEMA = 'n03.evidence/1.0.1';
export const COVERAGE = ['complete', 'partial', 'empty', 'blocked', 'stale', 'truncated', 'failed', 'unknown'];
const sha = s => createHash('sha256').update(s, 'utf8').digest('hex');

export function coverageOf(page, maxChars) {
  if (!page) return 'failed';
  if (page.status && page.status !== 'ok') return page.status === 'blocked_url' ? 'blocked' : 'failed';
  const text = page.text || '';
  if (!text.trim()) return 'empty';
  if (page.full_length > maxChars || page.next_char != null) return 'truncated';
  const c = page.coverage || {};
  if (c.truncated === true || c.complete === false) return 'partial';
  return 'complete';
}

// page: read_page result (status ok) or failure; discovery: {engine, query, rank, language, title, snippet, published_date}
export function buildEvidence({ sourceId, requestedUrl, page, discovery = {}, capturedAt, maxChars }) {
  const ok = page && page.status === 'ok';
  const text = ok ? String(page.text || '').slice(0, maxChars) : '';
  return {
    schema_version: EVIDENCE_SCHEMA, kind: 'fetch', source_id: sourceId, source_version: 1,
    title: ok ? (page.title ?? discovery.title ?? null) : (discovery.title ?? null),
    urls: { requested: requestedUrl, final: ok ? (page.final_url || null) : null, canonical: null },
    times: { captured_at: capturedAt, published_at: discovery.published_date || null },
    discovery: { engine: discovery.engine ?? null, query: discovery.query ?? null, rank: discovery.rank ?? null, language: discovery.language ?? null },
    backend: { name: 'personal-research-gateway', renderer: ok ? (page.coverage?.renderer || page.coverage?.extractor || 'native') : null, extractor_version: ok ? (page.coverage?.extractor_version ?? null) : null },
    hashes: { raw_file_sha256: ok && typeof page.raw?.body_base64 === 'string' ? createHash('sha256').update(Buffer.from(page.raw.body_base64, 'base64')).digest('hex') : null, cleaned_utf8_sha256: ok ? sha(text) : null, upstream_content_hash: ok ? (page.content_hash ?? null) : null },
    coverage: coverageOf(page, maxChars),
    failure: ok ? null : (page?.status || 'read_failed'),
    limitations: ok ? (page.limitations || []).slice(0, 10) : [],
    text,
  };
}

// Locate an exact quote. Returns all four locator domains for the FIRST occurrence, or null.
export function locate(text, quote) {
  if (typeof text !== 'string' || typeof quote !== 'string' || !quote) return null;
  const u16 = text.indexOf(quote);
  if (u16 < 0) return null;
  const before = text.slice(0, u16);
  const cp = [...before].length, cpLen = [...quote].length;
  const b = Buffer.byteLength(before, 'utf8'), bLen = Buffer.byteLength(quote, 'utf8');
  const pStart = before.split('\n\n').length - 1, pEnd = pStart + quote.split('\n\n').length;
  return { utf16: [u16, u16 + quote.length], codepoint: [cp, cp + cpLen], utf8_byte: [b, b + bLen], paragraph: [pStart, pEnd] };
}

export const QUOTE_MIN = 12, QUOTE_MAX = 600;
// Validate model draft citations against stored evidence. Exact substring only; no whitespace or case normalisation.
// Findings without at least one valid citation are moved to `unsupported`, never published as findings.
export function validateCitations(draft, evidence) {
  const byId = new Map(evidence.filter(e => e.text).map(e => [e.source_id, e]));
  const findings = [], unsupported = [], rejected = [];
  for (const f of Array.isArray(draft?.findings) ? draft.findings.slice(0, 30) : []) {
    const claim = typeof f?.claim === 'string' ? f.claim.trim().slice(0, 1500) : '';
    if (!claim) continue;
    const citations = [];
    for (const c of Array.isArray(f.citations) ? f.citations.slice(0, 6) : []) {
      const src = byId.get(c?.source_id), quote = typeof c?.quote === 'string' ? c.quote : '';
      const reason = !src ? 'unknown_source' : quote.length < QUOTE_MIN ? 'quote_too_short' : quote.length > QUOTE_MAX ? 'quote_too_long' : null;
      const loc = reason ? null : locate(src.text, quote);
      if (!loc) { rejected.push({ claim: claim.slice(0, 200), source_id: c?.source_id ?? null, reason: reason || 'quote_not_found_exactly' }); continue; }
      citations.push({ source_id: src.source_id, quote, locators: loc, url: src.urls.final || src.urls.requested, cleaned_utf8_sha256: src.hashes.cleaned_utf8_sha256, semantic_support: 'unreviewed' });
    }
    (citations.length ? findings : unsupported).push(citations.length ? { claim, citations } : { claim, reason: 'no_exact_citation' });
  }
  const ids = new Set(byId.keys());
  const contradictions = (Array.isArray(draft?.contradictions) ? draft.contradictions.slice(0, 10) : [])
    .map(c => ({ description: String(c?.description || '').slice(0, 1000), source_ids: (Array.isArray(c?.source_ids) ? c.source_ids : []).filter(s => ids.has(s)) }))
    .filter(c => c.description && c.source_ids.length >= 2);
  const strings = (a, n, len) => (Array.isArray(a) ? a : []).filter(x => typeof x === 'string' && x.trim()).slice(0, n).map(x => x.trim().slice(0, len));
  return { summary: typeof draft?.summary === 'string' ? draft.summary.trim().slice(0, 3000) : null, findings, unsupported, rejected_citations: rejected,
    contradictions, gaps: strings(draft?.gaps, 10, 500), uncertainty: typeof draft?.uncertainty === 'string' ? draft.uncertainty.slice(0, 1000) : null };
}

// C18 output-contract rule: no secret-like keys anywhere in published output.
export function assertNoSecretFields(value, depth = 0) {
  if (depth > 14) throw Error('output_depth');
  if (Array.isArray(value)) return value.forEach(v => assertNoSecretFields(v, depth + 1));
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    // A credential name (token, auth_token, client_secret, api_key…), not a count such as max_output_tokens or context_tokens.
    if (/(^|[_-])token$|password|secret|authorization|cookie|api.?key/i.test(k)) throw Error('secret_field');
    assertNoSecretFields(v, depth + 1);
  }
}
