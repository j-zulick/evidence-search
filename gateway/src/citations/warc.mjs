// Minimal, dependency-free WARC/1.1 writer + reader for evidence capture.
// Each record is its own gzip member (standard ".warc.gz" layout), so files open in
// ReplayWeb.page / pywb / warcio. Digests use "sha256:<hex>".
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const CRLF = '\r\n';
export const sha256hex = buf => createHash('sha256').update(buf).digest('hex');
const asBuf = x => (Buffer.isBuffer(x) ? x : Buffer.from(String(x ?? ''), 'utf8'));
const safeHeader = v => String(v).replace(/[\r\n]+/g, ' ').slice(0, 4096);

export function warcRecord({ type, targetUri = null, date, payload, contentType, extra = {}, id = `<urn:uuid:${randomUUID()}>`, payloadDigest = null }) {
  if (!type) throw new Error('warc_type_required');
  const block = asBuf(payload);
  const h = {
    'WARC-Type': type,
    'WARC-Record-ID': id,
    'WARC-Date': date || new Date().toISOString(),
    ...(targetUri ? { 'WARC-Target-URI': targetUri } : {}),
    'WARC-Block-Digest': `sha256:${sha256hex(block)}`,
    ...(payloadDigest ? { 'WARC-Payload-Digest': `sha256:${payloadDigest}` } : {}),
    ...extra,
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': String(block.length),
  };
  const head = 'WARC/1.1' + CRLF + Object.entries(h).map(([k, v]) => `${k}: ${safeHeader(v)}`).join(CRLF) + CRLF + CRLF;
  return { id, buffer: Buffer.concat([Buffer.from(head, 'utf8'), block, Buffer.from(CRLF + CRLF, 'utf8')]) };
}

// Build the HTTP response block (status line + headers + body) for a 'response' record.
export function httpResponseBlock({ status = 200, headers = {}, body }) {
  const lines = [`HTTP/1.1 ${Number(status) || 200} ${Number(status) === 200 ? 'OK' : 'Status'}`];
  for (const [k, v] of Object.entries(headers)) {
    if (/^(content-length|transfer-encoding|content-encoding)$/i.test(k)) continue; // body stored decoded
    lines.push(`${safeHeader(k)}: ${safeHeader(v)}`);
  }
  const b = asBuf(body);
  lines.push(`Content-Length: ${b.length}`);
  return Buffer.concat([Buffer.from(lines.join(CRLF) + CRLF + CRLF, 'utf8'), b]);
}

// Capture one read as a WARC: warcinfo + (response | resource) + conversion (cleaned text) + metadata.
// rawBody: bytes as fetched (native HTTP) or rendered DOM (browser tiers). cleanedText: what the agent read.
export function captureToWarc({ requestedUrl, finalUrl, capturedAt, httpStatus = 200, httpHeaders = {}, rawBody = null, rawIsHttp = true, cleanedText = '', renderer = 'native', software = 'evidence-gateway' }) {
  if (!requestedUrl) throw new Error('requested_url_required');
  const date = capturedAt || new Date().toISOString();
  const target = finalUrl || requestedUrl;
  const records = [];
  const info = `software: ${software}\r\nformat: WARC File Format 1.1\r\nrenderer: ${renderer}\r\n`;
  records.push(warcRecord({ type: 'warcinfo', date, payload: info, contentType: 'application/warc-fields' }));
  let rawRecordId = null, raw_sha256 = null;
  if (rawBody != null) {
    const body = asBuf(rawBody);
    raw_sha256 = sha256hex(body);
    const rec = rawIsHttp
      ? warcRecord({ type: 'response', targetUri: target, date, payload: httpResponseBlock({ status: httpStatus, headers: httpHeaders, body }), contentType: 'application/http;msgtype=response', payloadDigest: raw_sha256 })
      : warcRecord({ type: 'resource', targetUri: target, date, payload: body, contentType: 'text/html; charset=utf-8', payloadDigest: raw_sha256 });
    rawRecordId = rec.id; records.push(rec);
  }
  const cleaned = asBuf(cleanedText);
  const cleaned_sha256 = sha256hex(cleaned);
  records.push(warcRecord({ type: 'conversion', targetUri: target, date, payload: cleaned, contentType: 'text/plain; charset=utf-8', extra: rawRecordId ? { 'WARC-Refers-To': rawRecordId } : {} }));
  const meta = JSON.stringify({ requested_url: requestedUrl, final_url: finalUrl || null, renderer, http_status: httpStatus, raw_sha256, cleaned_sha256 });
  records.push(warcRecord({ type: 'metadata', targetUri: target, date, payload: meta, contentType: 'application/json' }));
  const warc = Buffer.concat(records.map(r => gzipSync(r.buffer)));
  return { warc, raw_sha256, cleaned_sha256, warc_sha256: sha256hex(warc), record_ids: records.map(r => r.id) };
}

// Parse a .warc.gz (multi-member gzip) produced above (or any simple WARC).
export function readWarc(buf) {
  const data = gunzipSync(buf); // Node handles concatenated gzip members
  const out = []; let pos = 0;
  while (pos < data.length) {
    const end = data.indexOf('\r\n\r\n', pos, 'utf8');
    if (end < 0) break;
    const head = data.slice(pos, end).toString('utf8').split('\r\n');
    if (!head[0].startsWith('WARC/')) throw new Error('warc_parse_error');
    const headers = {};
    for (const line of head.slice(1)) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    const len = Number(headers['Content-Length']);
    if (!Number.isFinite(len)) throw new Error('warc_parse_error');
    const block = data.slice(end + 4, end + 4 + len);
    out.push({ headers, block });
    pos = end + 4 + len + 4;
  }
  return out;
}

// Extract the payload body (HTTP body for response records, the block otherwise).
export function payloadOf(record) {
  if (record.headers['Content-Type']?.startsWith('application/http')) {
    const i = record.block.indexOf('\r\n\r\n', 0, 'utf8');
    return i < 0 ? Buffer.alloc(0) : record.block.slice(i + 4);
  }
  return record.block;
}

// Verify every block/payload digest inside a WARC; returns list of problems (empty = intact).
export function verifyWarc(buf) {
  const problems = [];
  let records;
  try { records = readWarc(buf); } catch (e) { return { ok: false, problems: [String(e.message || e)], records: [] }; }
  for (const r of records) {
    const bd = r.headers['WARC-Block-Digest'];
    if (bd && bd !== `sha256:${sha256hex(r.block)}`) problems.push(`block_digest_mismatch:${r.headers['WARC-Record-ID']}`);
    const pd = r.headers['WARC-Payload-Digest'];
    if (pd && pd !== `sha256:${sha256hex(payloadOf(r))}`) problems.push(`payload_digest_mismatch:${r.headers['WARC-Record-ID']}`);
  }
  return { ok: problems.length === 0, problems, records };
}
