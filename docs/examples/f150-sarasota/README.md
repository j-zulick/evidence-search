# Example: one buyer's searches for a used F-150 in Sarasota

**TL;DR.** One buyer is shopping for a used 2021–2023 Ford F-150 Lariat with the FX4 package in Sarasota, Florida. On
30 November 2026 eight of that buyer's searches ran on the live service. Each was captured on Google desktop, mobile
and tablet, asked of the open engines, and checked for SERP features. A research job then answered the buying
question with exact-quote citations. Main findings:

- **Every cell that could be observed was observed:** 24 Google captures (8 queries × 3 devices). The signed-in
  cells were asked for and are marked not observed (`session_not_supported`, because no dedicated Google account is
  configured). Nothing is filled in from another cell.
- **Phones and desktops see different results pages.** On 7 of the 8 queries, desktop and mobile shared **none** of
  their top pages. The one overlap was the navigational query "ford dealers sarasota fl", where the same page on the
  Sarasota Ford dealer's site ranked 3rd on desktop and 1st on mobile and tablet.
- **"Near me" means near the server.** With no location set, "used f-150 lariat fx4 near me" gave desktop five
  cars.com pages and one truecar.com page. Both are national marketplaces localising to wherever the request
  appears to come from. Queries that named Sarasota brought up the Sarasota dealer instead. Location is a condition to
  set, not one to assume.
- **The page types follow the search intent.** Transactional queries were mostly marketplace pages (Autotrader,
  CarGurus, Cars.com, Capital One) plus one dealer. The model-year comparison and the "what does FX4
  include" query were mostly forums and Facebook pages. The recall query showed a car magazine and forums on
  desktop, and ford.com on mobile and tablet.
- **The open engines weren't usable from the server that night.** Bing, through SearXNG, answered every query with
  pages matching only one or two of its words, and shared no page with Google on any query:
  - dictionary pages for "does" on the FX4 question;
  - "events of 2021" pages for the queries with years;
  - listing pages for Apopka, FL for "used … for sale … fl".

  Brave answered "too many requests" and DuckDuckGo a CAPTCHA. The research job's year-trivia and Apopka pages came
  from there. The next release no longer reads a page whose title shares no word with the query.
- **No AI Overview appeared** on any of the 16 feature looks (desktop and mobile, a presence check on the free
  route). That is one look per query. AI Overviews vary between looks, so this is not a rate.

