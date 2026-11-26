#!/usr/bin/env bash
# Restart this repository in place as its clean public version, keeping its name. Private release tool: it is
# removed from the public copy.
#   bash scripts/restart-in-place.sh --check --public DIR        read-only: what would happen
#   bash scripts/restart-in-place.sh --go    --public DIR        do it (needs CONFIRM=restart-evidence-search)
# DIR is the folder made by `node scripts/public-copy.mjs --out DIR` (one commit on main, every check passed).
# Steps of --go, in order; it stops at the first problem and never retries:
#   1. Back up the full private history: a git bundle of every branch and tag, plus every release's title and notes
#      as JSON, into --backups (default ~/evidence-search-backups). The bundle is verified before anything changes.
#   2. Replace main with the public copy's commit (force-with-lease against the main it read in step 1).
#   3. Delete the old releases and tags, and every branch except main (all of them are in the backup).
#   4. Make the repository public.
#   5. Tag vX.Y.Z (from gateway/package.json) on the new main, which starts the release workflow, and wait for it.
# The repository keeps its name; this script has no rename option on purpose.
set -euo pipefail
mode="" public="" repo="${REPO:-j-zulick/evidence-search}" backups="${BACKUPS:-$HOME/evidence-search-backups}" wait_min="${WAIT_MIN:-40}"
origin="${ORIGIN:-https://github.com/$repo.git}"
while [ $# -gt 0 ]; do
  case "$1" in
    --check|--go) mode="${1#--}" ;;
    --public) public="${2:?}"; shift ;;
    --backups) backups="${2:?}"; shift ;;
    --rename|--name) echo "❌ this script never renames: the repository keeps its current name"; exit 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
stop() { echo "❌ $1"; echo "ASK: $2"; exit 1; }
[ -n "$mode" ] || stop "say --check or --go" "run: bash scripts/restart-in-place.sh --check --public DIR"
for t in git gh; do command -v "$t" >/dev/null || stop "$t is not installed" "install $t, then run --check again"; done
gh auth status >/dev/null 2>&1 || stop "gh is not signed in" "run gh auth login, then run --check again"
[ -n "$public" ] && [ -d "$public/.git" ] || stop "no public copy at '${public}'" "build it: node scripts/public-copy.mjs --out DIR, then pass --public DIR"
[ "$(git -C "$public" rev-list --count HEAD)" = 1 ] || stop "the public copy has more than one commit" "rebuild it with scripts/public-copy.mjs"
version="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$public/gateway/package.json" | head -1)"
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || stop "no X.Y.Z version in the public copy" "rebuild it with scripts/public-copy.mjs"
grep -qE "^## \[$version\] - [0-9]{4}-[0-9]{2}-[0-9]{2}$" "$public/CHANGELOG.md" || stop "CHANGELOG.md has no [$version] entry" "rebuild the public copy"
newsha="$(git -C "$public" rev-parse HEAD)"

info="$(gh api "repos/$repo" --jq '[.name, .visibility, .default_branch] | @tsv' 2>/dev/null)" || stop "cannot read $repo" "check the name and that gh can see the repo"
IFS=$'\t' read -r name visibility default_branch <<<"$info"
[ "$name" = "${repo#*/}" ] || stop "GitHub reports the name '$name', not '${repo#*/}'" "send this output to Claude; nothing was changed"
[ "$default_branch" = main ] || stop "default branch is $default_branch, not main" "send this output to Claude"
oldmain="$(git ls-remote "$origin" refs/heads/main | cut -f1)"
[ -n "$oldmain" ] || stop "cannot read main" "check the connection, then run again"
tags="$(git ls-remote --tags --refs "$origin" | awk '{sub("refs/tags/","",$2); print $2}')"
branches="$(git ls-remote --heads "$origin" | awk '{sub("refs/heads/","",$2); print $2}' | grep -vx main || true)"
releases="$(gh release list -R "$repo" --limit 200 --json tagName --jq '.[].tagName' 2>/dev/null || true)"
echo "Repository:   $repo ($visibility), keeps its name"
echo "main now:     $oldmain  ->  $newsha (public copy, v$version)"
echo "Releases:     $(echo "$releases" | grep -c . || true) to remove (backed up first)"
echo "Tags:         $(echo "$tags" | grep -c . || true) to remove"
echo "Branches:     $(echo "$branches" | grep -c . || true) to remove (all except main)"
echo "Then:         make public, tag v$version on the new main, wait for the release workflow"
if echo "$tags" | grep -qx "v$version"; then stop "tag v$version already exists" "send this output to Claude; the number must be free"; fi
[ "$mode" = check ] && { echo "✅ check passed: run again with --go and CONFIRM=restart-evidence-search"; exit 0; }

