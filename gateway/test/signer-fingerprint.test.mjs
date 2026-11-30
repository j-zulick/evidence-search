import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { generateSigningKeys, buildPackage } from '../src/citations/package.mjs';
import { fingerprint, signerMarkdown } from '../bin/signer-fingerprint.mjs';

const BIN = new URL('../bin/signer-fingerprint.mjs', import.meta.url).pathname;

test('fingerprint matches the manifest signer_key_sha256 for both private and public key input', () => {
  const k = generateSigningKeys();
  const pkg = buildPackage({ 'report.md': Buffer.from('x') }, { privateKeyPem: k.privateKeyPem, createdAt: '2026-11-18T00:00:00Z' });
  const manifest = JSON.parse((pkg.files?.['MANIFEST.json'] ?? pkg['MANIFEST.json']).toString());
  assert.equal(fingerprint(k.privateKeyPem).sha256, manifest.signer_key_sha256);
  assert.equal(fingerprint(k.publicKeyPem).sha256, manifest.signer_key_sha256);
  assert.doesNotMatch(fingerprint(k.privateKeyPem).publicKeyPem, /PRIVATE/);
});

test('refuses non-Ed25519 keys', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.throws(() => fingerprint(privateKey.export({ type: 'pkcs8', format: 'pem' })), /Ed25519/);
});

test('CLI prints the fingerprint, writes SIGNER.md and signer.pub.pem, never the private key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signer-'));
  try {
    const k = generateSigningKeys(); const key = join(dir, 'key.pem'); writeFileSync(key, k.privateKeyPem);
    const out = execFileSync(process.execPath, [BIN, key, '--write', join(dir, 'pub')], { encoding: 'utf8' });
    const fp = fingerprint(k.publicKeyPem).sha256;
    assert.match(out, new RegExp(`signer key sha256: ${fp}`));
    assert.doesNotMatch(out, /PRIVATE/);
    assert.match(readFileSync(join(dir, 'pub', 'SIGNER.md'), 'utf8'), new RegExp(fp));
    assert.doesNotMatch(readFileSync(join(dir, 'pub', 'signer.pub.pem'), 'utf8'), /PRIVATE/);
    assert.equal(spawnSync(process.execPath, [BIN], { env: {} }).status, 2);
    assert.equal(spawnSync(process.execPath, [BIN, join(dir, 'missing.pem')]).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SIGNER.md tells the reader how to check identity', () => {
  const md = signerMarkdown({ sha256: 'ab'.repeat(32), publicKeyPem: '-----BEGIN PUBLIC KEY-----\nX\n-----END PUBLIC KEY-----\n' }, '2026-11-18');
  assert.match(md, /verify-package\.mjs package\.tar signer\.pub\.pem/);
  assert.match(md, /published 2026-11-18/);
});

test('research_status reports the signer fingerprint (and never the key)', async () => {
  const { createPlatform } = await import('../src/platform.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'signst-'));
  const k = generateSigningKeys(); const key = join(dir, 'k.pem'); writeFileSync(key, k.privateKeyPem);
  const fakeSearch = { search: async () => ({ status: 'ok', results: [] }), status: () => ({}), close() {} };
  const p = createPlatform({ RESEARCH_STATE_DIR: dir, RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_SIGNING_KEY_FILE: key }, { searchService: fakeSearch });
  try {
    const s = await p.call('a', 'research_status', {});
    assert.deepEqual(s.research_jobs.signing, { enabled: true, key_sha256: fingerprint(k.publicKeyPem).sha256 });
    assert.doesNotMatch(JSON.stringify(s), /PRIVATE KEY/);
  } finally { p.close(); rmSync(dir, { recursive: true, force: true }); }
});
