// Free Kagi-style refinements, applied to merged records after fusion (no paid API):
//   lens      - sites in/out, keywords in/out, file type: added as query operators for engines that honour them, and
//               enforced afterwards on every result.
//   rules     - per-client domain rules: block, lower, raise, pin; and host rewrites (e.g. a mobile host to the main host).
//   listicles - pages whose titles read like "Top 10 ..." or "15 best ... for 2026" get the listicle segment; 'group'
//               moves them out of the main list into their own block, 'hide' drops them, 'keep' leaves them in place.
//   small web - pages from hosts on a small-web list (for example the MIT-licensed kagisearch/smallweb feed list) get
//               the small_web segment.
//   archive   - each result gets a Wayback Machine link to its latest archived copy (a link; the copy may not exist).
//   trackers  - opt-in: results whose host loaded at least `threshold` distinct listed ad/tracker hosts when last read
//               move after the others (like lower) and get penalty 'trackers'. Pinned and raised results are exempt.
import { DEFAULT_TRACKER_THRESHOLD } from './trackers.mjs';

const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const inDomain = (h, d) => Boolean(h && d) && (h === d || h.endsWith('.' + d));
const DOMAIN = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const lensShape = z => z.object({
  sites_in: z.array(z.string().toLowerCase().regex(DOMAIN)).max(20).optional(),
  sites_out: z.array(z.string().toLowerCase().regex(DOMAIN)).max(50).optional(),
  keywords_in: z.array(z.string().trim().min(2).max(60)).max(10).optional(),
  keywords_out: z.array(z.string().trim().min(2).max(60)).max(20).optional(),
  filetype: z.enum(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt']).optional(),
}).strict();
export const rulesShape = z => z.object({
  block: z.array(z.string().toLowerCase().regex(DOMAIN)).max(200).optional(),
  lower: z.array(z.string().toLowerCase().regex(DOMAIN)).max(200).optional(),
  raise: z.array(z.string().toLowerCase().regex(DOMAIN)).max(200).optional(),
  pin: z.array(z.string().toLowerCase().regex(DOMAIN)).max(20).optional(),
  rewrite: z.array(z.object({ from_host: z.string().toLowerCase().regex(DOMAIN), to_host: z.string().toLowerCase().regex(DOMAIN) }).strict()).max(50).optional(),
}).strict();

// Query operators for a lens (engines that ignore them are still filtered afterwards).
export function lensQuery(query, lens) {
  if (!lens) return query;
  const sitesIn = lens.sites_in || [];
  return [query,
    sitesIn.length === 1 ? `site:${sitesIn[0]}` : sitesIn.length > 1 ? '(' + sitesIn.map(s => `site:${s}`).join(' OR ') + ')' : '',
    ...(lens.sites_out || []).slice(0, 10).map(s => `-site:${s}`),
    ...(lens.keywords_in || []).map(k => `"${k.replace(/"/g, '')}"`),
    ...(lens.keywords_out || []).map(k => `-"${k.replace(/"/g, '')}"`),
    lens.filetype ? `filetype:${lens.filetype}` : ''].filter(Boolean).join(' ').slice(0, 400);
}

const LISTICLE = [/^\s*(?:the\s+)?(?:top|best)\s+\d{1,3}\b/i, /^\s*\d{1,3}\s+(?:best|top|greatest|essential|must[- ]have)\b/i,
  /\b\d{1,3}\s+(?:ways|reasons|things|tips|tricks|ideas|mistakes|facts|picks)\b/i, /\bbest\s+[\w\s-]{2,40}\s+(?:of|for|in)\s+20\d\d\b/i];
export const isListicle = title => LISTICLE.some(re => re.test(String(title || '')));

// records: the registry's merged records (already ranked). Returns { results, listicles, removed }.
// penalizeTrackers: false, true (default threshold) or a threshold; trackerCounts: Map host -> distinct tracker hosts.
export function refine(records, { lens = null, rules = null, listicles = 'keep', smallWeb = null, archive = false, penalizeTrackers = false, trackerCounts = null } = {}) {
  const removed = { lens: 0, blocked: 0, listicles: 0, ...(penalizeTrackers ? { penalized: 0 } : {}) };
  const rw = new Map((rules?.rewrite || []).map(r => [r.from_host, r.to_host]));
  let rows = records.map(r => {
    let url = r.url;
    const h = hostOf(url);
    if (h && rw.has(h)) { try { const u = new URL(url); u.hostname = rw.get(h); url = u.href; } catch {} }
    const host = hostOf(url);
    const segments = [...(r.segments || ['organic'])];
    if (isListicle(r.title) && !segments.includes('listicle')) segments.push('listicle');
    if (smallWeb && host && [...smallWeb].some(d => inDomain(host, d)) && !segments.includes('small_web')) segments.push('small_web');
    return { ...r, url, ...(url !== r.url ? { rewritten_from: r.url } : {}), segments, ...(archive ? { archive_url: 'https://web.archive.org/web/2/' + url } : {}) };
  });
  if (lens) rows = rows.filter(r => {
    const h = hostOf(r.url), text = `${r.title || ''} ${r.snippet || ''}`.toLowerCase();
    const ok = (!lens.sites_in?.length || lens.sites_in.some(d => inDomain(h, d))) && !(lens.sites_out || []).some(d => inDomain(h, d))
      && (lens.keywords_in || []).every(k => text.includes(k.toLowerCase())) && !(lens.keywords_out || []).some(k => text.includes(k.toLowerCase()))
      && (!lens.filetype || new URL(r.url).pathname.toLowerCase().endsWith('.' + lens.filetype));
    if (!ok) removed.lens++;
    return ok;
  });
  if (rules) {
    rows = rows.filter(r => { const b = (rules.block || []).some(d => inDomain(hostOf(r.url), d)); if (b) removed.blocked++; return !b; });
    const weight = r => { const h = hostOf(r.url); return (rules.pin || []).some(d => inDomain(h, d)) ? -2 : (rules.raise || []).some(d => inDomain(h, d)) ? -1 : (rules.lower || []).some(d => inDomain(h, d)) ? 1 : 0; };
    rows = rows.map((r, i) => ({ r, i, w: weight(r) })).sort((a, b) => a.w - b.w || a.i - b.i).map(x => ({ ...x.r, ...(x.w ? { rule: { '-2': 'pinned', '-1': 'raised', 1: 'lowered' }[x.w] } : {}) }));
  }
  if (penalizeTrackers) {
    const threshold = typeof penalizeTrackers === 'number' ? penalizeTrackers : DEFAULT_TRACKER_THRESHOLD;
    const heavy = r => r.rule !== 'pinned' && r.rule !== 'raised' && (trackerCounts?.get(hostOf(r.url)) ?? 0) >= threshold;
    const marked = rows.map(r => heavy(r) ? { ...r, penalty: 'trackers' } : r);
    rows = [...marked.filter(r => !r.penalty), ...marked.filter(r => r.penalty)];
    removed.penalized = rows.filter(r => r.penalty).length;
  }
  let block = [];
  if (listicles === 'group' || listicles === 'hide') {
    block = rows.filter(r => r.segments.includes('listicle'));
    rows = rows.filter(r => !r.segments.includes('listicle'));
    removed.listicles = block.length;
    if (listicles === 'hide') block = [];
  }
  return { results: rows.map((r, i) => ({ ...r, fused_rank: i + 1 })), listicles: block, removed };
}

// One small-web host set from a list of feed or site URLs, one per line ('#' comments allowed).
export function smallWebHosts(text) {
  const out = new Set();
  for (const line of String(text || '').split('\n')) { const t = line.trim(); if (!t || t.startsWith('#')) continue; const h = hostOf(/^https?:\/\//.test(t) ? t : 'https://' + t); if (h) out.add(h); }
  return out;
}

// Marginalia Search (independent index). Free shared key "public" (rate-limited, HTTP 503 when exceeded); its data is
// CC-BY-NC-SA 4.0 unless agreed otherwise, so the provider is off unless the operator turns it on.
export function marginaliaProvider({ key = 'public', fetchImpl = fetch, endpoint = 'https://api.marginalia.nu' } = {}) {
  return {
    name: 'marginalia', kind: 'free',
    async run(req, { signal } = {}) {
      const url = `${endpoint.replace(/\/+$/, '')}/${encodeURIComponent(key)}/search/${encodeURIComponent(String(req.query).slice(0, 300))}?count=${Math.min(20, (req.num || 10) * 2)}`;
      let res;
      try { res = await fetchImpl(url, { redirect: 'error', headers: { accept: 'application/json' }, signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) }); }
      catch { return { status: signal?.aborted ? 'cancelled' : 'transport_error', items: [] }; }
      if (res.status === 503 || res.status === 429) return { status: 'rate_limited', items: [] };
      if (!res.ok) return { status: 'provider_error', items: [] };
      let j; try { j = await res.json(); } catch { return { status: 'bad_response', items: [] }; }
      const items = (Array.isArray(j?.results) ? j.results : []).filter(r => /^https?:\/\//.test(r?.url || '')).map((r, i) => ({ url: r.url, title: r.title || null, snippet: r.description || null, engine: 'marginalia', rank: i + 1 }));
      return { status: items.length ? 'ok' : 'no_results', items, license: j?.license || 'CC-BY-NC-SA 4.0' };
    },
  };
}
