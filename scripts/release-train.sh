#!/usr/bin/env bash
# Publish the stacked release PRs in order: for each one, merge it into main, then create its GitHub Release
# (tag + notes from CHANGELOG.md). Safe to re-run: merged PRs and existing releases are skipped.
#
#   bash scripts/release-train.sh          # check only (read-only): PR states, CI, notes, releases
#   bash scripts/release-train.sh --go     # merge + release, stopping at the first problem
#   bash scripts/release-train.sh --go --through v0.2.0   # stop after that release (ship one version at a time)
#
# Nothing is deleted: branches stay, and the repository's visibility is not changed. Needs `gh auth login`.
set -euo pipefail
REPO="${REPO:-j-zulick/evidence-search}"
NOTES_REF="${NOTES_REF:-v1.7}"          # branch whose CHANGELOG.md has every section
TRAIN=("10 v0.2.0" "14 v0.3.0" "11 v0.4.0" "12 v0.5.0" "13 v0.6.0" "15 v0.7.0" "16 v0.8.0" "17 v0.9.0" "18 v1.0.0" "27 v1.1.0" "28 v1.2.0" "29 v1.3.0" "30 v1.4.0" "31 v1.5.0" "33 v1.6.0" "34 v1.7.0")
MODE=check; THROUGH="${TRAIN[${#TRAIN[@]}-1]#* }"
while [ $# -gt 0 ]; do
  case "$1" in
    --go) MODE=go ;;
    --through) THROUGH="${2:?--through needs a version, e.g. v0.2.0}"; shift ;;
    *) echo "unknown option: $1"; exit 2 ;;
  esac; shift
done
printf '%s\n' "${TRAIN[@]}" | grep -q " $THROUGH\$" || { echo "--through $THROUGH is not in the train"; exit 2; }

command -v gh >/dev/null || { echo "gh is not installed (brew install gh)"; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
gh api "repos/$REPO/contents/CHANGELOG.md?ref=$NOTES_REF" -H 'Accept: application/vnd.github.raw' > "$tmp/CHANGELOG.md"
gh api "repos/$REPO/contents/scripts/release-notes.sh?ref=$NOTES_REF" -H 'Accept: application/vnd.github.raw' > "$tmp/release-notes.sh"
notes() { CHANGELOG="$tmp/CHANGELOG.md" bash "$tmp/release-notes.sh" "$@"; }
ci() {  # summary of check runs on a commit: "ok", "pending" or "failed: names"
  local runs; runs=$(gh api "repos/$REPO/commits/$1/check-runs?per_page=100" --jq '.check_runs | sort_by(.started_at) | .[] | "\(.name)|\(.status)|\(.conclusion)"')
  # A job can run twice (push + pull_request) and be re-run; it passes when any of its completed runs passed.
  awk -F'|' '{ if (ok[$1] != 1) { last[$1] = $2 "|" $3; if ($2 == "completed" && ($3 == "success" || $3 == "skipped" || $3 == "neutral")) ok[$1] = 1 } } END { bad = ""; pend = 0
      for (n in last) { split(last[n], a, "|"); if (a[1] != "completed") pend = 1; else if (a[2] != "success" && a[2] != "skipped" && a[2] != "neutral") bad = bad " " n }
      if (bad != "") print "failed:" bad; else if (pend) print "pending"; else print "ok" }' <<< "$runs"
}

echo "Release train for $REPO (mode: $MODE)"
problems=0
for item in "${TRAIN[@]}"; do
  read -r n v <<< "$item"
  pr=$(gh api "repos/$REPO/pulls/$n" --jq '"\(.state)|\(.merged)|\(.draft)|\(.head.ref)|\(.base.ref)|\(.head.sha)|\(.merge_commit_sha)"' 2>/dev/null) || { echo "  #$n $v: PR not found"; problems=1; break; }
  IFS='|' read -r state merged draft head base sha mergesha <<< "$pr"
  title=$(notes --title "$v" 2>/dev/null) || { echo "  #$n $v: no CHANGELOG section"; problems=1; break; }
  rel=$(gh api "repos/$REPO/releases/tags/$v" --jq .html_url 2>/dev/null) || rel="-"
  status=$( [ "$merged" = true ] && echo merged || ci "$sha")
  printf '  #%-3s %-7s %-6s -> %-5s  %-8s  ci=%-10s release=%s  (%s)\n' "$n" "$v" "$head" "$base" "$( [ "$merged" = true ] && echo merged || { [ "$draft" = true ] && echo draft || echo ready; })" "$status" "$rel" "$title"
  [ "$merged" != true ] && [ "$status" != ok ] && problems=1
  if [ "$MODE" = check ]; then [ "$v" = "$THROUGH" ] && break; continue; fi

  if [ "$merged" != true ]; then
    [ "$status" = ok ] || { echo "  stop: CI on #$n is '$status'. Re-run the failed job, then run this script again."; exit 1; }
    [ "$draft" = true ] && gh pr ready "$n" -R "$REPO"
    [ "$base" != main ] && gh api -X PATCH "repos/$REPO/pulls/$n" -f base=main >/dev/null
    for _ in $(seq 1 20); do m=$(gh api "repos/$REPO/pulls/$n" --jq .mergeable); [ "$m" != null ] && break; sleep 3; done
    [ "$m" = true ] || { echo "  stop: #$n is not mergeable into main (mergeable=$m). Resolve it, then run again."; exit 1; }
    gh api -X PUT "repos/$REPO/pulls/$n/merge" -f merge_method=merge -f commit_title="Release $title (#$n)" >/dev/null
    mergesha=$(gh api "repos/$REPO/pulls/$n" --jq .merge_commit_sha)
    echo "    merged #$n -> main at ${mergesha:0:7}"
  fi
  if [ "$rel" = "-" ]; then
    latest=false; [ "$v" = "$THROUGH" ] && latest=true
    notes "$v" > "$tmp/notes.md"
    gh release create "$v" -R "$REPO" --target "$mergesha" --title "$title" --notes-file "$tmp/notes.md" --latest="$latest" >/dev/null
    echo "    released $v"
  fi
  [ "$v" = "$THROUGH" ] && break
done
if [ "$MODE" = check ]; then
  [ "$problems" = 0 ] && echo "All checks passed. Run again with --go to merge and release." || echo "Fix the items above before --go (the train stops at the first problem anyway)."
else
  echo "Done through $THROUGH."
  if [ "$THROUGH" = v1.0.0 ]; then echo "Images for v1.0.0 build in the 'release' workflow: gh run list -R $REPO --workflow release"; fi
fi
