# Case study: building a research engine whose citations can be re-checked

[The problem](#the-problem) · [Key decisions](#key-decisions) · [What broke, and the fixes](#things-that-broke-in-production-and-the-fixes) ·
[Results](#results) · [What's next](#whats-next)

## The problem

AI research agents are good at producing confident reports with links. They are bad at proving those links still
say what the report claims. Most open-source deep-research agents send their queries to a paid search API by default
and keep only a URL and a snippet per source. Weeks later, when a page has changed or disappeared, nobody can tell
whether a quoted sentence was ever on it.

The goal was a research engine that:
1. costs nothing per query by default (no paid search API, local model optional);
2. runs privately on small servers, yet is safe to expose to AI clients over the internet;
3. produces reports where **every claim can be re-verified later**, by the author or by a third party, even offline.

## Key decisions

| Decision | Why | Trade-off |
|---|---|---|
| Run our own search stack (SearXNG plus browser routes for Google and DuckDuckGo) | Free per query, ranking is inspectable, and every source is fetched by us, so we own the evidence | Engines rate-limit and challenge datacenter IPs, so routing has to track health and degrade openly |
| Citations are **exact quotes** located in a **hashed WARC/1.1 capture** | A URL points at something that changes; a hash and a quote position can be checked mechanically, with standard tools | Storage per source, and quotes must match character for character |
| Quote checks are string matching; semantic support is a small NLI model | Deterministic and measurable: 97.9 % with 0 false "supported" on 48 hand-labeled pairs | NLI is weaker out of domain (67 % on VitaminC), so it is shown as a signal per citation, never used as a verdict |
| One rate-limited stealth browser instead of proxy rotation | Behaves like a careful person; sustainable for personal use | About 20 s per Google query |
| Every service enforces its own SSRF policy | A bug in one layer should not open the others | Some duplicated code, on purpose |
| MCP-first, plus plain HTTP and a Tavily-compatible API | Works with Claude, ChatGPT and Cursor, and with agent frameworks that already speak Tavily | Three interfaces to keep consistent; they share one permission model |

## Things that broke in production, and the fixes

Running the system for real surfaced problems that unit tests didn't:

- **Google started wrapping result links in opaque `/goto` tokens.** Results pointed back at Google. The browser
  route now resolves each link in-page (scroll into view, then a referer-bound request), and the engine monitor alerts
  if more than 10 % of a route's results are engine self-links.
- **DuckDuckGo challenges plain HTTP clients from datacenter IPs** (HTTP 202 with an anomaly page). A test proxy on a
  second datacenter IP was flagged after about one query, so that approach was dropped for a real-browser route with
  its own rate limits and cooldown.
- **Every research report was failing silently against a reasoning model.** The synthesis step sent
  `temperature: 0.1`, and reasoning models only accept the default value (HTTP 400). Reports came back with sources but
  no findings. The fix omits temperature for reasoning models and raises the completion cap, because hidden reasoning
  tokens count against it. A regression test reproduces the API's behaviour.
- **The free local planner rejected its own good output.** The small model returned two JSON objects back to back, and
  a greedy regex grabbed both. Parsing is now string-aware and takes the first complete object.
- **A deployed container referenced an image tag that didn't exist.** Nothing failed until the security suite tried
  to start a matching test instance. The tag was restored without touching the running service.

## Results

| | |
|---|---|
| Real job (live): *PEP 779 and free-threaded Python* | 32 s, 8 pages read, 4 findings, 0 unsupported, a misleading source flagged ([example](examples/pep-779)) |
| Live re-check of every citation in a saved report | 15 / 15 still present on the live page |
| SSRF suite against the live stack | 50 attack cases, 0 content leaks, 0 blind hits |
| Backup and restore drill (encrypted, isolated, network-less) | Passes; a restored gateway serves a saved passage |
| Tests | 591 gateway, 21 app server, browser checks incl. WCAG 2.1 AA, 26 address policy, 13 device and session |
| Running cost | Small droplets; $0 per search; the model is optional and switchable (`MODEL_MODE`) |

## What's next

- The published benchmark against GPT Researcher, Open Deep Research, deep-research and STORM: same model,
  fault-injected web, losses included.
- Measured device and signed-in differences across a fixed query set, with the conditions recorded for every capture.
