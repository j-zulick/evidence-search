# Example: advance one account, hold another

**Fixture.** Both companies and both source pages are fictional and were written for this example
([sources/](sources/)). Nothing here is a live capture. It shows the decision record a go-to-market team gets when a
public signal is checked against an explicit rule.

## The rule

Advance an account when a dated public page states **a new site, a location and an opening date within six months**.
All three must be in the quoted passage. Anything else stays on hold with the missing piece named.

## The two decisions

| | Northfield Freight Systems | Harlow Cold Storage |
|---|---|---|
| Source | [Careers page, posted 3 Nov 2026](sources/northfield-careers.txt) | [News page, posted 28 Oct 2026](sources/harlow-news.txt) |
| Exact quote | "We are opening a second dispatch centre in Columbus in January 2027 and are hiring twelve dispatchers and two leads for it." | "Harlow Cold Storage plans to expand capacity next year." |
| New site | Stated: "a second dispatch centre" | Not stated: "expand capacity" could mean an existing site |
| Location | Stated: Columbus | Unknown: "Locations and timing will be announced" |
| Date within six months | Stated: January 2027 | Unknown: "next year" |
| **Decision** | **Advance** | **Hold** |
| Owner and next action | Account owner: open with the Columbus hiring plan | Research: re-check the news page in 30 days |

## What would reverse each decision

- **Northfield:** a later capture of the same page without the Columbus sentence (`verify` would report
  `quote_removed`), or a dated notice that the opening moved past six months.
- **Harlow:** a dated page naming a new site and an opening date within six months. A headline elsewhere saying
  "Harlow is expanding" would not be enough: it repeats the claim without adding the location or the date.

## Why the hold is the useful part

The Harlow page is real evidence of interest, and a keyword match would have advanced it. The record keeps the claim
open instead: what is known, what is missing, who checks next and when. A second reader can open both source files
and reach the same two decisions.

## Check the quotes

```bash
grep -c "We are opening a second dispatch centre in Columbus in January 2027" docs/examples/account-signals/sources/northfield-careers.txt   # 1
grep -c "Harlow Cold Storage plans to expand capacity next year." docs/examples/account-signals/sources/harlow-news.txt                      # 1
```

With a running stack, `read` saves each page as hashed evidence and `verify` re-checks the quote against the saved
and live copies; the [PEP 779 example](../pep-779/) shows that on a real page.
