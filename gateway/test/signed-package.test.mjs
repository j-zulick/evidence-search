import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { createResearchJobs, jobSchemas, signingPolicy } from '../src/research-jobs/jobs.mjs';
import { generateSigningKeys, verifyPackage } from '../src/citations/package.mjs';
import { writeTar, readTar } from '../src/citations/tar.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'verify-package.mjs');
const tmp = () => mkdtempSync(join(tmpdir(), 'pkg-'));
const PAGE = 'Intro.\n\nThe measured throughput of system 1 was 42 requests per second under load.\n\nEnd.';
const call = async (_c, tool, args) => {
  if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['x'], limitations: [] };
  if (tool === 'research_search') return { status: 'ok', results: [{ url: 'https://a.example.com/1', title: 'A', engines: ['brave'] }, { url: 'https://b.example.com/2', title: 'B', engines: ['bing'] }] };
  if (tool === 'read_page') return { status: 'ok', final_url: args.url, title: 'T', text: PAGE, coverage: { mode: 'full_extracted_snapshot', truncated: false }, content_hash: 'h', next_char: null, limitations: [] };
  return { status: 'unknown_tool', error: true };
};
const draft = JSON.stringify({ summary: 'S', findings: [{ claim: 'System 1 handles 42 rps', citations: [{ source_id: 'S1', quote: 'The measured throughput of system 1 was 42 requests per second' }] }], contradictions: [], gaps: [], uncertainty: 'u' });
const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: draft } }] }) });
const base = { PAGE_ANALYSIS_BASE_URL: 'https://api.x/v1', PAGE_ANALYSIS_MODEL: 'm', PAGE_ANALYSIS_API_KEY: 'sk-secret' };
const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [CLI, ...a], { encoding: 'utf8' }) }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };

async function finishedJob(extraEnv) {
  const dir = tmp();
  const jobs = createResearchJobs({ env: { RESEARCH_WARC_MIN_FREE: '0', ...base, ...extraEnv }, call, stateDir: dir, fetchImpl });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'package test', budgets: { max_pages: 2 } }));
  await jobs.wait(s.job_id);
  return { jobs, id: s.job_id, dir };
}

test('tar writer/reader: deterministic, round-trips, readable by system tar, rejects unsafe entries', () => {
  const files = { 'b.txt': 'two', 'a/one.json': '{"x":1}', 'warc/S1.warc.gz': Buffer.from([0x1f, 0x8b, 0, 1, 2]) };
  const t1 = writeTar(files, { mtime: 1 }), t2 = writeTar(files, { mtime: 1 });
  assert.ok(t1.equals(t2)); assert.equal(t1.length % 512, 0);
  const back = readTar(t1); assert.deepEqual(Object.keys(back).sort(), Object.keys(files).sort()); assert.equal(back['b.txt'].toString(), 'two');
  const p = join(tmp(), 'x.tar'); writeFileSync(p, t1);
  assert.deepEqual(execFileSync('tar', ['-tf', p], { encoding: 'utf8' }).trim().split('\n').sort(), Object.keys(files).sort());
  assert.throws(() => writeTar({ '../evil': 'x' }), /tar_bad_name/);
  const bad = Buffer.from(t1); bad[0] ^= 1; assert.throws(() => readTar(bad), /tar_bad_checksum/);
});

test('format=package without a signing key is refused (never an unsigned package)', async () => {
  const { jobs, id } = await finishedJob({});
  const r = await jobs.handle('c1', 'research_export', jobSchemas.research_export.parse({ job_id: id, format: 'package' }));
  assert.equal(r.status, 'signing_not_configured'); assert.equal(r.error, true); assert.ok(!('content' in r));
  jobs.close();
});

test('signed package: report + evidence + WARCs + manifest; verifies offline; tampering, wrong key and extra files fail', async () => {
  const keys = generateSigningKeys(); const kd = tmp();
  writeFileSync(join(kd, 'signing.pem'), keys.privateKeyPem, { mode: 0o600 }); writeFileSync(join(kd, 'pub.pem'), keys.publicKeyPem);
  assert.equal(signingPolicy({ RESEARCH_SIGNING_KEY_FILE: join(kd, 'signing.pem') }).publicKeyPem, keys.publicKeyPem);
  const { jobs, id } = await finishedJob({ RESEARCH_SIGNING_KEY_FILE: join(kd, 'signing.pem') });
  const r = await jobs.handle('c1', 'research_export', jobSchemas.research_export.parse({ job_id: id, format: 'package' }));
  assert.equal(r.status, 'ok'); assert.equal(r.encoding, 'base64'); assert.match(r.filename, /\.tar$/);
  const tar = Buffer.from(r.content, 'base64');
  const files = readTar(tar);
  for (const f of ['report.json', 'report.md', 'signer.pub.pem', 'README.txt', 'MANIFEST.json', 'MANIFEST.sig', 'evidence/S1.json', 'warc/S1.warc.gz']) assert.ok(files[f], f);
  assert.ok(!files['evidence/S1.json'].toString().includes('sk-secret'));
  const v = verifyPackage(files, { publicKeyPem: keys.publicKeyPem });
  assert.equal(v.ok, true, v.problems.join(',')); assert.equal(v.manifest.meta.job_id, id); assert.equal(v.manifest.meta.signer_fingerprint, r.signer_fingerprint);

  const dir = tmp(); const p = join(dir, 'pkg.tar'); writeFileSync(p, tar);
  assert.equal(run(p, join(kd, 'pub.pem')).code, 0);
  assert.match(run(p).out, /PACKAGE OK[\s\S]*key taken from the package/);

  const edited = { ...files, 'report.md': Buffer.from(files['report.md'].toString().replace('42', '43')) };
  const pe = join(dir, 'edited.tar'); writeFileSync(pe, writeTar(edited));
  assert.match(run(pe, join(kd, 'pub.pem')).out, /hash_mismatch:report\.md/);
  const other = generateSigningKeys(); writeFileSync(join(kd, 'other.pem'), other.publicKeyPem);
  assert.match(run(p, join(kd, 'other.pem')).out, /signature_invalid/);
  const extra = join(dir, 'extra.tar'); writeFileSync(extra, writeTar({ ...files, 'evidence/S9.json': '{}' }));
  assert.match(run(extra, join(kd, 'pub.pem')).out, /unlisted:evidence\/S9\.json/);
  jobs.close();
});
