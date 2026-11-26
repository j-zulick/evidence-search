// v0.9: OAuth 2.1 resource server for remote MCP clients (MCP authorization spec, 2025-06-18).
// - Publishes Protected Resource Metadata (RFC 9728) so clients can discover the authorization server.
// - Accepts JWT access tokens (RFC 9068) signed by the configured issuer, verified against its JWKS with
//   node:crypto only (RS256, PS256, ES256, EdDSA). Checks iss, aud (= this resource, RFC 8707), exp, nbf.
// - Maps OAuth scopes to tool grants; each subject gets its own client id, so research jobs stay isolated.
// Static bearer tokens from clients.json keep working unchanged; OAuth is off unless RESEARCH_OAUTH_ISSUER is set.
import { createHash, createPublicKey, verify as cryptoVerify, constants } from 'node:crypto';

export const SCOPE_TOOLS = Object.freeze({
  // rebuild S5: each scope also grants the core tool(s) for its area.
  'research:search': ['search', 'status', 'research_search', 'research_status', 'google_search', 'duckduckgo_search', 'research_profile_search', 'plan_research'],
  'research:read': ['read', 'read_page', 'search_and_read', 'analyze_page', 'ask_saved_page', 'read_evidence', 'map_site'],
  'research:jobs': ['research', 'export', 'research_start', 'research_progress', 'research_cancel', 'research_report', 'research_export'],
  'research:evidence': ['verify', 'verify_citation', 'page_changes', 'research_archive'],
  'research:crawl': ['crawl', 'crawl_site', 'crawl_inventory'],
  'research:geo': ['serp', 'track', 'geo_track_run', 'geo_report', 'serp_features'],
});

export class OAuthError extends Error { constructor(code, description) { super(code); this.code = code; this.description = description || code; } }

const isLocal = u => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
function httpsUrl(v, name) {
  let u; try { u = new URL(v); } catch { throw Error(`invalid_${name}`); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal(u))) throw Error(`${name}_must_be_https`);
  if (u.hash || u.username || u.password) throw Error(`invalid_${name}`);
  return u;
}

export function oauthPolicy(env = {}, knownTools = null) {
  if (!env.RESEARCH_OAUTH_ISSUER) return null;
  const issuer = httpsUrl(env.RESEARCH_OAUTH_ISSUER, 'oauth_issuer').href.replace(/\/$/, '');
  if (!env.RESEARCH_OAUTH_AUDIENCE) throw Error('oauth_audience_missing');
  const audience = httpsUrl(env.RESEARCH_OAUTH_AUDIENCE, 'oauth_audience').href;   // canonical resource URI, e.g. https://research.example.com/mcp
  const jwksUrl = env.RESEARCH_OAUTH_JWKS_URL ? httpsUrl(env.RESEARCH_OAUTH_JWKS_URL, 'oauth_jwks_url').href : null;
  const algs = (env.RESEARCH_OAUTH_ALGORITHMS || 'RS256,PS256,ES256,EdDSA').split(',').map(s => s.trim()).filter(Boolean);
  if (!algs.length || algs.some(a => !['RS256', 'PS256', 'ES256', 'EdDSA'].includes(a))) throw Error('invalid_oauth_algorithms');
  const scopeTools = { ...SCOPE_TOOLS };
  if (knownTools) for (const k of Object.keys(scopeTools)) scopeTools[k] = scopeTools[k].filter(t => knownTools.includes(t));
  const skew = Number(env.RESEARCH_OAUTH_CLOCK_SKEW_S || 60);
  if (!Number.isInteger(skew) || skew < 0 || skew > 300) throw Error('invalid_oauth_clock_skew');
  return Object.freeze({ issuer, audience, jwksUrl, algs, scopeTools, skew, resourceName: env.RESEARCH_OAUTH_RESOURCE_NAME || 'Evidence Search' });
}

// RFC 9728 §3: metadata URL = origin + /.well-known/oauth-protected-resource + resource path.
export function metadataPath(audience) { const u = new URL(audience); return '/.well-known/oauth-protected-resource' + (u.pathname === '/' ? '' : u.pathname); }
export function resourceMetadata(policy) {
  return {
    resource: policy.audience,
    authorization_servers: [policy.issuer],
    scopes_supported: Object.keys(policy.scopeTools),
    bearer_methods_supported: ['header'],
    resource_signing_alg_values_supported: policy.algs,
    resource_name: policy.resourceName,
  };
}
export function wwwAuthenticate(policy, { error = null, description = null, scope = null } = {}) {
  const md = new URL(policy.audience).origin + metadataPath(policy.audience);
  const parts = [`Bearer resource_metadata="${md}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${String(description).replace(/["\\]/g, '')}"`);
  if (scope) parts.push(`scope="${scope}"`);
  return parts.join(', ');
}

const b64u = s => Buffer.from(s, 'base64url');
const json = s => { try { return JSON.parse(b64u(s).toString('utf8')); } catch { throw new OAuthError('invalid_token', 'malformed token'); } };
const JWT_RE = /^[A-Za-z0-9_-]{2,4096}\.[A-Za-z0-9_-]{2,8192}\.[A-Za-z0-9_-]{2,2048}$/;
export const looksLikeJwt = t => typeof t === 'string' && JWT_RE.test(t);

