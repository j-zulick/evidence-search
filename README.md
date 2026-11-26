# Evidence Search

[![ci](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml/badge.svg)](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-Apache--2.0-blue)
![node](https://img.shields.io/badge/node-24-green)
![MCP](https://img.shields.io/badge/MCP-9%20tools-purple)

**Self-hosted search and research whose results you can re-check later.**

## TL;DR

- **Search:** Google and the open engines in one list, links first, no AI Overview, no ads. Every result shows its rank
  on each engine, how many independent indexes agree, and the conditions it was captured under: device (desktop,
  mobile, tablet), location, language, and signed-in or signed-out.
- **SERPs as data:** capture the same query on several devices and sessions, save every capture, and compare them
  side by side; read the AI Overview, its cited sources and People Also Ask, and grade every AI Overview claim against
  the pages it cites and against independent sources; track a site's visibility over time.
- **Research with proof:** ask a question; every claim quotes a saved, SHA-256-hashed WARC copy of its source, and
  `verify` re-checks the quote against the saved and live page, even weeks later.
- **For other projects:** one token per project, nine tools over MCP or HTTP, and a Tavily-compatible `/search`
  ([docs/QUICKSTART.md](docs/QUICKSTART.md)).
- **Free by default:** SearXNG, a private browser route for Google, a local model. SERP API keys and paid models are
  optional.
- **Try it:** `node app/demo/replay-gateway.mjs` replays a real research job with no keys and no network.

![Asking a question, watching sources get read, then re-checking a citation against the live page](docs/media/demo.gif)

## Nine tools

| Tool | What it does |
|---|---|
| `search` | Google and the open web in one list. Filters for time, site, excluded sites and file type; lenses, domain rules, listicle grouping and archive links. |
| `serp` | Capture, compare and look back at results pages by device and session; AI Overview and SERP features; AI Overview audit. |
| `read` | Clean text of any page, PDF or image, saved as evidence. |
| `research` | A cited answer: every claim quotes a saved page. |
| `export` | The answer as Markdown, JSON, Word, or a signed evidence package anyone can verify offline. |
| `verify` | Is the quote still on the saved and live page, and does it support the claim? |
| `crawl` | Crawl a site, map its pages, or read its listings. |
| `track` | Search visibility over time for a site and its competitors; keyword-list import; page-change checks. |
| `status` | What's working right now. |

Claude, ChatGPT, Cursor, n8n or any MCP client can call the same 9 tools. The 26 older tool names from earlier
releases stay callable over HTTP as aliases, with the same arguments.

## Quick start

```bash
bash scripts/setup.sh me                                  # creates deploy/.env + deploy/clients.json, prints your token once
docker compose -f deploy/compose.yaml up -d --build       # or pull the release images: docs/DEPLOY.md
curl -s http://127.0.0.1:8788/v1/call -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"search","arguments":{"query":"python 3.14 free threading"}}'
```

MCP endpoint: `http://127.0.0.1:8788/mcp` with the same bearer token. Web app: `http://127.0.0.1:8792/`.

## What's measured

| Check | Result |
|---|---|
| Gateway test suite (unit + integration, incl. a route × client × tool authorization matrix and WARC / citation / signed-package cases) | 562 / 562 |
| SSRF suite against a live stack: 50 attack cases across the gateway, browser, clearance and Firecrawl routes | 0 content leaks, 0 blind hits |
| NLI support scorer on 48 hand-labeled claim/passage pairs | 97.9 % accuracy, 0 false "supported" |
| Tavily-compatible API with the official `tavily-python` and `langchain-tavily` clients | round-trips unchanged |

More results, including the losses, are in [docs/EVALS.md](docs/EVALS.md).

## Guides

[Quickstart for other projects](docs/QUICKSTART.md) · [Search, SERPs, devices and signed-in results](docs/SEARCH.md) ·
[Search visibility tracking](docs/GEO.md) · [Evidence format](docs/EVIDENCE.md) · [Deploy, remote MCP and models](docs/DEPLOY.md) ·
[Architecture and design decisions](docs/ARCHITECTURE.md) · [Evaluations](docs/EVALS.md) · [Case study](docs/CASE-STUDY.md) ·
[Example: advance one account, hold another](docs/examples/account-signals/)

## Limitations

- **Free Google is slow on purpose:** about one query every 20 s and 100 a day by default; a SERP API key takes the
  overflow. Google's markup changes, so the parser can need updates (fixture tests catch it).
- **Mobile, tablet and signed-in are emulated conditions,** not physical phones or a person's own account. One
  difference between two result lists cannot identify its cause.
- **Signed-in capture needs a dedicated Google account** and is off by default; Google's terms restrict automated
  searching, so volume stays low (20 a day by default).
- **AI Overview citations need a SERP API key,** and AI Overviews vary between looks, so rates from a few looks are
  estimates.
- **Support scores are a signal, not a verdict:** 97.9 % on the hand-labeled set, 67 % on harder out-of-domain pairs.
- **Small local models write short reports;** a larger model gives fuller ones.
- **Measured alone so far:** head-to-head benchmark runs against other research agents are not part of this release.

## My role and AI assistance

Built and operated by [Joseph Zulick](https://github.com/j-zulick): scope, architecture, production operations and
the review of every change. Much of the code and documentation was drafted with an AI coding assistant under that
review, and those commits are marked with a `Co-Authored-By:` trailer ([docs/CONTRIBUTIONS.md](docs/CONTRIBUTIONS.md)).

## License

Apache-2.0. Third-party services the stack talks to (SearXNG, Firecrawl, Camoufox, llama.cpp) keep their own licenses
and run as separate containers. See [NOTICE](NOTICE).
