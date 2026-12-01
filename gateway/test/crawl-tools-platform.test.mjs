// crawl_site / crawl_inventory wiring in the platform (service stubbed; the real
// service contract is covered by services/crawlee/test/gateway-tools.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPlatform, toolSchemas } from '../src/platform.mjs';

const base = { RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false', RESEARCH_FIRECRAWL_ENABLED: 'false', RESEARCH_JOBS_ENABLED: 'false' };
const fakeSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };

test('crawl tools are declared so clients.json can grant them', () => {
  assert.ok(toolSchemas.crawl_site && toolSchemas.crawl_inventory);
  assert.throws(() => toolSchemas.crawl_site.parse({ start_urls: ['https://a.example/'], bogus: 1 }));
});

test('without CRAWLEE_URL: crawler_disabled, not registered over MCP', async () => {
  const p = createPlatform({ ...base, RESEARCH_STATE_DIR: mkdtempSync('/tmp/crawl-') }, { searchService: fakeSearch });
  try {
    assert.deepEqual(await p.call('c1', 'crawl_site', { start_urls: ['https://a.example/'] }), { status: 'crawler_disabled', error: true });
    assert.equal((await p.call('c1', 'research_status', {})).crawler.enabled, false);
    const names = Object.keys(p.mcp('c1')._registeredTools || {});
    if (names.length) assert.ok(!names.includes('crawl_site') && !names.includes('crawl_inventory'));
  } finally { p.close(); }
});

test('with CRAWLEE_URL: forwards args, forces vehicle profile, maps errors', async t => {
  const dir = mkdtempSync('/tmp/crawl-'); const tokenFile = join(dir, 'crawl.token'); writeFileSync(tokenFile, 'z'.repeat(40) + '\n');
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
      const body = JSON.parse(b || '{}'); seen.push({ auth: req.headers.authorization, body });
      if (body.render === 'browser' && String(body.start_urls?.[0]).includes('standard')) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'browser_not_configured' })); }
      if (String(body.start_urls?.[0]).includes('169.254')) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'url_refused', reason: 'private_address' })); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ status: 'ok', profile: body.profile, stats: { records: 1 }, records: [{ url: body.start_urls[0] }], limitations: [] }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const p = createPlatform({ ...base, RESEARCH_STATE_DIR: dir, CRAWLEE_URL: `http://127.0.0.1:${srv.address().port}`, CRAWLEE_TOKEN_FILE: tokenFile }, { searchService: fakeSearch });
  t.after(() => { p.close(); srv.close(); });
  const site = await p.call('c1', 'crawl_site', { start_urls: ['https://a.example/'] });
  assert.equal(site.status, 'ok'); assert.equal(site.profile, 'generic');
  const inv = await p.call('c1', 'crawl_inventory', { start_urls: ['https://dealer.example/inventory'] });
  assert.equal(inv.profile, 'vehicle'); assert.equal(seen[1].body.listings_only, true);
  assert.equal(seen[0].auth, 'Bearer ' + 'z'.repeat(40));
  assert.deepEqual(await p.call('c1', 'crawl_site', { start_urls: ['http://169.254.169.254/'] }), { status: 'url_refused', error: true, reason: 'private_address' });
  assert.equal((await p.call('c1', 'research_status', {})).crawler.enabled, true);
  assert.equal('render' in seen[0].body, false, 'render=http is never sent'); assert.equal('device' in seen[0].body, false);
  await p.call('c1', 'crawl_inventory', { start_urls: ['https://dealer.example/inventory'], render: 'browser', device: 'mobile' });
  assert.equal(seen.at(-1).body.render, 'browser'); assert.equal(seen.at(-1).body.device, 'mobile');
  await p.call('c1', 'crawl_site', { start_urls: ['https://dealer.example/'], render: 'browser' });
  assert.equal(seen.at(-1).body.device, 'desktop', 'browser rendering defaults to desktop');
  const n = seen.length;
  assert.deepEqual(await p.call('c1', 'crawl_site', { start_urls: ['https://a.example/'], device: 'tablet' }), { status: 'device_requires_render_browser', error: true, reason: 'device applies only with render=browser' });
  assert.equal(seen.length, n, 'refused before calling the crawler');
  const std = await p.call('c1', 'crawl_site', { start_urls: ['https://standard.example/'], render: 'browser' });
  assert.equal(std.status, 'browser_not_configured'); assert.match(std.reason, /browser image/);
});
