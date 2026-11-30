// Source typing for research jobs. Run 0 of the benchmark showed the main quality gap: correct
// answers cited to secondary blogs while the primary document (e.g. the NIST PDF) had been read but
// not quoted. This module classifies a URL as primary / secondary / reference / low_value using
// deterministic, explainable rules, so research jobs can read primary sources first and the synthesis
// prompt can prefer them. No network, no model.

const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const inDomain = (h, d) => h === d || h.endsWith('.' + d);

// Government, intergovernmental and standards bodies, and official project/language/runtime docs.
const OFFICIAL_SUFFIXES = ['.gov', '.mil', '.int', '.gov.uk', '.gov.au', '.gc.ca', '.gouv.fr', '.europa.eu', '.govt.nz', '.gob.mx', '.go.jp'];
const OFFICIAL_HOSTS = [
  'nist.gov', 'ietf.org', 'rfc-editor.org', 'w3.org', 'whatwg.org', 'iso.org', 'ecma-international.org', 'unicode.org', 'who.int', 'un.org', 'oecd.org', 'worldbank.org', 'imf.org',
  'python.org', 'nodejs.org', 'rust-lang.org', 'go.dev', 'golang.org', 'openjdk.org', 'kernel.org', 'postgresql.org', 'sqlite.org', 'mozilla.org', 'chromium.org', 'apache.org',
  'kubernetes.io', 'docker.com', 'typescriptlang.org', 'ruby-lang.org', 'php.net', 'swift.org', 'kotlinlang.org', 'isocpp.org', 'llvm.org', 'gnu.org', 'debian.org', 'ubuntu.com',
  'arxiv.org', 'doi.org', 'pubmed.ncbi.nlm.nih.gov', 'nature.com', 'science.org', 'acm.org', 'ieee.org', 'sec.gov', 'europa.eu', 'legislation.gov.uk', 'congress.gov', 'federalregister.gov',
];
// Encyclopedias and aggregators: useful context, not primary evidence.
const REFERENCE_HOSTS = ['wikipedia.org', 'britannica.com', 'endoflife.date', 'wikidata.org', 'investopedia.com', 'statista.com'];
// Pages that rarely answer a research question: dictionaries, video, social, finance tickers, search-engine docs.
const LOW_VALUE_HOSTS = ['dictionary.cambridge.org', 'merriam-webster.com', 'dictionary.com', 'collinsdictionary.com', 'thesaurus.com', 'youtube.com', 'tiktok.com', 'instagram.com',
  'facebook.com', 'pinterest.com', 'finance.yahoo.com', 'docs.searxng.org', 'quora.com'];
// Blog platforms and content farms: secondary even when correct.
const SECONDARY_HOSTS = ['medium.com', 'dev.to', 'substack.com', 'hashnode.dev', 'stackademic.com', 'blogspot.com', 'wordpress.com', 'linkedin.com', 'reddit.com', 'stackoverflow.com',
  'geeksforgeeks.org', 'tutorialspoint.com', 'w3schools.com', 'freecodecamp.org', 'codegym.cc'];

// Proper names and acronyms from the objective ("NIST", "Node.js", "Python"). Only capitalised words count, and
// not at the start of a sentence, so "rules for password length" does not make password.so look official.
export function entityTokens(objective = '') {
  const stop = new Set(['what', 'which', 'when', 'where', 'how', 'does', 'the', 'and', 'for', 'are', 'with', 'from', 'that', 'this', 'according', 'explain', 'list', 'compare', 'give', 'find', 'tell']);
  const text = String(objective).replace(/\bnode\.js\b/gi, 'Nodejs');
  const out = [];
  for (const m of text.matchAll(/(^|[.!?]\s+|\s|\()([A-Z][A-Za-z0-9-]*)/g)) {
    if (m[1] === '' || /[.!?]\s+/.test(m[1])) continue;                      // sentence-initial capital: not a name
    const t = m[2].toLowerCase().replace(/-/g, '');
    if (t.length >= 3 && !stop.has(t) && !/^\d+$/.test(t)) out.push(t);
  }
  return [...new Set(out)];
}

// -> { type: 'primary'|'secondary'|'reference'|'low_value'|'unknown', reason }
export function classifySource(url, objective = '') {
  const h = hostOf(url);
  if (!h) return { type: 'unknown', reason: 'no_host' };
  if (LOW_VALUE_HOSTS.some(d => inDomain(h, d))) return { type: 'low_value', reason: 'low_value_host' };
  if (REFERENCE_HOSTS.some(d => inDomain(h, d))) return { type: 'reference', reason: 'reference_host' };
  if (SECONDARY_HOSTS.some(d => inDomain(h, d))) return { type: 'secondary', reason: 'blog_or_forum_host' };
  if (OFFICIAL_SUFFIXES.some(s => h.endsWith(s))) return { type: 'primary', reason: 'government_or_intergovernmental' };
  if (OFFICIAL_HOSTS.some(d => inDomain(h, d))) return { type: 'primary', reason: 'official_or_standards_host' };
  // The site of an organisation or project named in the question: "NIST ..." -> nist.gov, "Node.js" -> nodejs.org.
  const labels = h.split('.').slice(0, -1);
  const toks = entityTokens(objective);
  if (toks.some(t => labels.includes(t))) return { type: 'primary', reason: 'named_in_objective' };
  return { type: 'unknown', reason: 'unclassified' };
}

const ORDER = { primary: 0, reference: 1, unknown: 2, secondary: 3, low_value: 4 };

// Reading order: source type first, then search rank (interleaving across queries is kept within each type).
// Words that carry no topic ("vs", "for", "the") and so never count as a match.
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'which', 'when', 'where', 'how', 'does', 'are', 'was', 'were', 'vs', 'versus',
  'near', 'about', 'into', 'your', 'you', 'our', 'can', 'its', 'not', 'any', 'all', 'www', 'com', 'org', 'net', 'html', 'htm', 'php', 'aspx', 'index']);
