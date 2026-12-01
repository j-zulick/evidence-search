// Your own YaCy index as a registry provider (kind 'free': part of the default free search).
// YaCy can require a login for every page, and offers only HTTP Digest authentication; SearXNG's HTTP client can't do
// that, so the gateway asks YaCy itself: GET /yacysearch.json?resource=local (this instance's index only, never the
// peer network), answering YaCy's Digest challenge (MD5, qop=auth) with the configured account.
// Results are plain items (URL, title, snippet); reading any of them later goes through the gateway's normal reader
// and its URL guard, like every other engine's results.
// Off unless RESEARCH_YACY_URL and a password (RESEARCH_YACY_PASSWORD_FILE, preferred, or RESEARCH_YACY_PASSWORD) are
// set. The password stays in this closure: never logged, returned or put on the provider object.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const bad = () => Object.assign(Error('invalid_yacy_configuration'), { code: 'invalid_yacy_configuration' });

export function yacyPolicy(env = {}) {
  if (!env.RESEARCH_YACY_URL) return null;
  let u; try { u = new URL(env.RESEARCH_YACY_URL); } catch { throw bad(); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw bad();
  let password = null;
  if (env.RESEARCH_YACY_PASSWORD_FILE) { try { password = readFileSync(env.RESEARCH_YACY_PASSWORD_FILE, 'utf8').trim() || null; } catch { throw bad(); } }
  else if (env.RESEARCH_YACY_PASSWORD) password = String(env.RESEARCH_YACY_PASSWORD) || null;
  if (!password) return null;
  const user = env.RESEARCH_YACY_USER || 'admin';
  if (!/^[\w.@-]{1,64}$/.test(user)) throw bad();
  const t = env.RESEARCH_YACY_TIMEOUT_MS === undefined || env.RESEARCH_YACY_TIMEOUT_MS === '' ? 8000 : Number(env.RESEARCH_YACY_TIMEOUT_MS);
  if (!Number.isInteger(t) || t < 1000 || t > 60000) throw bad();
  return { endpoint: u.origin + u.pathname.replace(/\/+$/, ''), user, password, timeoutMs: t };
}

// Pure: the fields of a `WWW-Authenticate: Digest ...` header, or null when it isn't a Digest challenge.
export function parseDigestChallenge(header) {
  const h = String(header || '');
  const m = /(?:^|,\s*)Digest\s+(.*)$/i.exec(h); if (!m) return null;
  const out = {};
  for (const [, k, q, v] of m[1].matchAll(/([a-zA-Z]+)\s*=\s*(?:"([^"]*)"|([^,\s]*))/g)) out[k.toLowerCase()] = q ?? v;
  return out.nonce && out.realm !== undefined ? out : null;
}

// Pure: the Authorization header answering a Digest challenge (RFC 7616 MD5 / MD5-sess, qop=auth or none).
export function digestAuthorization({ challenge, user, password, method, uri, cnonce = randomBytes(8).toString('hex'), nc = '00000001' }) {
  const md5 = s => createHash('md5').update(s).digest('hex');
  const alg = (challenge.algorithm || 'MD5').toUpperCase();
  if (alg !== 'MD5' && alg !== 'MD5-SESS') return null;
  let ha1 = md5(`${user}:${challenge.realm}:${password}`);
  if (alg === 'MD5-SESS') ha1 = md5(`${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = md5(`${method}:${uri}`);
  const qop = (challenge.qop || '').split(',').map(s => s.trim()).includes('auth') ? 'auth' : null;
  const response = qop ? md5(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [`username="${user}"`, `realm="${challenge.realm}"`, `nonce="${challenge.nonce}"`, `uri="${uri}"`, `response="${response}"`, `algorithm=${alg === 'MD5' ? 'MD5' : 'MD5-sess'}`];
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (challenge.opaque !== undefined) parts.push(`opaque="${challenge.opaque}"`);
  return 'Digest ' + parts.join(', ');
}

// Pure: drop everything from '<' to the next '>' and any stray '>' (one pass, so nested or broken tags leave no '<' or '>').
function textOnly(s) {
  let out = '', inTag = false;
  for (const ch of s) {
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) out += ch;
  }
  return out;
}

// Pure: YaCy's yacysearch.json answer -> registry items.
export function yacyItems(json, num = 10) {
  const items = json?.channels?.[0]?.items;
  const out = [], seen = new Set();
  for (const r of Array.isArray(items) ? items : []) {
    const url = typeof r?.link === 'string' ? r.link.trim() : '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const clean = s => typeof s === 'string' && s.trim() ? textOnly(s).replace(/\s+/g, ' ').trim().slice(0, 300) : null;
    out.push({ url, title: clean(r.title), snippet: clean(r.description), engine: 'yacy', rank: out.length + 1 });
    if (out.length >= num) break;
  }
  return out;
}

export function yacyProvider({ policy, fetchImpl = fetch } = {}) {
  const endpoint = policy?.endpoint, user = policy?.user, password = policy?.password, timeoutMs = policy?.timeoutMs || 8000;
  let authFailed = false;
  return {
    name: 'yacy', kind: 'free',
    available: () => Boolean(endpoint && password) && !authFailed,
    status: () => ({ enabled: Boolean(endpoint && password), ...(authFailed ? { auth_failed: true } : {}) }),
    async run(req, { signal } = {}) {
      if (!endpoint || !password) return { status: 'not_configured', items: [] };
      if (authFailed) return { status: 'auth_failed', items: [] };
      const num = Math.min(20, Math.max(1, req.num || 10));
      const path = new URL(endpoint).pathname.replace(/\/+$/, '') + '/yacysearch.json?' + new URLSearchParams({ query: String(req.query).slice(0, 300), resource: 'local', maximumRecords: String(num), contentdom: 'text' });
      const url = new URL(endpoint).origin + path;
      const opts = extra => ({ redirect: 'error', headers: { accept: 'application/json', ...extra }, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]) });
      let res;
      try {
        res = await fetchImpl(url, opts({}));
        if (res.status === 401) {
          const challenge = parseDigestChallenge(res.headers.get('www-authenticate'));
          if (!challenge) return { status: 'auth_unsupported', items: [] };
          const authorization = digestAuthorization({ challenge, user, password, method: 'GET', uri: path });
          if (!authorization) return { status: 'auth_unsupported', items: [] };
          res = await fetchImpl(url, opts({ authorization }));
          if (res.status === 401) { authFailed = true; return { status: 'auth_failed', items: [] }; }
        }
      } catch { return { status: signal?.aborted ? 'cancelled' : 'transport_error', items: [] }; }
      if (!res.ok) return { status: 'provider_error', items: [] };
      let j; try { j = await res.json(); } catch { return { status: 'bad_response', items: [] }; }
      const items = yacyItems(j, num);
      return { status: items.length ? 'ok' : 'no_results', items };
    },
  };
}

// From the environment: null when YaCy isn't configured (the provider is then not registered at all).
export function createYacy(env = {}) {
  const policy = yacyPolicy(env);
  return policy ? yacyProvider({ policy }) : null;
}
