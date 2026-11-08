// Tavily-compatible POST /search, so agent frameworks that already speak Tavily (LangChain, GPT Researcher, ...)
// can use this engine as a free, self-hosted search backend by changing only the base URL and key.
// It is a translation layer over research_search / search_and_read: same auth, grants, rate limits and SSRF rules.
// Not supported (documented, never faked): include_answer (answer is always null) and images (always []).
import { z } from 'zod';
import { randomUUID } from 'node:crypto';

const domain = z.string().trim().toLowerCase().regex(/^(?=.{3,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/);
export const tavilySchema = z.object({
  query: z.string().trim().min(2).max(400),
  search_depth: z.enum(['basic', 'advanced', 'fast', 'ultra-fast']).default('basic'),
  topic: z.enum(['general', 'news', 'finance']).default('general'),
  max_results: z.number().int().min(0).max(20).default(5),
  time_range: z.enum(['day', 'week', 'month', 'year', 'd', 'w', 'm', 'y']).nullish(),
  days: z.number().int().min(1).max(3650).nullish(),
  include_domains: z.array(domain).max(20).default([]),
  exclude_domains: z.array(domain).max(50).default([]),
  include_raw_content: z.union([z.boolean(), z.enum(['markdown', 'text'])]).default(false),
  include_answer: z.union([z.boolean(), z.enum(['basic', 'advanced'])]).default(false),
  include_images: z.boolean().default(false),
}).passthrough();   // Tavily clients send extra fields (country, chunks_per_source, auto_parameters, ...): accepted, ignored

const TR = { day: 'day', d: 'day', week: 'month', w: 'month', month: 'month', m: 'month', year: 'year', y: 'year' };
const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const inAny = (h, ds) => ds.some(d => h === d || h.endsWith('.' + d));

export function toSearchArgs(t) {
  const args = { query: t.query, num_results: Math.min(20, Math.max(1, (t.max_results || 5) * (t.include_domains.length + t.exclude_domains.length ? 2 : 1))) };
  if (t.include_domains.length === 1 && !/(?:^|\s)site:/i.test(t.query)) args.query = `${t.query} site:${t.include_domains[0]}`;
  if (t.topic === 'news') args.categories = 'news';
  const tr = t.time_range ? TR[t.time_range] : t.days ? (t.days <= 1 ? 'day' : t.days <= 31 ? 'month' : 'year') : null;
  if (tr) args.time_range = tr;
  return args;
}

export async function tavilySearch({ platform, clientID, tools, body, now = Date.now }) {
  const started = now();
  const parsed = tavilySchema.safeParse(body);
  if (!parsed.success) return { code: 400, payload: { detail: { error: 'invalid request: ' + parsed.error.issues.map(i => (i.path.join('.') || 'body') + ' ' + i.message).join('; ').slice(0, 300) } } };
  const t = parsed.data;
  if (!tools.includes('research_search')) return { code: 403, payload: { detail: { error: 'this key is not granted research_search' } } };
  const wantRaw = Boolean(t.include_raw_content), deep = t.search_depth === 'advanced';
  const canRead = tools.includes('search_and_read');
  const args = toSearchArgs(t);
  const found = await platform.call(clientID, 'research_search', args);
  if (found?.error) return { code: found.status === 'invalid_arguments' ? 400 : 502, payload: { detail: { error: 'search failed: ' + found.status } } };
  let results = (found.results || []).filter(r => {
    const h = hostOf(r.url);
    return h && (!t.include_domains.length || inAny(h, t.include_domains)) && !inAny(h, t.exclude_domains);
  }).slice(0, t.max_results);
  const notes = [];
  if ((wantRaw || deep) && results.length) {
    if (!canRead) notes.push('raw_content_requires_search_and_read_grant');
    else {
      const read = await platform.call(clientID, 'search_and_read', { ...args, num_read: Math.min(5, results.length), max_chars: 8000 });
      const byUrl = new Map((read?.sources || []).filter(s => s.status === 'ok').map(s => [s.url, s]));
      results = results.map(r => {
        const s = byUrl.get(r.url);
        return s ? { ...r, _text: s.text, _final: s.final_url } : r;
      });
      if (results.length > 5) notes.push('raw_content_limited_to_top_5');
    }
  }
  const n = results.length || 1;
  const out = results.map((r, i) => ({
    title: r.title ?? '',
    url: r.url,
    content: (deep && r._text && (!r.content || r.content.length < 200) ? r._text.slice(0, 800) : r.content) ?? '',
    score: Math.round(1000 * (1 - i / (n + 1))) / 1000,
    raw_content: wantRaw ? (r._text ?? null) : null,
    ...(r.published_date ? { published_date: r.published_date } : {}),
  }));
  if (t.include_answer) notes.push('include_answer_not_supported_answer_is_null');
  if (t.include_images) notes.push('images_not_supported');
  if (t.time_range && ['week', 'w'].includes(t.time_range)) notes.push('time_range_week_widened_to_month');
  return { code: 200, payload: {
    query: t.query, follow_up_questions: null, answer: null, images: [], results: out,
    response_time: Math.round((now() - started) / 10) / 100, request_id: randomUUID(),
    evidence_search: { search_status: found.status, engines: [...new Set((found.results || []).flatMap(r => r.engines || []))], notes },
  } };
}
