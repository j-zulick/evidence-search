#!/usr/bin/env bash
# Print the CHANGELOG.md section for a version (release notes), or the release title with --title.
#   scripts/release-notes.sh vX.Y.Z          -> body of "## [X.Y.Z] - YYYY-MM-DD" up to the next "## ["
#   scripts/release-notes.sh --title vX.Y.Z  -> "vX.Y.Z" (release titles are the tag and nothing else)
# CHANGELOG.md follows Keep a Changelog. Override the file with CHANGELOG=path/to/CHANGELOG.md.
set -euo pipefail
title=0; [ "${1:-}" = "--title" ] && { title=1; shift; }
ver="${1:?usage: release-notes.sh [--title] vX.Y.Z}"; ver="${ver#v}"
[[ "$ver" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$ ]] || { echo "not a version: $ver" >&2; exit 1; }
file="${CHANGELOG:-$(cd "$(dirname "$0")/.." && pwd)/CHANGELOG.md}"
heading=$(grep -m1 -E "^## \[${ver//./\\.}\] - [0-9]{4}-[0-9]{2}-[0-9]{2}$" "$file" || true)
[ -n "$heading" ] || { echo "no CHANGELOG section for $ver" >&2; exit 1; }
if [ "$title" = 1 ]; then echo "v$ver"; exit 0; fi
awk -v h="$heading" '$0 == h { on = 1; next } on && /^## \[/ { exit } on { print }' "$file" | sed -e '/./,$!d'
