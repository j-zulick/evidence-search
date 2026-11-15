# Google-grounded answers (v1.4)

Evidence Search can show a **Google-grounded answer** next to its own verified report: the same question sent to
Gemini with **Grounding with Google Search**, displayed exactly as Google returns it.

## What you get
- In the web app, **Ask Google (grounded)** shows Gemini's answer, its sources (direct links), and Google's
  **Search Suggestions**, in a panel separate from the Evidence Search report.
- `grounded_answer` over `/v1/call` returns the raw pieces: `answer`, `sources` (title + link as returned),
  `supports` (which sentence came from which source), `web_search_queries`, `search_suggestions_html`,
  `queries_used`, and the daily budget.
- `research_status.google_grounded` reports whether it is on, the model, and queries used today.

## Why the two are kept separate
The two do different jobs. Google grounding is fast and broad. Evidence Search reads sources itself, saves a hashed
copy and only keeps claims it can match to an exact quote. The Gemini API terms for grounding also limit what an app may
do with grounded results, and Evidence Search follows them:

| The terms require | How Evidence Search complies |
|---|---|
| Show grounded results, with their Search Suggestions, to the end user who asked, in an app you own and operate | Only the web app (or another client you grant) gets the tool. The app shows the answer and the suggestions together |
| Do not modify grounded results or mix other content into them | The answer is shown verbatim in its own panel. The verified report stays in a different section |
| No interstitials or click tracking on links | Sources link directly (`rel="noopener noreferrer"`), with no redirects added by Evidence Search |
| Do not cache, analyze, train on or learn from grounded results; store text only for the listed purposes | Nothing is stored. Search Suggestions are held in memory only until the asker's browser loads them once (max 10 minutes) |
| Do not use grounding to extract or collect links, for example to crawl or build an index | Grounded links are never read, archived, re-checked, ranked or fed into research jobs |
| — | The tool is **not exposed over MCP**, so an AI client cannot rewrite the grounded answer |

Read the current terms before turning it on: <https://ai.google.dev/gemini-api/terms>. If the terms change, this
page and `gateway/src/gemini-grounding.mjs` are the two places to update.

## Setup
| Variable | Default | Meaning |
|---|---|---|
| `GEMINI_API_KEY` | (unset = off) | Gemini API key. Sent only in the `x-goog-api-key` header |
| `GEMINI_GROUNDING_MODEL` | `gemini-3.5-flash` | Any Gemini model that supports Grounding with Google Search |
| `RESEARCH_GROUNDING_DAILY_QUERY_CAP` | `500` | Billed Google searches per UTC day; requests stop with `grounding_budget_exhausted` once reached |
| `RESEARCH_GROUNDING_MAX_QUERIES_PER_REQUEST` | `10` | Above this, the answer is flagged `queries_over_per_request_limit` |
| `RESEARCH_GROUNDING_TIMEOUT_MS` | `60000` | Request timeout |
| `RESEARCH_GROUNDING_ENABLED` | `true` | Set `false` to switch it off while keeping the key |

Grant `grounded_answer` to the web app's client in `clients.json`. It is deliberately not part of any OAuth scope.
In the web app each grounded answer also counts against the per-user daily search limit (`APP_DAILY_SEARCHES`).

## Cost
With Gemini 3 models, Google bills each search query the model decides to run, and one question can trigger several.
`queries_used` is counted per answer (distinct non-empty queries) and capped per day. Check the Gemini API pricing page
for current rates.