[ "${CONFIRM:-}" = restart-evidence-search ] || stop "--go needs CONFIRM=restart-evidence-search" "only Joe's yes in the chat sets it; nothing was changed"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"; mkdir -p "$backups"; chmod 700 "$backups"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
git clone -q --mirror "$origin" "$work/mirror.git" || stop "full clone for the backup failed" "nothing was changed; check the connection, then run again"
bundle="$backups/evidence-search-history-$stamp.bundle"
git -C "$work/mirror.git" bundle create "$bundle" --all >/dev/null 2>&1 || stop "creating the backup bundle failed" "nothing was changed; send this output to Claude"
git bundle verify "$bundle" >/dev/null 2>&1 || stop "the backup bundle does not verify" "nothing was changed; send this output to Claude"
: > "$backups/releases-$stamp.jsonl"
while read -r tag; do [ -n "$tag" ] && gh release view "$tag" -R "$repo" --json tagName,name,body,publishedAt,isLatest,isPrerelease >> "$backups/releases-$stamp.jsonl"; done <<<"$releases"
echo "backup: $bundle ($(du -h "$bundle" | cut -f1)), $(grep -c . "$backups/releases-$stamp.jsonl" || true) release notes"

git -C "$public" push -q "--force-with-lease=refs/heads/main:$oldmain" "$origin" "HEAD:refs/heads/main" || stop "replacing main failed" "the backup is in $backups; send this output to Claude"
echo "main replaced: $newsha"
while read -r tag; do [ -n "$tag" ] && { gh release delete "$tag" -R "$repo" --yes --cleanup-tag >/dev/null || stop "deleting release $tag failed" "the backup is in $backups; send this output to Claude"; }; done <<<"$releases"
mapfile -t left < <(git ls-remote --tags --refs "$origin" | awk '{print ":" $2}')
[ "${#left[@]}" = 0 ] || git -C "$public" push -q "$origin" "${left[@]}" || stop "deleting old tags failed" "the backup is in $backups; send this output to Claude"
mapfile -t gone < <(echo "$branches" | awk 'NF {print ":refs/heads/" $0}')
[ "${#gone[@]}" = 0 ] || git -C "$public" push -q "$origin" "${gone[@]}" || stop "deleting old branches failed" "the backup is in $backups; send this output to Claude"
echo "old releases, tags and branches removed"
if [ "$visibility" != public ]; then gh repo edit "$repo" --visibility public --accept-visibility-change-consequences >/dev/null || stop "making the repo public failed" "open github.com/$repo/settings and send Claude what it shows"; fi
echo "repository is public"
git -C "$public" tag "v$version" "$newsha" 2>/dev/null || true
git -C "$public" push -q "$origin" "refs/tags/v$version" || stop "pushing tag v$version failed" "send this output to Claude"
echo "tagged v$version; waiting for the release workflow (up to $wait_min minutes)..."
end=$(( $(date +%s) + wait_min * 60 ))
while [ "$(date +%s)" -lt "$end" ]; do
  run="$(gh run list -R "$repo" --workflow release --limit 5 --json headSha,status,conclusion --jq ".[] | select(.headSha==\"$newsha\") | \"\(.status) \(.conclusion)\"" 2>/dev/null | head -1)"
  case "$run" in
    "completed success") echo "✅ v$version released: github.com/$repo/releases/tag/v$version"; exit 0 ;;
    completed*) stop "the release workflow ended: $run" "open github.com/$repo/actions and send Claude the failed job's log; do not re-tag" ;;
  esac
  sleep "${POLL_S:-30}"
done
stop "the release workflow did not finish within $wait_min minutes" "open github.com/$repo/actions and tell Claude what it shows"
