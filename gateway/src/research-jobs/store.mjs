// Research job persistence (Phase 3.6). Local SQLite in /state, labelled storage=local_sqlite.
// JobStore is the interface; a hosted (Supabase) implementation must provide the same methods.
// Patterns ported from C18 durable.mjs TenantStore: BEGIN IMMEDIATE admission, bounded leases with backpressure,
// and "expiry alone never frees capacity" -> leases are released only by this process or by startup recovery.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export const JOB_STATES = ['queued', 'running', 'completed', 'failed', 'cancelled'];
export const CANCEL_STATES = [null, 'requested', 'acknowledged', 'settled'];
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

export class JobStore {
  // Interface documentation only; SqliteJobStore is the implementation.
  admit() { throw Error('not_implemented'); } get() { throw Error('not_implemented'); }
  transition() { throw Error('not_implemented'); } requestCancel() { throw Error('not_implemented'); }
  event() { throw Error('not_implemented'); } events() { throw Error('not_implemented'); }
  putEvidence() { throw Error('not_implemented'); } evidence() { throw Error('not_implemented'); }
  complete() { throw Error('not_implemented'); } recover() { throw Error('not_implemented'); }
}

export class SqliteJobStore extends JobStore {
  constructor(path, { now = Date.now, instance = randomBytes(8).toString('hex'), maxPerClient = 2, maxTotal = 3, dailyPerClient = 50 } = {}) {
    super();
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path); this.now = now; this.instance = instance;
    this.limits = { maxPerClient, maxTotal, dailyPerClient };
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, client TEXT NOT NULL, idem_key TEXT, input_hash TEXT NOT NULL,
        status TEXT NOT NULL, cancel_state TEXT, input TEXT NOT NULL, budgets TEXT NOT NULL, usage TEXT NOT NULL,
        stop_reason TEXT, warnings TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL, updated INTEGER NOT NULL,
        started INTEGER, finished INTEGER, lease_owner TEXT, report TEXT, report_sha256 TEXT, UNIQUE(client, idem_key));
      CREATE TABLE IF NOT EXISTS events(job TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(job, seq));
      CREATE TABLE IF NOT EXISTS evidence(job TEXT NOT NULL, source_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(job, source_id));`);
  }
  label() { return 'local_sqlite'; }
  #tx(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  #row(r) {
    if (!r) return null;
    return { id: r.id, client: r.client, status: r.status, cancel_state: r.cancel_state, input: JSON.parse(r.input), budgets: JSON.parse(r.budgets),
      usage: JSON.parse(r.usage), stop_reason: r.stop_reason, warnings: JSON.parse(r.warnings), created: r.created, updated: r.updated,
      started: r.started, finished: r.finished, lease_owner: r.lease_owner, report: r.report ? JSON.parse(r.report) : null, report_sha256: r.report_sha256 };
  }
  // Admission with idempotency. Returns {job, created} or throws backpressure / daily_job_limit / idempotency_conflict.
  admit({ client, idemKey = null, inputHash, input, budgets }) {
    return this.#tx(() => {
      if (idemKey) {
        const prior = this.db.prepare('SELECT * FROM jobs WHERE client=? AND idem_key=?').get(client, idemKey);
        if (prior) { if (prior.input_hash !== inputHash) throw Error('idempotency_conflict'); return { job: this.#row(prior), created: false }; }
      }
      const now = this.now(), dayStart = now - (now % 86400000);
      const live = this.db.prepare("SELECT count(*) n FROM jobs WHERE client=? AND status IN ('queued','running')").get(client).n;
      const total = this.db.prepare("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").get().n;
      if (live >= this.limits.maxPerClient || total >= this.limits.maxTotal) throw Error('backpressure');
      if (this.db.prepare('SELECT count(*) n FROM jobs WHERE client=? AND created>=?').get(client, dayStart).n >= this.limits.dailyPerClient) throw Error('daily_job_limit');
      const id = 'rj_' + randomBytes(12).toString('hex');
      const usage = { searches: 0, pages: 0, chars: 0, model_calls: 0 };
      this.db.prepare(`INSERT INTO jobs(id,client,idem_key,input_hash,status,input,budgets,usage,created,updated,lease_owner) VALUES(?,?,?,?,'queued',?,?,?,?,?,?)`)
        .run(id, client, idemKey, inputHash, JSON.stringify(input), JSON.stringify(budgets), JSON.stringify(usage), now, now, this.instance);
      this.#eventRaw(id, 'admitted', {});
      return { job: this.get(id), created: true };
    });
  }
  get(id) { return this.#row(this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id)); }
  getFor(client, id) { const j = this.get(id); return j && j.client === client ? j : null; }
  start(id) {
    const r = this.db.prepare("UPDATE jobs SET status='running', started=?, updated=? WHERE id=? AND status='queued' AND cancel_state IS NULL").run(this.now(), this.now(), id);
    if (r.changes) this.event(id, 'started', {}); return r.changes === 1;
  }
  usage(id, usage, warnings) {
    this.db.prepare('UPDATE jobs SET usage=?, warnings=?, updated=? WHERE id=?').run(JSON.stringify(usage), JSON.stringify(warnings || []), this.now(), id);
  }
  // Cancellation: requested (by caller) -> acknowledged (runner observed it) -> settled (terminal, no further writes).
  requestCancel(id) {
    return this.#tx(() => {
      const j = this.get(id); if (!j) return null;
      if (TERMINAL.has(j.status) || j.cancel_state) return j;
      if (j.status === 'queued') {   // never started: settle immediately
        this.db.prepare("UPDATE jobs SET status='cancelled', cancel_state='settled', stop_reason='cancelled', finished=?, updated=?, lease_owner=NULL WHERE id=?").run(this.now(), this.now(), id);
        this.#eventRaw(id, 'cancel_requested', {}); this.#eventRaw(id, 'cancel_settled', { before_start: true });
      } else {
        this.db.prepare("UPDATE jobs SET cancel_state='requested', updated=? WHERE id=?").run(this.now(), id);
        this.#eventRaw(id, 'cancel_requested', {});
      }
      return this.get(id);
    });
  }
  acknowledgeCancel(id) {
    const r = this.db.prepare("UPDATE jobs SET cancel_state='acknowledged', updated=? WHERE id=? AND cancel_state='requested'").run(this.now(), id);
    if (r.changes) this.event(id, 'cancel_acknowledged', {}); return r.changes === 1;
  }
  settleCancel(id, report, reportHash) {
    return this.#tx(() => {
      const r = this.db.prepare("UPDATE jobs SET status='cancelled', cancel_state='settled', stop_reason='cancelled', report=?, report_sha256=?, finished=?, updated=?, lease_owner=NULL WHERE id=? AND cancel_state='acknowledged' AND status='running'")
        .run(report ? JSON.stringify(report) : null, reportHash || null, this.now(), this.now(), id);
      if (r.changes) this.#eventRaw(id, 'cancel_settled', {}); return r.changes === 1;
    });
  }
  // Publish only if still running and no cancel was requested (guards against late publish after cancel).
  complete(id, { status, stopReason, report, reportHash }) {
    if (!['completed', 'failed'].includes(status)) throw Error('invalid_status');
    return this.#tx(() => {
      const r = this.db.prepare("UPDATE jobs SET status=?, stop_reason=?, report=?, report_sha256=?, finished=?, updated=?, lease_owner=NULL WHERE id=? AND status='running' AND cancel_state IS NULL")
        .run(status, stopReason, report ? JSON.stringify(report) : null, reportHash || null, this.now(), this.now(), id);
      if (r.changes) this.#eventRaw(id, status, { stop_reason: stopReason }); return r.changes === 1;
    });
  }
  #eventRaw(job, kind, data) {
    const seq = (this.db.prepare('SELECT max(seq) m FROM events WHERE job=?').get(job).m || 0) + 1;
    this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(job, seq, this.now(), kind, JSON.stringify(data).slice(0, 4000));
  }
  event(job, kind, data = {}) { this.#tx(() => this.#eventRaw(job, kind, data)); }
  events(job, after = 0, limit = 50) {
    return this.db.prepare('SELECT seq,at,kind,data FROM events WHERE job=? AND seq>? ORDER BY seq LIMIT ?').all(job, after, limit)
      .map(e => ({ seq: e.seq, at: new Date(e.at).toISOString(), kind: e.kind, data: JSON.parse(e.data) }));
  }
  putEvidence(job, record) { this.db.prepare('INSERT OR REPLACE INTO evidence VALUES(?,?,?)').run(job, record.source_id, JSON.stringify(record)); }
  evidence(job) { return this.db.prepare('SELECT record FROM evidence WHERE job=? ORDER BY rowid').all(job).map(r => JSON.parse(r.record)); }
  // Startup recovery: jobs owned by a previous process cannot still be running. Cancel requests are settled; others fail.
  recover() {
    return this.#tx(() => {
      const stale = this.db.prepare("SELECT id, cancel_state FROM jobs WHERE status IN ('queued','running') AND (lease_owner IS NULL OR lease_owner<>?)").all(this.instance);
      for (const s of stale) {
        if (s.cancel_state) this.db.prepare("UPDATE jobs SET status='cancelled', cancel_state='settled', stop_reason='cancelled', finished=?, updated=?, lease_owner=NULL WHERE id=?").run(this.now(), this.now(), s.id);
        else this.db.prepare("UPDATE jobs SET status='failed', stop_reason='interrupted_by_restart', finished=?, updated=?, lease_owner=NULL WHERE id=?").run(this.now(), this.now(), s.id);
        this.#eventRaw(s.id, 'recovered', { previous_cancel_state: s.cancel_state });
      }
      return stale.length;
    });
  }
  close() { this.db.close(); }
}
