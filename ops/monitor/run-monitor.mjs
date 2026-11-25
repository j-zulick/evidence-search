#!/usr/bin/env node
// Scheduled monitors. Never prints the token. One JSON object on stdout; exit 0 ok, 2 alert, 1 monitor error.
//   RESEARCH_TOKEN_FILE=... node run-monitor.mjs engines   [--state FILE] [--engines brave,bing,yacy]
//   RESEARCH_TOKEN_FILE=... node run-monitor.mjs citations --jobs FILE [--state FILE] [--max 200]
//   RESEARCH_TOKEN_FILE=... node run-monitor.mjs geo --sets kettles,teapots [--report DIR]   (v1.5: re-run saved GEO sets)
// --jobs is a JSON array of job ids owned by the token's client. Env RESEARCH_GATEWAY_URL (default http://127.0.0.1:8788/).
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { loadToken, gatewayCaller } from './gateway-client.mjs';
import { runMonitor } from './engine-monitor.mjs';
import { collectCitations, runRotCheck } from './citation-rot-monitor.mjs';

const [mode, ...rest] = process.argv.slice(2);
const opt = (k, d) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : d; };
const readJSON = (f, d) => (f && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
const writeJSON = (f, v) => { if (!f) return; writeFileSync(f + '.tmp', JSON.stringify(v, null, 2), { mode: 0o600 }); renameSync(f + '.tmp', f); };

try {
  const call = gatewayCaller({ baseUrl: process.env.RESEARCH_GATEWAY_URL || 'http://127.0.0.1:8788/', token: loadToken() });
  let out;
  if (mode === 'engines') {
    const stateFile = opt('state');
    out = await runMonitor({ call, searxngEngines: opt('engines', 'brave,bing,yacy').split(','), history: readJSON(stateFile, {}) });
    writeJSON(stateFile, out.history); delete out.history;
  } else if (mode === 'citations') {
    const stateFile = opt('state');
    const { items, missing } = await collectCitations(call, readJSON(opt('jobs'), []));
    out = await runRotCheck({ call, items, state: readJSON(stateFile, {}), maxChecks: Number(opt('max', 200)) });
    out.missing_jobs = missing;
    writeJSON(stateFile, out.state); delete out.state;
  } else if (mode === 'geo') {
    const sets = String(opt('sets', '')).split(',').map(x => x.trim()).filter(Boolean);
    if (!sets.length) { console.error('usage: run-monitor.mjs geo --sets name[,name]'); process.exit(1); }
    out = { ok: true, mode: 'geo', runs: [], alerts: [] };
    for (const name of sets) {
      const r = await call('geo_track_run', { name });
      out.runs.push({ set: name, status: r.status, run_at: r.run_at, target: r.summary?.target ?? null, pages_changed: (r.pages || []).filter(p => p.changed_since_last_run).map(p => p.url) });
      if (r.error || r.status === 'failed') { out.alerts.push({ set: name, state: r.status }); out.ok = false; }
      const dir = opt('report');
      if (dir && !r.error) { const rep = await call('geo_report', { name, format: 'markdown' }); if (rep.status === 'ok') writeFileSync(`${dir}/${name}.md`, rep.content, { mode: 0o600 }); }
    }
  } else { console.error('usage: run-monitor.mjs engines|citations|geo ...'); process.exit(1); }
  console.log(JSON.stringify(out));
  process.exit(out.ok ? 0 : 2);
} catch (e) {
  console.log(JSON.stringify({ ok: false, monitor_error: String(e.message || e).slice(0, 200) }));
  process.exit(1);
}
