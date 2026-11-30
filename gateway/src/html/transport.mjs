import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const fail = code => Object.assign(new Error(code), { code });
export const publicAddress = address => {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
};
function baseURL(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash ||
      u.hostname.endsWith('.') || !u.hostname.includes('.') || /\.(local|internal|localhost)$/.test(u.hostname)) throw fail('blocked_destination');
  u.pathname = u.pathname.replace(/\/+$/, '') + '/';
  return u;
}

// No proxy environment, cookies, redirects, decompression, connection reuse, or
// second DNS resolution. Test seams never alter the default HTTPS/TLS policy.
export function createLiveTransport({ instances, maxBytes = 1048576, timeoutMs = 10000,
  resolver = dns.lookup, request = https.request } = {}) {
  if (!Array.isArray(instances) || !instances.length) throw fail('blocked_destination');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw fail('invalid_transport_limit');
  const allowed = new Set(instances.map(value => new URL('search', baseURL(value.trim())).href));
  return async (value, { signal: parent, redirect = 'manual' } = {}) => {
    const url = new URL(value);
    const endpoint = new URL(url); endpoint.search = '';
    if (redirect !== 'manual' || url.hash || url.username || url.password || !allowed.has(endpoint.href)) throw fail('blocked_destination');
    const controller = new AbortController();
    const signal = controller.signal;
    const abortParent = () => controller.abort(fail('cancelled'));
    if (parent?.aborted) abortParent(); else parent?.addEventListener('abort', abortParent, { once: true });
    const timer = setTimeout(() => controller.abort(fail('request_timeout')), timeoutMs);
    let onAbort;
    try {
      const interrupted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
      });
      const operation = async () => {
        signal.throwIfAborted();
        const host = url.hostname.replace(/^\[|\]$/g, '');
        let answers;
        try { answers = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolver(host, { all: true, verbatim: true }); }
        catch { throw fail('dns_error'); }
        signal.throwIfAborted();
        if (!Array.isArray(answers) || !answers.length || answers.some(a => !publicAddress(a.address) || isIP(a.address) !== a.family)) throw fail('blocked_destination');
        const address = answers[0];
        return await new Promise((resolve, reject) => {
          let req, res, settled = false;
          const done = (cause, result) => {
            if (settled) return; settled = true;
            signal.removeEventListener('abort', stop);
            if (cause) { res?.destroy(); req?.destroy(); reject(cause); }
            else resolve(result);
          };
          const stop = () => done(signal.reason || fail('cancelled'));
          signal.addEventListener('abort', stop, { once: true });
          try {
            req = request(url, { method: 'GET', signal, agent: false, rejectUnauthorized: true,
              maxHeaderSize: 16384,
              headers: { Accept: 'text/html', 'Accept-Encoding': 'identity', 'User-Agent': 'personal-research-html/0.1' },
              lookup: (_host, options, callback) => options.all ? callback(null, [address]) : callback(null, address.address, address.family)
            }, incoming => {
              res = incoming;
              res.on('error', () => done(fail('transport_error')));
              res.on('aborted', () => done(fail('transport_error')));
              const status = res.statusCode;
              const headers = new Headers();
              // Deliberately retain only consumer-relevant, bounded headers.
              for (const name of ['content-type', 'content-length', 'retry-after']) {
                if (res.headers[name] !== undefined) headers.set(name, String(res.headers[name]).slice(0, 512));
              }
              if (status !== 200) {
                // Settle before destroying: real IncomingMessage emits 'aborted'
                // synchronously here, which must not replace the HTTP outcome.
                done(null, new Response(null, { status, headers })); res.destroy(); return;
              }
              const encoding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
              const type = String(res.headers['content-type'] || '');
              if (encoding !== 'identity') { done(fail('unsupported_encoding')); return; }
              const charset = type.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1]?.toLowerCase();
              if (!/^text\/html(?:\s*;|$)/i.test(type) || charset && !['utf-8','utf8','us-ascii'].includes(charset)) {
                done(fail('unsupported_content_type')); return;
              }
              if (Number(res.headers['content-length']) > maxBytes) { done(fail('response_too_large')); return; }
              const chunks = []; let size = 0;
              res.on('data', chunk => {
                size += chunk.length;
                if (size > maxBytes) { done(fail('response_too_large')); return; }
                chunks.push(Buffer.from(chunk));
              });
              res.on('end', () => { if (!settled) done(null, new Response(Buffer.concat(chunks), { status, headers })); });
              res.on('close', () => { if (!settled) done(fail('transport_error')); });
            });
            req.on('error', () => done(signal.aborted ? signal.reason : fail('transport_error')));
            if (signal.aborted) stop(); else req.end();
          } catch { done(fail('transport_error')); }
        });
      };
      return await Promise.race([operation(), interrupted]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      parent?.removeEventListener('abort', abortParent);
    }
  };
}
