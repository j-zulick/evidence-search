// Contract test: the gateway's crawl client against a real crawlee-service instance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createServer } from '../src/server.mjs';
import { startFixture } from './fixture-site.mjs';
import { CrawlClient, crawlPolicyFromEnv, crawlToolSchemas, fitReply, llmFallbackCandidates } from '../../../gateway/src/crawl-tools.mjs';

test('tools disabled when CRAWLEE_URL unset', () => { assert.equal(crawlPolicyFromEnv({}), null); });

test('schemas validate and apply defaults', () => {
  const s = crawlToolSchemas(z);
  const site = z.object(s.crawl_site).parse({ start_urls: ['https://a.example/'] });
  assert.equal(site.profile, 'generic'); assert.equal(site.max_pages, 50);
  assert.throws(() => z.object(s.crawl_inventory).parse({ start_urls: ['not a url'] }));
  assert.throws(() => z.object(s.crawl_site).parse({ start_urls: ['https://a.example/'], max_pages: 999 }));
});

test('client end-to-end against a real crawlee-service', async t => {
  const { server: fx, base } = await startFixture({ duplicate: false });
  const token = 'y'.repeat(40);
  const srv = createServer({ env: { CRAWL_TOKEN: token, CRAWL_ALLOW_PRIVATE_HOSTS: '127.0.0.1' } });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); fx.close(); });
  const client = new CrawlClient({ policy: crawlPolicyFromEnv({ CRAWLEE_URL: `http://127.0.0.1:${srv.address().port}` }), readToken: () => token });
  assert.equal((await client.health()).ok, true);
  const out = await client.crawl({ start_urls: [base + '/inventory'], profile: 'vehicle', include_patterns: [base + '/inventory/*'], max_pages: 30, max_depth: 3 });
  assert.equal(out.status, 'ok'); assert.equal(out.records.length, 12);
  assert.deepEqual(llmFallbackCandidates(out).map(c => c.missing.join()), ['price', 'vin']);
  const bad = await client.crawl({ start_urls: ['http://169.254.169.254/'] });
  assert.deepEqual(bad, { error: 'url_refused', reason: 'private_address' });
});

test('client maps transport failures to structured errors', async () => {
  const policy = crawlPolicyFromEnv({ CRAWLEE_URL: 'http://127.0.0.1:1' });
  const c = new CrawlClient({ policy, readToken: () => 't' });
  assert.deepEqual(await c.crawl({ start_urls: ['https://a.example/'] }), { error: 'crawler_unreachable' });
  const busy = new CrawlClient({ policy, readToken: () => 't', fetcher: async () => new Response(JSON.stringify({ error: 'busy', retry_after_s: 30 }), { status: 429 }) });
  assert.deepEqual(await busy.crawl({ start_urls: ['https://a.example/'] }), { error: 'crawler_busy', retry_after_s: 30 });
  const noTok = new CrawlClient({ policy, readToken: () => { throw new Error('ENOENT'); } });
  assert.deepEqual(await noTok.crawl({ start_urls: ['https://a.example/'] }), { error: 'crawler_token_unavailable' });
});

test('fitReply trims text then records', () => {
  const body = { status: 'ok', stats: {}, records: Array.from({ length: 50 }, (_, i) => ({ url: 'u' + i, text: 'x'.repeat(5000) })), limitations: [] };
  const out = fitReply(body, 20_000);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 20_000);
  assert.ok(out.records.length > 0 && out.records.length < 50);
  assert.match(out.limitations.at(-1), /records omitted/);
});
