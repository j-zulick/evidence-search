// verify_citation: re-checks a citation against the saved evidence and (optionally) the live page.
// Deterministic checks (integrity, quote presence, drift) need no model and cost nothing.
// Semantic support is pluggable (see support.mjs); without a scorer it stays 'unreviewed'.
import { sha256hex, verifyWarc, payloadOf } from './warc.mjs';

export const VERIFICATION_SCHEMA = 'citation-verification/1.0.0';
export const DRIFT = ['unchanged', 'changed_quote_present', 'quote_removed', 'extraction_changed', 'page_gone', 'blocked_now', 'unreachable_now', 'not_checked'];
export const SUPPORT = ['supported', 'partial', 'unsupported', 'contradicted', 'unreviewed'];

// 1. Integrity of the saved snapshot (and its WARC, when available).
export function checkIntegrity(evidence, { warc = null } = {}) {
  const text = typeof evidence?.text === 'string' ? evidence.text : '';
  const stored = evidence?.hashes?.cleaned_utf8_sha256 || null;
  const cleaned_ok = stored ? sha256hex(Buffer.from(text, 'utf8')) === stored : null;
  const out = { cleaned_ok, warc_ok: null, warc_matches_evidence: null, raw_ok: null, problems: [] };
  if (cleaned_ok === false) out.problems.push('cleaned_text_hash_mismatch');
  if (warc) {
    const v = verifyWarc(warc);
    out.warc_ok = v.ok; out.problems.push(...v.problems);
    const conv = v.records.find(r => r.headers['WARC-Type'] === 'conversion');
    out.warc_matches_evidence = conv && stored ? sha256hex(conv.block) === stored : null;
    if (out.warc_matches_evidence === false) out.problems.push('warc_conversion_differs_from_evidence');
    const raw = v.records.find(r => ['response', 'resource'].includes(r.headers['WARC-Type']));
    const rawStored = evidence?.hashes?.raw_file_sha256 || null;
    if (raw && rawStored) { out.raw_ok = sha256hex(payloadOf(raw)) === rawStored; if (!out.raw_ok) out.problems.push('raw_hash_mismatch'); }
  }
  return out;
}

// 2. Is the quote still exactly where the citation says?
export function checkQuote(text, citation) {
  const quote = typeof citation?.quote === 'string' ? citation.quote : '';
  if (!quote || typeof text !== 'string') return { status: 'missing', locator: null };
  const [s, e] = Array.isArray(citation?.locators?.utf16) ? citation.locators.utf16 : [-1, -1];
  if (s >= 0 && text.slice(s, e) === quote) return { status: 'present_at_locator', locator: [s, e] };
  const i = text.indexOf(quote);
  if (i >= 0) return { status: 'moved', locator: [i, i + quote.length] };
  return { status: 'missing', locator: null };
}

// 3. Drift between the saved snapshot and the live page.
// live: { status: 'ok'|'not_found'|'gone'|'blocked'|'error', text?, raw_sha256? }
export function classifyDrift({ evidence, citation, live }) {
  if (!live) return 'not_checked';
  if (live.status === 'not_found' || live.status === 'gone') return 'page_gone';
  if (live.status === 'blocked') return 'blocked_now';
  if (live.status !== 'ok') return 'unreachable_now';
  const liveText = typeof live.text === 'string' ? live.text : '';
  if (evidence?.hashes?.cleaned_utf8_sha256 && sha256hex(Buffer.from(liveText, 'utf8')) === evidence.hashes.cleaned_utf8_sha256) return 'unchanged';
  if (live.raw_sha256 && evidence?.hashes?.raw_file_sha256 && live.raw_sha256 === evidence.hashes.raw_file_sha256) return 'extraction_changed';
  return citation?.quote && liveText.includes(citation.quote) ? 'changed_quote_present' : 'quote_removed';
}

// Where can a reader still see the cited passage?
function evidenceAvailability(integrity, quote, drift, evidence) {
  const local = integrity.cleaned_ok !== false && quote.status !== 'missing';
  const live = ['unchanged', 'changed_quote_present', 'extraction_changed'].includes(drift);
  return { live, local_snapshot: local, wayback: evidence?.archive?.wayback_url || null };
}

// Full check. fetchLive(url) -> live object (optional). scoreSupport({claim, passage}) -> {verdict, score, method} (optional).
export async function verifyCitation({ claim, citation, evidence, warc = null, fetchLive = null, scoreSupport = null, now = () => new Date().toISOString() }) {
  if (!citation || !evidence) throw new Error('citation_and_evidence_required');
  if (citation.source_id && evidence.source_id && citation.source_id !== evidence.source_id) throw new Error('source_mismatch');
  const integrity = checkIntegrity(evidence, { warc });
  const quote = checkQuote(evidence.text, citation);
  let live = null, liveError = null;
  if (fetchLive) {
    try { live = await fetchLive(citation.url || evidence.urls?.final || evidence.urls?.requested); }
    catch (e) { live = { status: 'error' }; liveError = String(e?.message || e).slice(0, 200); }
  }
  const drift = classifyDrift({ evidence, citation, live });
  let support = { verdict: 'unreviewed', score: null, method: null };
  if (scoreSupport && quote.status !== 'missing' && integrity.cleaned_ok !== false) {
    try {
      const r = await scoreSupport({ claim: String(claim || ''), passage: citation.quote });
      if (r && SUPPORT.includes(r.verdict)) support = { verdict: r.verdict, score: r.score ?? null, method: r.method ?? null };
    } catch (e) { support = { verdict: 'unreviewed', score: null, method: `error:${String(e?.message || e).slice(0, 80)}` }; }
  }
  const verifiable = integrity.cleaned_ok !== false && quote.status !== 'missing';
  return {
    schema_version: VERIFICATION_SCHEMA, checked_at: now(), source_id: evidence.source_id ?? null,
    url: citation.url || evidence.urls?.final || evidence.urls?.requested || null,
    captured_at: evidence.times?.captured_at ?? null,
    verifiable, integrity, quote, drift, live_error: liveError, support,
    evidence_available: evidenceAvailability(integrity, quote, drift, evidence),
  };
}
