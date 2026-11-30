#!/usr/bin/env node
// Build the clean public copy of this repository: one commit, current version numbering only.
// This script stays in the private repository; it removes itself from the copy.
//   node scripts/public-copy.mjs --out DIR [--date YYYY-MM-DD] [--skip-tests]
// What it does, in order (it stops at the first problem):
//   1. Exports the committed tree (HEAD) into DIR. The working tree must be clean.
//   2. Removes what the public repo doesn't ship: the in-repo crawler copy (the crawler is the crawlee-server image),
//      the private release-train script and this script.
//   3. Edits the workflows: no crawler job or image; release images for v0.x tags; "latest" only for non-rc tags.
//   4. Strips earlier version numbers and build-slice labels from docs and code comments, then fails if any remain.
//   5. Stamps the release date on the CHANGELOG's top entry.
//   6. Verifies the copy: release-check --run-tests, check-release-numbering --next, app tests, browser-service tests.
//   7. Creates DIR/.git with one commit on main, authored with the noreply address.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const out = opt('--out') && resolve(opt('--out'));
const date = opt('--date') || new Date().toISOString().slice(0, 10);
const AUTHOR = 'Joe Zulick <129996441+j-zulick@users.noreply.github.com>';
const fail = (msg, ask) => { console.log(`❌ ${msg}`); console.log(`ASK: ${ask}`); process.exit(1); };
const ok = m => console.log(`✅ ${m}`);
const sh = (cmd, args, cwd, extra = {}) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, ...extra });

if (!out) fail('no --out DIR given', 'run: node scripts/public-copy.mjs --out /path/to/new/folder');
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(`--date must be YYYY-MM-DD (got ${date})`, 'run again with --date YYYY-MM-DD');
if (existsSync(out) && readdirSync(out).length) fail(`${out} is not empty`, 'pass a new or empty folder with --out');
if (sh('git', ['status', '--porcelain'], root).trim()) fail('the working tree has uncommitted changes', 'commit or stash them, then run again');

// 1. Export HEAD.
mkdirSync(out, { recursive: true });
execFileSync('bash', ['-c', `git -C "${root}" archive --format=tar HEAD | tar -x -C "${out}"`], { stdio: 'inherit' });
ok(`exported ${sh('git', ['rev-parse', '--short', 'HEAD'], root).trim()} to ${out}`);

