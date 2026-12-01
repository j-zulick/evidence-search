// `crawl_site` and `crawl_inventory` MCP tools backed by crawlee-server (POST /v1/crawl).
// No new dependencies: zod is passed in from the gateway's own import so versions match.
// Failures become structured results, never thrown errors.
// Registered only when CRAWLEE_URL is set (see platform.mjs).

import { readFileSync } from 'node:fs';

export function crawlPolicyFromEnv(env = {}) {
  if (!env.CRAWLEE_URL) return null;
  const tokenFile = env.CRAWLEE_TOKEN_FILE || '/run/secrets/crawl.token';
  return Object.freeze({
    url: env.CRAWLEE_URL.replace(/\/$/, ''),
    tokenFile,
    timeoutMs: Number(env.CRAWLEE_TIMEOUT_MS || 170000),
    maxReplyBytes: Number(env.CRAWLEE_MAX_REPLY_BYTES || 200_000),
  });
}

export function crawlToolSchemas(z) {
  const common = {
    start_urls: z.array(z.string().url()).min(1).max(10).describe('Pages to start from. Crawling stays on these hostnames.'),
    mode: z.enum(['page', 'crawl', 'sitemap']).default('crawl').describe('page = only start_urls; crawl = follow links; sitemap = read /sitemap.xml'),
    include_patterns: z.array(z.string().max(300)).max(20).optional().describe('Globs for pages that produce records, e.g. https://site.com/inventory/*. `*` = one path segment, `**` = any.'),
    exclude_patterns: z.array(z.string().max(300)).max(20).optional().describe('Globs for links never to follow.'),
    link_selector: z.string().max(300).optional().describe('CSS selector for links to follow (default a[href]).'),
    max_pages: z.number().int().min(1).max(300).default(50),
    max_depth: z.number().int().min(0).max(3).default(2),
    selectors: z.record(z.string(), z.string().max(300)).optional().describe('Per-site CSS selectors. crawl_site: extra named fields to return; crawl_inventory: overrides for vin, price, mileage, …'),
    render: z.enum(['http', 'browser']).default('http').describe('http = plain HTTP (default); browser = render each page in a browser first, for listing pages built by JavaScript (needs the crawler\'s browser image).'),
    device: z.enum(['desktop', 'mobile', 'tablet']).optional().describe('render=browser only: render as this device (default desktop).'),
  };
  return {
    crawl_site: z.object({ ...common, profile: z.enum(['generic', 'vehicle']).default('generic') }).shape,
    crawl_inventory: z.object({ ...common, listings_only: z.boolean().default(true) }).shape,
  };
}

export const crawlToolDescriptions = {
  crawl_site: 'Crawl many pages of ONE known site quickly (static HTML, no AI, ~1 page/s) and return structured records: title, description, schema.org product data, page text, and any CSS fields you name. Use it to collect a catalogue, docs section or listing set; use read_page for a single page or for JavaScript-heavy pages. Respects robots.txt; private addresses are refused.',
  crawl_inventory: 'Crawl a dealer or marketplace site\'s vehicle listings and return normalised records (vin, year, make, model, trim, price, mileage, color, status, photos) using JSON-LD, then microdata, then CSS selectors — no AI. Each record lists which method found each field and which required fields are missing (candidates for LLM fallback / "extractor drift"). VIN check digits are validated.',
};

export class CrawlClient {
  constructor({ policy, fetcher = fetch, readToken = f => readFileSync(f, 'utf8').trim() }) {
    this.policy = policy; this.fetcher = fetcher; this.readToken = readToken;
  }
  async health() {
    try { const r = await this.fetcher(this.policy.url + '/healthz', { signal: AbortSignal.timeout(5000) }); return r.ok ? await r.json() : { ok: false, status: r.status }; }
    catch { return { ok: false, error: 'unreachable' }; }
  }
  async crawl(input, signal) {
    // render=http is the crawler's default, so it is never sent (older crawlers don't know the field); a device only
    // means something when the page is rendered in a browser.
    const { render, device, ...rest } = input || {};
    if (device && render !== 'browser') return { error: 'device_requires_render_browser', reason: 'device applies only with render=browser' };
    const args = render === 'browser' ? { ...rest, render: 'browser', device: device || 'desktop' } : rest;
    let token;
    try { token = this.readToken(this.policy.tokenFile); } catch { return { error: 'crawler_token_unavailable' }; }
    const signals = [AbortSignal.timeout(this.policy.timeoutMs)]; if (signal) signals.push(signal);
    let res;
    try {
      res = await this.fetcher(this.policy.url + '/v1/crawl', {
        method: 'POST', redirect: 'error', signal: AbortSignal.any(signals),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(args),
      });
    } catch (e) {
      return { error: e?.name === 'TimeoutError' ? 'crawler_timeout' : signal?.aborted ? 'cancelled' : 'crawler_unreachable' };
    }
    let body; try { body = await res.json(); } catch { body = {}; }
    if (res.status === 429) return { error: 'crawler_busy', retry_after_s: body.retry_after_s ?? 30 };
    if (res.status === 400 && body.error === 'browser_not_configured') return { error: 'browser_not_configured', reason: body.reason || 'the crawler runs its standard image; render=browser needs its browser image (render=http still works)' };
    if (res.status === 400) return { error: body.error || 'bad_request', ...(body.reason ? { reason: body.reason } : {}) };
    if (!res.ok) return { error: 'crawler_error', status: res.status };
    return fitReply(body, this.policy.maxReplyBytes);
  }
}

// Keep MCP replies bounded: trim page text first, then drop trailing records (reported).
export function fitReply(body, maxBytes) {
  const size = o => Buffer.byteLength(JSON.stringify(o));
  if (size(body) <= maxBytes) return body;
  const out = { ...body, records: body.records.map(r => (typeof r.text === 'string' ? { ...r, text: r.text.slice(0, 600), text_truncated: true } : r)) };
  let dropped = 0;
  while (out.records.length && size(out) > maxBytes) { out.records.pop(); dropped++; }
  out.limitations = [...(out.limitations || []), `Reply trimmed to fit: page text shortened${dropped ? `, ${dropped} records omitted — narrow include_patterns or lower max_pages` : ''}.`];
  out.stats = { ...out.stats, records_returned: out.records.length };
  return out;
}

// For research jobs / hybrid routing: which records need an LLM pass for missing fields.
export function llmFallbackCandidates(result, required = ['vin', 'year', 'make', 'model', 'price', 'mileage', 'status']) {
  return (result.records || []).filter(r => Array.isArray(r.missing_required) && r.missing_required.some(f => required.includes(f)))
    .map(r => ({ url: r.listing_url, missing: r.missing_required }));
}
