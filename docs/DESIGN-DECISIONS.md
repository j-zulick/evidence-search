# Design decisions

## 1. Own the search stack instead of renting a search API
Most deep-research agents send their queries to Tavily, Exa, Serper or a similar API by default. That puts a
per-query bill on every user and hides how results are ranked. It also means the only thing the agent keeps of a
source is a snippet and a URL. Here, SearXNG plus browser routes cost nothing per query, ranking is inspectable
(`routing.queried`, `omitted` with reasons, RRF observations per result), and every source the agent relies on is
fetched and stored by this system. The trade-off is operational: engines rate-limit and challenge datacenter IPs,
so the router tracks cooldowns and degrades openly instead of failing silently.

## 2. Citations are exact quotes plus a capture, not URLs
A URL is a pointer to something that changes. A hashed capture of the exact text, with the quote's position in it,
is evidence that can be checked mechanically. WARC/1.1 was chosen over a custom format because it is the web
archiving standard: other tools can read the captures, and the format already distinguishes raw responses,
rendered resources and derived text.

## 3. Mechanical checks first, models second
Quote membership is checked with string matching, never by a model. Semantic support uses an NLI cross-encoder
because it is small, CPU-only, deterministic and measurable. On 48 hand-labeled pairs it scored 97.9 % with zero
false "supported" verdicts. On 300 harder out-of-domain pairs it scored 67 %, so its output is reported as a
signal with probabilities and is never used to delete or rewrite findings.

## 4. Browser routes are rate-limited, not scaled out
Google and DuckDuckGo are reached through one stealth browser, with an interval per query, a daily cap and long
cooldowns after any CAPTCHA. That is slow by design: about 20 s per Google query. The aim is a sustainable
personal research tool that behaves like a careful human, not a scraping farm. Rotating proxies were evaluated
and rejected: a test egress proxy on a second datacenter IP was flagged after about one query.

## 5. Free by default, paid by choice
`MODEL_MODE=local | free-tier | paid` sets the cost envelope in one place. Free modes strip the paid credentials
from the process environment and size synthesis inputs to the model's context window. A misconfigured mode fails
at startup instead of quietly using a metered key.

## 6. Every service enforces its own safety
The gateway, the browser service and the clearance service each apply the SSRF policy themselves. They do not
trust a caller to have checked first. This duplication is deliberate: a bug in one layer should not open the others.
