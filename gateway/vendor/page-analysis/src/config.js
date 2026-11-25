import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail } from './common.js';
import { llmExtras } from '../../../src/llm-extras.mjs';
const integer = (env, key, fallback, low, high) => {
  if (env[key] === undefined) return fallback;
  if (!/^\d+$/.test(env[key])) fail('configuration_error', `${key} must be an integer.`);
  const n = Number(env[key]);
  if (n < low || n > high) fail('configuration_error', `${key} is outside its supported range.`);
  return n;
};
export function loadConfig(env = process.env) {
  const mode = env.PAGE_ANALYSIS_API_MODE || 'chat_completions';
  if (mode !== 'chat_completions') fail('configuration_error', 'This MVP supports chat_completions only.');
  const format = env.PAGE_ANALYSIS_OUTPUT_FORMAT || 'prompt_json';
  if (!['prompt_json', 'json_object', 'json_schema'].includes(format)) fail('configuration_error', 'Unsupported output format.');
  const tokenField = env.PAGE_ANALYSIS_TOKEN_FIELD || 'max_tokens';
  if (!['max_tokens', 'max_completion_tokens'].includes(tokenField)) fail('configuration_error', 'Unsupported output-token field.');
  const reasoningEffort = env.PAGE_ANALYSIS_REASONING_EFFORT || '';
  if (reasoningEffort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(reasoningEffort)) fail('configuration_error', 'Unsupported reasoning effort.');
  let baseURL = env.PAGE_ANALYSIS_BASE_URL || '';
  if (baseURL) {
    let u; try { u = new URL(baseURL); } catch { fail('configuration_error', 'Invalid API base URL.'); }
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) fail('configuration_error', 'API base URL must be HTTP(S), without credentials, query or fragment.');
    if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) fail('configuration_error', 'Non-loopback API endpoints must use HTTPS.');
    baseURL = u.href.replace(/\/$/, '');
  }
  return {
    baseURL, model: env.PAGE_ANALYSIS_MODEL || '', apiKey: env.PAGE_ANALYSIS_API_KEY || '', format, tokenField, reasoningEffort,
    // v1.1: provider extras (OpenRouter attribution headers, fallback models); empty for every other endpoint.
    extras: llmExtras(baseURL, env, env.PAGE_ANALYSIS_MODEL || ''),
    // Isolated storage per project/registration. Never derive this from tool arguments.
    namespace: env.PAGE_ANALYSIS_NAMESPACE || 'web-search-project',
    dataDir: resolve(env.PAGE_ANALYSIS_DATA_DIR || fileURLToPath(new URL('../state', import.meta.url))),
    maxInputBytes: integer(env, 'PAGE_ANALYSIS_MAX_INPUT_BYTES', 48000, 4096, 200000),
    maxCompletionTokens: integer(env, 'PAGE_ANALYSIS_COMPLETION_TOKENS', 2000, 256, 16000),
    readTimeoutMs: integer(env, 'PAGE_ANALYSIS_READ_TIMEOUT_MS', 15000, 10, 60000),
    modelTimeoutMs: integer(env, 'PAGE_ANALYSIS_MODEL_TIMEOUT_MS', 30000, 10, 60000),
    deadlineMs: integer(env, 'PAGE_ANALYSIS_DEADLINE_MS', 90000, 50, 180000),
    pageTTL: integer(env, 'PAGE_ANALYSIS_PAGE_TTL_MS', 604800000, 1, 2592000000),
    analysisTTL: integer(env, 'PAGE_ANALYSIS_ANALYSIS_TTL_MS', 2592000000, 1, 7776000000),
    maxReplyBytes: 8192,
  };
}
