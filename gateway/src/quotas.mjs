// v1.1: per-client daily quotas, so the gateway can be shared (several users, a public demo client) without one client
// using up the search engines or the model budget. Limits live in clients.json next to each client's tool grants:
//   { "id": "alice", "token_sha256": "…", "tools": [...], "limits": { "per_minute": 20, "per_day": 300, "tools": { "google_search": 40, "research_start": 10 } } }
// RESEARCH_DEFAULT_DAILY_LIMIT applies to clients without their own per_day (unset = no daily limit, the old behaviour).
// Counts are kept per UTC day in one small file under the state directory, so a restart does not reset anyone's usage.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export function validateLimits(l, toolNames) {
  if (l === undefined) return true;
  if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
  const okInt = (v, max) => v === undefined || (Number.isInteger(v) && v >= 0 && v <= max);
  if (!okInt(l.per_minute, 10000) || !okInt(l.per_day, 10_000_000)) return false;
  if (l.tools !== undefined) {
    if (!l.tools || typeof l.tools !== 'object' || Array.isArray(l.tools)) return false;
    for (const [k, v] of Object.entries(l.tools)) if (!toolNames.includes(k) || !okInt(v, 10_000_000)) return false;
  }
  return Object.keys(l).every(k => ['per_minute', 'per_day', 'tools'].includes(k));
}

export class QuotaStore {
  constructor({ file = null, defaultPerDay = null, now = Date.now } = {}) {
    this.file = file; this.defaultPerDay = defaultPerDay; this.now = now; this.day = null; this.used = {}; this.saveTimer = null;
    if (file) { try { const j = JSON.parse(readFileSync(file, 'utf8')); this.day = j.day; this.used = j.used || {}; } catch {} }
  }
  #roll() { const d = new Date(this.now()).toISOString().slice(0, 10); if (d !== this.day) { this.day = d; this.used = {}; } }
  resetsAt() { const t = new Date(this.now()); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1)).toISOString(); }
  retryAfterS() { return Math.max(1, Math.ceil((Date.parse(this.resetsAt()) - this.now()) / 1000)); }
  limitsFor(client) {
    const l = client?.limits || {};
    return { per_minute: l.per_minute ?? null, per_day: l.per_day ?? this.defaultPerDay ?? null, tools: l.tools || {} };
  }
  usage(client) { this.#roll(); const u = this.used[client.id] || { total: 0, tools: {} }; return { client: client.id, day: this.day, resets_at: this.resetsAt(), limits: this.limitsFor(client), used: { total: u.total, tools: { ...u.tools } } }; }
  // Reserve one call of `tool`. Returns null when allowed, else the refusal body.
  take(client, tool) {
    this.#roll();
    const lim = this.limitsFor(client);
    const u = this.used[client.id] || (this.used[client.id] = { total: 0, tools: {} });
    if (lim.per_day != null && u.total >= lim.per_day) return { error: 'quota_exceeded', scope: 'daily_total', limit: lim.per_day, used: u.total, resets_at: this.resetsAt() };
    const tl = lim.tools[tool];
    if (tl != null && (u.tools[tool] || 0) >= tl) return { error: 'quota_exceeded', scope: 'daily_tool', tool, limit: tl, used: u.tools[tool] || 0, resets_at: this.resetsAt() };
    u.total++; u.tools[tool] = (u.tools[tool] || 0) + 1;
    this.#scheduleSave();
    return null;
  }
  #scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, 500); this.saveTimer.unref?.();
  }
  flush() {
    if (!this.file) return;
    try { mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 }); writeFileSync(this.file + '.tmp', JSON.stringify({ day: this.day, used: this.used }), { mode: 0o600 }); renameSync(this.file + '.tmp', this.file); } catch {}
  }
}
