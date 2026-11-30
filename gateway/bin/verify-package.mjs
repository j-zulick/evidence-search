#!/usr/bin/env node
// Verify a signed research package offline: the Ed25519 signature over MANIFEST.json, every file's SHA-256, no
// missing or unlisted files, and every WARC's digests.
//   node gateway/bin/verify-package.mjs <package.tar | extracted-dir> [publisher-public-key.pem]
// Without a key argument the package's own signer.pub.pem is used, which proves integrity but not identity: compare
// the printed fingerprint with the one the publisher announces. Exit 0 = PACKAGE OK, 1 = failed, 2 = usage.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';
import { verifyPackage } from '../src/citations/package.mjs';
import { verifyWarc } from '../src/citations/warc.mjs';
import { readTar } from '../src/citations/tar.mjs';

const [input, keyPath] = process.argv.slice(2);
if (!input) { console.error('usage: verify-package.mjs <package.tar | dir> [public-key.pem]'); process.exit(2); }
let files = {};
try {
  if (statSync(input).isDirectory()) {
    (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files[relative(input, p).split('\\').join('/')] = readFileSync(p); } })(input);
  } else files = readTar(readFileSync(input));
} catch (e) { console.log(`PACKAGE FAILED\n- unreadable: ${e.message}`); process.exit(1); }
const embedded = files['signer.pub.pem'] ? files['signer.pub.pem'].toString('utf8') : null;
const publicKeyPem = keyPath ? readFileSync(keyPath, 'utf8') : embedded;
if (!publicKeyPem) { console.log('PACKAGE FAILED\n- no public key given and none embedded'); process.exit(1); }
const fp = (() => { try { return createHash('sha256').update(createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' })).digest('hex'); } catch { return null; } })();
const res = verifyPackage(files, { publicKeyPem });
for (const [name, buf] of Object.entries(files)) {
  if (name.endsWith('.warc.gz')) { const w = verifyWarc(buf); if (!w.ok) res.problems.push(...w.problems.map(p => `${name}:${p}`)); }
}
if (res.manifest?.signer_key_sha256 && fp && res.manifest.signer_key_sha256 !== fp) res.problems.push('manifest_signer_does_not_match_key');
const ok = res.problems.length === 0;
const m = res.manifest || {};
console.log(ok
  ? `PACKAGE OK (${m.files?.length ?? 0} files, signed ${m.created_at}, job ${m.meta?.job_id ?? '?'})\nsigner key sha256: ${fp}${keyPath ? '' : '  (key taken from the package: compare with the publisher\'s fingerprint)'}`
  : `PACKAGE FAILED\n- ${res.problems.join('\n- ')}`);
process.exit(ok ? 0 : 1);
