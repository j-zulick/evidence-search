// v0.9: OAuth 2.1 resource server (RFC 9728 metadata, RFC 9068 JWT access tokens, RFC 8707 audience).
import test from 'node:test'; import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign, constants, createHash } from 'node:crypto';
import { oauthPolicy, OAuthVerifier, resourceMetadata, wwwAuthenticate, metadataPath, SCOPE_TOOLS } from '../src/oauth.mjs';
import { createHttpService } from '../src/server.mjs';

const ISS = 'https://auth.example.com', AUD = 'https://research.example.com/mcp';
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }), ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }), ed = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = (kp, kid, alg) => ({ ...kp.publicKey.export({ format: 'jwk' }), kid, alg, use: 'sig' });
const JWKS = { keys: [jwk(rsa, 'r1', 'RS256'), jwk(ec, 'e1', 'ES256'), jwk(ed, 'd1', 'EdDSA')] };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = 1_800_000_000;
function token(claims = {}, { alg = 'RS256', kid = 'r1', key = rsa.privateKey, typ = 'at+jwt' } = {}) {
  const h = b64({ alg, kid, ...(typ ? { typ } : {}) }), p = b64({ iss: ISS, aud: AUD, sub: 'user-42', exp: now + 600, iat: now, scope: 'research:search research:jobs', client_id: 'claude-desktop', ...claims });
  const data = Buffer.from(h + '.' + p);
  const sig = alg === 'RS256' ? cryptoSign('sha256', data, { key, padding: constants.RSA_PKCS1_PADDING })
    : alg === 'PS256' ? cryptoSign('sha256', data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })
    : alg === 'ES256' ? cryptoSign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }) : cryptoSign(null, data, key);
  return `${h}.${p}.${sig.toString('base64url')}`;
}
function setup(env = {}, jwks = JWKS) {
  const fetched = [];
  const fetchImpl = async url => {
    fetched.push(url);
    if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') return new Response(JSON.stringify({ issuer: ISS, jwks_uri: 'https://auth.example.com/jwks' }));
    if (url === 'https://auth.example.com/jwks') return new Response(JSON.stringify(typeof jwks === 'function' ? jwks() : jwks));
    return new Response('nope', { status: 404 });
  };
  const policy = oauthPolicy({ RESEARCH_OAUTH_ISSUER: ISS, RESEARCH_OAUTH_AUDIENCE: AUD, ...env });
  return { v: new OAuthVerifier({ policy, fetchImpl, now: () => now * 1000 }), policy, fetched };
}

test('policy: off by default, https required, audience required', () => {
  assert.equal(oauthPolicy({}), null);
  assert.throws(() => oauthPolicy({ RESEARCH_OAUTH_ISSUER: 'http://auth.example.com', RESEARCH_OAUTH_AUDIENCE: AUD }), /oauth_issuer_must_be_https/);
  assert.throws(() => oauthPolicy({ RESEARCH_OAUTH_ISSUER: ISS }), /oauth_audience_missing/);
  assert.throws(() => oauthPolicy({ RESEARCH_OAUTH_ISSUER: ISS, RESEARCH_OAUTH_AUDIENCE: AUD, RESEARCH_OAUTH_ALGORITHMS: 'HS256' }), /invalid_oauth_algorithms/);
  const p = oauthPolicy({ RESEARCH_OAUTH_ISSUER: ISS + '/', RESEARCH_OAUTH_AUDIENCE: AUD }, ['research_search', 'research_start']);
  assert.equal(p.issuer, ISS); assert.deepEqual(p.scopeTools['research:search'], ['research_search']); assert.deepEqual(p.scopeTools['research:crawl'], []);
});

test('RFC 9728 metadata and WWW-Authenticate', () => {
  const { policy } = setup();
  assert.equal(metadataPath(AUD), '/.well-known/oauth-protected-resource/mcp');
  assert.deepEqual(resourceMetadata(policy).authorization_servers, [ISS]);
  assert.equal(resourceMetadata(policy).resource, AUD);
  assert.equal(wwwAuthenticate(policy, { error: 'invalid_token' }), 'Bearer resource_metadata="https://research.example.com/.well-known/oauth-protected-resource/mcp", error="invalid_token"');
});

test('accepts RS256, PS256, ES256 and EdDSA tokens; maps scopes to tools; per-subject client id', async () => {
  const { v, fetched } = setup();
  const r = await v.verify(token());
  assert.deepEqual(r.scopes, ['research:search', 'research:jobs']);
  assert.deepEqual(r.tools, [...SCOPE_TOOLS['research:search'], ...SCOPE_TOOLS['research:jobs']]);
  assert.equal(r.id, 'oauth-' + createHash('sha256').update(ISS + '\nuser-42').digest('hex').slice(0, 20)); assert.match(r.id, /^[a-z0-9_-]{1,60}$/);
  assert.equal(r.client_id, 'claude-desktop');
  assert.ok(await v.verify(token({}, { alg: 'PS256', kid: 'r1' })).catch(() => null) === null);   // key r1 is pinned to RS256 by its alg
  const ps = setup({}, { keys: [{ ...jwk(rsa, 'p1'), alg: 'PS256' }] });
  assert.equal((await ps.v.verify(token({}, { alg: 'PS256', kid: 'p1' }))).id, r.id);
  assert.equal((await v.verify(token({ scp: ['research:evidence'], scope: undefined }, { alg: 'ES256', kid: 'e1', key: ec.privateKey }))).tools.join(), SCOPE_TOOLS['research:evidence'].join());
  assert.ok(await v.verify(token({}, { alg: 'EdDSA', kid: 'd1', key: ed.privateKey, typ: null })));
  // discovery once, JWKS once, plus one forced refresh when the PS256 token named a key pinned to RS256; then cached
  assert.deepEqual(fetched, ['https://auth.example.com/.well-known/oauth-authorization-server', 'https://auth.example.com/jwks', 'https://auth.example.com/jwks']);
});

