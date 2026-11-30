// Ad/tracker-heavy site signal, for the opt-in `penalize_trackers` search refinement.
// A short homegrown list of well-known ad, analytics and tracking host suffixes (written for this project; not derived
// from EasyList or any other licensed list). trackerHosts() reads a page's HTML and returns the distinct list entries
// that the page loads from third-party hosts through <script src>, <iframe src>, <img src> and
// <link rel=preload|prefetch href>. Same-site hosts never count. The count is a rough signal, not a privacy audit:
// scripts added at run time are not seen.
export const TRACKER_SUFFIXES = Object.freeze([
  // ad serving and exchanges
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com', 'amazon-adsystem.com',
  'adnxs.com', 'criteo.com', 'criteo.net', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com',
  'adsrvr.org', 'bidswitch.net', 'smartadserver.com', 'media.net', 'yieldmo.com', 'sharethrough.com', 'teads.tv',
  'moatads.com', 'adform.net', '33across.com',
  // content recommendation widgets
  'taboola.com', 'outbrain.com', 'revcontent.com', 'mgid.com',
  // analytics, tag managers and measurement
  'google-analytics.com', 'googletagmanager.com', 'googletagservices.com', 'scorecardresearch.com', 'quantserve.com',
  'chartbeat.com', 'hotjar.com', 'mouseflow.com', 'crazyegg.com', 'fullstory.com', 'newrelic.com', 'nr-data.net',
  'segment.com', 'segment.io', 'mixpanel.com', 'clarity.ms', 'bat.bing.com',
  // social pixels
  'connect.facebook.net', 'ads-twitter.com', 'analytics.twitter.com', 'snap.licdn.com',
  'ads.linkedin.com', 'analytics.tiktok.com', 'ct.pinterest.com',
]);
export const DEFAULT_TRACKER_THRESHOLD = 5;
const MAX_HTML = 4 * 1024 * 1024;

const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const inDomain = (h, d) => Boolean(h && d) && (h === d || h.endsWith('.' + d));
// The site a host belongs to, without a public-suffix list: the last two labels, or three under a short second-level
// label of a two-letter country domain (example.co.uk). Good enough to keep a site's own CDN hosts from counting.
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'ne', 'or', 'go']);
export function siteOf(host) {
  const p = String(host || '').toLowerCase().split('.').filter(Boolean);
  if (p.length <= 2) return p.join('.');
  const n = p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}
export const listedSuffix = host => TRACKER_SUFFIXES.find(s => inDomain(host, s)) || null;

const TAG = /<(script|iframe|img|link)\b([^>]*)>/gi;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
function attrs(s) {
  const out = {};
  for (const m of s.matchAll(ATTR)) { const k = m[1].toLowerCase(); if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? ''; }
  return out;
}

// html: the page's HTML; pageUrl: where it was read from (relative and same-site URLs never count).
// Returns the distinct listed suffixes the page loads from third-party hosts, sorted.
export function trackerHosts(html, pageUrl) {
  const pageSite = siteOf(hostOf(pageUrl));
  const found = new Set();
  const text = String(html || '').slice(0, MAX_HTML).replace(/<!--[\s\S]*?(?:-->|$)/g, '')   // an unclosed comment runs to the end, as in a browser;
  for (const [, tag, rest] of text.matchAll(TAG)) {
    const a = attrs(rest), name = tag.toLowerCase();
    let ref;
    if (name === 'link') {
      const rel = String(a.rel || '').toLowerCase().split(/\s+/);
      if (!rel.includes('preload') && !rel.includes('prefetch')) continue;
      ref = a.href;
    } else ref = a.src;
    if (!ref) continue;
    let host;
    try { const u = new URL(ref.trim().replace(/&amp;/g, '&'), pageUrl); if (!['http:', 'https:'].includes(u.protocol)) continue; host = u.hostname.toLowerCase().replace(/^www\./, ''); }
    catch { continue; }
    if (!host || siteOf(host) === pageSite) continue;
    const listed = listedSuffix(host);
    if (listed) found.add(listed);
  }
  return [...found].sort();
}

// Wraps a page reader (same read() contract). When the read came over plain HTTP and the HTML bytes are at hand, the
// page's tracker hosts are recorded for its domain via record(domain, hosts). The result is returned exactly as the
// inner reader gave it (the raw bytes only when the caller asked for them); recording never fails a read, and reads
// without HTML (PDF, images, fallback browsers, rendered pages) are skipped silently.
export class TrackerSignalReader {
  constructor(inner, { record }) { this.inner = inner; this.record = record; }
  async read(url, signal, options = {}) {
    const result = await this.inner.read(url, signal, { ...options, includeRaw: true });
    try { this.#note(result); } catch {}
    if (options.includeRaw || !result || !('raw' in result)) return result;
    const { raw, ...rest } = result;
    return rest;
  }
  #note(r) {
    const raw = r?.raw;
    if (!raw || !Buffer.isBuffer(raw.body) || raw.http_status < 200 || raw.http_status >= 300) return;
    if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(String(raw.headers?.['content-type'] || ''))) return;
    if ((r.limitations || []).includes('blocked_by_site')) return;
    const domain = hostOf(r.final_url || r.source_url);
    if (!domain) return;
    this.record?.(domain, trackerHosts(raw.body.toString('utf8'), r.final_url || r.source_url));
  }
}
