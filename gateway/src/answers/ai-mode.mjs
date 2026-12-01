// Google AI Mode (google.com/search?udm=50) pages as data: the answer text and the links it cites.
//
// Read from the page's own structure, not its generated class names: the answer column is
// [data-container-id="main-col"] (or [data-subtree="aimc"]), the sources aside is [data-container-id="rhs-col"] with one
// [data-src-id] entry per source, and inline source chips sit inside the answer next to the sentence they support.
// The threads panel on the left ([data-xid="aim-threads-view"]) lists the account's earlier AI Mode conversations: it is
// removed before anything is read and never stored. "[Highlight start]"/"[Highlight end]" are screen-reader markers.
import { parse } from 'node-html-parser';
import { cleanUrl } from '../google-results.mjs';

const GOOGLE = /(^|\.)google\.[a-z.]+$|(^|\.)gstatic\.com$|(^|\.)googleusercontent\.com$/;
const MARKERS = /\[Highlight (start|end)\]/g;
const clean = s => String(s || '').replace(MARKERS, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/\s+/g, ' ').trim();

export function isAiModePage(html) { return typeof html === 'string' && /data-container-id="main-col"|data-subtree="aimc"/.test(html) && /udm=50|AI Mode/.test(html); }

function target(href) {
  let u; try { u = new URL(href, 'https://www.google.com/'); } catch { return null; }
  const h = u.hostname.toLowerCase();
  if (GOOGLE.test(h)) { for (const k of ['q', 'url']) { const t = u.searchParams.get(k); if (t && /^https?:\/\//.test(t)) return target(t); } return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  return cleanUrl(u.href) || u.href;
}

const ENTITIES = { '&nbsp;': ' ', '&#160;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };
const ENTITY = /&(?:nbsp|#160|amp|lt|gt|quot|#39|#x27);/g;
const BLOCK = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'BR', 'TR', 'TD', 'TABLE', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'PRE']);
const SKIP = el => el.hasAttribute?.('data-suuid') || el.getAttribute?.('aria-hidden') === 'true' || /^H[1-6]$/.test(el.tagName || '');
// Text of an element without the inline source chips ([data-suuid]), hidden parts and headings ("AI Mode reply for …"),
// with a space at block boundaries (Google's markup is minified, so plain textContent glues paragraphs together).
function textOf(node, out = []) {
  for (const c of node.childNodes || []) {
    if (c.nodeType === 3) { out.push(c.rawText.replace(ENTITY, m => ENTITIES[m])); continue; }   // one pass, so "&amp;lt;" stays "&lt;"
    if (c.nodeType !== 1 || SKIP(c)) continue;
    const block = BLOCK.has(c.tagName);
    if (block) out.push(' ');
    textOf(c, out);
    if (block) out.push(' ');
  }
  return out;
}
function proseOf(el) { return clean(textOf(el).join('')).replace(/(\s\+\d{1,2})+(?=\s|$)/g, '').trim(); }

// Pure: AI Mode page HTML -> { status, answer, sources: [{ index, url, title, inline, listed, claims }] }.
export function parseAiMode(html) {
  if (!isAiModePage(html)) return { status: 'not_ai_mode_page', answer: '', sources: [] };
  const root = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  for (const x of root.querySelectorAll('[data-xid="aim-threads-view"], #aim-lhs-panel-threads-view-container, script, style, noscript')) x.remove();
  const main = root.querySelector('[data-container-id="main-col"]') || root.querySelector('[data-subtree="aimc"]');
  if (!main) return { status: 'not_ai_mode_page', answer: '', sources: [] };
  const answer = proseOf(main).slice(0, 20000);
  const byUrl = new Map(), sources = [];
  const add = (url, title) => {
    let s = byUrl.get(url);
    if (!s) { s = { index: sources.length, url, title: null, inline: false, listed: false, claims: [] }; byUrl.set(url, s); sources.push(s); }
    if (title && !s.title) s.title = title.slice(0, 300);
    return s;
  };
  // inline links in the answer: the claim is the smallest enclosing block with real prose beyond the chip's own label
  for (const a of main.querySelectorAll('a[href]')) {
    const url = target(a.getAttribute('href')); if (!url) continue;
    const label = clean(a.textContent) || a.getAttribute('aria-label') || null;
    let b = a.parentNode, claim = null;
    for (let i = 0; b && i < 12 && b !== main.parentNode; i++, b = b.parentNode) {
      const t = proseOf(b);
      if (t.length >= Math.max(30, (label || '').length + 25)) { claim = t; break; }
    }
    const s = add(url, label); s.inline = true;
    if (claim && claim.length <= 1200 && !s.claims.includes(claim) && s.claims.length < 5) s.claims.push(claim);
  }
  const aside = root.querySelector('[data-container-id="rhs-col"]');
  for (const e of aside ? aside.querySelectorAll('[data-src-id]') : []) {
    const a = e.tagName === 'A' ? e : e.querySelector('a[href]'); if (!a) continue;
    const url = target(a.getAttribute('href')); if (!url) continue;
    const title = clean(a.getAttribute('aria-label') || a.querySelector('[role="heading"], span, div')?.textContent || a.textContent);
    add(url, title || null).listed = true;
  }
  return { status: answer ? 'ok' : 'empty_answer', answer, sources: sources.slice(0, 40) };
}
