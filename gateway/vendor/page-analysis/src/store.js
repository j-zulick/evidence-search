import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail } from './common.js';
const id = prefix => `${prefix}_${randomUUID().replaceAll('-', '')}`;
export class Store {
  constructor(config, now = Date.now) {
    this.config = config; this.now = now;
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(config.dataDir, 'research.sqlite'));
    chmodSync(join(config.dataDir, 'research.sqlite'), 0o600);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, payload TEXT);
      CREATE TABLE IF NOT EXISTS analyses (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, page_id TEXT NOT NULL, cache_key TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS cache_lookup ON analyses(namespace,cache_key,created DESC);`);
    this.prune();
  }
  prune() {
    const now = this.now();
    // Expired snapshots become tombstones, so callers receive expired rather than not_found.
    this.db.prepare('UPDATE pages SET payload=NULL WHERE expires<=? AND namespace=?').run(now, this.config.namespace);
    this.db.prepare('DELETE FROM analyses WHERE expires<=? AND namespace=?').run(now, this.config.namespace);
    this.db.prepare('DELETE FROM pages WHERE payload IS NULL AND created<? AND namespace=?').run(now - this.config.analysisTTL, this.config.namespace);
  }
  savePage(data) {
    this.prune();
    const page = { ...data, page_id: id('page'), fetched_at: new Date(this.now()).toISOString(), expires_at: new Date(this.now() + this.config.pageTTL).toISOString() };
    this.db.prepare('INSERT INTO pages VALUES (?,?,?,?,?)').run(page.page_id, this.config.namespace, this.now(), this.now() + this.config.pageTTL, JSON.stringify(page));
    return page;
  }
  getPage(pageID) {
    const row = this.db.prepare('SELECT * FROM pages WHERE id=? AND namespace=?').get(pageID, this.config.namespace);
    if (!row) fail('not_found', 'Saved page does not exist in this project.');
    if (row.expires <= this.now() || row.payload === null) { this.prune(); fail('expired', 'Saved page expired. Analyze the URL again.'); }
    return JSON.parse(row.payload);
  }
  saveAnalysis(page, key, result) {
    this.prune();
    const analysis = { ...result, analysis_id: id('analysis'), analyzed_at: new Date(this.now()).toISOString() };
    this.db.prepare('INSERT INTO analyses VALUES (?,?,?,?,?,?,?)').run(analysis.analysis_id, this.config.namespace, page.page_id, key, this.now(), this.now() + this.config.analysisTTL, JSON.stringify(analysis));
    return analysis;
  }
  getAnalysis(analysisID) {
    const row = this.db.prepare('SELECT * FROM analyses WHERE id=? AND namespace=?').get(analysisID, this.config.namespace);
    if (!row) fail('not_found', 'Analysis does not exist in this project or has expired.');
    if (row.expires <= this.now()) { this.prune(); fail('expired', 'Analysis expired.'); }
    this.getPage(row.page_id);
    return JSON.parse(row.payload);
  }
  cached(key) {
    const rows = this.db.prepare('SELECT id FROM analyses WHERE namespace=? AND cache_key=? AND expires>? ORDER BY created DESC LIMIT 5').all(this.config.namespace, key, this.now());
    for (const row of rows) {
      try { return this.getAnalysis(row.id); } catch (e) { if (!['expired', 'not_found'].includes(e.code)) throw e; }
    }
    return null;
  }
  close() { this.db.close(); }
}
