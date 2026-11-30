import { safeURL } from './parser.mjs';
import { Worker } from 'node:worker_threads';

export const DEFAULT_LIMITS = Object.freeze({ maxInstances: 2, maxRequests: 2, maxResults: 20,
  requestTimeoutMs: 10000, overallTimeoutMs: 25000, maxResponseBytes: 1048576 });
const error = code => Object.assign(new Error(code), { code });

function parseBounded(html, context, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(error('cancelled'));
    const worker = new Worker(new URL('./parser-worker.mjs', import.meta.url), {
      workerData: { html, context }, resourceLimits: { maxOldGenerationSizeMb: 64 }
    });
    let settled = false;
    const finish = (cause, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      void worker.terminate();
      cause ? reject(cause) : resolve(value);
    };
    const abort = () => finish(error('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', value => finish(null, value));
    worker.once('error', () => finish(error('parser_error')));
    worker.once('exit', () => { if (!settled) finish(error('parser_error')); });
  });
}

function configuration(instances, limits, defaultLanguage) {
  for (const [key, value] of Object.entries(limits)) {
    if (!(key in DEFAULT_LIMITS) || !Number.isSafeInteger(value) || value < 1 || value > DEFAULT_LIMITS[key]) {
      throw new TypeError(`Invalid or excessive limit: ${key}`);
    }
  }
  if (!Array.isArray(instances) || !instances.length) throw new TypeError('Explicit instances required');
  const normalized = [...new Set(instances.map(value => {
    if (typeof value !== 'string') throw new TypeError('Invalid instance');
    const url = safeURL(value.trim());
    if (!url) throw new TypeError('Unsafe instance');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.search || new URL(value.trim()).hash) throw new TypeError('Invalid instance');
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/';
    return parsed.href;
  }))];
  validateLanguage(defaultLanguage);
  return normalized;
}
function validateLanguage(value) {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(value)) throw new TypeError('Invalid language');
}