Data: [`study.md`](study.md) (the runner's report). Queries: [`queries.txt`](queries.txt). Pages are reported by
domain only, so listing titles, prices and vehicle details are not republished here.

## How it was run

```bash
python3 bench/serp_study.py --gateway http://127.0.0.1:8788 --token-file secrets/bench.token \
  --queries-file docs/examples/f150-sarasota/queries.txt --out runs/f150 \
  --title "a used 2021-2023 Ford F-150 Lariat FX4 in Sarasota, FL"
```

The run used SerpVet 0.3.1 on the live server: Google through the free browser route (desktop native; mobile and
tablet emulated as Firefox for Android), the open engines through SearXNG, language `en`, country `us`, and no
location setting (each query names the place). It took 25 minutes, because the free Google route allows about one
search every 20 seconds.

## The grid, query by query

| Query (intent) | Google desktop: top domains | Mobile | Tablet | Desktop ∩ mobile |
|---|---|---|---|---|
| used ford f-150 lariat fx4 for sale sarasota fl (transactional, local) | autotrader, cargurus ×2, sarasotaford, autotrader | autotrader | cargurus | 0 |
| 2022 f-150 lariat fx4 for sale near sarasota (transactional, one year) | capitalone, sarasotaford, cargurus | autotrader, autonationfordbradenton | autotrader | 0 |
| used f-150 lariat fx4 near me (transactional, implicit local) | cars.com ×5, truecar | carfax, autotrader | carfax, autotrader | 0 |
| 2021 vs 2022 vs 2023 ford f-150 lariat (commercial investigation) | f150lightningforum, hardyringuette.ca, f150gen14, facebook, exeterford, reddit | f150forum, cars.com | f150forum | 0 |
| what does the f-150 fx4 package include (informational) | f150forum ×2, facebook ×3, a bare hosting address | stage3motorsports | wayscarffford | 0 |
| 2022 ford f-150 lariat fx4 price (price research) | facebook ×2, reddit | kbb | carmax | 0 |
| ford dealers sarasota fl (navigational, local) | sarasotaford ×4, yelp ×2 | sarasotaford, jarrettfordofcharlottecounty | sarasotaford, labelleford | 1 (sarasotaford 3 → 1) |
| 2021 2022 2023 ford f-150 lariat recalls (risk check) | caranddriver, reddit, f150forum, facebook, pickuptrucktalk, cardog | ford.com | ford.com, cars.com | 0 |

What an SEO reads in this grid:

- **Device is a ranking condition, not a display detail.** A rank tracker that reports desktop only would miss every
  mobile page on 7 of these 8 queries.
- **Local intent changes the type of page.** Naming the city ("sarasota fl") puts a local dealer in the top results.
  "near me" without a location hands the page to national marketplaces.
- **Forums and Facebook pages answer the research-stage queries.** For a dealer, that is the content gap: the
  questions buyers ask before they shop ("2021 vs 2022 vs 2023", "what does FX4 include", "price") are answered by
  communities, not by dealer or manufacturer pages.
- **On the price and recall queries, the few mobile results were brand sites** (kbb.com, carmax.com, ford.com), where
  desktop showed Facebook pages, Reddit and forums.

## The research job: question, sources, citations, one failed read

Question, as asked: *Buying a used 2021–2023 Ford F-150 Lariat with the FX4 package in Sarasota, Florida: what
changed between the 2021, 2022 and 2023 model years, what do the Lariat trim and FX4 package include, which recalls
apply to these years, and what do dealers near Sarasota ask for one?*

Job `rj_1ae4b0dd56d46502cac149b1` on 0.3.2, model `anthropic/claude-haiku-5.5` through OpenRouter. Budgets: 30
searches, 20 pages, 300 s. It used 4 searches, read 20 pages (89,984 characters) and made 2 model calls in 113 s. It
stopped at the page budget.

**Answer, with exact quotes** (each quote was found in the saved page text; whether a quote supports its claim is not
reviewed):

| Claim | Source | Exact quote |
|---|---|---|
| 2021 started the 14th generation, a full redesign | hiride.com guide (S1) | "The redesign introduced a new interior, SYNC 4, wireless smartphone integration" |
| 2022 was a minor update; the 3.0L diesel was dropped | S1 | "Minor update \| 3.0L diesel discontinued" |
| 2023 added trims (Rattler, Heritage Edition); technology largely carried over | S1 | "Rattler and Heritage Edition added" |
| A used 2022 Lariat Crew Cab was listed in the Orlando area below its CARFAX value | carfax.com (S19) | "Used 2022 Ford F-150 Lariat Crew Cab" |

**What it could not answer, in its own words:** no primary source (Ford or NHTSA) for the Lariat or FX4 contents,
no recall records, and no Sarasota listings or asking prices. Uncertainty: *high*. The report says so instead of
filling the gaps.

**Re-check:** the first citation was verified against the live page 84 seconds after capture: quote present at its
saved location (characters 934–1013), WARC capture matches the evidence, page text changed slightly
(`changed_quote_present`).

**One failed read, shown as it is:** `read` on a missing fueleconomy.gov page answers
`{"status": "page_http_error", "http_status": 404}`. Before 0.3.0 the fallback reader saved Firecrawl's copy of the
404 page as a successful read.

### What the first live job taught (and what changed)

The first run of the same question (job `rj_fac880b436d7b5c121d42353`, on 0.3.0) read 20 pages. Six were Ford's home,
shop and corporate pages and five were "what happened in 2021" pages (Wikipedia, history.com and others). The planner's
queries were fine. The reading order was not: a manufacturer's site counted as a primary source, so its home pages
went first, and a page matching only "2021" counted as a match.

- **0.3.2** orders pages by how much of the query their title and address match, and caps each site at two pages
  before others get a turn. On the rerun, the model-year guide and two comparison pages (U.S. News, CarGurus) were
  read, and the year-trivia pages dropped from five to three.
- **Next release:** names and model codes in the query ("Ford", "F-150", "FX4", "Sarasota") weigh double, in four
  relevance bands. Applied to the titles from these two jobs, that moves the maker's site pages and the generic
  other-town listing pages below the product pages.

## Limits of this example

- **One look per cell, at one moment.** A single difference between two cells cannot identify its cause: device,
  location, time and Google's own experiments all change the page.
- **Mobile and tablet returned fewer results than desktop:** 1–2 pages each, against 3–6 on desktop. These are free
  emulated captures of Google's basic layout. Each result link needs one redirect request to resolve, and links that
  don't resolve are dropped rather than shown as google.com addresses. The next release resolves them a few at a time
  instead of all at once.
- **Signed-in results were not captured.** That needs a dedicated Google account's cookies, never a personal account.
- **No location was set.** The queries name the place. The free browser route doesn't take a location setting, and
  this run makes visible what that costs ("near me", Bing's Apopka pages).
