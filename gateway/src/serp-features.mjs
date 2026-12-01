// Google SERP features as data — AI Overview (with its cited sources), People Also Ask, featured snippet,
// local pack, knowledge panel, top stories, videos, shopping, discussions, ads and related searches — from the same
// SERP API providers the Google chain already uses (google-search.mjs), mapped to one shape.
//
// Why from a SERP API: Google has no official results-page API (the Custom Search JSON API never returned these blocks
// and ends on 1 Jan 2027). SerpApi returns the AI Overview with its references, including the deferred
// `google_ai_overview` follow-up; Serper returns PAA, answer box and knowledge graph. The browser route only knows
// whether a block was present (the organic parser counts what it left out), so its snapshot says presence_only.
//
// AI Overviews do not appear every time for the same query. serpFeatures(samples > 1) repeats a query and reports a
// trigger rate and a citation rate with counts, instead of a yes/no from one look.
import { createHash } from 'node:crypto';
import { cleanUrl, unwrapGoogleUrl } from './google-results.mjs';

const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };
const inDomain = (h, d) => Boolean(h && d) && (h === d || h.endsWith('.' + d));
const str = (v, n = 300) => typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : null;
const arr = v => Array.isArray(v) ? v : [];
const link = raw => { if (typeof raw !== 'string') return null; const l = unwrapGoogleUrl(raw); return l.kind === 'direct' || l.kind === 'decoded' ? cleanUrl(l.url) || l.url : null; };
const ref = (r, i) => { const url = link(r?.link || r?.url); return url ? { index: i, title: str(r?.title), url, domain: hostOf(url), source: str(r?.source, 120) } : null; };