// 2. Remove what doesn't ship.
const PRIVATE_TESTS = ['gateway/test/public-copy.test.mjs', 'gateway/test/restart-in-place.test.mjs'];
const removedTests = PRIVATE_TESTS.filter(p => existsSync(join(out, p))).reduce((n, p) => n + (readFileSync(join(out, p), 'utf8').match(/^test\(/gm) || []).length, 0);
for (const p of ['services/crawlee', 'scripts/release-train.sh', 'scripts/public-copy.mjs', 'scripts/restart-in-place.sh', ...PRIVATE_TESTS]) rmSync(join(out, p), { recursive: true, force: true });
// The private tests are gone, so the stated gateway test count drops by as many tests (release-check verifies it below).
if (removedTests) {
  for (const [file, re] of [['README.md', /\| (\d+) \/ (\d+) \|/], ['docs/CASE-STUDY.md', /\| Tests \| (\d+) gateway/]]) {
    const p = join(out, file); if (!existsSync(p)) continue;
    const s = readFileSync(p, 'utf8'); const m = re.exec(s); if (!m) continue;
    const n = Number(m[1]) - removedTests;
    writeFileSync(p, s.replace(m[0], m[0].replace(new RegExp(m[1], 'g'), String(n))));
  }
}
ok('removed the in-repo crawler copy and the private release scripts');

// 3. Workflows.
const edit = (file, pairs) => {
  const p = join(out, file); let s = readFileSync(p, 'utf8');
  for (const [from, to] of pairs) { if (!s.includes(from)) fail(`${file}: expected text not found: ${from.split('\n')[0]}`, 'update scripts/public-copy.mjs for the new workflow'); s = s.replace(from, to); }
  writeFileSync(p, s);
};
const ci = readFileSync(join(out, '.github/workflows/ci.yml'), 'utf8');
const crawleeJob = /\n  crawlee:\n(?: {4}.*\n|\s*\n)+?(?=\n  [a-z])/.exec(ci)?.[0];
if (!crawleeJob) fail('ci.yml: crawlee job not found', 'update scripts/public-copy.mjs for the new workflow');
edit('.github/workflows/ci.yml', [
  [crawleeJob, '\n'],
  ['image: [gateway, services/camoufox-reader, services/crawlee, app]', 'image: [gateway, services/camoufox-reader, app]'],
  ['          - { name: crawlee, context: services/crawlee, platforms: "linux/amd64,linux/arm64" }\n', ''],
  ["  # Runs on release branches (v1.*) and main only, since the arm64 builds are slow under emulation.\n", "  # Runs on main only, since the arm64 builds are slow under emulation.\n"],
  ["if: ${{ github.event_name == 'push' && (startsWith(github.ref_name, 'v1.') || github.ref_name == 'main') }}", "if: ${{ github.event_name == 'push' && github.ref_name == 'main' }}"],
  ['bash -n scripts/release-train.sh scripts/release-notes.sh', 'bash -n scripts/release-notes.sh'],
]);
edit('.github/workflows/release.yml', [
  ['# Release: on a v1+ tag,', '# Release: on a version tag (vX.Y.Z),'],
  ["    # v0.x tags are history (published together by scripts/release-train.sh); images start at v1.0.0.\n    if: ${{ !startsWith(github.event.inputs.tag || github.ref_name, 'v0.') }}\n", ''],
  ['          - { name: crawlee, context: services/crawlee, platforms: "linux/amd64,linux/arm64" }\n', ''],
  ['            type=raw,value=latest\n', "            type=raw,value=latest,enable=${{ !contains(github.event.inputs.tag || github.ref_name, '-rc.') }}\n"],
  ['e.g. v1.0.0', 'e.g. v0.1.0'],
]);
// The deploy workflow is kept outside .github/ in the private repo (so pushing it needs no Workflows permission).
if (existsSync(join(out, 'ops/github/deploy.yml'))) {
  writeFileSync(join(out, '.github/workflows/deploy.yml'), readFileSync(join(out, 'ops/github/deploy.yml'), 'utf8'));
  rmSync(join(out, 'ops/github'), { recursive: true, force: true });
}
ok('workflows: no crawler job or image; images for v0.x tags; latest only for non-rc tags; deploy workflow added');
// Every script a workflow names must ship, or CI fails on the first public commit (it did once: release-train.sh).
for (const wf of readdirSync(join(out, '.github/workflows'))) {
  const missing = [...new Set(readFileSync(join(out, '.github/workflows', wf), 'utf8').match(/\bscripts\/[\w.\/-]+\.(?:sh|mjs|js|py)\b/g) || [])].filter(p => !existsSync(join(out, p)));
  if (missing.length) fail(`${wf} names scripts that are not in the public copy: ${missing.join(', ')}`, 'update scripts/public-copy.mjs so the workflow matches the shipped scripts');
}
ok('workflows name only scripts that ship');

// 4. Strip earlier version numbers and build-slice labels.
const TEXT = /\.(md|mjs|js|cjs|py|ya?ml|sh|toml|txt|conf|example|html|css)$|(^|\/)(Dockerfile|\.env\.example|\.env\.lite\.example)$/;
const files = [];
const walk = d => { for (const n of readdirSync(d)) { if (['.git', 'node_modules'].includes(n)) continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (TEXT.test(relative(out, p))) files.push(p); } };
walk(out);
const VER = String.raw`v\d+\.\d+(?:\.\d+)?(?:[-–]v?\d+\.\d+(?:\.\d+)?)?`;
const LABEL = String.raw`(?:${VER}|rebuild S\d(?: \(part \d\))?)`;
const rules = [
  [/\s*\(rebuild S\d(?: \(part \d\))?\)/g, ''],                                                     // "The core tools (rebuild S5):" -> "The core tools:"
  [new RegExp(String.raw`(\/\/|#|\*|<!--)(\s*)${LABEL}(?: \([^)]*\))?:\s*`, 'g'), '$1$2'],        // "// v1.5: text" -> "// text"
  [new RegExp(String.raw`\s*\((?:new in |since |from |as of )?${VER}\)`, 'gi'), ''],                // "Sign-up (v1.6)" -> "Sign-up"
  [new RegExp(String.raw`^(\s*(?:[-*]|\d+\.)\s+)(?:\*\*)?${VER}(?:\*\*)?:\s*`, 'gm'), '$1'],         // "- v1.5: text" -> "- text"
  [new RegExp(String.raw`\b(?:new|added|introduced|changed|shipped|released) in ${VER}\b[,:]?\s*`, 'gi'), ''],
  [new RegExp(String.raw`\brebuild S\d(?: \(part \d\))?:?\s*`, 'g'), ''],
  [new RegExp(String.raw`(['"\x60])${VER}\s+`, 'g'), '$1'],                                            // test('v1.4 grounded …') -> test('grounded …')
];
// Inside comments, any remaining version label goes: "// v1.1 search page" -> "// search page", "(v1.2: plus …)" -> "(plus …)".
const COMMENT = /(\/\/|#|\/\*|<!--)/;
const CURRENT = 'v' + JSON.parse(readFileSync(join(out, 'gateway/package.json'), 'utf8')).version;
const inComments = line => { const m = COMMENT.exec(line); if (!m) return line; const i = m.index; return line.slice(0, i) + line.slice(i).replace(new RegExp(String.raw`(?<![\w/.-])${VER}(?:[:;,]|\s+[—–-])?\s*`, 'g'), v => /^v\d+\.\d+(?:\.\d+)?/.exec(v)[0] === CURRENT ? v : ''); };
const ALLOW = [/semver\.org\/spec\/v2\.0\.0/, /keepachangelog\.com\/en\/1\.1\.0/, /\bv0\.1\.0\b/, /@v\d+\b/];
let changed = 0;
for (const p of files) {
  if (relative(out, p) === 'CHANGELOG.md') continue;
  const before = readFileSync(p, 'utf8'); let s = before;
  for (const [re, to] of rules) s = s.replace(re, to);
  s = s.split('\n').map(inComments).join('\n');
  if (s !== before) { writeFileSync(p, s); changed++; }
}
const left = [];
for (const p of files) {
  const rel = relative(out, p);
  readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
    let l = line; for (const a of ALLOW) l = l.replace(new RegExp(a.source, 'g'), '');
    if (new RegExp(String.raw`(?<![\w/.-])v\d+\.\d+(?:\.\d+)?\b`).test(l) || /\brebuild S\d\b/.test(l)) left.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
  });
}
if (left.length) { console.log(left.join('\n')); fail(`${left.length} line(s) still name an earlier version or build slice`, 'reword those lines in the private repo (or extend the rules in this script), commit, and run again'); }
ok(`stripped earlier version numbers from ${changed} file(s); none remain`);
// Other projects' names, kept as truncated SHA-256 hashes so this script does not itself contain them.
const OTHER = new Set(['28e269061c554891', '8dca5457aeb45f55', '4a83e7f8052fbb99', '8cfde6efdfc4ed5a', '0679a3e43295f125', 'ba5ac26d3b8e8429']);
const h16 = t => createHash('sha256').update(t).digest('hex').slice(0, 16);
const named = files.filter(p => (readFileSync(p, 'utf8').toLowerCase().match(/[a-z0-9]+/g) || []).some(w => OTHER.has(h16(w)))).map(p => relative(out, p));
if (named.length) fail(`other project names found in: ${named.join(', ')}`, 'remove them in the private repo, commit, and run again');
ok('no other project names');

