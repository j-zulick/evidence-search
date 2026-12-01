import { oauthPolicy, OAuthVerifier, resourceMetadata, wwwAuthenticate, metadataPath, looksLikeJwt } from './oauth.mjs';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { NodeStreamableHTTPServerTransport, hostHeaderValidation, originValidation, toNodeHandler, toWebRequest } from '@modelcontextprotocol/node';
import { createMcpHandler, isLegacyRequest } from '@modelcontextprotocol/server';
import { createPlatform, toolSchemas } from './platform.mjs';
import { tavilySearch } from './tavily-compat.mjs';
import { VERSION } from './version.mjs';
import { QuotaStore, validateLimits } from './quotas.mjs';
import { join } from 'node:path';
import { SignupStore, signupPolicy } from './signup.mjs';
import { PRESETS } from '../bin/clients.mjs';
import { BODY_MAX, IMPORT_BODY_MAX, isImportCall } from './serp-import.mjs';

const hash = s => createHash('sha256').update(s).digest();
export function loadClients(path) {
  const clients = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(clients) || !clients.length || clients.length > 500) throw Error('invalid_clients');
  const ids = new Set(), hashes = new Set();
  for (const c of clients) {
    if (!/^[a-z0-9_-]{1,60}$/.test(c.id) || !/^[a-f0-9]{64}$/.test(c.token_sha256) || ids.has(c.id) || hashes.has(c.token_sha256) || !Array.isArray(c.tools) || c.tools.some(t => !Object.hasOwn(toolSchemas,t)) || !validateLimits(c.limits, Object.keys(toolSchemas))) throw Error('invalid_clients');
    ids.add(c.id); hashes.add(c.token_sha256);
  }
  return clients;
}
export function createHttpService({ clients, platform, allowedHosts = ['localhost','127.0.0.1'], maxPerMinute = 30, oauth = null, quotas = new QuotaStore(), signup = null, trustProxy = false }) {
  const mdPath = oauth ? metadataPath(oauth.policy.audience) : null;
  const validateHost = hostHeaderValidation(allowedHosts), validateOrigin = originValidation(allowedHosts);
  const windows = new Map(), envelopes=new Map(), controls=new Map(); let active = 0;
  const admit=(map,id,limit)=>{const now=Date.now();let w=map.get(id);if(!w||w.until<now){w={until:now+60000,count:0};map.set(id,w);}return ++w.count<=limit;};
  const send = (res, code, data) => { res.writeHead(code, { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' }); res.end(JSON.stringify(data)); };
  // daily quotas per client (src/quotas.mjs). Returns true when the call may go ahead; otherwise answers 429.
  const allow = (res, client, tool) => {
    const refused = quotas.take(client, tool);
    if (!refused) return true;
    res.setHeader('Retry-After', String(quotas.retryAfterS())); send(res, 429, refused); return false;
  };
  return http.createServer(async (req,res) => {
    try {
      if (!validateHost(req,res) || !validateOrigin(req,res)) return;
      if (req.url === '/healthz' && req.method === 'GET') return send(res,200,{ status:'alive', version:VERSION, upstream_health:'not_checked' });
      // RFC 9728 Protected Resource Metadata (public, no token), served at both the path-specific and root URL.
      if (oauth && req.method === 'GET' && (req.url === mdPath || req.url === '/.well-known/oauth-protected-resource')) return send(res,200,resourceMetadata(oauth.policy));
      // self-service sign-up (src/signup.mjs). Unauthenticated, small body, its own per-IP limit.
      if (signup && req.url === '/v1/signup' && req.method === 'POST') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res,415,{error:'json_required'});
        const chunks=[];let n=0;
        for await (const chunk of req) { n+=chunk.length; if(n>4096) { res.setHeader('Connection','close'); return send(res,413,{error:'body_too_large'}); } chunks.push(chunk); }
        let b; try { b=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res,400,{error:'invalid_json'}); }
        const ip = (trustProxy && String(req.headers['x-real-ip'] || '').trim()) || req.socket.remoteAddress || 'unknown';
        const r = signup.signup(b, ip);
        if (r.code === 429) res.setHeader('Retry-After', String(r.payload.retry_after_s));
        return send(res, r.code, r.payload);
      }
      const match = /^Bearer ([A-Za-z0-9_-]{32,200})$/.exec(req.headers.authorization || '');
      const tokenHash = hash(match?.[1] || '');
      let client = match && (signup ? [...clients, ...signup.clients()] : clients).find(c => timingSafeEqual(tokenHash,Buffer.from(c.token_sha256,'hex')));
      if (!client && oauth) {
        const jwt = /^Bearer (\S{1,16384})$/.exec(req.headers.authorization || '')?.[1];
        if (jwt && looksLikeJwt(jwt)) {
          try { const v = await oauth.verify(jwt); client = { id: v.id, tools: v.tools, oauth: true }; }
          catch (e) { res.setHeader('WWW-Authenticate', wwwAuthenticate(oauth.policy, { error: e.code === 'jwks_unavailable' ? 'temporarily_unavailable' : 'invalid_token', description: e.description })); return send(res, e.code === 'jwks_unavailable' ? 503 : 401, { error: e.code === 'jwks_unavailable' ? 'auth_unavailable' : 'invalid_token' }); }
          if (!client.tools.length) { res.setHeader('WWW-Authenticate', wwwAuthenticate(oauth.policy, { error: 'insufficient_scope', scope: Object.keys(oauth.policy.scopeTools).join(' ') })); return send(res,403,{error:'insufficient_scope'}); }
        }
      }
      if (!client) { res.setHeader('WWW-Authenticate', oauth ? wwwAuthenticate(oauth.policy) : 'Bearer realm="research-platform"'); return send(res,401,{error:'unauthorized'}); }
      if (!admit(envelopes,client.id,180) || active>=4) { res.setHeader('Retry-After','30'); return send(res,429,{error:'busy'}); }
      if (req.url === '/v1/usage' && req.method === 'GET') return send(res,200,quotas.usage(client));
      if (req.url === '/v1/signup/revoke' && req.method === 'POST') { if (!signup) return send(res,404,{error:'not_found'}); const r = signup.revoke(client.id); return send(res, r.code, r.payload); }
      if (req.url !== '/mcp' && req.url !== '/v1/call' && req.url !== '/search') return send(res,404,{error:'not_found'});
      if (req.method !== 'POST') return send(res,405,{error:'method_not_allowed'});
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res,415,{error:'json_required'});
      active++; let released=false;
      const release=()=>{if(!released){active--;released=true;}};
      res.once('close',release);
      let body;
      try {
        const chunks=[];let n=0;
        for await (const chunk of req) { n+=chunk.length;if(n>IMPORT_BODY_MAX){res.setHeader('Connection','close');send(res,413,{error:'body_too_large'});return;}chunks.push(chunk); }
        try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res,400,{error:'invalid_json'}); }
        if (n>BODY_MAX && !isImportCall(body)) { res.setHeader('Connection','close'); return send(res,413,{error:'body_too_large'}); }   // only a page import may exceed 16 KB
        const control=req.url==='/mcp' && !Array.isArray(body) && ['initialize','tools/list','notifications/initialized','server/discover'].includes(body?.method);
        if(!admit(control?controls:windows,client.id,control?120:(client.limits?.per_minute ?? maxPerMinute))){res.setHeader('Retry-After','30');return send(res,429,{error:'busy'});}
        if (req.url==='/search') {   // Tavily-compatible search (src/tavily-compat.mjs)
          if (!allow(res, client, 'research_search')) return;
          const r = await tavilySearch({ platform, clientID: client.id, tools: client.tools, body });
          return send(res, r.code, r.payload);
        }
        if (req.url==='/v1/call') {
          if (!body || typeof body.tool!=='string' || !client.tools.includes(body.tool)) { if (client.oauth) res.setHeader('WWW-Authenticate', wwwAuthenticate(oauth.policy, { error: 'insufficient_scope' })); return send(res,403,{error:'tool_not_allowed'}); }
          if (!allow(res, client, body.tool)) return;
          return send(res,200,await platform.call(client.id,body.tool,body.arguments || {}));
        }
        if (Array.isArray(body)) return send(res,400,{error:'batch_not_supported'});
        if (body?.method==='tools/call' && !client.tools.includes(body.params?.name)) { if (client.oauth) res.setHeader('WWW-Authenticate', wwwAuthenticate(oauth.policy, { error: 'insufficient_scope' })); return send(res,403,{error:'tool_not_allowed'}); }
        if (body?.method==='tools/call' && !allow(res, client, body.params.name)) return;
        // 2025-era requests (initialize, then calls without the per-request envelope) keep the stateless transport they
        // always had; MCP 2026-07-28 requests (protocol version and capabilities in each request's _meta, server/discover,
        // resultType on every result, cacheable lists) go to the SDK's per-request handler. One factory serves both.
        if (await isLegacyRequest(await toWebRequest(req,body),body,{maxRequestBodySize:IMPORT_BODY_MAX})) {
          const server=platform.mcp(client.id,client.tools);
          const transport=new NodeStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
          await server.connect(transport);
          res.once('close',()=>{void server.close().catch(()=>{});});
          await transport.handleRequest(req,res,body);
        } else {
          const modern=createMcpHandler(()=>platform.mcp(client.id,client.tools),{legacy:'reject',maxRequestBodySize:IMPORT_BODY_MAX});
          res.once('close',()=>{void modern.close().catch(()=>{});});
          await toNodeHandler(modern,{maxRequestBodySize:IMPORT_BODY_MAX})(req,res,body);
        }
      } finally { if(res.writableEnded)release(); }
    } catch { if(!res.headersSent)send(res,500,{error:'request_failed'});else res.end(); }
  });
}
export function start(env=process.env) {
  const clients=loadClients(env.RESEARCH_CLIENTS_FILE || './secrets/clients.json');
  const platform=createPlatform(env);
  const allowedHosts=(env.RESEARCH_ALLOWED_HOSTS || 'localhost,127.0.0.1').split(',').map(x=>x.trim());
  const oauthP=oauthPolicy(env, Object.keys(toolSchemas));
  const perDay = env.RESEARCH_DEFAULT_DAILY_LIMIT ? Number(env.RESEARCH_DEFAULT_DAILY_LIMIT) : null;
  if (perDay !== null && (!Number.isInteger(perDay) || perDay < 0)) throw Error('invalid_quota_configuration');
  const quotas=new QuotaStore({ file: join(env.RESEARCH_STATE_DIR || './state', 'quotas.json'), defaultPerDay: perDay });
  const sp=signupPolicy(env, PRESETS);
  const signup=sp?new SignupStore({policy:sp,presets:PRESETS,operatorIds:clients.map(c=>c.id),validTools:Object.keys(toolSchemas)}):null;
  const server=createHttpService({clients,platform,allowedHosts,oauth:oauthP?new OAuthVerifier({policy:oauthP}):null,quotas,signup,trustProxy:env.RESEARCH_TRUST_PROXY==='true'});
  server.requestTimeout=200000;server.headersTimeout=10000;
  server.listen(Number(env.PORT || 8788),env.RESEARCH_BIND || '127.0.0.1',()=>process.stderr.write('Research service listening; credentials are not logged.\n'));
  const shutdown=()=>server.close(()=>{quotas.flush();platform.close();process.exit(0);});
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
  return {server,platform};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { start(); } catch { process.stderr.write('Research service: invalid configuration.\n');process.exitCode=1; }
}
