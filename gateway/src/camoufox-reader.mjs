// Camoufox (stealth Firefox) reader: last-resort renderer for pages that block normal browsers.
// Talks to the private camoufox-reader service (bound to the Docker bridge, never public).
// No CAPTCHA solving, no cookie reuse: the service uses a fresh browser context per page.
const BLOCK_MARKERS = ['just a moment', 'attention required', 'verify you are human', 'are you a robot', 'press & hold',
  'checking your browser', 'unusual traffic', 'access denied', 'captcha', 'enable javascript and cookies', 'page unavailable'];
export function looksBlocked(text = '', title = '', httpStatus = null) {
  const t = (title || '').toLowerCase(), body = (text || '').slice(0, 4000).toLowerCase();
  if (BLOCK_MARKERS.some(m => t.includes(m))) return true;
  if ((httpStatus === 403 || httpStatus === 429 || httpStatus === 503) && body.trim().length < 1500) return true;
  return body.trim().length < 1500 && BLOCK_MARKERS.some(m => body.includes(m));
}
export function camoufoxPolicy(env = {}) {
  const flag = env.RESEARCH_CAMOUFOX_ENABLED ?? 'true';
  if (!['true', 'false'].includes(flag)) throw Error('invalid_camoufox_configuration');
  if (flag === 'false') return null;
  const u = new URL(env.RESEARCH_CAMOUFOX_URL || 'http://172.17.0.1:8790');
  if (!['http:', 'https:'].includes(u.protocol)) throw Error('invalid_camoufox_configuration');
  const int = (v, d, min, max) => { const n = v === undefined ? d : Number(v); if (!Number.isInteger(n) || n < min || n > max) throw Error('invalid_camoufox_configuration'); return n; };
  return { endpoint: u.href.replace(/\/+$/, ''), timeoutMs: int(env.RESEARCH_CAMOUFOX_TIMEOUT_MS, 40000, 5000, 60000),
    dailyLimit: int(env.RESEARCH_CAMOUFOX_DAILY_LIMIT, 300, 1, 100000), maxChars: int(env.RESEARCH_CAMOUFOX_MAX_CHARS, 200000, 1000, 200000) };
}
export class CamoufoxReader {
  constructor({ policy, fetchImpl = fetch, now = Date.now }) {
    this.policy = policy; this.fetch = fetchImpl; this.now = now; this.day = null; this.used = 0; this.failures = 0; this.cooldownUntil = 0;
    this.counters = { calls: 0, ok: 0, blocked: 0, failed: 0, busy: 0, quota: 0, cooldown_skips: 0 };
  }
  status() { return { enabled: true, endpoint: this.policy.endpoint, used_today: this.used, daily_limit: this.policy.dailyLimit,
    cooling_down: this.cooldownUntil > this.now(), counters: { ...this.counters } }; }
  async read(url, { signal } = {}) {
    this.counters.calls++;
    const fail = (outcome, extra = {}) => ({ status: 'failed', extractor: 'camoufox', url, outcome, ...extra });
    if (this.cooldownUntil > this.now()) { this.counters.cooldown_skips++; return fail('cooldown'); }
    const day = new Date(this.now()).toISOString().slice(0, 10); if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used >= this.policy.dailyLimit) { this.counters.quota++; return fail('daily_limit'); }
    this.used++;
    const timeout = AbortSignal.timeout(this.policy.timeoutMs + 25000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const res = await this.fetch(this.policy.endpoint + '/read', { method: 'POST', signal: combined, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, timeout_ms: this.policy.timeoutMs, max_chars: this.policy.maxChars }) });
      let body = {}; try { body = await res.json(); } catch {}
      if (res.status === 429 || body.status === 'busy') { this.counters.busy++; return fail('busy'); }
      if (body.status === 'blocked_url') return fail('blocked_url');
      if (body.status !== 'ok') { this.#failure(); return fail(body.error === 'hard_timeout' ? 'timeout' : 'render_failed'); }
      const text = typeof body.text === 'string' ? body.text : '';
      this.failures = 0;
      if (!text.trim() || looksBlocked(text, body.title, body.http_status)) { this.counters.blocked++; return fail('blocked_by_site', { http_status: body.http_status ?? null, title: body.title ?? null }); }
      this.counters.ok++;
      return { status: 'ok', extractor: 'camoufox', renderer: body.renderer || 'camoufox', url, final_url: body.final_url || url, title: body.title ?? null,
        http_status: body.http_status ?? null, markdown: text, truncated: !!body.text_truncated, total_chars: text.length, returned_chars: text.length,
        retrieved_at: new Date(this.now()).toISOString() };
    } catch (e) {
      if (signal?.aborted) return fail('cancelled');
      this.#failure(); return fail(e?.name === 'TimeoutError' ? 'timeout' : 'transport_error');
    }
  }
  #failure() { this.counters.failed++; this.failures = Math.min(10, this.failures + 1);
    if (this.failures >= 3) this.cooldownUntil = this.now() + Math.min(3600000, 60000 * 2 ** (this.failures - 3)); }
}
export function createCamoufox(env) { const p = camoufoxPolicy(env); return p ? new CamoufoxReader({ policy: p }) : null; }
