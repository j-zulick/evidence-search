#!/usr/bin/env bash
# First-run setup: creates deploy/.env (with a random SearXNG secret) and deploy/clients.json with one client.
# Prints that client's bearer token once. Re-running never overwrites existing files.
set -euo pipefail
cd "$(dirname "$0")/../deploy"
CLIENT="${1:-me}"
[[ "$CLIENT" =~ ^[a-z0-9_-]{1,60}$ ]] || { echo "client id must match [a-z0-9_-]{1,60}" >&2; exit 1; }
if [ ! -f .env ]; then
  sed "s/^SEARXNG_SECRET=.*/SEARXNG_SECRET=$(openssl rand -hex 32)/" .env.example > .env
  chmod 600 .env; echo "created deploy/.env"
else
  echo "deploy/.env exists; left unchanged"
fi
# Shared secret between the gateway and the optional crawlee service (profile `crawl`).
[ -f crawl.token ] || (umask 077; openssl rand -hex 32 > crawl.token)
if [ -f clients.json ]; then echo "deploy/clients.json exists; use scripts/new-client.sh to add clients"; exit 0; fi
TOKEN=$(openssl rand -hex 32)
HASH=$(printf %s "$TOKEN" | (sha256sum 2>/dev/null || shasum -a 256) | cut -d' ' -f1)
TOOLS='"research_search","research_status","analyze_page","ask_saved_page","read_evidence","search_and_read","plan_research","duckduckgo_search","research_profile_search","google_search","research_start","research_progress","research_cancel","research_report","research_export","verify_citation","page_changes","research_archive","read_page","map_site","crawl_site","crawl_inventory"'
# A second client for the web app, limited to the job tools; its token goes to deploy/app.token for the app container.
APP_TOKEN=$(openssl rand -hex 32)
APP_HASH=$(printf %s "$APP_TOKEN" | (sha256sum 2>/dev/null || shasum -a 256) | cut -d' ' -f1)
APP_TOOLS='"plan_research","research_start","research_progress","research_cancel","research_report","research_export","verify_citation","page_changes"'
printf '[{"id":"%s","token_sha256":"%s","tools":[%s]},{"id":"web-app","token_sha256":"%s","tools":[%s]}]\n' "$CLIENT" "$HASH" "$TOOLS" "$APP_HASH" "$APP_TOOLS" > clients.json
(umask 077; printf %s "$APP_TOKEN" > app.token)
chmod 600 clients.json
echo "created deploy/clients.json (only the SHA-256 of the token is stored)"
echo
echo "Bearer token for '$CLIENT' (shown once; keep it in a password manager):"
echo "$TOKEN"
echo
echo "Web app:       http://127.0.0.1:8792/   (put deploy/app/nginx-location.conf in front of it to expose it)"
echo "MCP endpoint:  http://127.0.0.1:8788/mcp     HTTP: POST http://127.0.0.1:8788/v1/call {\"tool\":...,\"arguments\":{...}}"
