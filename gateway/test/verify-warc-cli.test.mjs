// The offline WARC checker against the real capture shipped in docs/examples/pep-779.
import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'verify-warc.mjs');
const EX = join(HERE, '..', '..', 'docs', 'examples', 'pep-779');
const WARC = join(EX, 'warc', 'S1.warc.gz');
const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [CLI, ...a], { encoding: 'utf8' }) }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
const skip = existsSync(WARC) ? false : 'docs/examples not present (e.g. inside the gateway image)';
const QUOTE = 'Phase II would make the free-threaded build officially supported but still optional, and phase III would make the free-threaded build the default.';

test('example capture: digests, text hash and quote all verify; file hash matches the report', { skip }, () => {
  const report = JSON.parse(readFileSync(join(EX, 'report.json'), 'utf8')).report;
  const s1 = report.sources.find(s => s.source_id === 'S1');
  assert.equal(createHash('sha256').update(readFileSync(WARC)).digest('hex'), s1.warc_sha256);
  const r = run(WARC, '--sha256', s1.cleaned_utf8_sha256, '--quote', QUOTE);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /WARC OK/); assert.match(r.out, /offset 1543/);
});

test('altered quote, wrong hash and a flipped byte are all rejected', { skip }, () => {
  assert.equal(run(WARC, '--quote', QUOTE.replace('optional', 'mandatory')).code, 1);
  assert.equal(run(WARC, '--sha256', '0'.repeat(64)).code, 1);
  const bad = Buffer.from(readFileSync(WARC)); bad[bad.length - 20] ^= 0xff;
  const p = join(mkdtempSync(join(tmpdir(), 'warc-')), 'bad.warc.gz'); writeFileSync(p, bad);
  assert.notEqual(run(p).code, 0);
  assert.equal(run().code, 2);
});