// Shopping blocks (product cards) -> one record shape. price is the text as shown; extracted_price is the number when
// the provider gives one (or it reads plainly from the text); url is the merchant's direct page only (Google product
// pages and redirects are left null); sponsored is true only when the provider marks the card as paid. The ads list
// stays a count, never records.
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
export function priceNumber(text) {   // the first number written as 1,299.99 / 1299.99 / 89; other spellings -> null
  const t = typeof text === 'string' ? text.match(/\d[\d.,]*/) : null;
  const m = t && t[0].replace(/[.,]$/, '').match(/^(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/);
  return m ? Number(m[1].replace(/,/g, '') + (m[2] || '')) : null;
}
const SPONSORED = /^(sponsored|ad|ads)$/i;
function shoppingOf(lists, { reviewsKey = 'reviews' } = {}) {
  const out = [], seen = new Set();
  for (const p of lists.flatMap(arr)) {
    const title = str(p?.title); if (!title) continue;
    const source = str(p?.source || p?.seller || p?.merchant, 120), price = str(typeof p?.price === 'number' ? String(p.price) : p?.price, 40);
    const k = `${title.toLowerCase()}|${(source || '').toLowerCase()}|${price || ''}`; if (seen.has(k)) continue; seen.add(k);
    const reviews = num(p?.[reviewsKey]);
    out.push({ position: out.length + 1, title, price, extracted_price: num(p?.extracted_price) ?? priceNumber(price), source, url: link(p?.link),
      rating: num(p?.rating), reviews: reviews != null && Number.isInteger(reviews) ? reviews : null,
      sponsored: p?.sponsored === true || p?.ad === true || SPONSORED.test(String(p?.tag || p?.badge || p?.label || '').trim()) });
    if (out.length >= 20) break;
  }
  return out;
}

export const FEATURES = ['ai_overview', 'featured_snippet', 'people_also_ask', 'local_pack', 'knowledge_panel', 'top_stories', 'videos', 'shopping', 'discussions', 'ads', 'related_searches'];

function empty(provider, coverage) {
  return { provider, coverage, present: Object.fromEntries(FEATURES.map(f => [f, false])),
    ai_overview: null, featured_snippet: null, people_also_ask: [], local_pack: [], knowledge_panel: null, top_stories: [], videos: [], shopping: [],
    discussions: [], ads: { top: 0, bottom: 0, total: 0 }, related_searches: [], organic: [] };
}
function organicOf(items) {
  const out = [];
  for (const it of arr(items)) { const url = link(it?.link || it?.url); if (url) out.push({ rank: out.length + 1, url, domain: hostOf(url), title: str(it?.title) }); if (out.length >= 20) break; }
  return out;
}
function finish(s) {
  s.present.ai_overview = Boolean(s.ai_overview);
  s.present.featured_snippet = Boolean(s.featured_snippet);
  s.present.knowledge_panel = Boolean(s.knowledge_panel);
  for (const f of ['people_also_ask', 'local_pack', 'top_stories', 'videos', 'shopping', 'discussions', 'related_searches']) s.present[f] = s.present[f] || s[f].length > 0;
  s.present.ads = s.ads.total > 0;
  s.organic_only = !FEATURES.some(f => f !== 'related_searches' && s.present[f]);
  return s;
}

// SerpApi google engine JSON (and the google_ai_overview follow-up, merged by the caller as `ai_overview`).
export function featuresFromSerpApi(j) {
  const s = empty('serpapi', 'full');
  const aio = j?.ai_overview;
  if (aio && typeof aio === 'object' && !aio.error) {
    const refs = arr(aio.references).map(ref).filter(Boolean).slice(0, 40);
    const text = arr(aio.text_blocks).map(b => [b?.snippet, ...arr(b?.list).map(x => x?.snippet)].filter(Boolean).join(' ')).join('\n').slice(0, 8000);
    s.ai_overview = { references: refs, cited_domains: [...new Set(refs.map(r => r.domain).filter(Boolean))], text: text || null,
      citations: refs.length ? 'listed' : aio.page_token ? 'deferred_not_fetched' : 'none_returned' };
  }
  const ab = j?.answer_box;
  if (ab && (ab.link || ab.snippet || ab.answer)) { const url = link(ab.link); s.featured_snippet = { type: str(ab.type, 40) || 'answer', url, domain: url ? hostOf(url) : null, title: str(ab.title), text: str(ab.snippet || ab.answer, 600) }; }
  s.people_also_ask = arr(j?.related_questions).slice(0, 20).map(q => { const url = link(q?.link); return { question: str(q?.question, 300), source_url: url, source_domain: url ? hostOf(url) : null, ai_generated: Boolean(q?.text_blocks || q?.type === 'ai_overview') }; }).filter(q => q.question);
  s.local_pack = arr(j?.local_results?.places || j?.local_results).slice(0, 10).map(p => ({ title: str(p?.title), rating: typeof p?.rating === 'number' ? p.rating : null, reviews: Number.isInteger(p?.reviews) ? p.reviews : null })).filter(p => p.title);
  const kg = j?.knowledge_graph; if (kg && (kg.title || kg.type)) { const url = link(kg.website || kg.source?.link); s.knowledge_panel = { title: str(kg.title), type: str(kg.type, 80), url, domain: url ? hostOf(url) : null }; }
  s.top_stories = arr(j?.top_stories).slice(0, 10).map(ref).filter(Boolean);
  s.videos = arr(j?.inline_videos || j?.video_results).slice(0, 10).map(ref).filter(Boolean);
  s.shopping = shoppingOf([j?.shopping_results, j?.inline_shopping_results, j?.immersive_products]);
  s.discussions = arr(j?.discussions_and_forums).slice(0, 10).map(ref).filter(Boolean);
  const ads = arr(j?.ads); const top = ads.filter(a => (a?.block_position || 'top') === 'top').length;
  s.ads = { top, bottom: ads.length - top, total: ads.length };
  s.related_searches = arr(j?.related_searches).slice(0, 20).map(r => str(r?.query, 200)).filter(Boolean);
  s.organic = organicOf(j?.organic_results);
  return finish(s);
}

// Serper JSON. Serper does not document AI Overview citations; when it returns an aiOverview block it is recorded as
// present with whatever references it carries.
export function featuresFromSerper(j) {
  const s = empty('serper', 'partial');
  const aio = j?.aiOverview;
  if (aio) { const refs = arr(aio.references || aio.sources).map(ref).filter(Boolean).slice(0, 40); s.ai_overview = { references: refs, cited_domains: [...new Set(refs.map(r => r.domain).filter(Boolean))], text: str(aio.text || aio.snippet, 8000), citations: refs.length ? 'listed' : 'not_provided' }; }
  const ab = j?.answerBox;
  if (ab && (ab.link || ab.snippet || ab.answer)) { const url = link(ab.link); s.featured_snippet = { type: 'answer', url, domain: url ? hostOf(url) : null, title: str(ab.title), text: str(ab.snippet || ab.answer, 600) }; }
  s.people_also_ask = arr(j?.peopleAlsoAsk).slice(0, 20).map(q => { const url = link(q?.link); return { question: str(q?.question, 300), source_url: url, source_domain: url ? hostOf(url) : null, ai_generated: false }; }).filter(q => q.question);
  s.local_pack = arr(j?.places).slice(0, 10).map(p => ({ title: str(p?.title), rating: typeof p?.rating === 'number' ? p.rating : null, reviews: Number.isInteger(p?.ratingCount) ? p.ratingCount : null })).filter(p => p.title);
  const kg = j?.knowledgeGraph; if (kg && (kg.title || kg.type)) { const url = link(kg.website || kg.descriptionLink); s.knowledge_panel = { title: str(kg.title), type: str(kg.type, 80), url, domain: url ? hostOf(url) : null }; }
  s.top_stories = arr(j?.topStories).slice(0, 10).map(ref).filter(Boolean);
  s.videos = arr(j?.videos).slice(0, 10).map(ref).filter(Boolean);
  s.shopping = shoppingOf([j?.shopping], { reviewsKey: 'ratingCount' });
  s.discussions = arr(j?.discussionsAndForums).slice(0, 10).map(ref).filter(Boolean);
  const ads = arr(j?.ads); s.ads = { top: ads.length, bottom: 0, total: ads.length };
  s.related_searches = arr(j?.relatedSearches).slice(0, 20).map(r => str(r?.query, 200)).filter(Boolean);
  s.organic = organicOf(j?.organic);
  return finish(s);
}

// Browser route: the organic parser's left_out counts say which blocks were on the page, not what they contained.
export function featuresFromLeftOut(leftOut = {}, results = [], aiOverview = null) {
  // The browser route parses the AI Overview's text and links from the page it read, when the page shows one.
  const s = empty('browser', aiOverview ? 'browser_parsed' : 'presence_only');
  if (aiOverview) {
    const refs = arr(aiOverview.references).map((r, i) => ({ index: i, title: str(r.title), url: r.url, domain: hostOf(r.url), source: null })).filter(r => r.url).slice(0, 40);
    s.ai_overview = { references: refs, cited_domains: [...new Set(refs.map(r => r.domain).filter(Boolean))], text: str(aiOverview.text, 8000), citations: refs.length ? 'listed' : 'none_shown' };
  } else if (leftOut.ai_overview > 0) s.ai_overview = { references: [], cited_domains: [], text: null, citations: 'not_available_on_this_route' };
  if (leftOut.people_also_ask > 0) s.present.people_also_ask = true;
  if (leftOut.shopping > 0) s.present.shopping = true;   // a Shopping/Products block was on the page (contents not read)
  if (leftOut.local_pack > 0) s.present.local_pack = true;   // a map / places block (contents not read)
  if (leftOut.knowledge_panel > 0) s.knowledge_panel = { title: null, type: null, url: null, presence_only: true };
  // videos, top stories, discussions and related searches: present (contents not read). Other answer blocks ("Things to
  // know", "Images") are counted in left_out only: none of them is a featured snippet, which this route can't tell apart.
  for (const f of ['videos', 'top_stories', 'discussions', 'related_searches']) if (leftOut[f] > 0) s.present[f] = true;
  // listing carousels (vehicles, homes, jobs, ...): how many, and how many were paid; paid ones also count as ads
  if (leftOut.listings > 0 || leftOut.sponsored_listings > 0) s.listings = { carousels: leftOut.listings || 0, sponsored: leftOut.sponsored_listings || 0 };
  const ads = (leftOut.ad || 0) + (leftOut.sponsored_listings || 0);
  s.ads = { top: ads, bottom: 0, total: ads };
  s.organic = results.slice(0, 20).map((r, i) => ({ rank: i + 1, url: r.url, domain: hostOf(r.url), title: str(r.title) }));
  return finish(s);
}

// Which of four AI Overview segments a snapshot falls in for one domain.
export function aiOverviewSegment(s, domain) {
  if (!s?.present?.ai_overview) return 'no_ai_overview';
  if (s.ai_overview?.citations !== 'listed') return 'ai_overview_citations_unknown';
  return s.ai_overview.cited_domains.some(h => inDomain(h, domain)) ? 'ai_overview_cited' : 'ai_overview_not_cited';
}

// Per-domain view of one snapshot: organic rank, AI Overview citation, featured snippet and PAA ownership.
export function domainView(s, domain) {
  if (!domain) return null;
  const organic = s.organic.find(o => inDomain(o.domain, domain));
  return {
    organic_rank: organic?.rank ?? null,
    ai_overview_segment: aiOverviewSegment(s, domain),
    ai_overview_cited: s.ai_overview?.citations === 'listed' ? s.ai_overview.cited_domains.some(h => inDomain(h, domain)) : null,
    featured_snippet_owner: s.featured_snippet?.domain ? inDomain(s.featured_snippet.domain, domain) : null,
    paa_answers_owned: s.people_also_ask.filter(q => inDomain(q.source_domain, domain)).length,
  };
}

// Combine N samples of the same query into rates with counts.
export function combineSamples(snaps, domain) {
  const n = snaps.length, aio = snaps.filter(s => s.present.ai_overview);
  const listed = aio.filter(s => s.ai_overview?.citations === 'listed');
  const cited = domain ? listed.filter(s => s.ai_overview.cited_domains.some(h => inDomain(h, domain))) : [];
  const rate = (a, b) => b ? Math.round(a / b * 1000) / 1000 : null;
  const freq = {}; for (const s of listed) for (const d of new Set(s.ai_overview.cited_domains)) freq[d] = (freq[d] || 0) + 1;
  return {
    samples: n,
    ai_overview: { shown: aio.length, trigger_rate: rate(aio.length, n), citations_listed: listed.length,
      ...(domain ? { target_cited: cited.length, citation_rate_when_shown: rate(cited.length, listed.length) } : {}),
      cited_domains: Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([domain, times]) => ({ domain, times })) },
    feature_rates: Object.fromEntries(FEATURES.map(f => [f, rate(snaps.filter(s => s.present[f]).length, n)])),
    note: n < 3 ? 'AI Overviews vary between looks; use samples >= 3 for a rate rather than a single observation.' : null,
  };
}

export const rawHash = j => createHash('sha256').update(typeof j === 'string' ? j : JSON.stringify(j)).digest('hex');
