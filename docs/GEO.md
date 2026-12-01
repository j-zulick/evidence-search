# Search visibility, AI Overviews and GEO tracking

For SEO and GEO consultants: track where a site shows up for the queries that matter, against named competitors,
whether Google's AI Overview shows for those queries and cites the site, who owns the featured snippet and the People
Also Ask answers, and when the site's key pages change. Runs on your own SerpVet gateway; every result can be
exported.

## Two tools
| Tool | What it does |
|---|---|
| `serp_features` | One query, one look (or up to 3): the Google results page as data. AI Overview shown or not and the sources it cites, People Also Ask questions and who answers them, featured snippet, local pack, knowledge panel, top stories, videos, shopping, discussions, ads, related searches, and the organic ranks |
| `geo_track_run` / `geo_report` | A tracked set over time: ranks, share of voice and, with `serp_features: true`, AI Overview citation share for the target and each competitor |

### Splitting traditional results from AI Overview results
Every query falls in one of four segments for the target domain:

| Segment | Meaning |
|---|---|
| `no_ai_overview` | A traditional results page: organic ranking is what matters |
| `ai_overview_cited` | An AI Overview showed and cited the target |
| `ai_overview_not_cited` | An AI Overview showed and cited others: the GEO opportunity |
| `ai_overview_citations_unknown` | An AI Overview showed but its sources weren't available (browser route, or SerpApi's follow-up not fetched) |

AI Overviews don't show every time for the same query. `samples` (1–3) repeats a query and reports a **trigger rate**
and a **citation rate when shown**, with counts, rather than a yes/no from one look. For client reporting use 3.

### Where the data comes from
Google has no official results-page API (its Custom Search JSON API never returned these blocks and ends on 1 January
2027). `serp_features` uses the SERP API keys the Google chain already supports ([SEARCH.md](SEARCH.md)):

| Provider | AI Overview | Citations | PAA | Other blocks | Coverage label |
|---|---|---|---|---|---|
| SerpApi (`RESEARCH_GOOGLE_SERPAPI_KEY`) | yes | yes, including the deferred `google_ai_overview` follow-up (a second billed query) | yes, AI-written answers flagged | all listed above | `full` |
| Serper (`RESEARCH_GOOGLE_SERPER_KEY`) | when returned | when returned | yes | most | `partial` |
| Browser route (no key) | shown or not | no | shown or not | ads, answer box | `presence_only` |

Every look counts against the provider's daily cap (`RESEARCH_GOOGLE_*_DAILY_LIMIT`), and each snapshot keeps the
SHA-256 of the exact API response (`raw_sha256`). These providers collect the data from Google themselves; read their
terms. SerpApi is recommended when AI Overview citations matter.

### Shopping blocks

Product cards come back as `shopping: [{ position, title, price, extracted_price, source, url, rating, reviews,
sponsored }]` (at most 20) and set `present.shopping`:

- **SerpApi:** `shopping_results`, `inline_shopping_results` and `immersive_products`, merged in that order with
  repeated cards dropped. **Serper:** its `shopping` array.
- `price` is the text as shown; `extracted_price` is a number when the provider gives one or the text reads plainly
  (`$1,249.99`), otherwise null. `source` is the merchant. `url` is the merchant's own page only; Google product pages
  and unresolved redirects are null. `sponsored` is true only when the provider marks the card as paid.
- The ads list stays a count (`ads.top`, `ads.bottom`), never records.
- **Browser route:** presence only. A "Shopping" or "Products" heading inside the results marks the block as shown; its
  cards are not read and are never counted as organic results.

In a tracked set, each query records `shopping_shown`, the run summary counts `shopping_queries` and `shopping_share`,
and the Markdown report mentions shopping only when at least one query showed it.

## Tracked sets
For a **tracked set** (one target domain, up to 10 competitors, up to 50 queries, up to 20 target pages), each run:

1. searches every query through the gateway's engines and records the target's and each competitor's best rank in the
   top *N* results, and which domains fill the top *N*;
2. with `serp_features: true`, takes `serp_samples` looks at Google's results page for each query and records the
   segment, who the AI Overview cited, the snippet owner and the PAA answers the target owns;
3. reads each tracked page and records its content hash, flagging pages that changed since the previous run.