// 5. Release date.
const clPath = join(out, 'CHANGELOG.md'); const cl = readFileSync(clPath, 'utf8');
const version = JSON.parse(readFileSync(join(out, 'gateway/package.json'), 'utf8')).version;
const head = new RegExp(String.raw`^## \[${version.replace(/\./g, '\\.')}\] - \d{4}-\d{2}-\d{2}$`, 'm');
if (!head.test(cl)) fail(`CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" entry`, 'add it in the private repo, commit, and run again');
writeFileSync(clPath, cl.replace(head, `## [${version}] - ${date}`));
ok(`CHANGELOG: [${version}] - ${date}`);

// 6. Verify (release-check reads the git index, so the copy is staged first).
sh('git', ['init', '-q', '-b', 'main'], out);
sh('git', ['add', '-A'], out);
if (!argv.includes('--skip-tests')) {
  const step = (name, cmd, args, cwd) => { try { sh(cmd, args, cwd); ok(name); } catch (e) { console.log((e.stdout || '') + (e.stderr || '')); fail(`${name} failed`, 'send the output above to Claude'); } };
  step('gateway dependencies installed', 'npx', ['-y', 'pnpm@10', 'install', '--frozen-lockfile'], join(out, 'gateway'));
  step('release-check --run-tests', process.execPath, ['scripts/release-check.mjs', '--run-tests'], out);
  step(`check-release-numbering --next ${version}`, process.execPath, ['scripts/check-release-numbering.mjs', '--next', version], out);
  step('app tests', process.execPath, ['--test', 'test/server.test.mjs'], join(out, 'app'));
  step('browser-service policy tests', 'python3', ['services/camoufox-reader/test_policy.py', 'services/camoufox-reader/server.py'], out);
  rmSync(join(out, 'gateway/node_modules'), { recursive: true, force: true });
}

// 7. One commit.
const env = { ...process.env, GIT_AUTHOR_NAME: 'Joe Zulick', GIT_AUTHOR_EMAIL: '129996441+j-zulick@users.noreply.github.com', GIT_COMMITTER_NAME: 'Joe Zulick', GIT_COMMITTER_EMAIL: '129996441+j-zulick@users.noreply.github.com', GIT_AUTHOR_DATE: `${date}T12:00:00Z`, GIT_COMMITTER_DATE: `${date}T12:00:00Z` };
sh('git', ['add', '-A'], out);
if (sh('git', ['ls-files'], out).split('\n').some(f => f.includes('node_modules/'))) fail('node_modules would be committed', 'check .gitignore in the private repo');
sh('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `Evidence Search ${version}`, '-m', 'First public release. See CHANGELOG.md.', '-m', 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'], out, { env });
const sha = sh('git', ['rev-parse', 'HEAD'], out).trim();
ok(`one commit on main: ${sha} (${AUTHOR})`);
console.log(`\nPublic copy ready in ${out}. Version ${version}; tag v${version} goes on ${sha.slice(0, 7)} once pushed and CI is green.`);