function verifySignature(alg, key, data, sig) {
  if (alg === 'RS256') return cryptoVerify('sha256', data, { key, padding: constants.RSA_PKCS1_PADDING }, sig);
  if (alg === 'PS256') return cryptoVerify('sha256', data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, sig);
  if (alg === 'ES256') return cryptoVerify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig);
  if (alg === 'EdDSA') return cryptoVerify(null, data, key, sig);
  return false;
}
const keyFits = (alg, jwk) => (alg === 'RS256' || alg === 'PS256') ? jwk.kty === 'RSA' : alg === 'ES256' ? jwk.kty === 'EC' && jwk.crv === 'P-256' : alg === 'EdDSA' ? jwk.kty === 'OKP' && jwk.crv === 'Ed25519' : false;

export class OAuthVerifier {
  constructor({ policy, fetchImpl = fetch, now = () => Date.now() }) {
    this.policy = policy; this.fetch = fetchImpl; this.now = now;
    this.keys = null; this.keysAt = 0; this.lastForced = -Infinity; this.jwksUrl = policy.jwksUrl;
    this.counters = { verified: 0, rejected: 0, jwks_fetches: 0 };
  }
  status() { return { enabled: true, issuer: this.policy.issuer, audience: this.policy.audience, keys: this.keys ? this.keys.length : 0, counters: { ...this.counters } }; }
  async #getJson(url) {
    const r = await this.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (!r.ok) throw new OAuthError('jwks_unavailable');
    const body = await r.text(); if (body.length > 256 * 1024) throw new OAuthError('jwks_unavailable');
    return JSON.parse(body);
  }
  async #discover() {
    const iss = new URL(this.policy.issuer);
    const path = iss.pathname === '/' ? '' : iss.pathname;
    for (const u of [iss.origin + '/.well-known/oauth-authorization-server' + path, this.policy.issuer + '/.well-known/openid-configuration']) {
      try {
        const md = await this.#getJson(u);
        if (md.issuer !== this.policy.issuer) continue;   // RFC 8414 §3.3: issuer must match exactly
        if (md.jwks_uri) return httpsUrl(md.jwks_uri, 'jwks_uri').href;
      } catch { /* try the next well-known location */ }
    }
    throw new OAuthError('jwks_unavailable');
  }
  async #loadKeys(force = false) {
    const t = this.now();
    if (!force && this.keys && t - this.keysAt < 600000) return this.keys;
    if (force) { if (t - this.lastForced < 60000) return this.keys || []; this.lastForced = t; }   // unknown kid: refetch at most once a minute
    this.counters.jwks_fetches++;
    if (!this.jwksUrl) this.jwksUrl = await this.#discover();
    const set = await this.#getJson(this.jwksUrl);
    if (!Array.isArray(set?.keys)) throw new OAuthError('jwks_unavailable');
    this.keys = set.keys.filter(k => k && typeof k === 'object' && (!k.use || k.use === 'sig')).slice(0, 50);
    this.keysAt = t;
    return this.keys;
  }
  async verify(token) {
    try { const r = await this.#verify(token); this.counters.verified++; return r; }
    catch (e) { this.counters.rejected++; throw e instanceof OAuthError ? e : new OAuthError('invalid_token'); }
  }
  async #verify(token) {
    if (!looksLikeJwt(token)) throw new OAuthError('invalid_token', 'not a JWT access token');
    const [h, p, s] = token.split('.');
    const header = json(h), claims = json(p);
    if (!this.policy.algs.includes(header.alg)) throw new OAuthError('invalid_token', 'algorithm not allowed');
    if (header.typ && !['at+jwt', 'application/at+jwt', 'jwt'].includes(String(header.typ).toLowerCase())) throw new OAuthError('invalid_token', 'wrong token type');
    if (header.crit) throw new OAuthError('invalid_token', 'unsupported critical header');
    const pick = keys => keys.filter(k => keyFits(header.alg, k) && (!k.alg || k.alg === header.alg) && (header.kid ? k.kid === header.kid : true));
    let candidates = pick(await this.#loadKeys());
    if (!candidates.length && header.kid) candidates = pick(await this.#loadKeys(true));
    if (!candidates.length || (!header.kid && candidates.length > 1)) throw new OAuthError('invalid_token', 'no matching key');
    let key; try { key = createPublicKey({ key: candidates[0], format: 'jwk' }); } catch { throw new OAuthError('invalid_token', 'bad key'); }
    if (!verifySignature(header.alg, key, Buffer.from(h + '.' + p), b64u(s))) throw new OAuthError('invalid_token', 'bad signature');
    const nowS = Math.floor(this.now() / 1000), { skew } = this.policy;
    if (claims.iss !== this.policy.issuer) throw new OAuthError('invalid_token', 'wrong issuer');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.policy.audience)) throw new OAuthError('invalid_token', 'token not issued for this resource');
    if (!Number.isFinite(claims.exp) || claims.exp + skew < nowS) throw new OAuthError('invalid_token', 'expired');
    if (Number.isFinite(claims.nbf) && claims.nbf - skew > nowS) throw new OAuthError('invalid_token', 'not yet valid');
    if (Number.isFinite(claims.iat) && claims.iat - skew > nowS) throw new OAuthError('invalid_token', 'issued in the future');
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new OAuthError('invalid_token', 'missing subject');
    const scopes = [...new Set((typeof claims.scope === 'string' ? claims.scope.split(' ') : Array.isArray(claims.scp) ? claims.scp : []).filter(Boolean))];
    const tools = [...new Set(scopes.flatMap(sc => this.policy.scopeTools[sc] || []))];
    // Stable, opaque per-subject client id ([a-z0-9-], fits the job store); the subject itself is never logged.
    const id = 'oauth-' + createHash('sha256').update(claims.iss + '\n' + claims.sub).digest('hex').slice(0, 20);
    return { id, tools, scopes, exp: claims.exp, client_id: typeof claims.client_id === 'string' ? claims.client_id.slice(0, 200) : null };
  }
}
