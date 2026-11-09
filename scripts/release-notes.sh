#!/usr/bin/env bash
# Print the CHANGELOG.md section for a version (release notes), or its title with --title.
#   scripts/release-notes.sh v0.8.0          -> body of "## v0.8.0 — ..." up to the next "## v"
#   scripts/release-notes.sh --title v0.8.0  -> "v0.8.0 — Watch and archive"
#   CHANGELOG=path/to/CHANGELOG.md scripts/release-notes.sh v0.8.0
set -euo pipefail
title=0; [ "${1:-}" = "--title" ] && { title=1; shift; }
ver="${1:?usage: release-notes.sh [--title] vX.Y.Z}"; ver="v${ver#v}"
file="${CHANGELOG:-$(cd "$(dirname "$0")/.." && pwd)/CHANGELOG.md}"
heading=$(grep -m1 -E "^## ${ver//./\\.}( |$)" "$file" || true)
[ -n "$heading" ] || { echo "no CHANGELOG section for $ver" >&2; exit 1; }
if [ "$title" = 1 ]; then echo "${heading#\#\# }"; exit 0; fi
awk -v h="$heading" '$0 == h { on = 1; next } on && /^## v/ { exit } on { print }' "$file" | sed -e '/./,$!d'
