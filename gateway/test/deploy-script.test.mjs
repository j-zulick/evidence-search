// scripts/deploy.sh against stand-ins for docker, curl and sleep: every path (check, deploy, already running, missing
// image, unhealthy start with automatic rollback, failed pull, rollback) without touching a real server.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = new URL('../../scripts/deploy.sh', import.meta.url).pathname;
const DOCKER = `#!/usr/bin/env bash
S="$STUB_DIR"; echo "docker $*" >> "$S/log"
case "$1 $2" in
  "compose version") exit 0 ;;
  "manifest inspect") [[ "$3" == *9.9.9* ]] && exit 1; exit 0 ;;
esac
if [ "$1" = compose ]; then
  case "$2" in
    ps) [ -f "$S/running" ] && echo gateway; exit 0 ;;
    exec) echo "TARDATA"; exit 0 ;;
    pull) [ -f "$S/pull_fails" ] && exit 1; exit 0 ;;
    up) v=$(grep -E '^EVIDENCE_VERSION=' .env | cut -d= -f2-); [ "$v" = "$(cat "$S/bad_version" 2>/dev/null)" ] && v="crashed"; printf '%s' "\${v:-1.7.0}" > "$S/running"; exit 0 ;;
  esac
fi
exit 0`;
const CURL = `#!/usr/bin/env bash
[ -f "$STUB_DIR/running" ] || exit 7
v=$(cat "$STUB_DIR/running"); [ "$v" = crashed ] && exit 7
printf '{"status":"alive","version":"%s","upstream_health":"not_checked"}' "$v"`;

function setup({ envVersion = '1.0.0', running = '1.0.0' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-'));
  const stub = join(root, 'stub'), bin = join(root, 'bin'), dir = join(root, 'deploy');
  for (const d of [stub, bin, dir]) mkdirSync(d);
  writeFileSync(join(bin, 'docker'), DOCKER); writeFileSync(join(bin, 'curl'), CURL); writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0');
  for (const f of ['docker', 'curl', 'sleep']) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(dir, 'compose.yaml'), 'name: evidence-search\n');
  writeFileSync(join(dir, '.env'), `SEARXNG_SECRET=x\n${envVersion ? `EVIDENCE_VERSION=${envVersion}\n` : ''}`);
  if (running) writeFileSync(join(stub, 'running'), running);
  const run = (...args) => spawnSync('bash', [SCRIPT, ...args, '--dir', dir, '--wait', '2'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: stub } });
  const envVer = () => /^EVIDENCE_VERSION=(.*)$/m.exec(readFileSync(join(dir, '.env'), 'utf8'))?.[1];
  return { root, stub, dir, run, envVer, log: () => readFileSync(join(stub, 'log'), 'utf8') };
}

test('deploy.sh --check is read-only and passes when the image exists', () => {
  const t = setup();
  const r = t.run('--check', '--version', '0.1.0');
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /check passed: ready to deploy 0\.1\.0/);
  assert.equal(t.envVer(), '1.0.0'); assert.doesNotMatch(t.log(), /compose (pull|up|exec)/);
  const bad = t.run('--check', '--version', '0.1');
  assert.equal(bad.status, 1); assert.match(bad.stdout, /--version must be X\.Y\.Z/); assert.match(bad.stdout, /^ASK: /m);
  const missing = t.run('--check', '--version', '9.9.9');
  assert.equal(missing.status, 1); assert.match(missing.stdout, /image .*evidence-search-gateway:9\.9\.9 is not available/);
});

test('deploy.sh --go backs up state, switches the version and waits for /healthz; then --rollback restores the old one', () => {
  const t = setup();
  const r = t.run('--go', '--version', '0.1.0');
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /deployed 0\.1\.0 \(previous: 1\.0\.0/);
  assert.equal(t.envVer(), '0.1.0');
  const backups = readdirSync(join(t.dir, 'backups'));
  assert.equal(backups.length, 1); assert.equal(readFileSync(join(t.dir, 'backups', backups[0]), 'utf8').trim(), 'TARDATA');
  assert.equal(readFileSync(join(t.dir, '.env.rollback'), 'utf8'), '1.0.0');
  assert.match(t.log(), /compose exec -T gateway tar czf - -C \/state \.[\s\S]*compose pull --quiet[\s\S]*compose up -d --no-build/);
  const again = t.run('--go', '--version', '0.1.0');
  assert.equal(again.status, 0); assert.match(again.stdout, /0\.1\.0 is already running/);
  const back = t.run('--rollback');
  assert.equal(back.status, 0, back.stdout); assert.match(back.stdout, /rolled back to 1\.0\.0/); assert.equal(t.envVer(), '1.0.0');
});

test('deploy.sh --go rolls back by itself when the new version is not healthy, and stops when the pull fails', () => {
  const t = setup();
  writeFileSync(join(t.stub, 'bad_version'), '0.1.0');
  const r = t.run('--go', '--version', '0.1.0');
  assert.equal(r.status, 1); assert.match(r.stdout, /did not come up healthy; rolling back to 1\.0\.0/);
  assert.match(r.stdout, /was rolled back; 1\.0\.0 is running again/); assert.match(r.stdout, /^ASK: /m);
  assert.equal(t.envVer(), '1.0.0'); assert.equal(readFileSync(join(t.stub, 'running'), 'utf8'), '1.0.0');
  const p = setup();
  writeFileSync(join(p.stub, 'pull_fails'), '');
  const pr = p.run('--go', '--version', '0.1.0');
  assert.equal(pr.status, 1); assert.match(pr.stdout, /pulling the images failed/); assert.equal(p.envVer(), '1.0.0');
  assert.doesNotMatch(p.log(), /compose up/);
});

test('deploy.sh handles an install with no pinned version (local images) and a missing deploy folder', () => {
  const t = setup({ envVersion: '', running: '1.7.0' });
  const r = t.run('--go', '--version', '0.1.0');
  assert.equal(r.status, 0, r.stdout); assert.equal(t.envVer(), '0.1.0');
  assert.equal(readFileSync(join(t.dir, '.env.rollback'), 'utf8'), '');
  const back = t.run('--rollback');
  assert.equal(back.status, 0, back.stdout); assert.equal(t.envVer(), '');
  const none = spawnSync('bash', [SCRIPT, '--check', '--version', '0.1.0', '--dir', join(t.root, 'nope')], { encoding: 'utf8' });
  assert.equal(none.status, 1); assert.match(none.stdout, /deploy folder not found/);
  assert.ok(existsSync(join(t.dir, '.env.bak')));
});
