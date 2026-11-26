// scripts/restart-in-place.sh against a local stand-in for GitHub (a bare repo) and a stand-in gh: check is read-only,
// go needs the confirmation, backs everything up first, keeps the name, replaces main, removes old releases, tags and
// branches, makes the repo public and tags the new version. Private tool: it is removed from the public copy.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const SCRIPT = new URL('../../scripts/restart-in-place.sh', import.meta.url).pathname;
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
const GH = `#!/usr/bin/env bash
S="$STUB"; echo "gh $*" >> "$S/log"
case "$1 $2" in
  "auth status") exit 0 ;;
  "api repos/x/evidence-search") printf 'evidence-search\\t%s\\tmain\\n' "$(cat "$S/visibility")" ;;
  "release list") cat "$S/releases" ;;
  "release view") printf '{"tagName":"%s","name":"%s","body":"notes"}\\n' "$3" "$3" ;;
  "release delete") git -C "$S/origin.git" tag -d "$3" >/dev/null; grep -vx "$3" "$S/releases" > "$S/r2" || true; mv "$S/r2" "$S/releases" ;;
  "repo edit") echo public > "$S/visibility" ;;
  "run list") echo "completed success" ;;
esac`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'restart-')), stub = join(root, 'stub'), bin = join(root, 'bin'), work = join(root, 'work');
  for (const d of [stub, bin, work]) mkdirSync(d);
  g(root, 'init', '-q', '-b', 'main', work);
  writeFileSync(join(work, 'a.txt'), 'old'); g(work, 'add', '.'); g(work, 'commit', '-q', '-m', 'old history');
  g(work, 'tag', 'v1.7.0'); g(work, 'tag', 'v1.6.0'); g(work, 'branch', 'v1.7'); g(work, 'branch', 'rebuild-core');
  g(root, 'clone', '-q', '--bare', work, join(stub, 'origin.git'));
  writeFileSync(join(stub, 'visibility'), 'private'); writeFileSync(join(stub, 'releases'), 'v1.7.0\nv1.6.0\n');
  const pub = join(root, 'public');
  mkdirSync(join(pub, 'gateway'), { recursive: true }); g(root, 'init', '-q', '-b', 'main', pub);
  writeFileSync(join(pub, 'gateway/package.json'), '{\n  "name": "x",\n  "version": "0.1.0"\n}\n');
  writeFileSync(join(pub, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-11-26\n');
  g(pub, 'add', '.'); g(pub, 'commit', '-q', '-m', 'Evidence Search 0.1.0');
  writeFileSync(join(bin, 'gh'), GH); chmodSync(join(bin, 'gh'), 0o755);
  const run = (args, extra = {}) => spawnSync('bash', [SCRIPT, ...args, '--public', pub, '--backups', join(root, 'backups')], { encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB: stub, REPO: 'x/evidence-search', ORIGIN: join(stub, 'origin.git'), POLL_S: '0', WAIT_MIN: '1', ...extra } });
  const refs = () => g(root, 'ls-remote', join(stub, 'origin.git')).split('\n').map(l => l.split('\t')[1]).sort();
  return { root, stub, pub, run, refs };
}

test('restart-in-place: check is read-only; go without the confirmation changes nothing; no rename option exists', () => {
  const t = setup();
  const before = t.refs();
  const c = t.run(['--check']);
  assert.equal(c.status, 0, c.stdout + c.stderr); assert.match(c.stdout, /keeps its name/); assert.match(c.stdout, /Releases: +2 to remove/);
  assert.match(c.stdout, /Branches: +2 to remove/);
  const nogo = t.run(['--go']);
  assert.equal(nogo.status, 1); assert.match(nogo.stdout, /needs CONFIRM=restart-evidence-search/);
  assert.deepEqual(t.refs(), before);
  const r = spawnSync('bash', [SCRIPT, '--go', '--rename', 'other'], { encoding: 'utf8' });
  assert.equal(r.status, 2); assert.match(r.stdout, /never renames/);
});

test('restart-in-place: go backs up first, replaces main, removes old releases, tags and branches, goes public and tags v0.1.0', () => {
  const t = setup();
  const r = t.run(['--go'], { CONFIRM: 'restart-evidence-search' });
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /v0\.1\.0 released/);
  const pubSha = g(t.pub, 'rev-parse', 'HEAD');
  assert.equal(g(t.root, 'ls-remote', join(t.stub, 'origin.git'), 'refs/heads/main').split('\t')[0], pubSha);
  assert.deepEqual(t.refs(), ['HEAD', 'refs/heads/main', 'refs/tags/v0.1.0']);
  assert.equal(readFileSync(join(t.stub, 'visibility'), 'utf8').trim(), 'public');
  const files = readdirSync(join(t.root, 'backups'));
  const bundle = files.find(f => f.endsWith('.bundle'));
  assert.ok(bundle); const heads = g(t.root, 'bundle', 'list-heads', join(t.root, 'backups', bundle));
  for (const ref of ['refs/heads/v1.7', 'refs/heads/rebuild-core', 'refs/tags/v1.7.0', 'refs/tags/v1.6.0']) assert.match(heads, new RegExp(ref));
  assert.equal(readFileSync(join(t.root, 'backups', files.find(f => f.startsWith('releases-'))), 'utf8').trim().split('\n').length, 2);
  const log = readFileSync(join(t.stub, 'log'), 'utf8');
  assert.ok(log.indexOf('release view') < log.indexOf('release delete'), 'release notes are saved before any release is deleted');
});

test('restart-in-place: refuses a taken version tag and a public copy with more than one commit', () => {
  const t = setup();
  g(t.root, '--git-dir', join(t.stub, 'origin.git'), 'tag', 'v0.1.0', 'main');
  const r = t.run(['--check']);
  assert.equal(r.status, 1); assert.match(r.stdout, /tag v0\.1\.0 already exists/);
  const u = setup();
  writeFileSync(join(u.pub, 'b.txt'), 'x'); g(u.pub, 'add', '.'); g(u.pub, 'commit', '-q', '-m', 'second');
  const r2 = u.run(['--check']);
  assert.equal(r2.status, 1); assert.match(r2.stdout, /more than one commit/);
  assert.ok(!existsSync(join(u.root, 'backups')), 'nothing written');
});
