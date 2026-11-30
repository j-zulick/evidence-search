import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createLiveTransport } from '../src/html/transport.mjs';
import { SearchService } from '../src/search.mjs';
import { createPlatform } from '../src/platform.mjs';
import { createHttpService } from '../src/server.mjs';

const html = '<article class="result"><h3><a href="https://example.org/evidence">Fixture evidence</a></h3><p>Controlled TLS fixture.</p></article>';
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'research-tls-'));
  const config = join(dir, 'cert.cnf'), key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
  writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=search.example.org\n[ext]\nsubjectAltName=DNS:search.example.org\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\nextendedKeyUsage=serverAuth\n');
  execFileSync('/usr/bin/openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,'-config',config], { stdio: 'ignore' });
  const ca = readFileSync(cert); const requests = [], sockets = new Set();
  const server = https.createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    requests.push({ host: req.headers.host, sni: req.socket.servername, auth: req.headers.authorization, cookie: req.headers.cookie, path: req.url });
    const mode = new URL(req.url, 'https://search.example.org').searchParams.get('q');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (mode === 'redirect') { res.writeHead(302, { Location: 'http://127.0.0.1/private' }); res.end(); return; }
    if (mode === 'large') { res.end('x'.repeat(1024)); return; }
    if (mode === 'chunked-large') { res.write('x'.repeat(64)); res.write('x'.repeat(64)); res.end(); return; }
    if (mode === 'throttle') { res.writeHead(429, { 'Retry-After': '120' }); res.end('slow down'); return; }
    if (mode === 'truncate') { res.setHeader('Content-Length', '10000'); res.flushHeaders(); res.write('short'); setTimeout(() => res.destroy(), 10); return; }
    if (mode === 'stall') { res.flushHeaders(); res.write('partial'); return; }
    res.end(html);
  });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('tlsClientError', () => {});
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const mappings = [];
  function transport({ trusted = true, host = 'search.example.org', maxBytes = 1048576, timeoutMs = 2000 } = {}) {
    return createLiveTransport({ instances: [`https://${host}/`], maxBytes, timeoutMs,
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (url, options, callback) => {
        // Test-only routing bridge: inspect production's pinned lookup, then map
        // that destination to our loopback fixture. TLS hostname checks stay on.
        options.lookup(url.hostname, {}, (err, address, family) => {
          assert.ifError(err); assert.equal(address, '93.184.216.34'); assert.equal(family, 4); mappings.push(address);
        });
        assert.equal(options.rejectUnauthorized, true);
        return https.request(url, { ...options, port: server.address().port,
          ...(trusted ? { ca } : {}),
          lookup: (_hostname, opts, cb) => opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)
        }, callback);
      }
    });
  }
  return { dir, transport, requests, mappings, sockets };
}