test('rejects bad tokens with precise reasons', async () => {
  const { v } = setup();
  const reason = async t => { try { await v.verify(t); return 'accepted'; } catch (e) { return e.description; } };
  assert.equal(await reason('abc'), 'not a JWT access token');
  assert.equal(await reason(token({ iss: 'https://evil.example' })), 'wrong issuer');
  assert.equal(await reason(token({ aud: 'https://other.example.com/mcp' })), 'token not issued for this resource');
  assert.equal(await reason(token({ aud: [AUD, 'x'] })), 'accepted');
  assert.equal(await reason(token({ exp: now - 120 })), 'expired');
  assert.equal(await reason(token({ exp: now - 30 })), 'accepted');   // within clock skew
  assert.equal(await reason(token({ nbf: now + 600 })), 'not yet valid');
  assert.equal(await reason(token({ sub: undefined })), 'missing subject');
  assert.equal(await reason(token({}, { key: other.privateKey })), 'bad signature');
  assert.equal(await reason(token({}, { typ: 'id_token+jwt' })), 'wrong token type');
  const t = token(); const [h, p, s] = t.split('.');
  assert.equal(await reason(`${b64({ alg: 'none', kid: 'r1' })}.${p}.${s}`), 'algorithm not allowed');
  assert.equal(await reason(`${b64({ alg: 'HS256', kid: 'r1' })}.${p}.${s}`), 'algorithm not allowed');
  const tampered = b64({ ...JSON.parse(Buffer.from(p, 'base64url')), scope: 'research:crawl research:jobs research:search' });
  assert.equal(await reason(`${h}.${tampered}.${s}`), 'bad signature');
  assert.equal(await reason(token({}, { kid: 'unknown' })), 'no matching key');
  assert.equal(v.status().counters.rejected >= 10, true);
});

test('key rotation: unknown kid triggers one JWKS refresh', async () => {
  let rotated = false;
  const { v, fetched } = setup({}, () => (rotated ? { keys: [jwk(other, 'r2', 'RS256')] } : JWKS));
  await v.verify(token());
  rotated = true;
  assert.ok(await v.verify(token({}, { kid: 'r2', key: other.privateKey })));
  assert.equal(fetched.filter(u => u.endsWith('/jwks')).length, 2);
  await assert.rejects(v.verify(token({}, { kid: 'r9' })));   // a second unknown kid within a minute does not refetch
  assert.equal(fetched.filter(u => u.endsWith('/jwks')).length, 2);
});

test('HTTP: metadata endpoint, 401 challenge, scope enforcement, static tokens still work', async t => {
  const { policy } = setup();
  const calls = [];
  const platform = { call: async (id, tool) => { calls.push([id, tool]); return { status: 'ok' }; }, mcp() { throw Error('unused'); } };
  const fetchImpl = async url => url.endsWith('/oauth-authorization-server') ? new Response(JSON.stringify({ issuer: ISS, jwks_uri: 'https://auth.example.com/jwks' })) : new Response(JSON.stringify(JWKS));
  const staticToken = 's'.repeat(40);
  const clients = [{ id: 'cli', token_sha256: createHash('sha256').update(staticToken).digest('hex'), tools: ['research_status'] }];
  const srv = createHttpService({ clients, platform, maxPerMinute: 1000, oauth: new OAuthVerifier({ policy, fetchImpl, now: () => now * 1000 }) });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const md = await fetch(base + '/.well-known/oauth-protected-resource/mcp');
  assert.equal(md.status, 200); assert.equal((await md.json()).resource, AUD);
  const post = (auth, tool) => fetch(base + '/v1/call', { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ tool, arguments: {} }) });
  const none = await post(null, 'research_status');
  assert.equal(none.status, 401); assert.match(none.headers.get('www-authenticate'), /resource_metadata="https:\/\/research\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  const bad = await post('Bearer ' + token({ aud: 'https://x.example/' }), 'research_status');
  assert.equal(bad.status, 401); assert.match(bad.headers.get('www-authenticate'), /error="invalid_token"/);
  assert.equal((await post('Bearer ' + token(), 'research_status')).status, 200);
  const denied = await post('Bearer ' + token(), 'crawl_site');
  assert.equal(denied.status, 403); assert.match(denied.headers.get('www-authenticate'), /insufficient_scope/);
  const noScope = await post('Bearer ' + token({ scope: 'openid profile' }), 'research_status');
  assert.equal(noScope.status, 403);
  assert.equal((await post('Bearer ' + staticToken, 'research_status')).status, 200);
  assert.deepEqual(calls.map(c => c[0]), [calls[0][0], 'cli']); assert.match(calls[0][0], /^oauth-[a-f0-9]{20}$/);
});