const terms = text => String(text || '').toLowerCase().replace(/([a-z])-(\d)/g, '$1$2').split(/[^a-z0-9]+/).filter(t => t.length >= 2 && !STOP.has(t));
// How much of the query that found a page its title and address answer, from 0 to 1. Names and model codes in the
// query (capitalised or letters-with-digits: "Ford", "F-150", "FX4", "Sarasota") count double, so a generic page that
// shares only "used", "sale" and the state code ranks below one that names the product. Numbers alone never count:
// a page that matches only a year ("2021 - Wikipedia" for an F-150 question) scores 0. null when the search gave no
// title, so the page keeps its old place.
export function relevance(c) {
  const q = String(c.discovery?.query || '').replace(/\bsite:\S+/gi, ' ').trim(), title = c.discovery?.title;
  if (!q || !title) return null;
  const weights = new Map();
  for (const raw of String(q).replace(/([A-Za-z])-(\d)/g, '$1$2').split(/[^A-Za-z0-9]+/)) {
    const t = raw.toLowerCase();
    if (t.length < 2 || STOP.has(t) || /^\d+$/.test(t)) continue;
    const w = /^[A-Z]/.test(raw) || (/\d/.test(raw) && /[a-z]/i.test(raw)) ? 2 : 1;
    weights.set(t, Math.max(weights.get(t) || 0, w));
  }
  if (!weights.size) return null;
  let path = ''; try { const u = new URL(c.url); path = u.hostname + ' ' + decodeURIComponent(u.pathname); } catch {}
  const have = new Set([...terms(title), ...terms(path)]);
  let got = 0, all = 0;
  for (const [t, w] of weights) { all += w; if (have.has(t)) got += w; }
  return Math.round(got / all * 1000) / 1000;
}
const isHomepage = url => { try { const u = new URL(url); return (u.pathname === '/' || u.pathname === '') && !u.search; } catch { return false; } };
const PER_HOST = 2;

// Reading order. Pages whose title and address match the query come first, in four bands (half or more of the query,
// a quarter or more, some, none; a home page drops one band), then source type (primary first), then search rank. At most two pages per site are read
// before every other site has had its turn, so one site's navigation pages cannot use the page budget.
export function orderCandidates(candidates, objective) {
  const scored = candidates.map(c => {
    const rel = relevance(c);
    const tier = rel === null ? 1 : Math.min(3, (rel >= 0.5 ? 0 : rel >= 0.25 ? 1 : rel > 0 ? 2 : 3) + (isHomepage(c.url) ? 1 : 0));
    return { ...c, source_type: classifySource(c.url, objective), relevance: rel, tier };
  }).sort((a, b) => (a.tier - b.tier) || (ORDER[a.source_type.type] - ORDER[b.source_type.type]) || (a.discovery.rank - b.discovery.rank));
  const perHost = new Map(), first = [], later = [];
  for (const c of scored) {
    const h = hostOf(c.url), n = perHost.get(h) || 0; perHost.set(h, n + 1);
    (n < PER_HOST ? first : later).push(c);
  }
  return [...first, ...later].map(({ tier, ...c }) => c);
}

// Share of citations in a validated report that point to primary sources.
export function citationQuality(findings = [], sources = []) {
  const typeOf = new Map(sources.map(s => [s.source_id, s.source_type?.type || 'unknown']));
  const counts = { primary: 0, reference: 0, unknown: 0, secondary: 0, low_value: 0 };
  let total = 0;
  for (const f of findings) for (const c of f.citations || []) { const t = typeOf.get(c.source_id) || 'unknown'; counts[t] = (counts[t] || 0) + 1; total++; }
  return { citations: total, by_type: counts, primary_share: total ? Math.round(counts.primary / total * 1000) / 1000 : null };
}


