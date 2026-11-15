// v1.1: provider-specific request extras for OpenAI-compatible chat completions.
// Only OpenRouter gets extras today: optional app attribution headers and a fallback model list.
// Everything here is derived from env at startup; nothing comes from tool arguments.
const host = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
export const isOpenRouter = endpoint => host(endpoint) === 'openrouter.ai';

export function openRouterFallbacks(env = {}) {
  return String(env.OPENROUTER_FALLBACK_MODELS || '').split(',').map(s => s.trim())
    .filter(s => /^[A-Za-z0-9._:\/-]{1,120}$/.test(s)).slice(0, 3);
}

// Returns { headers, body } to merge into a chat/completions request for `endpoint` using `model`.
export function llmExtras(endpoint, env = {}, model = '') {
  if (!isOpenRouter(endpoint)) return { headers: {}, body: {} };
  const headers = {};
  if (env.OPENROUTER_APP_URL && /^https:\/\/[^\s]{1,200}$/.test(env.OPENROUTER_APP_URL)) headers['HTTP-Referer'] = env.OPENROUTER_APP_URL;
  if (env.OPENROUTER_APP_TITLE) headers['X-Title'] = String(env.OPENROUTER_APP_TITLE).replace(/[^\x20-\x7e]/g, '').slice(0, 80);
  const fb = openRouterFallbacks(env).filter(m => m !== model);
  // OpenRouter tries `models` in order when the primary is unavailable; the response's `model` names the one used.
  const body = fb.length && model ? { models: [model, ...fb] } : {};
  return { headers, body };
}
