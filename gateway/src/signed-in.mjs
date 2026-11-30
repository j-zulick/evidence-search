// Rebuild S4: Google results as a signed-in Chrome profile sees them, for comparison with signed-out results.
// Off by default. When on, the browser route sends the cookies of a DEDICATED Google account (never a personal one) with
// session=signed_in searches; the browser service checks the page really is signed in and refuses otherwise.
// Low volume by design: its own daily cap and pacing, on top of the browser route's. If Google shows the page signed out
// (the cookies expired or were revoked), signed-in searches pause for a day and research_status says so.
// The cookies file is a server secret: it is read from disk, never logged, never returned.
import { readFileSync } from 'node:fs';

const GOOGLE_DOMAIN = /^\.?([a-z0-9-]+\.)*google\.com$/;
const int = (v, d, min, max) => { const n = v === undefined || v === '' ? d : Number(v); if (!Number.isInteger(n) || n < min || n > max) throw Error('invalid_signed_in_configuration'); return n; };

export function signedInPolicy(env = {}) {
  const flag = env.RESEARCH_GOOGLE_SIGNED_IN_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag)) throw Error('invalid_signed_in_configuration');
  if (flag === 'false') return null;
  const file = env.RESEARCH_GOOGLE_SIGNED_IN_COOKIES_FILE;
  if (!file) throw Error('invalid_signed_in_configuration');
  return { cookiesFile: file, dailyLimit: int(env.RESEARCH_GOOGLE_SIGNED_IN_DAILY_LIMIT, 20, 1, 200), minIntervalMs: int(env.RESEARCH_GOOGLE_SIGNED_IN_INTERVAL_MS, 60000, 20000, 3600000),
    pauseMs: int(env.RESEARCH_GOOGLE_SIGNED_IN_PAUSE_MS, 86400000, 60000, 7 * 86400000) };
}

// Parse a cookie export: a JSON array (Cookie-Editor / Playwright style) or a Netscape cookies.txt. Google domains only.
export function parseCookies(text) {
  const out = [];
  const add = c => {
    const domain = String(c.domain || '').toLowerCase();
    if (!GOOGLE_DOMAIN.test(domain) || !c.name) return;
    const exp = Number(c.expires ?? c.expirationDate ?? -1);
    out.push({ name: String(c.name).slice(0, 256), value: String(c.value ?? '').slice(0, 4096), domain, path: String(c.path || '/').slice(0, 256),
      expires: Number.isFinite(exp) && exp > 0 ? Math.floor(exp) : -1, secure: c.secure !== false, httpOnly: Boolean(c.httpOnly) });
  };
  const t = String(text || '').trim();
  if (t.startsWith('[')) { for (const c of JSON.parse(t)) add(c); }
  else for (const line of t.split('\n')) {
    const l = line.replace(/^#HttpOnly_/, '');
    if (!l.trim() || l.startsWith('#')) continue;
    const [domain, , path, secure, expires, name, value] = l.split('\t');
    add({ domain, path, secure: secure === 'TRUE', expires: Number(expires), name, value, httpOnly: line.startsWith('#HttpOnly_') });
  }
  return out.slice(0, 30);   // the browser service accepts at most 30
}

export class SignedInSession {
  constructor({ policy, readFile = f => readFileSync(f, 'utf8'), now = Date.now }) {
    this.policy = policy; this.readFile = readFile; this.now = now;
    this.day = null; this.used = 0; this.last = 0; this.pausedUntil = 0; this.lastCheck = null; this.loadError = null; this.cookies = null;
  }
  get enabled() { return true; }
  #jar() {
    if (this.cookies) return this.cookies;
    try { this.cookies = parseCookies(this.readFile(this.policy.cookiesFile)); this.loadError = this.cookies.length ? null : 'no_google_cookies'; }
    catch { this.cookies = []; this.loadError = 'unreadable'; }
    return this.cookies;
  }
  // { ok: true, cookies } or { ok: false, status, retry_after_s? }
  take() {
    const t = this.now(), day = new Date(t).toISOString().slice(0, 10);
    if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.pausedUntil > t) return { ok: false, status: 'session_expired', retry_after_s: Math.ceil((this.pausedUntil - t) / 1000) };
    const cookies = this.#jar();
    if (!cookies.length) return { ok: false, status: 'session_not_configured' };
    if (this.used >= this.policy.dailyLimit) return { ok: false, status: 'daily_limit' };
    if (t - this.last < this.policy.minIntervalMs) return { ok: false, status: 'rate_limited', retry_after_s: Math.ceil((this.policy.minIntervalMs - (t - this.last)) / 1000) };
    this.used++; this.last = t;
    return { ok: true, cookies };
  }
  result(status) {
    if (status === 'signed_in') { this.lastCheck = 'signed_in'; return; }
    if (status === 'not_signed_in') { this.lastCheck = 'not_signed_in'; this.pausedUntil = this.now() + this.policy.pauseMs; this.cookies = null; }   // re-read the file after the pause
  }
  status() {
    const t = this.now();
    return { enabled: true, cookies_loaded: this.cookies ? this.cookies.length : null, ...(this.loadError ? { problem: this.loadError } : {}), used_today: this.day === new Date(t).toISOString().slice(0, 10) ? this.used : 0,
      daily_limit: this.policy.dailyLimit, last_check: this.lastCheck, paused: this.pausedUntil > t, ...(this.pausedUntil > t ? { paused_until: new Date(this.pausedUntil).toISOString() } : {}) };
  }
}

export function createSignedIn(env) { const p = signedInPolicy(env); return p ? new SignedInSession({ policy: p }) : null; }
