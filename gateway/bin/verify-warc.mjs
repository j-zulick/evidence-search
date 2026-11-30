#!/usr/bin/env node
// Offline check of one evidence capture: WARC digests, the cleaned-text hash, and (optionally) that a quote is
// present character-for-character in the text the agent read.
//   node gateway/bin/verify-warc.mjs <file.warc.gz> [--sha256 <cleaned_utf8_sha256>] [--quote "exact text"]
// Exit 0 = OK, 1 = failed, 2 = usage.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readWarc, verifyWarc, payloadOf } from '../src/citations/warc.mjs';

const args = process.argv.slice(2);
const file = args[0];
const opt = k => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : null; };
if (!file || file.startsWith('--')) { console.error('usage: verify-warc.mjs <file.warc.gz> [--sha256 <hex>] [--quote "text"]'); process.exit(2); }

const buf = readFileSync(file);
const problems = [];
const v = verifyWarc(buf);
if (!v.ok) problems.push(...v.problems.map(p => 'warc: ' + p));
const records = readWarc(buf);
const conv = records.find(r => r.headers['WARC-Type'] === 'conversion');
const text = conv ? payloadOf(conv).toString('utf8') : null;
if (!text) problems.push('no conversion record (cleaned text) in this WARC');
const target = records.find(r => r.headers['WARC-Target-URI'])?.headers['WARC-Target-URI'] ?? null;
const date = records.find(r => r.headers['WARC-Type'] === 'warcinfo')?.headers['WARC-Date'] ?? null;
const sha = text != null ? createHash('sha256').update(text, 'utf8').digest('hex') : null;
const want = opt('--sha256');
if (want && sha !== want) problems.push(`cleaned-text hash ${sha} != expected ${want}`);
const quote = opt('--quote');
let at = null;
if (quote != null && text != null) { at = text.indexOf(quote); if (at < 0) problems.push('quote not found in the captured text'); }

console.log(`url:      ${target}`);
console.log(`captured: ${date}`);
console.log(`records:  ${records.map(r => r.headers['WARC-Type']).join(', ')}`);
console.log(`digests:  ${v.ok ? 'all valid' : 'INVALID'}`);
if (sha) console.log(`text sha256: ${sha}${want ? (sha === want ? '  (matches)' : '  (MISMATCH)') : ''}`);
if (quote != null) console.log(`quote:    ${at >= 0 ? `found at UTF-16 offset ${at}` : 'NOT FOUND'}`);
console.log(problems.length ? `WARC FAILED\n  - ${problems.join('\n  - ')}` : 'WARC OK');
process.exit(problems.length ? 1 : 0);
