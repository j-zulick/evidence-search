// MODEL_MODE: free-first model selection for the gateway (planner, page analysis, research synthesis).
//   local     (default) — self-hosted OpenAI-compatible server (llama.cpp / Ollama). $0. Paid keys are never sent.
//   free-tier — a provider's free API tier (FREE_TIER_BASE_URL/MODEL/API_KEY). $0 within its limits.
//   paid      — the existing provider (PAGE_ANALYSIS_*), unchanged behaviour.
//   openrouter — any model on OpenRouter (OPENROUTER_API_KEY, OPENROUTER_MODEL), optional per-role models and fallbacks. Metered.
// applyModelMode(env) returns a NEW env object for createResearchJobs()/planner, plus a public summary
// (no secrets) that reports record. Limits shrink to fit the model's context window.
import { openRouterFallbacks } from './llm-extras.mjs';
export const MODES = ['local', 'free-tier', 'paid', 'openrouter'];
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const MODEL_ID = /^[A-Za-z0-9._:\/-]{1,120}$/;
const int = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const trim = u => String(u || '').replace(/\/+$/, '');

export function resolveModelMode(env = {}) {
  const raw = String(env.MODEL_MODE || 'local').trim().toLowerCase();
  if (!MODES.includes(raw)) throw Object.assign(new Error(`invalid_model_mode:${raw}`), { code: 'invalid_model_mode' });
  return raw;
}

export function applyModelMode(env = {}) {
  const mode = resolveModelMode(env);
  const out = { ...env };
  const PAID_KEYS = ['PAGE_ANALYSIS_BASE_URL', 'PAGE_ANALYSIS_MODEL', 'PAGE_ANALYSIS_API_KEY', 'PAGE_ANALYSIS_TOKEN_FIELD', 'PAGE_ANALYSIS_REASONING_EFFORT'];
  let endpoint, model, ctx;
  let extra = {};
  if (mode === 'openrouter') {
    if (!env.OPENROUTER_API_KEY || !MODEL_ID.test(env.OPENROUTER_MODEL || '')) throw Object.assign(new Error('openrouter_requires_OPENROUTER_API_KEY_and_OPENROUTER_MODEL'), { code: 'model_mode_misconfigured' });
    for (const k of ['OPENROUTER_PLANNER_MODEL', 'OPENROUTER_SYNTHESIS_MODEL']) if (env[k] && !MODEL_ID.test(env[k])) throw Object.assign(new Error('openrouter_invalid_' + k), { code: 'model_mode_misconfigured' });
    for (const k of PAID_KEYS) delete out[k];
    endpoint = OPENROUTER_BASE_URL; model = env.OPENROUTER_MODEL; ctx = int(env.MODEL_CONTEXT_TOKENS, 128000, 2048, 2000000);
    out.PAGE_ANALYSIS_BASE_URL = endpoint; out.PAGE_ANALYSIS_MODEL = model; out.PAGE_ANALYSIS_API_KEY = env.OPENROUTER_API_KEY;
    if (env.OPENROUTER_SYNTHESIS_MODEL) out.RESEARCH_SYNTHESIS_MODEL = env.OPENROUTER_SYNTHESIS_MODEL;
    if (env.OPENROUTER_PLANNER_MODEL) out.RESEARCH_PLANNER_FALLBACK_MODEL = env.OPENROUTER_PLANNER_MODEL;
    extra = { roles: { page_analysis: model, synthesis: env.OPENROUTER_SYNTHESIS_MODEL || model, planner_fallback: env.OPENROUTER_PLANNER_MODEL || model },
      fallback_models: openRouterFallbacks(env), attribution: Boolean(env.OPENROUTER_APP_URL || env.OPENROUTER_APP_TITLE) };
  } else if (mode === 'paid') {
    if (!env.PAGE_ANALYSIS_BASE_URL || !env.PAGE_ANALYSIS_MODEL) throw Object.assign(new Error('paid_mode_requires_PAGE_ANALYSIS_BASE_URL_and_MODEL'), { code: 'model_mode_misconfigured' });
    endpoint = trim(env.PAGE_ANALYSIS_BASE_URL); model = env.PAGE_ANALYSIS_MODEL; ctx = int(env.MODEL_CONTEXT_TOKENS, 128000, 2048, 2000000);
  } else {
    for (const k of PAID_KEYS) delete out[k];
    if (mode === 'local') {
      endpoint = trim(env.LOCAL_LLM_URL || env.RESEARCH_PLANNER_URL || 'http://127.0.0.1:8080/v1');
      model = env.LOCAL_LLM_MODEL || env.RESEARCH_PLANNER_MODEL || 'local';
      ctx = int(env.MODEL_CONTEXT_TOKENS, 4096, 2048, 2000000);
      out.PAGE_ANALYSIS_BASE_URL = endpoint; out.PAGE_ANALYSIS_MODEL = model; // key-less
    } else {
      if (!env.FREE_TIER_BASE_URL || !env.FREE_TIER_MODEL) throw Object.assign(new Error('free_tier_requires_FREE_TIER_BASE_URL_and_MODEL'), { code: 'model_mode_misconfigured' });
      endpoint = trim(env.FREE_TIER_BASE_URL); model = env.FREE_TIER_MODEL; ctx = int(env.MODEL_CONTEXT_TOKENS, 32000, 2048, 2000000);
      out.PAGE_ANALYSIS_BASE_URL = endpoint; out.PAGE_ANALYSIS_MODEL = model;
      if (env.FREE_TIER_API_KEY) out.PAGE_ANALYSIS_API_KEY = env.FREE_TIER_API_KEY;
    }
    out.RESEARCH_PLANNER_FALLBACK = 'off'; // never fall back to a paid provider in free modes
  }
  // Fit the context window: ~3 chars/token, keep 25% for the answer, cap output tokens.
  const maxOutput = Math.max(256, Math.min(4000, Math.floor(ctx * 0.25)));
  const maxInputChars = Math.max(2000, Math.min(60000, Math.floor((ctx - maxOutput - 600) * 3)));
  out.RESEARCH_SYNTHESIS_MAX_INPUT_CHARS = String(maxInputChars);
  out.RESEARCH_SYNTHESIS_MAX_OUTPUT_TOKENS = String(maxOutput);
  out.MODEL_MODE = mode;
  const summary = { mode, model, endpoint_host: (() => { try { return new URL(endpoint).host; } catch { return null; } })(), context_tokens: ctx,
    max_input_chars: maxInputChars, max_output_tokens: maxOutput, cost: mode === 'paid' || mode === 'openrouter' ? 'metered' : 'free', ...extra,
    warnings: ctx < 8192 ? ['small_context: reports from this model will be short and cover few sources'] : [] };
  return { env: out, summary };
}
