# Using Evidence Search as a search engine

Evidence Search can be used as a plain search engine as well as for research. You get links, titles and snippets, with no AI overview and no ads. It works in the web app (`/app`, the **Search** tab), over MCP, and over HTTP.

## Three ways to search

| Tool | What it returns | Typical use |
|---|---|---|
| `research_search` | Results from the open engines through SearXNG (Brave, Bing, DuckDuckGo, YaCy, Wikipedia…), merged by rank fusion | Wide, free discovery |
| `google_search` | Google's organic results only | When Google's ranking matters |
| `compare_search` | Both of the above, one row per page: Google rank, each other engine's rank, `agreement` (`both` / `google_only` / `others_only`), `rank_gap` | Seeing where Google and the open web agree; the widest set of links |

None of them calls a model.

```bash
curl -s http://127.0.0.1:8788/v1/call -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"compare_search","arguments":{"query":"python 3.14 free threading","time_range":"month"}}'
```

The web app's search URL can be shared, for example `/app/#search?q=python+3.14&mode=compare&time=month`.

## Google results

Results come only from Google's organic listings:

- **Left out:** the AI Overview, top, bottom and in-results ads ("Sponsored"), People also ask, top stories and other answer boxes. The response's `left_out` field counts what was dropped, so you can see that it happened.
- **Real destinations:**
  - `/url?q=` and `/imgres` redirect links are decoded without a request;
  - opaque `/goto?url=` tokens are resolved once and remembered for 30 days;
  - ad clicks (`/aclk`, googleadservices.com) are dropped.
- **Clean URLs:** tracking parameters (`utm_*`, `gclid`, `srsltid`, `fbclid`, …) and `#:~:text=` fragments are removed. Every result carries the real `url`. When Google wrapped the link, the original is kept as `google_url` for provenance.
- **Filters:** `page` (1–10), `time_range` (day, week, month or year), `country` (two letters), `safe`.

### Providers and volume

`google_search` tries providers in the order set by `RESEARCH_GOOGLE_PROVIDERS` (default `browser,serper,serpapi`). A provider is skipped while it is rate limited, cooling down after a CAPTCHA, out of its daily cap, or not configured.

| Provider | Cost | Volume | Setup |
|---|---|---|---|
| `browser` | Free | About 1 query per 20 s, 100 a day (`RESEARCH_GOOGLE_DIRECT_*`) | The Camoufox service (already part of the stack) |
| `serper` | 2,500 free queries at sign-up, then paid credits | Seconds per query; your daily cap | `RESEARCH_GOOGLE_SERPER_KEY_FILE` |
| `serpapi` | Small free monthly allowance, then a paid plan | Seconds per query; your daily cap | `RESEARCH_GOOGLE_SERPAPI_KEY_FILE` |

How the chain behaves:

- **Waiting:** a search waits up to 25 s for the browser's next slot. In `auto` mode, if a configured API still has budget, it answers straight away instead of waiting.
- **`prefer`:** `prefer: "free"` never spends API budget, and `prefer: "api"` tries the APIs first.
- **Caps:** daily caps are stored on disk (`state/google/usage.json`), so a restart cannot overspend them.
- **Cache:** identical queries are answered from a 6-hour cache (`RESEARCH_GOOGLE_CACHE_TTL_S`). Pass `fresh: true` to skip it.

Prices and free allowances are set by the providers and change; check their sites before you rely on them. Google's own Custom Search JSON API is not used: it is closed to new customers and is discontinued on 1 January 2027.

### Checking the parser against live Google

Google changes its results-page markup without notice. If results ever include an AI Overview link, an ad or a "People also ask" question:

1. Save the results page HTML from the browser service (`/serp` with `"want_html": true`).
2. Add it as a fixture under `gateway/test/fixtures/google/`.
3. Extend `gateway/test/google-results.test.mjs`.

`node services/camoufox-reader/check_serp_js.mjs` runs the in-browser fallback extractor on the same fixture.

## Devices and signed-in results

One `search` call takes `device` (`desktop`, `mobile`, `tablet`) and `session` (`signed_out`, `signed_in`). Every
result carries the conditions it was captured under, and every engine says how it produced them.

- **Mobile and tablet** come from the free browser route (Firefox for Android user agent and viewport) or from SerpApi's
  `device` setting. Both are emulation. A physical phone, a signed-in profile and a different location are separate
  conditions, and one difference between two result lists cannot identify its cause.
- **Signed-in** results are Google as a signed-in browser sees them, with personalisation on. They come only from the
  browser route, using cookies exported from a dedicated Google account (never a personal one), and are off by default.
  The browser service checks that the page really is signed in; if Google shows it signed out, signed-in searches pause
  for a day and `research_status` says the cookies need renewing. Default cap: 20 a day, one a minute.
- **Set up signed-in capture:** create a dedicated Google account, sign in to it in a clean browser profile, export the
  google.com cookies (a JSON export or `cookies.txt`), save them as `deploy/google-cookies.json`, uncomment its line in
  `compose.yaml` and set `RESEARCH_GOOGLE_SIGNED_IN_ENABLED=true`. Google's terms restrict automated searching; the risk
  sits with that account, which is why volume stays low.
- **Comparing:** saved searches live in the SERP store, so the latest desktop, mobile, signed-in and signed-out results
  for a query can be put side by side (rank per page, spread, overlap).

## Sharing: per-client and per-user limits

**Gateway (API and MCP clients).** Every client in `clients.json` has its own token and tool list, and can have daily limits:

```bash
node gateway/bin/clients.mjs add alice --preset search --per-day 300 --tool-limit google_search=40
node gateway/bin/clients.mjs add demo  --preset search --per-day 50 --per-minute 10     # a small public demo client
node gateway/bin/clients.mjs list
node gateway/bin/clients.mjs revoke alice
```

- **Presets:** `search`, `research` and `all`. The token is printed once, and only its hash is stored. Restart the gateway after a change.
- **Over the limit:** a client gets HTTP 429 with `Retry-After` and a body naming the limit and when it resets (midnight UTC). `GET /v1/usage` returns the client's own usage.
- **Defaults:** `RESEARCH_DEFAULT_DAILY_LIMIT` applies to clients without their own `per_day`, including OAuth users.

**Web app.** The app counts searches and research jobs per user per day:

| Setting | Meaning |
|---|---|
| `APP_USER_HEADER` | Header your proxy sets to the signed-in user, for example nginx `proxy_set_header X-Remote-User $remote_user;` |
| `APP_PUBLIC=true` | Count anonymous visitors per IP address; with `APP_TRUST_PROXY=true` the IP comes from `X-Real-IP` |
| `APP_DAILY_SEARCHES` / `APP_DAILY_JOBS` | Daily limits per user (defaults 500 and 30) |

The app's gateway client needs `research_search`, `google_search` and `compare_search` granted for the search page:

```bash
node gateway/bin/clients.mjs limits web-app --tool-limit google_search=200
```

You add the grants by editing the client's `tools`, or by recreating it with `--preset research`.