// There is deliberately no fetch fallback, network initialization, or CLI side effect.
// The injected transport must honor signal, manual redirects, and the supplied URL.
export function createAdapter({ instances, transport, enabled = false, defaultLanguage = 'en', limits = {} }) {
  if (typeof enabled !== 'boolean') throw new TypeError('enabled must be boolean');
  if (typeof transport !== 'function') throw new TypeError('Explicit transport required');
  const policy = Object.freeze({ ...DEFAULT_LIMITS, ...limits });
  const approved = configuration(instances, policy, defaultLanguage);

  return { async search({ query, language = defaultLanguage, timeRange, safesearch = '1', signal } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 2048) throw new TypeError('Invalid query');
    validateLanguage(language);
    if (!['0','1','2'].includes(safesearch)) throw new TypeError('Invalid safesearch');
    if (timeRange !== undefined && !['day', 'month', 'year'].includes(timeRange)) throw new TypeError('Invalid time range');
    const began = performance.now();
    const deadline = began + policy.overallTimeoutMs;
    const output = { status: 'failed', query, language, retrieved_at: new Date().toISOString(),
      adapter_version: '0.1.0', cache_status: 'not_implemented', limits: policy,
      attempts: [], results: [], limitations: ['experimental_html_provider', 'engine_attribution_unknown'] };
    if (timeRange) output.limitations.push('date_filter_unverified');
    if (!enabled) return { ...output, failure_code: 'disabled' };
    const merged = new Map();
    for (const instance of approved.slice(0, policy.maxInstances)) {
      if (signal?.aborted) { output.limitations.push('cancelled'); break; }
      if (performance.now() >= deadline) { output.limitations.push('overall_timeout'); break; }
      if (output.attempts.length >= policy.maxRequests) { output.limitations.push('request_budget_exhausted'); break; }
      const started = performance.now();
      const controller = new AbortController();
      const remaining = deadline - started;
      const timeoutCode = remaining <= policy.requestTimeoutMs ? 'overall_timeout' : 'request_timeout';
      const attempt = { instance, page: 1, outcome: 'failed', http_status: null, elapsed_ms: 0,
        failure_code: null, bytes_read: 0 };
      let reader;
      let response;
      let timer;
      let abortListener;
      const interrupted = new Promise((_, reject) => {
        const stop = code => { controller.abort(); reject(error(code)); };
        abortListener = () => stop('cancelled');
        signal?.addEventListener('abort', abortListener, { once: true });
        timer = setTimeout(() => stop(timeoutCode), Math.min(policy.requestTimeoutMs, remaining));
      });
      // A rejected/late transport is still observed by Promise.race. Abort must stop
      // actual I/O when a live transport is implemented; the race bounds caller wait.
      const operation = async () => {
        const url = new URL('search', instance);
        url.searchParams.set('q', query);
        url.searchParams.set('language', language);
        url.searchParams.set('pageno', '1');
        url.searchParams.set('safesearch', safesearch);
        if (timeRange) url.searchParams.set('time_range', timeRange);
        response = await transport(url.href, { signal: controller.signal, redirect: 'manual',
          headers: { accept: 'text/html' } });
        if (controller.signal.aborted) {
          if (response.body) void response.body.cancel().catch(() => {});
          throw error('cancelled');
        }
        attempt.http_status = response.status;
        if (response.redirected || response.status >= 300 && response.status < 400) throw error('redirect_disallowed');
        if (response.status === 429) { attempt.retry_after = response.headers.get('retry-after'); throw error('rate_limited'); }
        if ([401, 403].includes(response.status)) throw error('access_denied');
        if (response.status !== 200) throw error('http_error');
        if (!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) throw error('unsupported_content_type');
        const length = response.headers.get('content-length');
        if (length !== null && Number(length) > policy.maxResponseBytes) throw error('response_too_large');
        if (!response.body) throw error('missing_body');
        reader = response.body.getReader();
        const chunks = [];
        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) throw error('cancelled');
          if (done) break;
          attempt.bytes_read += value.byteLength;
          if (attempt.bytes_read > policy.maxResponseBytes) throw error('response_too_large');
          chunks.push(Buffer.from(value));
        }
        let html;
        try { html = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
        catch { throw error('invalid_encoding'); }
        const parsed = await parseBounded(html, { instance, retrievedAt: new Date().toISOString() }, controller.signal);
        if (performance.now() >= deadline) throw error('overall_timeout');
        if (performance.now() - started >= policy.requestTimeoutMs) throw error('request_timeout');
        return parsed;
      };
      try {
        const parsed = await Promise.race([operation(), interrupted]);
        attempt.outcome = parsed.status;
        attempt.failure_code = parsed.failure_code;
        for (const result of parsed.results) {
          if (merged.has(result.url)) merged.get(result.url).observations.push(...result.observations);
          else if (merged.size < policy.maxResults) merged.set(result.url, result);
          else if (!output.limitations.includes('result_limit_reached')) output.limitations.push('result_limit_reached');
        }
      } catch (cause) {
        const code = cause.code;
        const known = ['cancelled', 'request_timeout', 'overall_timeout', 'redirect_disallowed', 'rate_limited',
          'access_denied', 'http_error', 'unsupported_content_type', 'response_too_large', 'missing_body', 'invalid_encoding', 'parser_error', 'dns_error', 'blocked_destination', 'unsupported_encoding'];
        attempt.failure_code = known.includes(code) ? code : 'transport_error';
        attempt.outcome = ['rate_limited', 'access_denied'].includes(attempt.failure_code) ? 'blocked' : 'failed';
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abortListener);
        controller.abort();
        if (reader) void reader.cancel().catch(() => {});
        else if (response?.body) void response.body.cancel().catch(() => {});
        attempt.elapsed_ms = Math.round(performance.now() - started);
        output.attempts.push(attempt);
      }
      if (['cancelled', 'overall_timeout'].includes(attempt.failure_code)) break;
    }
    output.results = [...merged.values()];
    const outcomes = output.attempts.map(attempt => attempt.outcome);
    const incomplete = output.limitations.some(item => ['cancelled', 'overall_timeout', 'request_budget_exhausted', 'result_limit_reached'].includes(item));
    if (output.results.length) output.status = !incomplete && outcomes.every(s => ['ok', 'no_results'].includes(s)) ? 'ok' : 'partial';
    else if (!incomplete && outcomes.length && outcomes.every(s => s === 'no_results')) output.status = 'no_results';
    else if (!incomplete && outcomes.length && outcomes.every(s => s === 'blocked')) output.status = 'blocked';
    else if (!incomplete && outcomes.length && outcomes.every(s => s === 'unsupported_layout')) output.status = 'unsupported_layout';
    if (!outcomes.length) output.failure_code = signal?.aborted ? 'cancelled' : 'overall_timeout';
    return output;
  } };
}