| Metric | Meaning |
|---|---|
| Visibility | Share of queries where the domain appears in the top *N* |
| Share of voice | Share of all top-*N* result slots the domain holds (several pages can rank for one query) |
| Average rank | Mean best rank over the queries where the target appears |
| AI Overview share | Share of queries where an AI Overview showed |
| Target citation share | Of the AI Overviews that listed sources, the share that cited the target (and each competitor) |
| Snippets / PAA owned | Featured snippets and People Also Ask answers that link to the target |
| Tracked-page changes | Which target pages changed between runs, to line up ranking and citation moves with edits |

Example set: [examples/geo/kettles.json](examples/geo/kettles.json) (fictional brands).

## Devices, session and market

A set can add `devices` (`desktop`, `mobile`, `tablet`; default `["desktop"]`), `session` (`signed_out` by default) and
`location` (the market to ask for). Each query then runs once per device, and the report adds a **By device** table and
a device column in the CSV. The headline numbers are for the first device listed.

- **Mobile and tablet are emulated**, not physical phones: the free browser route sends the matching Firefox for Android
  user agent and viewport, and the SerpApi route uses its `device` setting. Every engine outcome says which
  (`device_method`: `browser_emulation` or `api_setting`).
- **Every run is saved in the SERP store** (`state/serp/serp.sqlite`), with the conditions it ran under, so device and
  session comparisons read from one place. `runs.jsonl` is still written next to the set, so a rollback to an older
  release keeps its history. Runs from older releases are imported into the store once, the first time a set is used.
- SERP features (AI Overview, People Also Ask) are looked up once per query, for the first device, because each look is
  a billed API call.

## AI Overview audit

`serp` with `action: "audit"` captures the AI Overview for a query now (or grades a saved one with `overview_id`) and
checks every claim in it:

1. **Capture.** The text, the cited links, the provider, the device and session, and the response hash go into the
   SERP store, kept private to the client. The free browser route reads them from the page it already fetched; a
   SerpApi key adds the references Google lists separately.
2. **Claims.** The text is split into sentences (deterministic; no model).
3. **Citation check.** Each cited page is read with the client's own reader, and the best-matching passage is found:
   an exact match, or the 1-3 sentence window with the most of the claim's words. With the NLI scorer configured
   (`RESEARCH_SUPPORT_NLI_URL`), its verdict replaces the word-overlap one.
4. **Independent check.** A claim the cited pages don't support is searched again with Google and the cited sites left
   out, and the top results are read and scored the same way.
5. **Blind judge (optional).** With `RESEARCH_AIO_JUDGE_URL` and `RESEARCH_AIO_JUDGE_MODEL` (any OpenAI-compatible
   endpoint, for example a non-Google model on OpenRouter), a model breaks borderline ties. It sees the claim and the
   passage only, never that the claim came from Google.
6. **Verdicts.** `supported_by_citation`, `supported_elsewhere_only`, `unsupported`, `contradicted` or `unchecked`, with
   the passage that decided it. Per overview: citation fidelity (claims supported by a page it cites, out of claims
   checked) and support rate (also counting independent support).

The evaluator reads captures through a read-only view, so it cannot change what it grades. `action: "audit_report"`
shows every evaluation for a query over time. Audits are capped (`RESEARCH_AIO_AUDIT_DAILY_LIMIT`, default 30 a day)
because each one reads pages and searches. Word overlap and NLI are signals: read any claim marked contradicted or
unsupported before quoting the audit.

