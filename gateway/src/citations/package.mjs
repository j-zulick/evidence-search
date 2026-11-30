// Verifiable research package: report + evidence + WARCs + signed hash manifest.
// Signing uses Ed25519 from Node's built-in crypto (free, no external tools).
// Anyone with the public key can verify the bundle offline.
import { generateKeyPairSync, sign, verify, createPublicKey } from 'node:crypto';
import { sha256hex } from './warc.mjs';

export const MANIFEST_SCHEMA = 'research-package-manifest/1.0.0';
const RESERVED = new Set(['MANIFEST.json', 'MANIFEST.sig']);
const safeName = n => typeof n === 'string' && /^[A-Za-z0-9._-][A-Za-z0-9._/-]{0,200}$/.test(n) && !n.split('/').includes('..');

export function generateSigningKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }), privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// files: { 'report.md': Buffer|string, 'evidence/src-1.json': ..., 'warc/src-1.warc.gz': ... }
export function buildPackage(files, { privateKeyPem, createdAt = new Date().toISOString(), meta = {} }) {
  if (!privateKeyPem) throw new Error('private_key_required');
  const out = {}; const entries = [];
  for (const name of Object.keys(files).sort()) {
    if (!safeName(name) || RESERVED.has(name)) throw new Error(`bad_file_name:${name}`);
    const buf = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(String(files[name]), 'utf8');
    out[name] = buf; entries.push({ path: name, sha256: sha256hex(buf), bytes: buf.length });
  }
  const pub = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' });
  const manifest = { schema_version: MANIFEST_SCHEMA, created_at: createdAt, signer_key_sha256: sha256hex(pub), meta, files: entries };
  const mbuf = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  out['MANIFEST.json'] = mbuf;
  out['MANIFEST.sig'] = Buffer.from(sign(null, mbuf, privateKeyPem).toString('base64') + '\n', 'utf8');
  return out;
}

// files: same shape as buildPackage output. Returns { ok, problems, manifest }.
export function verifyPackage(files, { publicKeyPem }) {
  const problems = [];
  const mbuf = files['MANIFEST.json'], sig = files['MANIFEST.sig'];
  if (!mbuf || !sig) return { ok: false, problems: ['manifest_or_signature_missing'], manifest: null };
  let sigOk = false;
  try { sigOk = verify(null, Buffer.from(mbuf), publicKeyPem, Buffer.from(String(sig).trim(), 'base64')); } catch { sigOk = false; }
  if (!sigOk) problems.push('signature_invalid');
  let manifest = null;
  try { manifest = JSON.parse(Buffer.from(mbuf).toString('utf8')); } catch { return { ok: false, problems: [...problems, 'manifest_unreadable'], manifest: null }; }
  const listed = new Set();
  for (const f of manifest.files || []) {
    listed.add(f.path);
    const buf = files[f.path];
    if (!buf) { problems.push(`missing:${f.path}`); continue; }
    if (sha256hex(Buffer.from(buf)) !== f.sha256) problems.push(`hash_mismatch:${f.path}`);
  }
  for (const name of Object.keys(files)) if (!RESERVED.has(name) && !listed.has(name)) problems.push(`unlisted:${name}`);
  return { ok: problems.length === 0, problems, manifest };
}
