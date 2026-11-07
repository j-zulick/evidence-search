import { createAdapter } from './html/adapter.mjs';
import { createLiveTransport } from './html/transport.mjs';
import { setTimeout as pause } from 'node:timers/promises';

export function htmlPolicy(env = {}) {
  const flag = env.RESEARCH_HTML_ENABLED || 'false';
  if (!['true', 'false'].includes(flag)) throw Error('invalid_html_configuration');
  if (flag === 'false') return null;
  const instances = (env.RESEARCH_HTML_INSTANCES || '').split(';').map(s => s.trim()).filter(Boolean);
  const language = 'en'; // Gateway searchSchema supplies its validated language default.
  // Validate configuration without opening any connection.
  createAdapter({ instances, defaultLanguage: language, transport: async () => { throw Error('not_started'); } });
  return { instances, defaultLanguage: language };
}

export class HtmlProvider {
  constructor({ db, policy, now = Date.now, transport, intervalMs = 3000 }) {
    this.db = db; this.policy = { ...policy, instances: [...new Set(policy.instances.map(value => {
      const u = new URL(value.trim()); u.pathname = u.pathname.replace(/\/+$/, '') + '/'; return u.href;
    }))] }; this.now = now;
    const network = transport || createLiveTransport({ instances: policy.instances });
    db.exec('CREATE TABLE IF NOT EXISTS html_metrics(k TEXT PRIMARY KEY, value INTEGER NOT NULL)');
    this.increment = (key, amount = 1) => db.prepare('INSERT INTO html_metrics VALUES (?,?) ON CONFLICT(k) DO UPDATE SET value=value+excluded.value').run(key, amount);
    this.transport = async (url, options) => {
      options.signal?.throwIfAborted();
      const last = db.prepare("SELECT value FROM metadata WHERE k='last_search'").get()?.value || 0;
      const delay = Math.max(0, last + intervalMs - now());
      if (delay) await pause(delay, undefined, { signal: options.signal });
      options.signal?.throwIfAborted();
      db.prepare("INSERT OR REPLACE INTO metadata VALUES ('last_search',?)").run(now());
      this.increment('network_requests');
      const started = now();
      try { return await network(url, options); }
      catch (error) { this.increment('transport_errors'); throw error; }
      finally { this.increment('network_elapsed_ms', Math.max(0, now() - started)); }
    };
    db.exec('CREATE TABLE IF NOT EXISTS html_instances(instance TEXT PRIMARY KEY, failures INTEGER, until INTEGER)');
  }
  status() {
    return { enabled: true, eligible_instances: this.policy.instances.slice(0, 2),
      instances: this.db.prepare('SELECT instance,failures,until FROM html_instances').all().map(row => ({
        instance: row.instance, failures: row.failures,
        cooldown_until: row.until ? new Date(row.until).toISOString() : null,
        cooling_down: row.until > this.now() })),
      counters: Object.fromEntries(this.db.prepare('SELECT k,value FROM html_metrics').all().map(row => [row.k, row.value])),
      scope: 'Persistent gateway HTML counters; excludes cache hits and does not contain queries or client identifiers.' };
  }
  async search(args, sites, signal) {
    this.increment('fallback_calls');
    const skipped = [];
    const available = this.policy.instances.slice(0, 2).filter(instance => {
      const state = this.db.prepare('SELECT * FROM html_instances WHERE instance=?').get(new URL(instance).href);
      if (state?.until > this.now()) { this.increment('cooldown_skips'); skipped.push({ instance, outcome: 'cooldown', retry_at: new Date(state.until).toISOString() }); return false; }
      return true;
    });
    if (!available.length) { this.increment('outcome_failed'); return { status: 'failed', results: [], attempts: skipped, limitations: ['all_html_instances_cooling_down'] }; }
    const adapter = createAdapter({ instances: available, defaultLanguage: this.policy.defaultLanguage,
      transport: this.transport, enabled: true });
    const output = await adapter.search({ query: args.query, language: args.language,
      timeRange: args.time_range, safesearch: args.safesearch, signal });
    for (const attempt of output.attempts) {
      if (['ok','partial','no_results'].includes(attempt.outcome)) {
        this.db.prepare('INSERT OR REPLACE INTO html_instances VALUES (?,0,0)').run(attempt.instance);
      } else {
        const old = this.db.prepare('SELECT failures FROM html_instances WHERE instance=?').get(attempt.instance)?.failures || 0;
        const count = Math.min(10, old + 1);
        const base = attempt.outcome === 'blocked' ? 900000 : 60000;
        const retry = attempt.retry_after;
        const retryMs = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - this.now()) || 0;
        const until = this.now() + Math.min(21600000, Math.max(base * 2 ** (count - 1), retryMs));
        this.db.prepare('INSERT OR REPLACE INTO html_instances VALUES (?,?,?)').run(attempt.instance, count, until);
      }
    }
    output.attempts.push(...skipped);
    let rejected = 0;
    output.results = output.results.filter(result => {
      const host = new URL(result.url).hostname;
      if (sites.length && !sites.some(site => host === site || host.endsWith('.' + site))) { rejected++; return false; }
      return true;
    }).slice(0, args.num_results).map(result => ({ ...result, provider: 'searxng_html',
      content: result.snippet, published_date: null }));
    if (rejected) output.limitations.push('off_domain_html_results_rejected');
    if (!output.results.length && rejected) output.status = 'failed';
    else if (output.results.length && (skipped.length || rejected)) output.status = 'partial';
    this.increment('accepted_results', output.results.length);
    this.increment('off_domain_rejections', rejected);
    this.increment('outcome_' + output.status);
    return output;
  }
}
