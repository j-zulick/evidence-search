import { parse } from 'node-html-parser';
import ipaddr from 'ipaddr.js';

// Syntactic protection only. Live transport must separately resolve and pin public DNS.
export function safeURL(raw, base) {
  try {
    const url = new URL(raw, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host.endsWith('.') || !host.includes('.') || /\.(localhost|local|internal|test|invalid)$/.test(host)) return null;
    if (ipaddr.isValid(host) && ipaddr.process(host).range() !== 'unicast') return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

const clean = node => node ? node.text.replace(/\s+/g, ' ').trim() || null : null;

export function parseSearchHTML(html, { instance, retrievedAt, page = 1 }) {
  const root = parse(html);
  root.querySelectorAll('script,style,noscript').forEach(node => node.remove());
  if (root.querySelector('input[type="password"]')) {
    return { status: 'blocked', failure_code: 'login_required', results: [] };
  }
  if (root.querySelector('.g-recaptcha,.h-captcha,#captcha,form[action*="captcha"]') ||
      /^(?:captcha(?: challenge)?|verify (?:that )?you are human)[.!]?$/i.test(clean(root.querySelector('title')) || '')) {
    return { status: 'blocked', failure_code: 'captcha', results: [] };
  }
  const articles = root.querySelectorAll('article.result');
  const results = [];
  let rejected = 0;
  for (const [index, article] of articles.entries()) {
    const anchor = article.querySelector('h3 a[href]') || article.querySelector('h4 a[href]') || article.querySelector('a.url_header[href]');
    const raw = anchor?.getAttribute('href');
    const url = raw ? safeURL(raw, instance) : null;
    if (!url) { rejected++; continue; }
    results.push({ url, raw_url: raw, title: clean(anchor)?.slice(0, 500) || null,
      snippet: clean(article.querySelector('.content') || article.querySelector('p'))?.slice(0, 1400) || null, engines: null, published_at: null,
      observations: [{ instance, page, rank: index + 1, retrieved_at: retrievedAt, raw_url: raw }] });
  }
  if (results.length) return { status: rejected ? 'partial' : 'ok', results,
    failure_code: rejected ? 'invalid_result_entries' : null };
  if (articles.length) return { status: 'unsupported_layout', results: [], failure_code: 'no_valid_result_entries' };
  // Absence of results alone never proves a successful empty search.
  if (root.querySelector('#results') && root.querySelector('.dialog-error,.no_results') &&
      /no results (?:were )?found/i.test(clean(root.querySelector('.dialog-error,.no_results')) || '')) {
    return { status: 'no_results', results: [], failure_code: null };
  }
  return { status: 'unsupported_layout', results: [], failure_code: 'unrecognized_html' };
}
