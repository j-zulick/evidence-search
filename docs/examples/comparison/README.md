# Comparison case: one query, every device and session

**Query:** *used pickup trucks for sale* · captured on the live SerpVet 0.2.0 deployment, 30 Nov 2026,
04:44:43 to 04:45:41 UTC, with [`bench/comparison_case.py`](../../../bench/comparison_case.py) through the `serp` tool.

| Session \ Device | desktop | mobile | tablet |
|---|---|---|---|
| signed_out | observed, 6 results | observed, **0 results** | observed, **0 results** |
| signed_in | not observed: session_not_supported | not observed: session_not_supported | not observed: session_not_supported |
| signed_in_unpersonalized | not observed: session_not_supported | not observed: session_not_supported | not observed: session_not_supported |

3 of 9 cells observed. No cell is filled in from another; [`case.json`](case.json) has the cell summaries
(the result pages themselves are dealer listings and aren't republished).

## What it shows

- **Desktop works.** Google through the free browser route returned 6 organic results.
- **Mobile and tablet don't, yet.** For this run the browser route's mobile and tablet emulation was switched on
  (`RESEARCH_GOOGLE_DIRECT_DEVICES=desktop,mobile,tablet`). Both searches ran and were saved, and both came back with
  0 results on a query that has thousands of pages. That is a page that didn't parse, not an empty result, so the
  setting went back to desktop only and the [limitations](../../../README.md#limitations) say so. Mobile and tablet
  need a SERP API key until the mobile parser handles Google's live layout. **Fixed in 0.3.0:** the pages were Google's
  basic layout, which the parser now reads (see [docs/SEARCH.md](../../SEARCH.md)).
- **Signed-in rows are empty on purpose.** Signed-in capture is off unless a dedicated Google account's cookies are
  configured, so every engine reports `session_not_supported` and the cells stay empty rather than borrowing the
  signed-out results.
- **Location is honest too.** An earlier run with `--location "Pittsburgh, PA"` observed 0 cells: the free browser
  route can't set a location, so the desktop cell was `location_not_supported` instead of an unlocalised result
  labelled as Pittsburgh.

A single difference between two cells could not identify its cause anyway: device, session, location and time all
change what a search engine shows.

## Run it

```bash
python3 bench/comparison_case.py --gateway http://127.0.0.1:8788 --token-file secrets/bench.token \
  --query "used pickup trucks for sale" --out runs/compare-trucks
```
