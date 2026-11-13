// Minimal client for the gateway HTTP API: POST /v1/call {tool, arguments}, Bearer token.
// Token comes from an owner-only file (or env); it is never logged or returned.
import { readFileSync, statSync } from 'node:fs';

export function loadToken({ env = process.env } = {}) {
  if (env.RESEARCH_TOKEN_FILE) {
    const st = statSync(env.RESEARCH_TOKEN_FILE);
    if ((st.mode & 0o077) !== 0) throw Error('token_file_must_be_owner_only');
    return readFileSync(env.RESEARCH_TOKEN_FILE, 'utf8').trim();
  }
  if (env.RESEARCH_TOKEN) return env.RESEARCH_TOKEN.trim();
  throw Error('no_token: set RESEARCH_TOKEN_FILE');
}

export function gatewayCaller({ baseUrl, token, fetcher = fetch, timeoutMs = 120_000 }) {
  const url = new URL('v1/call', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw Error('gateway_url_must_be_https_unless_local');
  return async function call(tool, args = {}) {
    const res = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ tool, arguments: args }) });
    let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) { const e = Error('gateway_http_' + res.status); e.http = res.status; e.body = body; throw e; }
    return body;
  };
}
