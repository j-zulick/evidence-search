import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { parse } from 'node-html-parser';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { fail, hash, ToolError } from './common.js';
export const READER_VERSION = 'bounded-html-markdown-2';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 200000;
export function pageURL(value) {
  let url; try { url = new URL(value); } catch { fail('invalid_url', 'Provide a valid public HTTP(S) page URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('invalid_url', 'Only HTTP(S) page URLs without embedded credentials are supported.');
  if (url.port && !['80', '443'].includes(url.port)) fail('blocked_url', 'Only standard public HTTP(S) ports are supported.');
  url.hash = '';
  return url;
}
export function publicAddress(value) {
  try { return ipaddr.process(value).range() === 'unicast'; } catch { return false; }
}
export async function resolvePublic(url, resolver = dns.lookup, signal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) fail('blocked_url', 'Local page addresses are not permitted.');
  let answers;
  if (isIP(hostname)) answers = [{ address: hostname, family: isIP(hostname) }];
  else {
    // DNS itself must be inside the read deadline; lookup does not accept an AbortSignal.
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    });
    try { answers = await Promise.race([resolver(hostname, { all: true, verbatim: true }), cancelled]); }
    catch (e) { if (signal?.aborted) throw signal.reason; fail('dns_error', 'Could not resolve the page hostname.'); }
    finally { signal?.removeEventListener('abort', abort); }
  }
  if (!answers.length || answers.some(a => !publicAddress(a.address))) fail('blocked_url', 'Page hostname resolves to a non-public address.');
  return answers[0];
}
// The connection uses the validated address directly through lookup; no second DNS lookup.
export function pinnedRequest(url, address, signal, {maxBytes=MAX_BYTES}={}) {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES) throw new ToolError('page_too_large','Read budget exhausted.');
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'GET', signal, agent: false,
      headers: { 'User-Agent': 'page-analysis-mcp/0.1', Accept: 'text/html, text/plain;q=0.9', 'Accept-Encoding': 'identity' },
      lookup: (_hostname, options, cb) => options.all ? cb(null, [address]) : cb(null, address.address, address.family),
    }, response => {
      const chunks = []; let size = 0;
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.destroy(); resolve({ status: response.statusCode, headers: response.headers, body: Buffer.alloc(0) }); return;
      }
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) { const e = new ToolError('page_too_large', 'Page exceeds the 2 MiB read limit.'); reject(e); response.destroy(e); request.destroy(e); return; }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
      response.on('aborted', () => reject(new ToolError('read_error', 'Page response ended before completion.')));
    });
    request.on('error', reject); request.end();
  });
}
const RAW_HEADERS = ['content-type', 'content-length', 'content-language', 'last-modified', 'etag', 'date', 'cache-control', 'expires', 'server'];
function rawHeaders(h = {}) { const o = {}; for (const k of RAW_HEADERS) if (h[k] != null) o[k] = String(h[k]).slice(0, 500); return o; }
export function extractPage(response, finalURL, { allowLargeText = false, includeRaw = false } = {}) {
  if (response.status < 200 || response.status >= 300) throw Object.assign(new ToolError('page_http_error', `Page request returned HTTP ${response.status}.`), { http_status: response.status });
  const type = String(response.headers['content-type'] || '').toLowerCase();
  if (!/^(text\/html|application\/xhtml\+xml|text\/plain|text\/markdown)(;|$)/.test(type)) fail('unsupported_content', 'MVP supports HTML, Markdown and plain text only; PDF/OCR and other formats are not supported.');
  const encoding = String(response.headers['content-encoding'] || 'identity').toLowerCase();
  if (encoding !== 'identity') fail('unsupported_content', 'Server returned an unsupported compressed representation.');
  const charset = type.match(/charset\s*=\s*["']?([^;\s"']+)/)?.[1];
  if (charset && !['utf-8', 'utf8', 'us-ascii'].includes(charset)) fail('unsupported_content', 'Only UTF-8 text is supported in the MVP.');
  if (response.body.length > MAX_BYTES) fail('page_too_large', 'Page exceeds the read limit.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(response.body); } catch { fail('unsupported_content', 'Page is not valid UTF-8.'); }
  if (text.includes('\0')) fail('unsupported_content', 'Binary page content is not supported.');
  let title = null;
  if (!type.startsWith('text/plain') && !type.startsWith('text/markdown')) {
    const doc = parse(text);
    title = doc.querySelector('title')?.textContent?.trim().slice(0, 300) || null;
    doc.querySelectorAll('script,style,noscript,nav,footer,form,svg,iframe').forEach(n => n.remove());
    const main = doc.querySelector('main') || doc.querySelector('article') || doc.querySelector('body') || doc;
    text = NodeHtmlMarkdown.translate(main.toString());
  }
  text = text.replace(/\r\n/g, '\n').trim();
  if (!text) fail('empty_page', 'No readable text was extracted.');
  if (text.length > MAX_CHARS && !allowLargeText) fail('page_too_large', 'Extracted text exceeds 200,000 characters. Narrow the source.');
  const paragraphs = text.split(/\n\s*\n/).filter(p => p.trim()).map((text, i) => ({ id: `p${i + 1}`, text }));
  const out = { final_url: finalURL, title, text, paragraphs, content_hash: hash(text), reader_version: READER_VERSION,
    coverage: { mode: 'full_extracted_snapshot', truncated: false },
    limitations: ['HTML/text extraction only; scripts, navigation and forms are omitted. Hidden or dynamically rendered content may be absent.'], publication_date: null };
  // the exact bytes received, for the WARC `response` record (only when asked; never serialised by default).
  if (includeRaw) out.raw = { http_status: response.status, headers: rawHeaders(response.headers), body: response.body };
  return out;
}
export class PublicReader {
  constructor(config, { resolver = dns.lookup, transport = pinnedRequest } = {}) { this.config = config; this.resolver = resolver; this.transport = transport; }
  async read(value, parentSignal, options = {}) {
    const signal = AbortSignal.any([AbortSignal.timeout(this.config.readTimeoutMs), ...(parentSignal ? [parentSignal] : [])]);
    let url = pageURL(value);
    const redirects = [];   // each hop: the address that redirected, its status, and where it pointed
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted();
      const address = await resolvePublic(url, this.resolver, signal);
      let response;
      try { response = await this.transport(url, address, signal); }
      catch (e) { if (signal.aborted) throw signal.reason; if (e instanceof ToolError) throw e; fail('read_error', 'Could not read the source page.'); }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (hop === 5) fail('redirect_limit', 'Too many page redirects.');
        if (!response.headers.location) fail('read_error', 'Redirect has no destination.');
        const next = pageURL(new URL(response.headers.location, url).href);
        redirects.push({ url: url.href, status: response.status, location: next.href });
        url = next;
        continue;
      }
      return { ...extractPage(response, url.href, options), source_url: pageURL(value).href, redirects };
    }
  }
}
