# Simple mode: five tools

Evidence Search has 31 MCP tools, but almost everything needs only five. Clients created with the `simple` preset (the default in `gateway/bin/clients.mjs`, and `scripts/setup.sh <name> --simple` or `--lite`) see only these:

| Tool | Use it to | Key arguments |
|---|---|---|
| `search` | Search Google and the open web together (or either one). Links only: no AI Overview, no ads. Each result shows its Google rank and its rank on the other engines. | `query`, `sources` (`both` / `google` / `open`), `time_range`, `site`, `exclude_sites`, `filetype`, `page` |
| `read` | Get the clean text of a page, PDF or image (saved as evidence) | `url`, `max_chars`, `start_char` |
| `research` | Get an answer where every claim quotes a saved page | `question`, `depth` (1–3), `wait_seconds`; call again with `job_id` if it was still running |
| `verify` | Check a quote is still on the saved and live page, and supports the claim | `job_id`, `source_id`, `quote`, `claim` |
| `status` | See what's working: engines, Google budget, reading, research | none |

The flow that works best with Google, for people and AI agents alike:

1. `search` with `sources: both` to see what Google ranks and what it misses.
2. `read` the two or three best pages.
3. `research` when you need a written answer with proof, and `verify` before you quote it.

## Connect a client

Use the token printed by `scripts/setup.sh` (or `gateway/bin/clients.mjs add`). The MCP endpoint is `http://127.0.0.1:8788/mcp` on the server itself. Put it behind HTTPS (`deploy/app/nginx-location.conf`) to reach it from elsewhere.

**Claude Code**
```bash
claude mcp add --transport http evidence http://127.0.0.1:8788/mcp --header "Authorization: Bearer $EVIDENCE_TOKEN"
```

**Claude Desktop.** Use `mcp-remote` as a bridge in `claude_desktop_config.json`:
```json
{ "mcpServers": { "evidence": { "command": "npx", "args": ["-y", "mcp-remote", "http://127.0.0.1:8788/mcp", "--header", "Authorization: Bearer YOUR_TOKEN"] } } }
```
Or run it locally over stdio, with only the five tools:
```json
{ "mcpServers": { "evidence": { "command": "node", "args": ["/path/to/evidence-search/gateway/src/stdio.mjs"],
  "env": { "RESEARCH_STDIO_TOOLS": "simple", "SEARXNG_URL": "http://127.0.0.1:8080" } } } }
```

**Cursor** (`~/.cursor/mcp.json`)
```json
{ "mcpServers": { "evidence": { "url": "http://127.0.0.1:8788/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }
```

**ChatGPT and claude.ai custom connectors** need a public HTTPS URL with OAuth 2.1. See [REMOTE-MCP.md](REMOTE-MCP.md).

**n8n.** Use either:
- the *MCP Client Tool* node, with endpoint `…/mcp`, HTTP Streamable transport and a header `Authorization: Bearer …`;
- an *HTTP Request* node to `POST …/v1/call` with `{"tool":"search","arguments":{"query":"…"}}`.

**Any HTTP client**
```bash
curl -s http://127.0.0.1:8788/v1/call -H "Authorization: Bearer $EVIDENCE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"search","arguments":{"query":"python 3.14 free threading","site":"python.org"}}'
```

## The lite stack

`deploy/compose.lite.yaml` runs the gateway, SearXNG and the web app in about 1 GB of RAM:

```bash
bash scripts/setup.sh me --lite
docker compose -f deploy/compose.lite.yaml up -d --build
```

What it leaves out:
- **The browser container.** Google results come from a SERP API key if you add one ([SEARCH.md](SEARCH.md)); otherwise searches use the open engines only.
- **Models.** `research` needs a model endpoint (`MODEL_MODE=paid` with any OpenAI-compatible API); `search`, `read` and `verify` don't.
- **The crawler, the support scorer and tracing.**

Switch to `deploy/compose.yaml` for the full stack at any time; the state volume and clients file are compatible.