// ---- Primary-source searches -------------------------------------------------------------------------------------
// Live finding (30 Nov, F-150 question): the open engines and Google returned guides, listings and news; the
// manufacturer's spec pages and the regulator's recall pages were never among the results, so the answer had no
// primary source. Two deterministic additions, each one search, both visible in the job's events:
//  1. topic -> official site: a question about vehicle recalls also searches nhtsa.gov, fuel economy fueleconomy.gov,
//     a drug or device question fda.gov;
//  2. named organisation -> its own site: when round 1 found only that organisation's home or navigation pages
//     (e.g. corporate.ford.com for an F-150 question), search its site for the specific page.

const VEHICLE = /\b(cars?|trucks?|pickups?|suvs?|vehicles?|vans?|minivans?|motorcycles?|sedans?|coupes?|hatchbacks?|model years?)\b/i;
const TOPIC_SITES = [
  { when: o => /\brecalls?\b/i.test(o) && VEHICLE.test(o), site: 'nhtsa.gov', word: /\brecall/i, add: 'recalls' },
  { when: o => /\b(mpg|fuel economy|gas mileage)\b/i.test(o) && VEHICLE.test(o), site: 'fueleconomy.gov', word: /\b(mpg|fuel|mileage)\b/i, add: 'fuel economy' },
  { when: o => /\b(drug|medication|medicine|medical device)s?\b/i.test(o) && /\b(recall|approv|label|warning|side effect)/i.test(o), site: 'fda.gov', word: /\b(recall|approv|label|warning|side)/i, add: '' },
];
const MAX_TOPIC = 2, MAX_BRAND = 2;
const bare = q => String(q || '').replace(/\bsite:\S+/gi, ' ').replace(/\s+/g, ' ').trim();

// The objective's names in their own spelling ("Ford F-150 Lariat FX4"), for a query when the plan has none to reuse.
function namePhrase(objective) {
  const toks = new Set(entityTokens(objective));
  // names, plus model codes (a capital letter with digits: X5, F-150, FX4)
  const words = String(objective).split(/\s+/).map(w => w.replace(/[^A-Za-z0-9-]/g, '')).filter(w => w && (toks.has(w.toLowerCase().replace(/-/g, '')) || (/^[A-Z]/.test(w) && /\d/.test(w))));
  return [...new Set(words)].slice(0, 5).join(' ');
}

export function topicSiteQueries(objective = '', planned = []) {
  const out = [];
  for (const t of TOPIC_SITES) {
    if (out.length >= MAX_TOPIC || !t.when(objective)) continue;
    if (planned.some(q => new RegExp('\\bsite:' + t.site.replace(/\./g, '\\.'), 'i').test(q))) continue;
    const reuse = planned.map(bare).find(q => t.word.test(q));
    const q = reuse || [namePhrase(objective), t.add].filter(Boolean).join(' ');
    if (q) out.push(`site:${t.site} ${q.replace(/\b(nhtsa|fda|epa)\b/gi, '').replace(/\s+/g, ' ').trim()}`.slice(0, 200));
  }
  return out;
}

// example.com from www.example.com, corporate.example.co.uk -> example.co.uk.
export function registrableDomain(host = '') {
  const p = String(host).toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (p.length <= 2) return p.join('.');
  const twoPart = p[p.length - 1].length === 2 && p[p.length - 2].length <= 3;
  return p.slice(twoPart ? -3 : -2).join('.');
}

export function brandSiteQueries(candidates = [], objective = '', planned = []) {
  const byDomain = new Map();
  for (const c of candidates) {
    const t = classifySource(c.url, objective);
    if (t.reason !== 'named_in_objective') continue;
    const d = registrableDomain(hostOf(c.url));
    const e = byDomain.get(d) || { best: 0, query: null };
    const rel = relevance(c) ?? 0;
    e.best = Math.max(e.best, rel); if (!e.query) e.query = bare(c.discovery?.query);
    byDomain.set(d, e);
  }
  const already = new Set(planned.map(q => (String(q).match(/\bsite:(\S+)/i) || [])[1]).filter(Boolean).map(s => s.toLowerCase()));
  const out = [];
  for (const [d, e] of byDomain) {
    if (out.length >= MAX_BRAND || already.has(d) || e.best >= 0.5 || !e.query) continue;   // a good page from that site was already found
    out.push(`site:${d} ${e.query}`.slice(0, 200));
  }
  return out;
}
