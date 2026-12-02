// Rebuild S3: one SERP store for every saved search.
// Each search is kept with the conditions it ran under (client, query, engines, device, location, language, session,
// time), every engine's outcome and the merged result records. The GEO tracker writes its runs here, and comparisons
// (device vs device, signed-in vs signed-out) read from it. Built on Node's own SQLite (node:sqlite), so no new dependency.
// Each client sees only its own rows.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEVICES, SESSIONS } from './record.mjs';
import { createHash } from 'node:crypto';

const CLIENT = /^[a-z0-9_-]{1,60}$/;
const SCHEMA_VERSION = 2;
const normQuery = q => String(q || '').trim().toLowerCase().replace(/\s+/g, ' ');
const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const json = v => JSON.stringify(v ?? null);
const parse = v => { try { return JSON.parse(v); } catch { return null; } };
const bad = code => Object.assign(Error(code), { code });

export class SerpStore {
  // file: path to the SQLite file, or ':memory:' for tests.
  constructor({ file, now = () => new Date() }) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.now = now;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS searches (
        id INTEGER PRIMARY KEY, client TEXT NOT NULL, source TEXT NOT NULL, query TEXT NOT NULL, query_norm TEXT NOT NULL,
        engines TEXT NOT NULL, device TEXT NOT NULL, location TEXT, language TEXT NOT NULL, session TEXT NOT NULL,
        fetched_at TEXT NOT NULL, status TEXT NOT NULL, coverage TEXT, engine_outcomes TEXT, left_out TEXT, label TEXT);
      CREATE INDEX IF NOT EXISTS searches_key ON searches (client, query_norm, device, location, language, session, fetched_at);
      CREATE TABLE IF NOT EXISTS results (
        search_id INTEGER NOT NULL REFERENCES searches(id) ON DELETE CASCADE, fused_rank INTEGER NOT NULL, url TEXT NOT NULL,
        url_key TEXT NOT NULL, host TEXT, title TEXT, snippet TEXT, ranks TEXT NOT NULL, engines_agreeing INTEGER NOT NULL,
        independent_sources INTEGER, segment TEXT NOT NULL DEFAULT 'organic', PRIMARY KEY (search_id, fused_rank));
      CREATE INDEX IF NOT EXISTS results_url ON results (url_key);
      CREATE TABLE IF NOT EXISTS ai_overviews (
        id INTEGER PRIMARY KEY, client TEXT NOT NULL, query TEXT NOT NULL, query_norm TEXT NOT NULL, provider TEXT NOT NULL, coverage TEXT,
        device TEXT NOT NULL, location TEXT, language TEXT NOT NULL, session TEXT NOT NULL, captured_at TEXT NOT NULL,
        text TEXT, text_sha256 TEXT, refs TEXT NOT NULL, raw_sha256 TEXT);
      CREATE INDEX IF NOT EXISTS ai_overviews_key ON ai_overviews (client, query_norm, captured_at);
      CREATE TABLE IF NOT EXISTS ai_overview_evaluations (
        id INTEGER PRIMARY KEY, overview_id INTEGER NOT NULL REFERENCES ai_overviews(id) ON DELETE CASCADE, client TEXT NOT NULL,
        evaluated_at TEXT NOT NULL, method TEXT NOT NULL, claims TEXT NOT NULL, summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prefs (client TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (client, kind, name));
      CREATE TABLE IF NOT EXISTS keyword_lists (client TEXT NOT NULL, name TEXT NOT NULL, imported_at TEXT NOT NULL, rows TEXT NOT NULL, PRIMARY KEY (client, name));
      CREATE TABLE IF NOT EXISTS geo_runs (
        client TEXT NOT NULL, set_name TEXT NOT NULL, run_at TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (client, set_name, run_at));
      CREATE TABLE IF NOT EXISTS answers (
        id INTEGER PRIMARY KEY, client TEXT NOT NULL, query TEXT NOT NULL, query_norm TEXT NOT NULL, engine TEXT NOT NULL, model TEXT,
        device TEXT NOT NULL, location TEXT, language TEXT NOT NULL, session TEXT NOT NULL, captured_at TEXT NOT NULL, source TEXT NOT NULL,
        status TEXT NOT NULL, answer TEXT, answer_sha256 TEXT, citations TEXT NOT NULL, checks TEXT, summary TEXT, cost_usd REAL);
      CREATE INDEX IF NOT EXISTS answers_key ON answers (client, query_norm, engine, captured_at);
      CREATE TABLE IF NOT EXISTS domain_signals (domain TEXT PRIMARY KEY, tracker_hosts TEXT NOT NULL, tracker_count INTEGER NOT NULL, checked_at TEXT NOT NULL);
    `);
    this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
  }
  close() { this.db.close(); }
  status() {
    const n = t => this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    return { enabled: true, schema_version: SCHEMA_VERSION, searches: n('searches'), results: n('results'), geo_runs: n('geo_runs'), ai_overviews: n('ai_overviews'), ai_overview_evaluations: n('ai_overview_evaluations'), answers: n('answers') };
  }

  // Save one registry search answer (SearchRegistry.search). Returns the new search id.
  saveSearch(client, answer, { source = 'search', label = null } = {}) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const req = answer?.request || {};
    const device = req.device || 'desktop', session = req.session || 'signed_out';
    if (!DEVICES.includes(device) || !SESSIONS.includes(session)) throw bad('invalid_arguments');
    const engines = Array.isArray(req.engines) ? req.engines.join(',') : String(req.engines ?? 'free');
    this.db.exec('BEGIN');
    try {
      const { lastInsertRowid: id } = this.db.prepare(`INSERT INTO searches (client, source, query, query_norm, engines, device, location, language, session, fetched_at, status, coverage, engine_outcomes, left_out, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(client, String(source).slice(0, 40), String(answer.query || '').slice(0, 300), normQuery(answer.query), engines, device,
        req.location && req.location !== 'none' ? req.location : null, req.language || 'en', session, answer.fetched_at || this.now().toISOString(), String(answer.status || 'unknown'),
        json(answer.coverage), json(answer.engines), json(answer.left_out), label ? String(label).slice(0, 80) : null);
      const ins = this.db.prepare(`INSERT INTO results (search_id, fused_rank, url, url_key, host, title, snippet, ranks, engines_agreeing, independent_sources, segment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const r of answer.results || []) {
        ins.run(id, r.fused_rank, r.url, r.url_key, hostOf(r.url), r.title ?? null, r.snippet ?? null, json(r.ranks), r.engines_agreeing ?? 0, r.independent_sources ?? null, r.url_exact === false ? 'displayed_url' : (r.segments || ['organic'])[0]);   // displayed_url: the address the page showed, not exact
      }
      this.db.exec('COMMIT');
      return Number(id);
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  #row(s) {
    return { id: s.id, source: s.source, query: s.query, engines: s.engines, device: s.device, location: s.location, language: s.language, session: s.session,
      fetched_at: s.fetched_at, status: s.status, label: s.label, coverage: parse(s.coverage), engine_outcomes: parse(s.engine_outcomes), left_out: parse(s.left_out) };
  }
  results(client, id) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const s = this.db.prepare('SELECT id FROM searches WHERE id = ? AND client = ?').get(id, client);
    if (!s) return null;
    return this.db.prepare('SELECT fused_rank, url, url_key, host, title, snippet, ranks, engines_agreeing, independent_sources, segment FROM results WHERE search_id = ? ORDER BY fused_rank')
      .all(id).map(r => ({ ...r, ranks: parse(r.ranks), ...(r.segment === 'displayed_url' ? { url_exact: false } : {}) }));
  }

  // Saved searches for a client, newest first. Filters: query (exact, case-insensitive), device, session, location, language, since, label.
  history(client, { query = null, device = null, session = null, location, language = null, since = null, label = null, limit = 50 } = {}) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const where = ['client = ?'], args = [client];
    if (query) { where.push('query_norm = ?'); args.push(normQuery(query)); }
    if (device) { where.push('device = ?'); args.push(device); }
    if (session) { where.push('session = ?'); args.push(session); }
    if (location !== undefined) { where.push(location === null ? 'location IS NULL' : 'location = ?'); if (location !== null) args.push(location); }
    if (language) { where.push('language = ?'); args.push(language); }
    if (since) { where.push('fetched_at >= ?'); args.push(since); }
    if (label) { where.push('label = ?'); args.push(label); }
    args.push(Math.min(500, Math.max(1, limit)));
    return this.db.prepare(`SELECT * FROM searches WHERE ${where.join(' AND ')} ORDER BY fetched_at DESC, id DESC LIMIT ?`).all(...args).map(s => this.#row(s));
  }

  // The latest saved search for each condition, side by side, with every page's rank under each condition.
  // conditions: [{ device, session, location, language }] (2-6). Missing fields match the defaults.
  compare(client, { query, conditions, top = 10 }) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    if (!Array.isArray(conditions) || conditions.length < 2 || conditions.length > 6) throw bad('invalid_arguments');
    const label = c => [c.device || 'desktop', c.session || 'signed_out', c.location || 'any', c.language || 'en'].join('/');
    const sides = conditions.map(c => {
      const [s] = this.history(client, { query, device: c.device || 'desktop', session: c.session || 'signed_out', location: c.location ?? null, language: c.language || 'en', limit: 1 });
      return { condition: label(c), search: s || null, results: s ? this.results(client, s.id).slice(0, top) : [] };
    });
    const pages = new Map();
    sides.forEach((side, i) => side.results.forEach(r => {
      if (!pages.has(r.url_key)) pages.set(r.url_key, { url: r.url, url_key: r.url_key, title: r.title, ranks: Array(sides.length).fill(null) });
      pages.get(r.url_key).ranks[i] = r.fused_rank;
    }));
    const rows = [...pages.values()].map(p => {
      const seen = p.ranks.filter(x => x != null);
      return { ...p, in_all: seen.length === sides.length, spread: seen.length > 1 ? Math.max(...seen) - Math.min(...seen) : null };
    }).sort((a, b) => Math.min(...a.ranks.map(x => x ?? 1e9)) - Math.min(...b.ranks.map(x => x ?? 1e9)) || a.url_key.localeCompare(b.url_key));
    const keysOf = side => new Set(side.results.map(r => r.url_key));
    const overlap = sides.length === 2 && sides.every(s => s.search)
      ? (() => { const a = keysOf(sides[0]), b = keysOf(sides[1]); const inter = [...a].filter(k => b.has(k)).length, union = new Set([...a, ...b]).size; return union ? Math.round(inter / union * 1000) / 1000 : null; })()
      : null;
    return {
      status: sides.every(s => s.search) ? 'ok' : sides.some(s => s.search) ? 'partial' : 'no_saved_searches',
      query, conditions: sides.map(s => ({ condition: s.condition, search_id: s.search?.id ?? null, fetched_at: s.search?.fetched_at ?? null, status: s.search?.status ?? 'not_saved' })),
      pages: rows, overlap_top: overlap,
      notes: ['Each column is the latest saved search for that condition; searches taken at different times can differ for reasons other than the condition.',
        'A single difference cannot identify its cause: device, session, location and time all change what Google shows.'],
    };
  }

  // AI Overviews: captured as shown (text, cited links, provider, conditions, response hash). Kept private to the client.
  saveAiOverview(client, o) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const device = o.device || 'desktop', session = o.session || 'signed_out';
    if (!DEVICES.includes(device) || !SESSIONS.includes(session) || !o.query) throw bad('invalid_arguments');
    const text = o.text ? String(o.text).slice(0, 8000) : null;
    const refs = (o.references || []).slice(0, 40).map((r, i) => ({ index: i, url: String(r.url), title: r.title ?? null, domain: r.domain ?? null }));
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO ai_overviews (client, query, query_norm, provider, coverage, device, location, language, session, captured_at, text, text_sha256, refs, raw_sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(client, String(o.query).slice(0, 300), normQuery(o.query), String(o.provider || 'unknown'), o.coverage ?? null, device,
      o.location ?? null, o.language || 'en', session, o.captured_at || this.now().toISOString(), text, text ? createHash('sha256').update(text).digest('hex') : null, JSON.stringify(refs), o.raw_sha256 ?? null);
    return Number(lastInsertRowid);
  }
  #aio(r) { return r && { id: r.id, query: r.query, provider: r.provider, coverage: r.coverage, device: r.device, location: r.location, language: r.language, session: r.session,
    captured_at: r.captured_at, text: r.text, text_sha256: r.text_sha256, references: parse(r.refs) || [], raw_sha256: r.raw_sha256 }; }
  aiOverview(client, id) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    return this.#aio(this.db.prepare('SELECT * FROM ai_overviews WHERE id = ? AND client = ?').get(id, client)) || null;
  }
  aiOverviews(client, { query = null, limit = 20 } = {}) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const rows = query ? this.db.prepare('SELECT * FROM ai_overviews WHERE client = ? AND query_norm = ? ORDER BY captured_at DESC, id DESC LIMIT ?').all(client, normQuery(query), Math.min(200, limit))
      : this.db.prepare('SELECT * FROM ai_overviews WHERE client = ? ORDER BY captured_at DESC, id DESC LIMIT ?').all(client, Math.min(200, limit));
    return rows.map(r => this.#aio(r));
  }
  saveEvaluation(client, overviewId, { method, claims, summary, evaluated_at = this.now().toISOString() }) {
    if (!this.aiOverview(client, overviewId)) throw bad('not_found');
    const { lastInsertRowid } = this.db.prepare('INSERT INTO ai_overview_evaluations (overview_id, client, evaluated_at, method, claims, summary) VALUES (?, ?, ?, ?, ?, ?)')
      .run(overviewId, client, evaluated_at, String(method), JSON.stringify(claims), JSON.stringify(summary));
    return Number(lastInsertRowid);
  }
  evaluations(client, { overviewId = null, query = null, limit = 50 } = {}) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const where = ['e.client = ?'], args = [client];
    if (overviewId) { where.push('e.overview_id = ?'); args.push(overviewId); }
    if (query) { where.push('o.query_norm = ?'); args.push(normQuery(query)); }
    args.push(Math.min(500, limit));
    return this.db.prepare(`SELECT e.*, o.query, o.captured_at, o.provider, o.device, o.session FROM ai_overview_evaluations e JOIN ai_overviews o ON o.id = e.overview_id
      WHERE ${where.join(' AND ')} ORDER BY o.captured_at DESC, e.id DESC LIMIT ?`).all(...args)
      .map(r => ({ id: r.id, overview_id: r.overview_id, query: r.query, captured_at: r.captured_at, provider: r.provider, device: r.device, session: r.session,
        evaluated_at: r.evaluated_at, method: r.method, claims: parse(r.claims), summary: parse(r.summary) }));
  }
  // Answer-engine answers (ChatGPT, Perplexity, Gemini, Google AI Mode): the answer, its citations and their checks.
  saveAnswer(client, a) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const device = a.device || 'desktop', session = a.session || 'signed_out';
    if (!DEVICES.includes(device) || !SESSIONS.includes(session) || !a.query || !/^[a-z_]{2,30}$/.test(a.engine || '')) throw bad('invalid_arguments');
    const answer = a.answer ? String(a.answer).slice(0, 20000) : null;
    const cites = (a.citations || []).slice(0, 50).map((c, i) => ({ index: i, url: String(c.url), title: c.title ?? null, inline: c.inline ?? null, claims: (c.claims || []).slice(0, 5) }));
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO answers (client, query, query_norm, engine, model, device, location, language, session, captured_at, source, status, answer, answer_sha256, citations, checks, summary, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(client, String(a.query).slice(0, 300), normQuery(a.query), a.engine, a.model ?? null, device, a.location ?? null,
      a.language || 'en', session, a.captured_at || this.now().toISOString(), String(a.source || 'live').slice(0, 40), String(a.status || 'ok').slice(0, 40), answer,
      answer ? createHash('sha256').update(answer).digest('hex') : null, JSON.stringify(cites), a.checks ? JSON.stringify(a.checks) : null, a.summary ? JSON.stringify(a.summary) : null,
      Number.isFinite(a.cost_usd) ? a.cost_usd : null);
    return Number(lastInsertRowid);
  }
  answers(client, { query = null, engine = null, limit = 20 } = {}) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const where = ['client = ?'], args = [client];
    if (query) { where.push('query_norm = ?'); args.push(normQuery(query)); }
    if (engine) { where.push('engine = ?'); args.push(engine); }
    args.push(Math.min(200, limit));
    return this.db.prepare(`SELECT * FROM answers WHERE ${where.join(' AND ')} ORDER BY captured_at DESC, id DESC LIMIT ?`).all(...args).map(r => ({ id: r.id, query: r.query, engine: r.engine, model: r.model,
      device: r.device, location: r.location, language: r.language, session: r.session, captured_at: r.captured_at, source: r.source, status: r.status, answer: r.answer, answer_sha256: r.answer_sha256,
      citations: parse(r.citations) || [], checks: parse(r.checks), summary: parse(r.summary), cost_usd: r.cost_usd }));
  }
  // What an evaluator may see: AI Overview captures, read-only. It cannot change what it grades.
  readOnlyCaptures(client) { return Object.freeze({ get: id => this.aiOverview(client, id) }); }

  // Per-client saved lenses and domain rules (kind 'lens' or 'rules').
  setPref(client, kind, name, value) {
    if (!CLIENT.test(client) || !['lens', 'rules'].includes(kind) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) throw bad('invalid_arguments');
    this.db.prepare('INSERT OR REPLACE INTO prefs (client, kind, name, value, updated_at) VALUES (?, ?, ?, ?, ?)').run(client, kind, name, JSON.stringify(value), this.now().toISOString());
  }
  pref(client, kind, name) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const r = this.db.prepare('SELECT value FROM prefs WHERE client = ? AND kind = ? AND name = ?').get(client, kind, name);
    return r ? parse(r.value) : null;
  }
  // Imported keyword lists (rows as imported, missing metrics kept as null).
  saveKeywords(client, name, rows) {
    if (!CLIENT.test(client) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(name)) throw bad('invalid_arguments');
    this.db.prepare('INSERT OR REPLACE INTO keyword_lists (client, name, imported_at, rows) VALUES (?, ?, ?, ?)').run(client, name, this.now().toISOString(), JSON.stringify(rows));
  }
  keywords(client, name) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    const r = this.db.prepare('SELECT imported_at, rows FROM keyword_lists WHERE client = ? AND name = ?').get(client, name);
    return r ? { name, imported_at: r.imported_at, rows: parse(r.rows) } : null;
  }

  // Per-domain page signals (ad/tracker hosts seen the last time one of the domain's pages was read). A property of the
  // domain, not of a client: no client id, URL or query is kept. Each read replaces the domain's row with the latest.
  saveDomainSignal(domain, trackerHosts, checkedAt = this.now().toISOString()) {
    const d = String(domain || '').toLowerCase().replace(/^www\./, '');
    if (!/^(?=.{1,253}$)[a-z0-9.-]+$/.test(d) || !Array.isArray(trackerHosts)) throw bad('invalid_arguments');
    const hosts = [...new Set(trackerHosts.map(String))].slice(0, 100);
    this.db.prepare(`INSERT INTO domain_signals (domain, tracker_hosts, tracker_count, checked_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(domain) DO UPDATE SET tracker_hosts = excluded.tracker_hosts, tracker_count = excluded.tracker_count, checked_at = excluded.checked_at`)
      .run(d, JSON.stringify(hosts), hosts.length, checkedAt);
  }
  // Signals for these domains: Map domain -> { tracker_hosts, tracker_count, checked_at } (domains never read are absent).
  domainSignals(domains) {
    const list = [...new Set([...(domains || [])].map(d => String(d || '').toLowerCase().replace(/^www\./, '')).filter(Boolean))].slice(0, 500);
    const out = new Map();
    const get = this.db.prepare('SELECT domain, tracker_hosts, tracker_count, checked_at FROM domain_signals WHERE domain = ?');
    for (const d of list) { const r = get.get(d); if (r) out.set(d, { tracker_hosts: parse(r.tracker_hosts) || [], tracker_count: r.tracker_count, checked_at: r.checked_at }); }
    return out;
  }

  // GEO tracker runs.
  saveGeoRun(client, setName, record) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    this.db.prepare('INSERT OR REPLACE INTO geo_runs (client, set_name, run_at, record) VALUES (?, ?, ?, ?)').run(client, setName, record.run_at, JSON.stringify(record));
  }
  geoRuns(client, setName) {
    if (!CLIENT.test(client)) throw bad('invalid_client');
    return this.db.prepare('SELECT record FROM geo_runs WHERE client = ? AND set_name = ? ORDER BY run_at').all(client, setName).map(r => JSON.parse(r.record));
  }
  // One-time import of a set's runs.jsonl (v1.x files) so history carries over. Returns how many runs were added.
  importGeoRuns(client, setName, records) {
    const key = `geo_imported:${client}:${setName}`;
    if (this.db.prepare('SELECT 1 FROM meta WHERE key = ?').get(key)) return 0;
    let n = 0;
    this.db.exec('BEGIN');
    try {
      for (const r of records) if (r?.run_at) { this.db.prepare('INSERT OR IGNORE INTO geo_runs (client, set_name, run_at, record) VALUES (?, ?, ?, ?)').run(client, setName, r.run_at, JSON.stringify(r)); n++; }
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(key, this.now().toISOString());
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return n;
  }
}
