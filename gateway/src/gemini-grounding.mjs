// v1.4: Google-grounded answers through the Gemini API ("Grounding with Google Search").
//
// What this module does: send one question to Gemini with the google_search tool, and return the grounded
// answer exactly as received — text, sources, the text-to-source links and the Search Suggestions HTML — so the
// web app can show it to the person who asked, next to (never mixed into) Evidence Search's own report.
//
// What it deliberately does NOT do, because the Gemini API terms for grounding forbid it (docs/SEARCH.md#google-grounded-answers):
// it does not crawl, resolve, archive or re-check the grounded links; it does not store grounded results; it does
// not feed them into search ranking, research jobs or analysis; it does not modify or intersperse the answer; and it
// is not exposed to MCP/LLM clients (which would rewrite it). It is reachable only through /v1/call by clients the
// operator grants it to (normally the web app). Evidence Search's verification pipeline stays on its own search.
const DEFAULT_MODEL = 'gemini-3.5-flash';
const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
const int = (v, d, lo, hi) => { const n = Number(v); return v != null && v !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : d; };

export function groundingPolicy(env = {}) {
  if (!env.GEMINI_API_KEY || env.RESEARCH_GROUNDING_ENABLED === 'false') return null;
  const model = env.GEMINI_GROUNDING_MODEL || DEFAULT_MODEL;
  if (!/^[a-z0-9][a-z0-9.\-]{1,80}$/.test(model)) throw Error('invalid_grounding_model');
  return {
    key: env.GEMINI_API_KEY, model,
    dailyQueryCap: int(env.RESEARCH_GROUNDING_DAILY_QUERY_CAP, 500, 1, 100000),       // billed search queries per UTC day
    maxQueriesPerRequest: int(env.RESEARCH_GROUNDING_MAX_QUERIES_PER_REQUEST, 10, 1, 50), // flagged when exceeded
    timeoutMs: int(env.RESEARCH_GROUNDING_TIMEOUT_MS, 60000, 5000, 120000),
  };
}

const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : null;

// Pure: pick the fields we pass through, unmodified apart from length bounds and type checks.
export function parseGrounded(body) {
  const cand = body?.candidates?.[0];
  const text = (cand?.content?.parts || []).map(p => typeof p?.text === 'string' ? p.text : '').join('');
  const gm = cand?.groundingMetadata || {};
  const sources = (gm.groundingChunks || []).slice(0, 50).map((c, i) => ({ index: i, title: str(c?.web?.title, 300), uri: str(c?.web?.uri, 4096) })).filter(s => s.uri);
  const supports = (gm.groundingSupports || []).slice(0, 200).map(s => ({
    start_index: Number.isInteger(s?.segment?.startIndex) ? s.segment.startIndex : 0,
    end_index: Number.isInteger(s?.segment?.endIndex) ? s.segment.endIndex : null,
    text: str(s?.segment?.text, 2000),
    source_indices: (s?.groundingChunkIndices || []).filter(Number.isInteger).slice(0, 20),
  })).filter(s => s.end_index != null);
  const queries = (gm.webSearchQueries || []).filter(q => typeof q === 'string' && q.trim()).slice(0, 50).map(q => q.slice(0, 300));
  const suggestions = str(gm.searchEntryPoint?.renderedContent, 65536);
  return { answer: text.slice(0, 100000), web_search_queries: queries, sources, supports, search_suggestions_html: suggestions, grounded: sources.length > 0 };
}

export class GeminiGrounding {
  constructor({ policy, fetchImpl = fetch, now = () => Date.now() }) { this.policy = policy; this.fetch = fetchImpl; this.now = now; this.day = null; this.used = 0; this.requests = 0; }
  #roll() { const d = new Date(this.now()).toISOString().slice(0, 10); if (d !== this.day) { this.day = d; this.used = 0; } }
  status() { this.#roll(); return { enabled: true, model: this.policy.model, mcp: false, daily_query_cap: this.policy.dailyQueryCap, queries_used_today: this.used, requests: this.requests }; }
  async answer({ question }, { signal } = {}) {
    this.#roll();
    if (this.used >= this.policy.dailyQueryCap) return { status: 'grounding_budget_exhausted', error: true, budget: { queries_used_today: this.used, daily_query_cap: this.policy.dailyQueryCap } };
    const s = AbortSignal.any([AbortSignal.timeout(this.policy.timeoutMs), ...(signal ? [signal] : [])]);
    let res;
    try {
      res = await this.fetch(API + encodeURIComponent(this.policy.model) + ':generateContent', { method: 'POST', redirect: 'error', signal: s,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.policy.key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: String(question).slice(0, 4000) }] }], tools: [{ google_search: {} }] }) });
    } catch (e) { return { status: e?.name === 'TimeoutError' ? 'grounding_timeout' : signal?.aborted ? 'cancelled' : 'grounding_unavailable', error: true }; }
    this.requests++;
    if (!res.ok) return { status: res.status === 429 ? 'grounding_rate_limited' : 'grounding_failed', error: true, http_status: res.status };
    let body; try { body = await res.json(); } catch { return { status: 'grounding_failed', error: true, reason: 'invalid_json' }; }
    const g = parseGrounded(body);
    // Gemini 3 bills each distinct non-empty search query the model runs; count them for the daily cap.
    const queriesUsed = new Set(g.web_search_queries.map(q => q.trim().toLowerCase())).size;
    this.used += queriesUsed;
    const flags = queriesUsed > this.policy.maxQueriesPerRequest ? ['queries_over_per_request_limit'] : [];
    return { status: g.answer ? 'ok' : 'empty_answer', engine: 'google_grounded', model: this.policy.model, ...g,
      queries_used: queriesUsed, budget: { queries_used_today: this.used, daily_query_cap: this.policy.dailyQueryCap }, flags,
      display_requirements: {
        show_to: 'the end user who asked this question, in an application you own and operate',
        show_verbatim: 'do not modify the answer or mix other content into it; render search_suggestions_html with it',
        links: 'link sources directly, no interstitials, no click tracking',
        do_not: ['cache or store beyond the asker\'s own history', 'crawl, archive or index the links', 'analyze or learn from the results', 'pass it to another model to rewrite'],
        terms: 'https://ai.google.dev/gemini-api/terms',
      } };
  }
}

export function createGrounding(env, opts = {}) { const p = groundingPolicy(env); return p ? new GeminiGrounding({ policy: p, ...opts }) : null; }
