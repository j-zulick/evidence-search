#!/usr/bin/env bash
# Deploy a released version on the server, with a state backup, a health gate and automatic rollback.
#   bash scripts/deploy.sh --check    --version 0.1.0   read-only: tools, files, image, disk, what runs now
#   bash scripts/deploy.sh --go       --version 0.1.0   back up state, pull, start, wait for /healthz; roll back on failure
#   bash scripts/deploy.sh --rollback                   go back to the version that ran before the last --go
# Options: --dir DIR (default: the deploy/ folder next to this script), --health URL (default http://127.0.0.1:8788/healthz),
#          --wait SECONDS (default 120), --backups DIR (default DIR/backups).
# Every stop ends with an ASK line saying what to do next. Nothing is retried automatically after a failure.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mode="" version="" dir="$here/../deploy" health="http://127.0.0.1:8788/healthz" wait_s=120 backups=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check|--go|--rollback) mode="${1#--}" ;;
    --version) version="${2:?}"; shift ;;
    --dir) dir="${2:?}"; shift ;;
    --health) health="${2:?}"; shift ;;
    --wait) wait_s="${2:?}"; shift ;;
    --backups) backups="${2:?}"; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
stop() { echo "❌ $1"; echo "ASK: $2"; exit 1; }
[ -n "$mode" ] || stop "say --check, --go or --rollback" "run: bash scripts/deploy.sh --check --version X.Y.Z"
dir="$(cd "$dir" 2>/dev/null && pwd)" || stop "deploy folder not found" "pass --dir with the folder that holds compose.yaml and .env"
backups="${backups:-$dir/backups}"
env_file="$dir/.env" rollback_file="$dir/.env.rollback"
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$'

for t in docker curl; do command -v "$t" >/dev/null || stop "$t is not installed" "install $t on this server, then run --check again"; done
docker compose version >/dev/null 2>&1 || stop "docker compose is not available" "install the Docker Compose plugin, then run --check again"
[ -f "$dir/compose.yaml" ] || stop "no compose.yaml in $dir" "pass --dir with the folder that holds compose.yaml"
[ -f "$env_file" ] || stop "no .env in $dir" "run scripts/setup.sh first, or pass the right --dir"
cd "$dir"
current="$(grep -E '^EVIDENCE_VERSION=' "$env_file" | tail -1 | cut -d= -f2- || true)"
running() { curl -fsS --max-time 5 "$health" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
set_version() {   # set EVIDENCE_VERSION in .env (adds the line when missing); keeps a copy of the old file
  cp "$env_file" "$env_file.bak"
  if grep -qE '^EVIDENCE_VERSION=' "$env_file"; then sed -i.tmp -E "s/^EVIDENCE_VERSION=.*/EVIDENCE_VERSION=$1/" "$env_file" && rm -f "$env_file.tmp"
  else printf '\nEVIDENCE_VERSION=%s\n' "$1" >> "$env_file"; fi
}
wait_healthy() {  # $1 = expected version
  local end=$(( $(date +%s) + wait_s )) v=""
  while [ "$(date +%s)" -lt "$end" ]; do v="$(running)"; { [ "$v" = "$1" ] || { [ -z "$1" ] && [ -n "$v" ]; }; } && return 0; sleep 3; done
  echo "health check: expected version $1, got '${v:-no answer}'"; return 1
}

if [ "$mode" = "rollback" ]; then
  [ -f "$rollback_file" ] || stop "no record of a previous version ($rollback_file)" "check $env_file by hand; nothing was changed"
  prev="$(cat "$rollback_file")"
  echo "Rolling back to ${prev:-local images}"
  set_version "$prev"
  docker compose up -d --no-build || stop "docker compose up failed during rollback" "send the output above to Claude; the server may be down"
  wait_healthy "$prev" || stop "the previous version did not come back healthy" "restore the latest state backup in $backups (see docs/DEPLOY.md) and send the output to Claude"
  echo "✅ rolled back to $prev"; exit 0
fi

[[ "$version" =~ $semver ]] || stop "--version must be X.Y.Z (got '${version}')" "run again with --version X.Y.Z, e.g. --version 0.1.0"
image="${EVIDENCE_REGISTRY:-ghcr.io/j-zulick}/evidence-search-gateway:$version"
echo "Deploy folder: $dir"
echo "Configured:    ${current:-local images}    running: $(running || true)    target: $version"
docker manifest inspect "$image" >/dev/null 2>&1 || stop "image $image is not available" "check that release v$version finished and its images exist, or run: docker login ghcr.io"
free_kb="$(df -Pk "$dir" | awk 'NR==2 {print $4}')"
[ "${free_kb:-0}" -ge 2097152 ] || stop "less than 2 GB free on $(df -P "$dir" | awk 'NR==2 {print $6}')" "free some disk space (docker image prune), then run --check again"
docker compose ps --services --status running 2>/dev/null | grep -qx gateway || echo "note: the gateway is not running now"
if [ "$mode" = "check" ]; then echo "✅ check passed: ready to deploy $version (run again with --go)"; exit 0; fi

# --go
[ "$current" = "$version" ] && [ "$(running || true)" = "$version" ] && { echo "✅ $version is already running"; exit 0; }
mkdir -p "$backups"; chmod 700 "$backups"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup="$backups/state-$stamp.tgz"
if docker compose ps --services --status running 2>/dev/null | grep -qx gateway; then
  docker compose exec -T gateway tar czf - -C /state . > "$backup" || stop "state backup failed" "nothing was changed; send the output above to Claude"
  [ -s "$backup" ] || stop "state backup is empty" "nothing was changed; send the output above to Claude"
  echo "state backed up: $backup ($(du -h "$backup" | cut -f1))"
else
  echo "note: gateway not running, so no state backup was taken"
fi
printf '%s' "$current" > "$rollback_file"
set_version "$version"
if ! docker compose pull --quiet; then set_version "$current"; stop "pulling the images failed" "nothing is running differently; check docker login ghcr.io, then run --go again"; fi
if docker compose up -d --no-build && wait_healthy "$version"; then
  echo "✅ deployed $version (previous: ${current:-local images}; state backup: ${backup})"
  echo "Roll back any time with: bash scripts/deploy.sh --rollback"
  exit 0
fi
echo "❌ $version did not come up healthy; rolling back to ${current:-local images}"
set_version "$current"
docker compose up -d --no-build || true
if wait_healthy "$current"; then stop "deploy of $version failed and was rolled back; ${current:-local} is running again" "send the output above to Claude"; fi
stop "deploy of $version failed and the rollback is not healthy either" "restore $backup (see docs/DEPLOY.md) and send the output above to Claude"
