// Phase 7.2: the same public-address rules as native reading (standard ports, no credentials, every DNS answer public unicast),
// applied to URLs that come BACK from browser tiers (Firecrawl, Camoufox, Byparr) and to URLs before they go to Byparr.
import { pageURL, resolvePublic } from '../vendor/page-analysis/src/reader.js';
export async function assertPublicURL(value, { resolver } = {}) {
  const url = pageURL(value);              // throws ToolError invalid_url / blocked_url
  await resolvePublic(url, resolver);      // throws ToolError blocked_url / dns_error
  return url.href;
}
export async function isPublicURL(value, opts) { try { await assertPublicURL(value, opts); return true; } catch { return false; } }
