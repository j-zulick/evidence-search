// Optional third-party copies on the Internet Archive (Save Page Now 2) — wayback-20261109.
// PRIVACY: Wayback captures are PUBLIC. Off globally by default (RESEARCH_WAYBACK=off); when on, nothing is sent
// unless research_archive is called for a specific report (per-report opt-in). Only public http(s) URLs that were
// already read through the gateway are submitted; URLs that look like they carry credentials are skipped.
// API: POST https://web.archive.org/save (form: url, if_not_archived_within) + GET /save/status/<job_id>,
// header "Authorization: LOW <access>:<secret>" (free archive.org account keys).
const SENSITIVE = /(token|key|sig|signature|auth|session|sess|password|passwd|pwd|secret|code|otp|jwt|apikey|access)/i;
export function waybackPolicy(env = {}) {
  const mode = env.RESEARCH_WAYBACK ?? 'off';
  if (!['off', 'on'].includes(mode)) throw Error('invalid_wayback_configuration');
  const int = (v, d, lo, hi) => { const n = v === undefined ? d : Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw Error('invalid_wayback_configuration'); return n; };
  return { enabled: mode === 'on', configured: Boolean(env.WAYBACK_ACCESS_KEY && env.WAYBACK_SECRET_KEY),
    auth: env.WAYBACK_ACCESS_KEY && env.WAYBACK_SECRET_KEY ? `LOW ${env.WAYBACK_ACCESS_KEY}:${env.WAYBACK_SECRET_KEY}` : null,
    intervalMs: int(env.RESEARCH_WAYBACK_INTERVAL_MS, 10000, 5000, 600000), maxPerReport: int(env.RESEARCH_WAYBACK_MAX_PER_REPORT, 20, 1, 100),
    dailyLimit: int(env.RESEARCH_WAYBACK_DAILY_LIMIT, 100, 1, 2000), pollMs: int(env.RESEARCH_WAYBACK_POLL_MS, 5000, 100, 60000), pollTries: int(env.RESEARCH_WAYBACK_POLL_TRIES, 12, 1, 60) };
}
export function safeToArchive(url) {
  let u; try { u = new URL(url); } catch { return { ok: false, reason: 'invalid_url' }; }
  if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, reason: 'scheme' };
  if (u.username || u.password) return { ok: false, reason: 'credentials_in_url' };
  if (u.port && !['80', '443'].includes(u.port)) return { ok: false, reason: 'nonstandard_port' };
  for (const k of u.searchParams.keys()) if (SENSITIVE.test(k)) return { ok: false, reason: 'sensitive_query_parameter' };
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(u.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes(':')) return { ok: false, reason: 'not_a_public_hostname' };
  return { ok: true };
}
export class WaybackArchiver {
  constructor({ policy, fetchImpl = fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
    this.p = policy; this.fetch = fetchImpl; this.now = now; this.sleep = sleep; this.day = null; this.used = 0; this.last = 0;
    this.counters = { submitted: 0, archived: 0, failed: 0, skipped: 0 };
  }
  status() { return { enabled: this.p.enabled, configured: this.p.configured, used_today: this.used, daily_limit: this.p.dailyLimit, counters: { ...this.counters } }; }
  async archive(url, { signal } = {}) {
    const day = new Date(this.now()).toISOString().slice(0, 10); if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used >= this.p.dailyLimit) return { status: 'daily_limit' };
    const wait = this.p.intervalMs - (this.now() - this.last); if (this.last && wait > 0) await this.sleep(wait);
    this.last = this.now(); this.used++; this.counters.submitted++;
    const headers = { accept: 'application/json', authorization: this.p.auth, 'content-type': 'application/x-www-form-urlencoded' };
    try {
      const r = await this.fetch('https://web.archive.org/save', { method: 'POST', headers, signal, redirect: 'error',
        body: new URLSearchParams({ url, if_not_archived_within: '30d', capture_outlinks: '0', capture_screenshot: '0' }).toString() });
      const b = await r.json().catch(() => ({}));
      if (r.status === 429) { this.counters.failed++; return { status: 'rate_limited' }; }
      if (!r.ok || !b.job_id) {
        // Already archived recently: SPN2 may answer with the existing snapshot instead of a job.
        if (b.timestamp && b.original_url) { this.counters.archived++; return { status: 'archived', wayback_url: `https://web.archive.org/web/${b.timestamp}/${b.original_url}`, timestamp: b.timestamp }; }
        this.counters.failed++; return { status: 'failed', reason: String(b.status_ext || b.message || `http_${r.status}`).slice(0, 120) };
      }
      for (let i = 0; i < this.p.pollTries; i++) {
        await this.sleep(this.p.pollMs);
        const s = await this.fetch('https://web.archive.org/save/status/' + encodeURIComponent(b.job_id), { headers: { accept: 'application/json', authorization: this.p.auth }, signal, redirect: 'error' });
        const j = await s.json().catch(() => ({}));
        if (j.status === 'success' && j.timestamp && j.original_url) { this.counters.archived++; return { status: 'archived', wayback_url: `https://web.archive.org/web/${j.timestamp}/${j.original_url}`, timestamp: j.timestamp }; }
        if (j.status === 'error') { this.counters.failed++; return { status: 'failed', reason: String(j.status_ext || j.message || 'error').slice(0, 120) }; }
      }
      this.counters.failed++; return { status: 'failed', reason: 'poll_timeout' };
    } catch (e) { this.counters.failed++; return { status: 'failed', reason: e?.name === 'AbortError' ? 'aborted' : 'network' }; }
  }
}
