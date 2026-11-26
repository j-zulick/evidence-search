import test from 'node:test'; import assert from 'node:assert/strict';
import { GoogleSearch, SerpApiProvider, googleSearchPolicy } from '../src/google-search.mjs';
import { createProviders } from '../src/search/providers.mjs';
import { SearchRegistry } from '../src/search/registry.mjs';

// Synthetic SERP API answers: the same query ranks pages differently on each device.
const SERP = {
  desktop: [{ position: 1, link: 'https://shoes.example/guide', title: 'Guide', snippet: 'd1' }, { position: 2, link: 'https://store.example/running', title: 'Store', snippet: 'd2' }],
  mobile: [{ position: 1, link: 'https://store.example/running', title: 'Store', snippet: 'm1' }, { position: 2, link: 'https://www.shoes.example/guide/', title: 'Guide', snippet: 'm2' }],
  tablet: [{ position: 1, link: 'https://shoes.example/guide', title: 'Guide', snippet: 't1' }, { position: 2, link: 'https://reviews.example/top', title: 'Reviews', snippet: 't2' }],
};
function serpApi() {
  const seen = [];
  const fetchImpl = async url => {
    const device = new URL(url).searchParams.get('device') || 'desktop'; seen.push(device);
    return new Response(JSON.stringify({ organic_results: SERP[device] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { seen, provider: new SerpApiProvider({ key: 'test-key', endpoint: 'https://serpapi.test/search.json', fetchImpl }) };
}
const policy = (extra = {}) => googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser,serpapi', RESEARCH_GOOGLE_SERPAPI_KEY: 'test-key', ...extra });
const FIXED = () => new Date('2026-11-26T12:00:00.000Z');

test('Google: mobile and tablet go to SerpApi with device=…; desktop sends no device', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), serpapi: s.provider });
  const m = await google.search({ query: 'running shoes', device: 'mobile' });
  assert.equal(m.status, 'ok'); assert.equal(m.device, 'mobile'); assert.equal(m.provider, 'serpapi');
  assert.equal(m.results[0].url, 'https://store.example/running');
  const d = await google.search({ query: 'running shoes', prefer: 'api' });
  assert.equal(d.results[0].url, 'https://shoes.example/guide');
  assert.equal(d.device, undefined);
  await google.search({ query: 'running shoes', device: 'tablet' });
  assert.deepEqual(s.seen, ['mobile', 'desktop', 'tablet']);
});

test('Google: the cache keeps devices apart', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy(), serpapi: s.provider });
  await google.search({ query: 'running shoes', prefer: 'api' });
  await google.search({ query: 'running shoes', device: 'mobile' });
  await google.search({ query: 'running shoes', device: 'mobile' });
  assert.deepEqual(s.seen, ['desktop', 'mobile']);
});

test('Google: devices offered only when SerpApi is configured; otherwise mobile is refused cleanly', async () => {
  const s = serpApi();
  assert.deepEqual(new GoogleSearch({ policy: policy(), serpapi: s.provider }).supportsDevices, ['desktop', 'mobile', 'tablet']);
  const noKey = new GoogleSearch({ policy: googleSearchPolicy({ RESEARCH_GOOGLE_PROVIDERS: 'browser,serpapi' }) });
  assert.deepEqual(noKey.supportsDevices, ['desktop']);
  const r = await noKey.search({ query: 'running shoes', device: 'mobile' });
  assert.equal(r.status, 'engine_unavailable');
  const reg = new SearchRegistry({ providers: createProviders({ google: noKey }), now: FIXED });
  const out = await reg.search({ query: 'running shoes', device: 'mobile', engines: ['google'] });
  assert.deepEqual(out.left_out, { google: 'device_not_supported' });
});

test('registry: desktop, mobile and tablet SERPs parse into the same record, tagged with the device', async () => {
  const s = serpApi();
  const google = new GoogleSearch({ policy: policy({ RESEARCH_GOOGLE_CACHE_TTL_S: '0' }), serpapi: s.provider });
  const reg = new SearchRegistry({ providers: createProviders({ google }), now: FIXED });
  const runs = {};
  for (const device of ['desktop', 'mobile', 'tablet']) runs[device] = await reg.search({ query: 'running shoes', engines: ['google'], device });
  for (const [device, r] of Object.entries(runs)) {
    assert.equal(r.status, 'ok', device);
    assert.equal(r.request.device, device);
    for (const rec of r.results) {
      assert.deepEqual(Object.keys(rec), ['url', 'url_key', 'title', 'snippet', 'published_date', 'ranks', 'engines_agreeing', 'fused_rank', 'score', 'segments', 'capture']);
      assert.equal(rec.capture.device, device);
    }
  }
  const guide = d => runs[d].results.find(x => x.url_key === 'shoes.example/guide');
  assert.deepEqual([guide('desktop').ranks.google, guide('mobile').ranks.google, guide('tablet').ranks.google], [1, 2, 1]);
  assert.equal(runs.mobile.results[0].url_key, 'store.example/running');
  assert.deepEqual(s.seen, ['desktop', 'mobile', 'tablet']);
});