**In the web app.** The app's **AI Overview audit** tab runs the same audit for a signed-in user: enter a query, then
**Run new audit** (one search against that user's daily limit) or **Open past audits** (free; newest first). It shows
the claims, citation fidelity and support rate, a claims table with each verdict written out, the deciding source URL
and a short quote, and the method line. The tab works only when the app's gateway client is granted `serp`
(`scripts/setup.sh` includes it for new installs; add it to an existing `web-app` client in `deploy/clients.json` and restart the gateway);
otherwise it says audits are not enabled. A GEO set's Markdown report adds an "AI Overview audits" section for any
tracked query with saved audits: latest capture, citation fidelity, support rate, and the `serp` `audit_report` call
that opens the full audit.

## Answer engines
Add `answer_engines` to a set and each query is also asked of answer engines, once per run (on the set's first device):

| Engine | How it is asked | Conditions |
|---|---|---|
| `google_ai_mode` | Google AI Mode (`udm=50`) in the server's browser, inside the hourly Google cap (default 6 per hour, shared with every other Google search from the server); or a page captured in a browser and imported with `serp` `action: "import"`, `surface: "ai_mode"` | the set's device, session and location |
| `chatgpt` | OpenAI model with OpenAI's own web search, through OpenRouter | none: the API has no device, place or sign-in |
| `perplexity` | Perplexity Sonar (search is built into the model), through OpenRouter | none |
| `gemini` | Gemini with OpenRouter's Exa web search, **not** Google Search grounding (whose terms forbid storing or checking the results) | none |

For each answer the run keeps whether the target and each competitor is **cited** (one of the answer's links) or
**named** (the answer text names the target domain or one of the set's `brands`), the cited domains, and how many
citations the cited pages support. Every cited page (up to 6 per answer) is read live and the sentence the citation is
attached to is matched against it (exact, word overlap, and the NLI scorer when configured); the engine's own excerpt
is looked for with the verify path's quote check. A citation whose page is gone, blocked or unreachable is counted
apart, not as unsupported. `check_citations: false` skips the reads.

```json
{"name": "kettles", "target_domain": "brightkettle.example", "competitors": ["steamco.example"],
 "queries": [{"query": "best gooseneck kettle"}], "answer_engines": ["chatgpt", "perplexity", "gemini", "google_ai_mode"],
 "brands": ["Bright Kettle"]}
```

The report gains an **Answer engines** table (answered, cited, named, competitors cited, citations, supported by the
page), a per-run trend of the target's citation share and a per-query row for each engine; the CSV gains five columns
per engine. One question, outside a set: `serp` with `action: "answers"` (`answer_engines`, `target_domain`,
`check_citations`); `JOB=answers` runs it from the ops stack.

**Spend:** OpenRouter calls stop for the day at **$2** (`RESEARCH_ANSWER_ENGINES_DAILY_USD` can lower it, never raise
it) and at 60 calls. Each call must leave room for a $0.05 reserve and is charged what OpenRouter reports, or the whole
reserve when it reports nothing; the count survives restarts. A refused call returns `answer_budget_exhausted`.

## Using it
```bash
# one query, three looks, from the target's point of view
{"tool": "serp_features", "arguments": {"query": "best gooseneck kettle", "samples": 3, "target_domain": "brightkettle.example", "country": "us"}}
# create or update a set and run it once
{"tool": "geo_track_run", "arguments": {"set": <contents of docs/examples/geo/kettles.json>}}
# re-run a saved set
{"tool": "geo_track_run", "arguments": {"name": "kettles"}}
# report the last 10 runs
{"tool": "geo_report", "arguments": {"name": "kettles", "format": "markdown"}}   # or "csv"
```

Scheduled runs use the same runner as the engine monitors:
```bash
RESEARCH_TOKEN_FILE=~/research-monitor/monitor.token node ops/monitor/run-monitor.mjs geo --sets kettles --report ~/research-monitor/geo
# cron, daily at 06:41:  41 6 * * *  ...same command...
```
Create a client with `node gateway/bin/clients.mjs add consultant --preset seo` (search, `serp_features`, the GEO
tools, `page_changes`), or grant the OAuth scope `research:geo`. Sets and runs are stored per client under
`RESEARCH_STATE_DIR/geo/<client>/<set>/`; other clients cannot read them. `RESEARCH_GEO_ENABLED=false` turns it off.

## Budget
A set of 20 queries with `serp_samples: 3` uses 60 SERP API queries per run, plus one for each deferred AI Overview.
Size `RESEARCH_GOOGLE_SERPAPI_DAILY_LIMIT` to the sets you run; a run that hits the cap records `daily_limit` for the
remaining queries instead of overspending.

## What it does not do
- **It does not use Gemini grounded results.** The Gemini API terms forbid collecting or analyzing them (see
  [SEARCH.md](SEARCH.md#google-grounded-answers)), so AI Overview data comes only from SERP API responses.
- **Answer engines are asked through their APIs, not their consumer apps.** ChatGPT, Perplexity and Gemini answers
  come from OpenRouter, so they don't reflect a signed-in user's history or the app's own interface; only Google AI
  Mode is captured as a browser shows it.
- Location is set by `country` and the provider; city-level emulation depends on the provider and isn't exposed yet.
- Failed queries and failed looks are reported per query and left out of the averages.

## Good practice for client work
- Use the client's real priority queries, keep the set stable so runs stay comparable, and use `serp_samples: 3`.
- Start with the `ai_overview_not_cited` queries: they show where an AI Overview answers the question from other sites.
- Pair a citation or ranking change with the tracked-page changes and with `page_changes` / `research_archive` on the
  pages that overtook you; SerpVet keeps hashed copies, so before-and-after is provable.
- Export CSV into the client's reporting sheet rather than copying numbers by hand.
