#!/usr/bin/env node
// Print the public half and the SHA-256 fingerprint of the package signing key, ready to publish.
//   node gateway/bin/signer-fingerprint.mjs [key.pem]        (default: $RESEARCH_SIGNING_KEY_FILE)
//   node gateway/bin/signer-fingerprint.mjs --write DIR       also writes DIR/signer.pub.pem and DIR/SIGNER.md
// Accepts the private key (PKCS#8) or the public key (SPKI). The private key is never printed or written.
// The fingerprint is the same value verify-package.mjs prints and every manifest records (signer_key_sha256).
// Exit 0 = ok, 1 = unreadable key, 2 = usage.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';

export function fingerprint(pem) {
  const pub = createPublicKey(pem);
  if (pub.asymmetricKeyType !== 'ed25519') throw Error(`expected an Ed25519 key, got ${pub.asymmetricKeyType}`);
  return { sha256: createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex'), publicKeyPem: pub.export({ type: 'spki', format: 'pem' }) };
}

export function signerMarkdown({ sha256, publicKeyPem }, date = new Date().toISOString().slice(0, 10)) {
  return `# Evidence package signer\n\nPackages exported by this deployment are signed with this Ed25519 key (published ${date}).\n\n` +
    `**SHA-256 fingerprint:** \`${sha256}\`\n\n\`\`\`\n${publicKeyPem.trim()}\n\`\`\`\n\n` +
    `Check a package's identity, not just its integrity:\n\n\`\`\`bash\nnode gateway/bin/verify-package.mjs package.tar signer.pub.pem\n\`\`\`\n\n` +
    `The \`signer key sha256\` line it prints must equal the fingerprint above.\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const wi = args.indexOf('--write'); const outDir = wi >= 0 ? args.splice(wi, 2)[1] : null;
  if (wi >= 0 && !outDir) { console.error('usage: signer-fingerprint.mjs [key.pem] [--write DIR]'); process.exit(2); }
  const keyPath = args[0] || process.env.RESEARCH_SIGNING_KEY_FILE;
  if (!keyPath) { console.error('usage: signer-fingerprint.mjs [key.pem] [--write DIR]  (or set RESEARCH_SIGNING_KEY_FILE)'); process.exit(2); }
  let fp;
  try { fp = fingerprint(readFileSync(keyPath, 'utf8')); } catch (e) { console.error(`unreadable key: ${e.message}`); process.exit(1); }
  console.log(`signer key sha256: ${fp.sha256}\n${fp.publicKeyPem.trim()}`);
  if (outDir) { mkdirSync(outDir, { recursive: true }); writeFileSync(join(outDir, 'signer.pub.pem'), fp.publicKeyPem); writeFileSync(join(outDir, 'SIGNER.md'), signerMarkdown(fp)); console.log(`wrote ${join(outDir, 'signer.pub.pem')} and ${join(outDir, 'SIGNER.md')}`); }
}
