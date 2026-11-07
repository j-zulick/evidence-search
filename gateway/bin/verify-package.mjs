#!/usr/bin/env node
// Usage: node bin/verify-package.mjs <package-dir> <public-key.pem>
// Verifies the signature, every file hash, and every WARC inside the package. Offline; no network.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { verifyPackage } from '../src/citations/package.mjs';
import { verifyWarc } from '../src/citations/warc.mjs';

const [dir, keyPath] = process.argv.slice(2);
if (!dir || !keyPath) { console.error('usage: verify-package.mjs <package-dir> <public-key.pem>'); process.exit(2); }
const files = {};
(function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files[relative(dir, p).split('\\').join('/')] = readFileSync(p); } })(dir);
const res = verifyPackage(files, { publicKeyPem: readFileSync(keyPath, 'utf8') });
for (const [name, buf] of Object.entries(files)) {
  if (name.endsWith('.warc.gz')) { const w = verifyWarc(buf); if (!w.ok) res.problems.push(...w.problems.map(p => `${name}:${p}`)); }
}
const ok = res.problems.length === 0;
console.log(ok ? `PACKAGE OK (${res.manifest?.files?.length ?? 0} files, signed ${res.manifest?.created_at})` : `PACKAGE FAILED\n- ${res.problems.join('\n- ')}`);
process.exit(ok ? 0 : 1);
