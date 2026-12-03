# Example: a Sarasota shopper's searches for a used F-150

> **Read this first: two limits on the counts below.**
>
> - **Parser correction, 1 December.** The server's short lists (3–6 results on desktop, 1–2 on mobile and tablet)
>   came from SerpVet's parser and from links it couldn't resolve, not from Google. The parser was fixed in 0.12.2,
>   and unresolved links have been kept since 0.17.0. The server's result counts and overlaps from 30 November are a
>   historical record of that parser. They don't measure Google. See
>   [Update, 1 December](#update-1-december-what-the-overnight-runs-changed).
> - **Conditions differ, so effects can't be separated.** The signed-in lists came from a residential browser and the
>   signed-out lists from a datacenter server that sent no fixed location. Location, network, session and device all
>   changed at once, so low overlap between them doesn't isolate a ranking or personalisation effect. Only the
>   signed-in vs `pws=0` pair was captured under the same conditions.

[Which F-150 was worth a trip from Sarasota?](strict-buyer-decision.md) applies the stricter 30,000-mile and 502A brief.

**TL;DR.** A shopper in Sarasota, Florida wants a used 2021–2023 Ford F-150 Lariat FX4 that meets four conditions: no
accidents, a CARFAX report included that shows it clean, under 50,000 miles, and all original paint. Searching from
Florida, that shopper lands on dealer and marketplace listings, not on the maker's site. On 30 November 2026 the
shopper's eight searches ([`queries-shopper.txt`](queries-shopper.txt)) ran on the live service in four conditions:
signed in to a dedicated test account, the same with personalisation off (`pws=0`), and signed out from the server on
desktop, mobile and tablet. Main findings:

- **The shopper never saw ford.com.** Across 8 queries and 3 desktop conditions (177 result slots), the maker's site
  did not appear once. Local dealers did: the Sarasota Ford dealer on 4 of 8 queries signed in, plus other Florida
  dealers (Ford dealers in Sarasota, Bradenton, LaBelle, Estero and Port Richey, and dealers of other brands with
  used F-150s on their lots). The rest were marketplaces (Autotrader, Cars.com, CarGurus, Edmunds, CarMax,
  TrueCar, Capital One) and CARFAX.
- **The condition words pull in CARFAX.** Signed in, carfax.com was in the results for 7 of 8 queries and first on the
  two queries that name CARFAX. On "f-150 lariat fx4 carfax no accidents near me" it held 5 of 9 results. The
  server's signed-out desktop lists never showed carfax.com; its mobile and tablet captures showed it as the single
  result on 3 queries.
- **Personalisation moved little.** Personalisation on and off shared the same sites on 5 of 8 queries (site overlap
  0.60–1.00) and the same pages on 2 (page overlap 0.39–1.00).
- **Where the search came from moved everything.** The server's signed-out lists shared **no page** with the signed-in
  lists on any of the 8 queries, and few sites (site overlap 0–0.43, median 0.2). On "ford dealers sarasota fl used
  trucks" both put the Sarasota Ford dealer in the top three, but different pages of it: the browser got its used-truck
  pages and home page; the server got two blog posts, a "dealerships near me" page and a models page.
- **The server sees short lists.** The browser pages had 9 organic results (7 on the paint question); the server's
  desktop captures had 3–6, mobile and tablet 1–2, and counted nothing as left out (no ads, no AI Overview). The rest
  of those pages is most likely listing carousels, map packs and other blocks the parser doesn't read yet: a gap in the
  parser, not in Google's results. *(Update, 1 December: confirmed and largely fixed; the short lists came from the
  parser and from links Google withholds, not from Google's results. See [below](#update-1-december-what-the-overnight-runs-changed).)*
- **The paint question is a different kind of search.** "how to tell if a used truck has original paint" returned
  forums, Q&A sites and how-to pages, no listings. The server got the Spanish-language Quora subdomain.
- **No AI Overview** on any of the 16 server feature looks (one look per query and device, so not a rate). *(Update,
  1 December: later looks did show one, on the paint question and on a listing query; see below.)*

| Query (intent) | Results: signed in / pws=0 / server | Sites shared: in ∩ pws=0 / in ∩ server | Top 3 signed in | Top 3 server (desktop) |
|---|---|---|---|---|
| used ford f-150 lariat fx4 sarasota fl (local) | 9 / 9 / 3 | 1.00 / 0 | autotrader, carfax, cargurus | kbb ×2, facebook |
| used f-150 lariat fx4 clean carfax sarasota (condition) | 9 / 9 / 3 | 0.83 / 0.14 | carfax ×2, a Sarasota Genesis dealer | autotrader ×2, capitalone |
| 2021 f-150 lariat fx4 under 50k miles near sarasota (mileage) | 9 / 9 / 4 | 1.00 / 0.20 | edmunds, cars.com, cargurus | cars.com, kbb, a used-car dealer |
| 2022 ford f-150 lariat fx4 one owner no accidents florida (history) | 9 / 9 / 6 | 0.60 / 0.43 | capitalone, coconutpointford, carfax | facebook ×2, edmunds |
| certified pre-owned ford f-150 lariat sarasota (certified) | 9 / 9 / 6 | 1.00 / 0.25 | sarasotaford, autotrader, edmunds | autotrader, sarasotaford ×2 |
| ford dealers sarasota fl used trucks (navigational) | 9 / 9 / 5 | 1.00 / 0.14 | sarasotaford ×3 | sarasotaford ×3 (other pages) |
| f-150 lariat fx4 carfax no accidents near me (implicit local) | 9 / 9 / 6 | 0.80 / 0.40 | carfax ×3 | cars.com, truecar, autotrader |
| how to tell if a used truck has original paint (informational) | 7 / 7 / 4 | 1.00 / 0.22 | carsmotology, quora, newoldcars | quora (Spanish), a Ford van forum, facebook |

Site overlap is shared sites ÷ all sites across both lists (`www`, `m` and language subdomains count as the same
site). Signed-in and `pws=0` pages: captured on 30 November, one at a time, in a browser signed in to a dedicated test
account, and imported with `serp action=import` (search ids 56–71). Server: `JOB=study` at 21:24–21:50 UTC on 0.9.0 (ids
72–95). Overlaps: `JOB=compare3`.

What a dealer's SEO reads in this:

- **The listings that win are the ones that state the four conditions.** The shopper's words are "clean carfax", "no
  accidents", "one owner", "under 50k miles". The result pages that rank for them are marketplace and CARFAX listing
  pages that carry those facts as filters; a dealer page that states them in its title and listing text is competing
  on the same terms.
- **CARFAX is both a competitor and a requirement.** It ranks for the condition queries itself, and the shopper wants
  its report included. A listing that links the report answers both.
- **Original paint has no listing filter.** No marketplace page ranked for it; the shopper gets forums and how-to
  guides. A dealer page that explains how its trucks are checked for repaint is the content gap here.
- **A rank tracker on a server reports a different page.** Datacenter captures shared no page with the residential
  browser on any query. Check rankings from where buyers search, or say where the check ran.

Data: [`study.md`](study.md) (the first pass) and the runs above. In this search study, pages are reported by domain
only, so listing titles, prices, VINs and vehicle details are not republished here. The separate
[buyer decision](strict-buyer-decision.md) checks specific trucks, so it links their listings and history reports.

## Update, 1 December: what the overnight runs changed

Between 05:00 and 09:30 UTC on 1 December, `JOB=drift` captured three of the shopper's searches from the server
(signed out, desktop) about a dozen times while SerpVet went from 0.12.1 to 0.17.2: "used f-150 lariat fx4 clean carfax
sarasota", "how to tell if a used truck has original paint" and "f-150 lariat fx4 for sale florida". Three findings
change how the first pass reads.

**The short lists were SerpVet's, not Google's.** Two things cut the server's lists to 3–6 results:

- The parser rejected every result on live server pages. Google's header tabs ("AI Mode", "Images", "Videos") matched
  its labels for AI Overviews and answer blocks, so it set aside the whole page (fixed in 0.12.2). Since then the
  parser reads 7–9 organic results per page, as many as the browser showed signed in.
- Google wraps result links as opaque redirect tokens on these pages. SerpVet resolves them in the browser; links it
  couldn't resolve were dropped, and how many resolve varies from page to page (1 to 6 of 9 overnight). Since 0.17.0 an
  unresolved result keeps its place under the address the page shows for it, marked `url_exact: false`. On the 09:14
  UTC run, "f-150 lariat fx4 for sale florida" kept **9 of 9** results (6 resolved, 3 by shown address) and the paint
  question 7 of 8 (one result showed no address).

**Google does show blocks around these results, and they vary from look to look.** Counted once per block (0.12.3 and
0.14.0):

| Query | What the server's looks showed (one look per row, 1 December, UTC) |
|---|---|
| how to tell if a used truck has original paint | 05:35: People also ask, 2 video blocks · 06:03: **AI Overview**, People also ask, videos · 08:40: **AI Overview**, People also ask, 2 video blocks |
| f-150 lariat fx4 for sale florida | 05:35: **AI Overview**, 2 ads, People also ask · 06:03: 2 ads · 06:44: **AI Overview**, 2 ads, People also ask · 08:50: 1 ad |
| used f-150 lariat fx4 clean carfax sarasota | 05:23: 2 ads · 05:35: nothing · 06:44: 1 ad, People also ask |

The informational paint question draws the AI Overview and People also ask; the listing queries draw ads. One look
per row, so these are sightings, not rates: the same query a few minutes apart can show an AI Overview or not.

**Without a set location, a server's "ranking change" can be a location change.** Drift sends no location, so Google
places each request itself. Two fresh captures of "f-150 lariat fx4 for sale florida" minutes apart shared **no page**
(top-10 overlap 0.0): one listed marketplace pages for Live Oak, Mount Dora and Leesburg, the other for North Port,
Sebring and Fort Lauderdale. For a dealer's SEO, a rank check on a place-dependent query needs a fixed location;
without one, low overlap on such a query says the location moved, not that rankings did.

Data: drift runs `drift-20261201T052323Z` to `drift-20261201T091431Z` in the ops output, read with `page.links`,
`blocks` and `top10_overlap`. Pages are reported by domain and town only.

## The research job on the shopper's question

Question, as asked: *A shopper in Sarasota, Florida wants a used 2021-2023 Ford F-150 Lariat FX4 with no accidents, a
CARFAX report included that shows it clean, under 50,000 miles and all original paint. Which dealers and marketplaces
near Sarasota list trucks like this, what do those listings claim about accident history, CARFAX, mileage and paint,
and which of those claims can be checked and how?*

Job `rj_5278cfe30358695941ea2f0b` on 0.9.2, 30 November 22:14 UTC (`JOB=auto`, depth 2). It ran 7 searches and read
20 pages (106,762 characters) in 155 s, stopping at the page budget. It made 3 model calls: the plan, a write-up cut off
at the output limit, and the retry. Two listing pages for other places were skipped before reading
(`skipped_other_place:2`). 9 citations, each an exact quote found in the saved page; primary share 0.33.

**What it found, by kind of claim** (listing details are not republished):

| Kind of claim | Where | What the job could say |
|---|---|---|
| The four conditions exist as filters | CARFAX's used-Ford search page for Sarasota | filters for "no accidents or damage reported" and one-owner vehicles |
| Accident history, owner count, mileage on a listing | CARFAX and CarGurus listings near Bradenton and Tampa | the badges are there, but no listing met all four conditions: one was another trim, another a later model year. The report says so rather than stretching a near match |
| A dealer's own statement | the Sarasota Ford dealer's used F-150 and CARFAX one-owner pages | it carries used Lariat F-150s and offers CARFAX one-owner reports; the pages as read held no listing details |
| How accident and title claims can be checked | a free CARFAX VIN lookup guide | the free lookup shows accident and title history but leaves out details of the paid report |
| How the model can be checked | NHTSA's VIN decoder | it reports the maker's data for a VIN, which confirms model details |
| How original paint can be checked | paint-thickness gauge guides | consistent readings across panels are normal and one panel reading much higher suggests rework, but a reading alone does not prove a repaint or an accident |

**What it could not answer, in its own words:** no fetched listing confirms a 2021–2023 Lariat FX4 under 50,000 miles
near Sarasota; Autotrader's search pages were unavailable; the dealer's inventory was not in the page text; no source
confirms the Lariat FX4 package for those years; no CARFAX claim was checked against a report for a specific VIN.

**Pages read, by kind:** marketplace and CARFAX search pages 8 (3 of them failed to read: Edmunds and two Cars.com
pages), dealer pages 2, VIN-check guides 3, paint-gauge guides and a video 6, NHTSA 1. **Live re-check:** citation S1
verified against the live page right after the job. **One failed read, shown as it is:** a read of a host that does
not exist answers `dns_error`.

What this shows about the tool, not the trucks:

- **The listing claims live in pages that render in the browser.** Dealer inventory and marketplace result pages
  came back without their listings, so the job could only report what the search pages and dealer text said. Reading
  rendered listing pages is the next gap to close for any shopping question, cars or otherwise.
- **The place check works.** Two listings for other places were skipped before they used the page budget.
- **"How to check" questions find good sources.** NHTSA, CARFAX's own lookup and paint-gauge guides answered the
  verification half of the question; the listings half needs the rendered pages.

## First pass: a broader set of searches

The first pass (also 30 November) used eight searches that were not limited to the shopper's four conditions
([`queries.txt`](queries.txt)): model-year comparisons, what FX4 includes, price and recalls as well as listings.
Its findings:

- **Every cell that could be observed was observed:** 24 Google captures (8 queries × 3 devices) in the first pass. The
  signed-in cells were then captured in a browser signed in to a dedicated test account, twice: once as is and once
  with Google's personalisation-off parameter (`pws=0`). See [the first pass's signed-in section](#first-pass-signed-in-personalisation-off-signed-out).
  Nothing is filled in from another cell.
- **Personalisation moved little; where the search came from moved everything.** From the same browser, account and
  connection, minutes apart, personalisation on and off shared 6 to 9 of their top pages on every query, and the first
  result was the same on 7 of 8. The server's signed-out captures, from a datacenter in another browser, shared no page with
  either on 7 of 8 queries.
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

## First pass: how it was run

```bash
python3 bench/serp_study.py --gateway http://127.0.0.1:8788 --token-file secrets/bench.token \
  --queries-file docs/examples/f150-sarasota/queries.txt --out runs/f150 \
  --title "a used 2021-2023 Ford F-150 Lariat FX4 in Sarasota, FL"
```

The run used SerpVet 0.3.1 on the live server: Google through the free browser route (desktop native; mobile and
tablet emulated as Firefox for Android), the open engines through SearXNG, language `en`, country `us`, and no
location setting (each query names the place). It took 25 minutes, because the free Google route allows about one
search every 20 seconds.

## First pass: the grid, query by query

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

## First pass: signed in, personalisation off, signed out

Second pass, 30 November 18:33–18:52 UTC, on SerpVet 0.7.0, desktop only, low volume (8 + 8 searches in a
browser, one at a time):

- **Signed in:** the Claude app's browser, signed in to a dedicated test account (never a personal one). Each page was
  imported with `serp action=import`. Each page showed the account menu and no "Sign in" link, which the import checks.
- **Personalisation off:** the same browser, account and connection, minutes later, with Google's `pws=0` parameter.
  Whether Google still honours `pws=0` fully is not documented; it is used here as the closest available control.
- **Signed out:** the server's own Google route (a datacenter address, another browser), captured live right after.

| Query | Signed in ∩ personalisation off | Signed in ∩ signed out | Top 3, signed in | Top 3, signed out |
|---|---|---|---|---|
| used ford f-150 lariat fx4 for sale sarasota fl | 0.80 (same top 8, same order) | 0 | autotrader, carfax, cargurus | autotrader, cargurus ×2 (other pages) |
| 2022 f-150 lariat fx4 for sale near sarasota | 0.80 | 0 | autotrader, edmunds, capitalone | capitalone, sarasotaford ×2 |
| used f-150 lariat fx4 near me | 1.00 | 0 | autotrader, carfax, cars.com | carfax, cars.com ×2 (other pages) |
| 2021 vs 2022 vs 2023 ford f-150 lariat | 0.78 | 0 | facebook, f150forum, reddit | f150gen14, hardyringuette.ca, facebook |
| what does the f-150 fx4 package include | 0.78 | 0 | wayscarffford, stage3motorsports, wayneakersford | f150forum, facebook ×2 |
| 2022 ford f-150 lariat fx4 price | 1.00 | 0 | kbb, edmunds, jdpower | facebook, reddit, jdpower |
| ford dealers sarasota fl | 0.60 | 0.09 | sarasotaford, autotrader, labelleford | sarasotaford ×3 |
| 2021 2022 2023 ford f-150 lariat recalls | 0.80 | 0 | ford.com ×2, cars.com | caranddriver, reddit, f150forum |

Overlap is shared pages ÷ all pages across both lists (top 10). Pages are compared by full address, so the same
site with another page counts as different. On the first query, for example, the signed-in list had Autotrader's
Lariat page for Sarasota, and the server's list had a page of all 4WD F-150s and older model years.

What an SEO reads in this table:

- **Personalisation is a small effect here.** A test account has little search history, so these queries mostly moved
  the bottom of the page. An account with a buyer's real history may move more. This measures a fresh account, not
  "personalisation" in general.
- **The address and browser a search comes from are the big effect.** The server's captures leaned to forums,
  Facebook and older listings; the residential browser's leaned to marketplaces' model-specific pages, ford.com and
  pricing sites. A rank tracker running from a datacenter reports a page few buyers see.
- **The three conditions also differed in time (minutes) and browser.** A single difference cannot identify its
  cause. The personalisation-off control holds browser, connection and account fixed; the signed-out column does not.

## First pass: the research job, sources, citations, one failed read

Question, as asked: *Buying a used 2021–2023 Ford F-150 Lariat with the FX4 package in Sarasota, Florida: what
changed between the 2021, 2022 and 2023 model years, what do the Lariat trim and FX4 package include, which recalls
apply to these years, and what do dealers near Sarasota ask for one?*

Job `rj_e9f053d7906d7af0b064bf51` on 0.5.1, 30 November, model `anthropic/claude-haiku-5.5` through OpenRouter.
Budgets: 30 searches, 20 pages, 300 s. It used 4 searches and read 20 pages (76,676 characters) in 124 s. It made
3 model calls: the plan, a write-up that was cut off at the output limit, and the retry (`synthesis_retried:output_cut_off`).
Two off-topic pages were skipped before reading (`skipped_off_topic:2`).

**Answer, with exact quotes.** Each quote was found in the saved page text. Whether a quote supports its claim is not
reviewed. Quotes are shortened here to the words that carry the claim.

| Claim | Source | Exact quote |
|---|---|---|
| 2021 started the 14th generation, a redesign | hiride.com guide (S2) | "arrived for the 2021 model year" |
| A 2023 recall for unexpected parking-brake activation covers 2021–2023 trucks with single exhaust | foxbusiness.com (S6) | "The 870,701 trucks potentially affected belong to the 2021 through 2023 model years" |
| A January 2024 recall for rear axle hub bolts covers 2021–2023 models | irishstar.com (S14) | "issued the recall for the 2021 to 2023 models" |
| A 2022 Lariat SuperCrew 4WD was listed in Nokomis, FL, next to Sarasota | cargurus.com (S9) | "Lariat SuperCrew 4WD" |

**What it could not answer, in its own words:** no source for the Lariat or FX4 contents, recall claims resting on
news reports rather than an NHTSA page, and only one local listing. Uncertainty: *high*. The report says so instead
of filling the gaps.

**Re-check:** the first citation was verified against the live page 73 seconds after capture: quote present at its
saved location, WARC capture matches the evidence, page unchanged.

**One failed read, shown as it is:** `read` on a missing fueleconomy.gov page answers
`{"status": "page_http_error", "http_status": 404}`. Before 0.3.0 the fallback reader saved Firecrawl's copy of the
404 page as a successful read.

### Seven live runs of the same question

| Run | Version | What was read | Answer |
|---|---|---|---|
| `rj_fac880b436d7b5c121d42353` | 0.3.0 | 6 of 20 pages were Ford home, shop and corporate pages; 5 were "events of 2021" pages | 6 findings, nearly all from one guide |
| `rj_1ae4b0dd56d46502cac149b1` | 0.3.2: reading order by query match, two pages per site | the model-year guide and two comparison pages came first; 3 year-trivia pages remained | 4 findings |
| `rj_513ad813c16b5305825d6dce` | 0.5.0: Google when the open engines come back weak | 16 of 20 pages about F-150 model years or Sarasota listings; no year trivia | none: the write-up came back as invalid JSON |
| `rj_e9f053d7906d7af0b064bf51` | 0.5.1: write-up retried once | on topic; 2 off-topic pages skipped | 4 findings, including two recalls covering 2021–2023 |
| `rj_6583f1afa3c001ddf4e89a12` | 0.6.0: searches nhtsa.gov and the maker's own site | NHTSA recall page, NHTSA recall data and Ford's Lariat page read first; 5 Ford front pages still read; listings from the wrong state | 8 findings; 3 cite NHTSA recall records (21V986000, 21V090000, 21V805000); primary share 0.44 (was 0) |
| `rj_76fae5de7321803bc8e54d0d` | 0.6.1: official pages never skipped; front pages drop back | no Ford front pages; Ford's 2021 spec sheet and Sarasota dealer listings read; the `site:nhtsa.gov` search found 6 pages, none read | 8 findings, incl. recalls 23V896000 and 21V407000 (via recall databases) and Lariat 4x4 equipment from Ford's spec sheet; primary share 0.25 |
| `rj_ed06bbfa5aae797cdac58d9b` | 0.7.1: pages from a `site:` search read first | NHTSA's vehicle recall page and recall search read 1st and 2nd, then Ford's Lariat page | 6 findings; the NHTSA vehicle page needs JavaScript and returned no recall list; Ford's page describes the 2027 model; listings from Hudson, FL |

What each fix answered:
- **0.3.2**: the planner's queries were fine, but a manufacturer's site counted as primary, so its home pages were
  read first. Pages are now ordered by how much of the query their title and address match.
- **0.5.0**: from the server, Bing matched one or two words of each query. Google now steps in when the open engines
  come back weak.
- **0.5.1**: better sources made a longer answer, which was cut off. The write-up is now retried once with a request
  for a shorter answer.
- **0.6.0**: the answer still had no primary source. A vehicle-recall question now also searches nhtsa.gov, and when
  the manufacturer only appears with home pages, its own site is searched for the specific page.
- **0.6.1**: the 0.6.0 run skipped four NHTSA recall PDFs because their titles are record numbers, and read five Ford
  front pages (corporate, shareholder, showroom). Official pages and pages from a site-limited search are no longer
  skipped; front pages such as `/home/default.aspx` drop back; one organisation gets two pages before other sites.
- **0.7.1**: in the 0.6.1 run the `site:nhtsa.gov` search found six NHTSA pages, but recall aggregators used the page
  budget first. Pages from the site a site-limited search asked for are now read first.
- **Still open**: in the 0.6.0 run the listing search returned pages for the server's area (Machesney Park, Illinois);
  the 0.6.1 run found Sarasota listings, so this varies by search, and research jobs do not yet pass the place in the
  question to search. NHTSA's recall data was cut at the
  8,000-character page budget (3 of 29 recalls). The Ford Lariat page describes the current model year, not 2021–2023.

## Limits of this example

- **One look per cell, at one moment.** A single difference between two cells cannot identify its cause: device,
  location, time and Google's own experiments all change the page.
- **Mobile and tablet returned fewer results than desktop:** 1–2 pages each, against 3–6 on desktop. These are free
  emulated captures of Google's basic layout. Each result link needs one redirect request to resolve, and links that
  don't resolve are dropped rather than shown as google.com addresses. The shopper pass on 0.9.0 still got 1–2
  results on mobile and tablet, so this remains open.
- **Signed-in results are desktop only, from one fresh test account.** Mobile signed-in pages need Chrome's DevTools
  device mode and `bench/import_serp.py`.
- **No location was set.** The queries name the place. The free browser route doesn't take a location setting, and
  this run makes visible what that costs ("near me", Bing's Apopka pages).
