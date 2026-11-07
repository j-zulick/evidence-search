// support-20261110 (goal D5): semantic support scoring for verify_citation.
// Talks to the self-hosted CPU NLI service (service/nli_scorer.py, POST /score {passage, claim}), which does
// sentence windows + clause splitting and returns supported|partial|unsupported|contradicted + needs_llm.
// Optional local-LLM tie-break for borderline cases via support.mjs's llmSupportScorer + cascadeScorer.
// Off unless RESEARCH_SUPPORT_NLI_URL is set. Only the claim and the cited quote are sent — never pages or secrets.
import { llmSupportScorer, cascadeScorer } from './support.mjs';

const VERDICTS = new Set(['supported', 'partial', 'unsupported', 'contradicted']);

export function nliServiceScorer({ url, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  if (!url) throw new Error('nli_url_required');
  const endpoint = url.replace(/\/+$/, '') + '/score';
  return async ({ claim, passage }) => {
    if (!String(claim || '').trim()) return { verdict: 'unreviewed', score: null, method: 'nli:no_claim' };
    const r = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passage: String(passage ?? '').slice(0, 20000), claim: String(claim).slice(0, 1000) }), signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`nli_http_${r.status}`);
    const j = await r.json();
    if (!VERDICTS.has(j?.verdict)) throw new Error('nli_bad_response');
    return { verdict: j.verdict, score: typeof j.entail === 'number' ? j.entail : null,
      method: `nli:${String(j.model || 'unknown').slice(0, 80)}`, borderline: Boolean(j.needs_llm) };
  };
}

export function supportPolicy(env = {}) {
  const nli = env.RESEARCH_SUPPORT_NLI_URL, llm = env.RESEARCH_SUPPORT_LLM_URL, model = env.RESEARCH_SUPPORT_LLM_MODEL;
  if (!nli && !llm) return null;
  const okURL = v => { try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } };
  if (nli && !okURL(nli)) throw Error('invalid_support_configuration');
  if (llm && (!okURL(llm) || !model)) throw Error('invalid_support_configuration');
  const t = env.RESEARCH_SUPPORT_TIMEOUT_MS === undefined ? 20000 : Number(env.RESEARCH_SUPPORT_TIMEOUT_MS);
  if (!Number.isInteger(t) || t < 1000 || t > 120000) throw Error('invalid_support_configuration');
  return { nli: nli || null, llm: llm || null, model: model || null, timeoutMs: t };
}

// Returns { scorer, summary } or null. The LLM key (if any) is read from env and never reported.
export function createSupportScorer(env = {}, fetchImpl = fetch) {
  const p = supportPolicy(env);
  if (!p) return null;
  const nli = p.nli ? nliServiceScorer({ url: p.nli, fetchImpl, timeoutMs: p.timeoutMs }) : null;
  const llm = p.llm ? llmSupportScorer({ baseUrl: p.llm, model: p.model, apiKey: env.RESEARCH_SUPPORT_LLM_KEY || null, fetchImpl, timeoutMs: Math.max(p.timeoutMs, 60000) }) : null;
  return { scorer: cascadeScorer({ nli, llm }), summary: { nli: Boolean(nli), llm_tiebreak: llm ? p.model : null } };
}
