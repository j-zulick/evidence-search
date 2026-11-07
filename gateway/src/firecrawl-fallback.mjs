import { createHash } from 'node:crypto';
import { FirecrawlReader, firecrawlPolicy } from './firecrawl-reader.mjs';
import { looksBlocked } from './camoufox-reader.mjs';
import { ToolError } from '../vendor/page-analysis/src/common.js';

// Errors where the URL itself was refused by the gateway's safety checks: never escalate those.
const NEVER_ESCALATE = new Set(['blocked_url', 'dns_error', 'page_too_large', 'unsupported_content']);

export function createFirecrawl(env) {
  const policy = firecrawlPolicy(env);
  return policy ? new FirecrawlReader({ policy }) : null;
}

const asResult = (url, r, escalation, extra = []) => ({ source_url: url, final_url: r.final_url || url, title: r.title ?? null,
  coverage: { extractor: r.extractor, renderer: r.renderer || r.extractor, escalation, truncated: r.truncated, total_chars: r.total_chars, returned_chars: r.returned_chars, http_status: r.http_status ?? null },
  content_hash: createHash('sha256').update(r.markdown).digest('hex'), text: r.markdown,
  limitations: ['extracted_by_' + r.extractor + '_fallback', ...(r.truncated ? [r.extractor + '_output_truncated'] : []), ...extra] });

// Reading ladder: native (HTTP / isolated render) -> Firecrawl -> Camoufox. Same read() contract as the base reader.
export class FirecrawlFallbackReader {
  constructor(base, firecrawl, { minChars = 400, camoufox = null, urlCheck = null } = {}) { this.base = base; this.firecrawl = firecrawl; this.camoufox = camoufox; this.minChars = minChars; this.urlCheck = urlCheck; }
  // urlCheck is wired by platform.mjs (DNS-backed isPublicURL); unit tests without it keep the old behaviour.
  async #publicOk(u) { return this.urlCheck ? this.urlCheck(u) : true; }
  async read(url, signal, options = {}) {
    let result, error;
    try { result = await this.base.read(url, signal, options); } catch (e) { error = e; }
    if (signal?.aborted) { if (error) throw error; return result; }
    if (error && NEVER_ESCALATE.has(error.code)) throw error;
    const nativeText = result && typeof result.text === 'string' ? result.text : '';
    const thin = result && nativeText.trim().length < this.minChars;
    const blocked = result && looksBlocked(nativeText, result.title, result.coverage?.http_status ?? null);
    if (!error && !thin && !blocked) return result;
    let u; try { u = new URL(url); } catch { if (error) throw error; return result; }
    if (!['http:', 'https:'].includes(u.protocol) || (u.port && !['80', '443'].includes(u.port)) || u.username || u.password) { if (error) throw error; return result; }
    const why = error ? 'native_' + (error.code || 'failed') : (blocked ? 'native_blocked' : 'native_thin');
    const notes = [];
    if (this.firecrawl) {
      const fc = await this.firecrawl.read(u.href, { signal });
      // Phase 7.2: a browser tier may have followed a redirect/navigation somewhere private; never return that content.
      if (fc.status === 'ok' && fc.final_url && !(await this.#publicOk(fc.final_url))) throw new ToolError('blocked_url', 'Fallback reader ended on a non-public address.');
      if (fc.status === 'ok' && !looksBlocked(fc.markdown, fc.title, fc.http_status)) return asResult(url, { extractor: 'firecrawl', ...fc }, why);
      notes.push('firecrawl_fallback_unavailable:' + (fc.status === 'ok' ? 'blocked_by_site' : fc.outcome));
      if (signal?.aborted) { if (error) throw error; return { ...result, limitations: [...(result.limitations || []), ...notes] }; }
    }
    if (this.camoufox) {
      const cf = await this.camoufox.read(u.href, { signal });
      if (cf.status === 'ok' && cf.final_url && !(await this.#publicOk(cf.final_url))) throw new ToolError('blocked_url', 'Fallback reader ended on a non-public address.');
      if (cf.status === 'ok') return asResult(url, { extractor: 'camoufox', ...cf }, why, notes);
      if (cf.outcome === 'blocked_url') throw new ToolError('blocked_url', 'Fallback reader refused a non-public address.');
      notes.push('camoufox_fallback_unavailable:' + cf.outcome);
    }
    if (error) throw error;
    return { ...result, limitations: [...(result.limitations || []), ...notes, ...(blocked ? ['blocked_by_site'] : [])] };
  }
}