test('real TLS: trusted certificate, original SNI, Host and pinned lookup', async t => {
  const f = await fixture(t); const res = await f.transport()('https://search.example.org/search?q=normal');
  assert.equal(await res.text(), html); assert.equal(f.requests[0].sni, 'search.example.org');
  assert.equal(f.requests[0].host.split(':')[0], 'search.example.org');
  assert.equal(f.requests[0].auth, undefined); assert.equal(f.requests[0].cookie, undefined); assert.equal(f.mappings.length, 1);
});
test('real TLS: untrusted certificate rejected before HTTP', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport({ trusted: false })('https://search.example.org/search?q=normal'), { code: 'transport_error' });
  assert.equal(f.requests.length, 0);
});
test('real TLS: trusted certificate with wrong hostname rejected before HTTP', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport({ host: 'wrong.example.org' })('https://wrong.example.org/search?q=normal'), { code: 'transport_error' });
  assert.equal(f.requests.length, 0);
});
test('real HTTPS: oversized body and truncated stream rejected', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport({ maxBytes: 100 })('https://search.example.org/search?q=large'), { code: 'response_too_large' });
  await assert.rejects(f.transport({ maxBytes: 100 })('https://search.example.org/search?q=chunked-large'), { code: 'response_too_large' });
  await assert.rejects(f.transport()('https://search.example.org/search?q=truncate'), { code: 'transport_error' });
});
test('real HTTPS: stalled body deadline and caller abort close sockets', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport({ timeoutMs: 100 })('https://search.example.org/search?q=stall'), { code: 'request_timeout' });
  const controller = new AbortController();
  const pending = f.transport()('https://search.example.org/search?q=stall', { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 100);
  try { await assert.rejects(pending, { code: 'cancelled' }); } finally { clearTimeout(timer); }
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(f.sockets.size, 0);
});
test('real HTTPS: redirect never follows destination', async t => {
  const f = await fixture(t); const res = await f.transport()('https://search.example.org/search?q=redirect');
  assert.equal(res.status, 302); assert.equal(f.requests.length, 1);
});
test('real HTTPS: throttling status and Retry-After survive early body disposal', async t => {
  const f = await fixture(t); const res = await f.transport()('https://search.example.org/search?q=throttle');
  assert.equal(res.status, 429); assert.equal(res.headers.get('retry-after'), '120');
});

test('authenticated HTTP and MCP opt-in search use real TLS fallback, grants and client caches', async t => {
  const f = await fixture(t);
  const service = new SearchService({ url: 'https://primary.example.org', stateDir: join(f.dir, 'state'), intervalMs: 0,
    htmlPolicy: { instances: ['https://search.example.org/'], defaultLanguage: 'en' }, htmlTransport: f.transport(),
    fetcher: async value => new URL(value).pathname === '/config' ? Response.json({ version: 'fixture', engines: ['brave','bing'].map(name => ({ name, enabled: true, categories: ['general'], time_range_support: true })) }) : Response.json({ results: [] }) });
  const platform = createPlatform({}, { searchService: service });
  const tokens = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')];
  const clients = tokens.map((token, i) => ({ id: ['a','b','restricted'][i], token_sha256: createHash('sha256').update(token).digest('hex'), tools: i === 2 ? ['research_status'] : ['research_search','research_status'] }));
  const server = createHttpService({ clients, platform });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); platform.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, token = tokens[0]) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const args = { query: 'normal', allow_html_fallback: true };
  assert.equal((await fetch(base + '/v1/call')).status, 401);
  assert.equal((await post('/v1/call', { tool: 'research_search', arguments: args }, 'x'.repeat(40))).status, 401);
  assert.equal((await post('/v1/call', { tool: 'research_search', arguments: args }, tokens[2])).status, 403);
  let out = await (await post('/v1/call', { tool: 'research_search', arguments: { query: 'normal' } })).json();
  assert.equal(out.status, 'degraded'); assert.equal(f.requests.length, 0);
  out = await (await post('/v1/call', { tool: 'research_search', arguments: args })).json();
  assert.equal(out.status, 'partial'); assert.equal(out.results[0].url, 'https://example.org/evidence');
  assert.equal(out.results[0].engines, null); assert.equal(f.requests.length, 1);
  const init = await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'staged-opt-in', version: '1' } } })).json();
  assert.equal(init.result.serverInfo.name, 'research-platform');
  const list = await (await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })).json();
  assert.ok(list.result.tools.find(tool => tool.name === 'research_search').inputSchema.properties.allow_html_fallback);
  const call = token => post('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'research_search', arguments: args } }, token);
  let packet = await (await call(tokens[0])).json();
  out = JSON.parse(packet.result.content[0].text); assert.equal(out.cache_hit, true); assert.equal(f.requests.length, 1);
  packet = await (await call(tokens[1])).json(); out = JSON.parse(packet.result.content[0].text);
  assert.equal(out.results[0].provider, 'searxng_html'); assert.equal(out.cache_hit, false); assert.equal(f.requests.length, 2);
  assert.equal((await call(tokens[2])).status, 403);
});
