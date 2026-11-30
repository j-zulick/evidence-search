// Citation-rot monitor: re-verifies saved reports' citations with verify_citation(check_live: true) and alerts
// when a citation gets worse than last time (or fails on its first check). Also reports durability: the share of
// citations still present on the live page and the share still checkable from the saved snapshot.
// Jobs are private to the client that started them, so run this with that client's token.
export const LABELS = ['unchanged', 'changed_quote_present', 'extraction_changed', 'blocked_now', 'unreachable_now', 'quote_removed', 'page_gone', 'integrity_failed', 'unknown'];
const SEVERITY = { unchanged: 0, changed_quote_present: 1, extraction_changed: 1, not_checked: 1, blocked_now: 2, unreachable_now: 2, unknown: 2, quote_removed: 3, page_gone: 4, integrity_failed: 5 };

export function normaliseVerdict(reply) {
  if (!reply || typeof reply !== 'object' || reply.error) return { label: 'unknown', detail: reply?.status };
  const i = reply.integrity || {};
  if (i.cleaned_ok === false || i.warc_ok === false || i.warc_matches_evidence === false || (Array.isArray(i.problems) && i.problems.length)) return { label: 'integrity_failed' };
  const raw = String(reply.drift ?? '').toLowerCase();
  const label = SEVERITY[raw] !== undefined && raw !== 'not_checked' ? raw : 'unknown';
  const support = reply.support?.verdict ? { verdict: reply.support.verdict, score: reply.support.score ?? null } : null;
  return { label, quote: reply.quote?.status || null, support, wayback: reply.evidence_available?.wayback ?? null };
}

export function compare(prev, cur) {
  if (!prev) return cur.label === 'unchanged' || cur.label === 'changed_quote_present' ? null : { kind: 'first_check_problem' };
  if (SEVERITY[cur.label] > SEVERITY[prev.label]) return { kind: 'worsened', from: prev.label };
  return null;
}

// Collect every citation from the given jobs' reports.
export async function collectCitations(call, jobIds) {
  const items = [], missing = [];
  for (const job_id of jobIds) {
    let r; try { r = await call('research_report', { job_id }); } catch (e) { missing.push({ job_id, error: e.message }); continue; }
    if (!r || r.error || !r.report) { missing.push({ job_id, error: r?.status || 'no_report' }); continue; }
    for (const f of r.report.findings || []) for (const c of f.citations || []) items.push({ job_id, source_id: c.source_id, quote: c.quote, claim: f.claim, url: c.url, key: `${job_id}::${c.source_id}::${c.locators?.utf16?.[0] ?? c.quote.slice(0, 40)}` });
  }
  return { items, missing };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function runRotCheck({ call, items, state = {}, now = Date.now(), maxChecks = 200, pauseMs = 3000 }) {
  const alerts = [], next = { ...state }, counts = Object.fromEntries(LABELS.map(l => [l, 0]));
  let checked = 0, skipped = 0;
  const order = [...items].sort((a, b) => (state[a.key]?.checked_at || '').localeCompare(state[b.key]?.checked_at || ''));   // oldest-checked first
  for (const it of order) {
    if (checked >= maxChecks) { skipped++; continue; }
    if (checked && pauseMs) await sleep(pauseMs);
    checked++;
    let v;
    try { v = normaliseVerdict(await call('verify_citation', { job_id: it.job_id, source_id: it.source_id, quote: it.quote, claim: it.claim?.slice(0, 1500), check_live: true })); }
    catch (e) { v = { label: 'unknown', error: String(e.message || e).slice(0, 120) }; }
    counts[v.label] = (counts[v.label] || 0) + 1;
    const change = compare(state[it.key], v);
    if (change) alerts.push({ job_id: it.job_id, source_id: it.source_id, url: it.url, label: v.label, ...change });
    next[it.key] = { label: v.label, support: v.support, checked_at: new Date(now).toISOString(), first_seen: state[it.key]?.first_seen || new Date(now).toISOString() };
  }
  const total = checked || 1;
  const durability = { checked, skipped, still_live_pct: Math.round(100 * (counts.unchanged + counts.changed_quote_present) / total), checkable_via_snapshot_pct: Math.round(100 * (checked - counts.integrity_failed - counts.unknown) / total) };
  return { checked_at: new Date(now).toISOString(), counts, durability, alerts, ok: alerts.length === 0, state: next };
}
