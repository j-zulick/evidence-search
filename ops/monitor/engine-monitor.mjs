// Engine monitor: one probe per search route per run (Google's browser route is capped at 100/day, so this spends
// at most one query per route per run). States: healthy, captcha, cooldown, rate_limited, zero_results,
// bad_links (more than 10 % engine self-links), auth_error, error. Alerting is history-aware.
const PROBES = ['open source web archiving standard WARC', 'python sqlite date functions', 'nist cybersecurity framework 2.0'];
export function pickProbe(now = Date.now()) { return PROBES[Math.floor(now / 21_600_000) % PROBES.length]; }

export function classifyRoute(reply, err) {
  if (err) {
    if (err.http === 401 || err.http === 403) return { state: 'auth_error', detail: 'gateway_http_' + err.http };
    if (err.http === 429) return { state: 'rate_limited', detail: 'gateway_http_429' };
    return { state: 'error', detail: String(err.message || err).slice(0, 120) };
  }
  const st = String(reply?.status || '').toLowerCase();
  const n = Array.isArray(reply?.results) ? reply.results.length : 0;
  const unresponsive = (reply?.unresponsive_engines || []).map(x => (Array.isArray(x) ? x.join(':') : String(x))).join(' ');
  const reason = String(reply?.reason || reply?.error_detail || unresponsive || '');
  if (/captcha|consent|challenge/i.test(st + ' ' + reason)) return { state: 'captcha', detail: reason || st, retry_at: reply?.retry_at };
  if (/cooldown|cooling/i.test(st + ' ' + reason)) return { state: 'cooldown', detail: reason || st, retry_at: reply?.retry_at };
  if (/rate|429|daily_limit/i.test(st + ' ' + reason)) return { state: 'rate_limited', detail: reason || st };
  if ((st === 'ok' || st === 'partial') && n > 0) {
    const own = reply.results.filter(r => { try { return /(^|\.)(google\.[a-z.]+|duckduckgo\.com)$/.test(new URL(r.url).hostname); } catch { return true; } }).length;
    if (own / n > 0.1) return { state: 'bad_links', detail: `${own}/${n} engine self-links`, results: n };
    return { state: 'healthy', results: n };
  }
  if (n === 0 && ['ok', 'partial', 'degraded', 'no_results'].includes(st)) return { state: 'zero_results', detail: reason || st };
  return { state: 'error', detail: reason || st || 'unknown' };
}

export function decideAlerts(routes, history = {}) {
  const alerts = [], next = {};
  for (const [route, r] of Object.entries(routes)) {
    const prev = history[route] || { zero_streak: 0 };
    const zero = r.state === 'zero_results' ? prev.zero_streak + 1 : 0;
    next[route] = { zero_streak: zero, last_state: r.state };
    if (['captcha', 'auth_error', 'error', 'bad_links'].includes(r.state)) alerts.push({ route, state: r.state, detail: r.detail });
    else if (r.state === 'cooldown' && prev.last_state === 'cooldown') alerts.push({ route, state: 'cooldown_persisting', detail: r.detail });
    else if (zero >= 2) alerts.push({ route, state: 'zero_results_repeated', detail: `${zero} runs` });
  }
  return { alerts, history: next };
}

// Argument shapes follow the live tool schemas: browser tools take `num`, research_search takes `num_results`.
export async function runMonitor({ call, searxngEngines = ['brave', 'bing', 'yacy'], now = Date.now(), history = {} }) {
  const query = pickProbe(now);
  const routes = {};
  const probe = async (name, tool, args) => { try { routes[name] = classifyRoute(await call(tool, args)); } catch (e) { routes[name] = classifyRoute(null, e); } };
  await probe('google_direct', 'google_search', { query, num: 5 });
  await probe('duckduckgo_direct', 'duckduckgo_search', { query, num: 5 });
  for (const e of searxngEngines) await probe('searxng:' + e, 'research_search', { query, engines: [e], num_results: 5 });
  const decided = decideAlerts(routes, history);
  return { checked_at: new Date(now).toISOString(), query, routes, alerts: decided.alerts, ok: decided.alerts.length === 0, history: decided.history };
}
