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
  const q = c.discovery?.query, title = c.discovery?.title;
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
