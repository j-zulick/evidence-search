#!/usr/bin/env bash
# Fetch the Small Web list and write one host per line, for the small_web search segment.
#   bash ops/fetch-smallweb.sh [SOURCE_URL] [OUT_FILE]
# SOURCE_URL defaults to smallweb.txt from github.com/kagisearch/smallweb (MIT licence; RSS/Atom feed URLs, one per
# line). OUT_FILE defaults to deploy/smallweb.txt next to this script. Point RESEARCH_SMALLWEB_FILE at OUT_FILE (or a
# copy of it) and restart the gateway to use it.
# Hosts are lowercased, a leading www. is dropped and duplicates are removed. The file is replaced atomically, and an
# empty list is refused so a failed or changed source never wipes the current list.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="${1:-https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt}"
out="${2:-$here/../deploy/smallweb.txt}"
out_dir="$(dirname "$out")"
[ -d "$out_dir" ] || { echo "output folder not found: $out_dir" >&2; exit 1; }

raw="$(mktemp)"
tmp="$(mktemp "$out_dir/.smallweb.XXXXXX")"
trap 'rm -f "$raw" "$tmp"' EXIT

curl --fail --silent --show-error --location --proto '=https,file' --max-redirs 3 \
  --connect-timeout 15 --max-time 120 --max-filesize 20000000 -o "$raw" "$src"

# One host per feed URL: drop comments and blanks, the scheme, any user info, port, path, query and fragment.
tr -d '\r' < "$raw" \
  | grep -Ev '^[[:space:]]*(#|$)' \
  | sed -E 's/^[[:space:]]+//; s/[[:space:]].*$//; s#^[A-Za-z][A-Za-z0-9+.-]*://##; s#[/?\#].*$##; s#^.*@##; s#:[0-9]*$##' \
  | tr '[:upper:]' '[:lower:]' \
  | sed -E 's/^www\.//; s/\.$//' \
  | grep -E '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$' \
  | sort -u > "$tmp" || true

count="$(wc -l < "$tmp" | tr -d ' ')"
if [ "$count" -eq 0 ]; then
  echo "no hosts found in $src; $out left unchanged" >&2
  exit 1
fi
chmod 0644 "$tmp"
mv -f "$tmp" "$out"
echo "$count hosts written to $out"
