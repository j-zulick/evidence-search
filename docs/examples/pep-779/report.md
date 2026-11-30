# Research report: What did PEP 779 change about free-threaded (no-GIL) Python in Python 3.14, and is the GIL-free build still optional?

- Job: `rj_b43cf8b078a85f8401e1d1a5`
- Status: completed (stop reason: completed)
- Generated: 2026-11-08T05:06:19.977Z
- Usage: 1 searches, 8 pages, 1 model calls, 32s
- Storage: local_sqlite; citations are exact quotes from saved pages (support is unreviewed)

## Summary

PEP 779 promoted Python 3.14’s free-threaded (no-GIL) build from experimental to officially supported—Phase II of the rollout. Yes, it remains optional: the standard build still uses the GIL. Making free-threading the default or sole build is a separate, undecided future step.

## Findings

### 1. The central change in Python 3.14 was supported status: PEP 779 removed the free-threaded build’s experimental label.

> The Steering Council (SC) approves \[PEP 779\](https://peps.python.org/pep-0779/), with the effect of removing the “experimental” tag from the free-threaded build of Python 3.14.
> — [S3](https://discuss.python.org/t/pep-779-criteria-for-supported-status-for-free-threaded-python/84319/123?featured_on=talkpython) · chars 303–479

### 2. Official support does not mean default: Phase II keeps the free-threaded build optional, while the standard CPython build retains the GIL.

> Phase II would make the free-threaded build officially supported but still optional, and phase III would make the free-threaded build the default.
> — [S1](https://peps.python.org/pep-0779/) · chars 1543–1689

> No. Python 3.14 makes the free-threaded (no-GIL) build officially supported, but it is still a separate, optional build, and standard CPython keeps the global interpreter lock.
> — [S5](https://www.shoppercove.com/blog/is-python-3-14-free-threaded-by-default) · chars 398–574

### 3. Supported status includes a commitment that the free-threaded build will not be removed without a proper deprecation schedule.

> free-threading is a supported Python build option now and into the future, and that it will not be removed without following a proper deprecation schedule.
> — [S3](https://discuss.python.org/t/pep-779-criteria-for-supported-status-for-free-threaded-python/84319/123?featured_on=talkpython) · chars 4421–4576

### 4. The Steering Council left any transition to free-threading as the default or sole Python build undecided.

> Keep in mind that any decision to transition to Phase III, with free-threading as the default or sole build of Python is still undecided, and dependent on many factors both within CPython itself and the community.
> — [S3](https://discuss.python.org/t/pep-779-criteria-for-supported-status-for-free-threaded-python/84319/123?featured_on=talkpython) · chars 4761–4974

## Contradictions

- S7’s heading “The GIL Is Officially Gone” is misleading if read as applying to Python 3.14 generally. S1 explicitly keeps free-threading optional in Phase II, and S3 says making it the default or sole build remains undecided. (S7, S1, S3)

## Uncertainty

The central answer is clear and supported by both PEP 779 and the Steering Council’s acceptance announcement. No important uncertainty remains about supported status versus optional status in Python 3.14.

## Sources

| ID | Title | URL | Coverage | Captured |
|---|---|---|---|---|
| S1 | PEP 779 – Criteria for supported status for free-threaded Python \| peps.python.org | https://peps.python.org/pep-0779/ | truncated | 2026-11-08T05:06:05.059Z |
| S2 | Python Free-Threaded Mode (No-GIL) Explained | https://pythonresources.com/guides/python-free-threading-explained/ | complete | 2026-11-08T05:06:05.420Z |
| S3 | PEP 779: Criteria for supported status for free-threaded Python - #123 by corona10 - PEPs - Discussions on Python.org | https://discuss.python.org/t/pep-779-criteria-for-supported-status-for-free-threaded-python/84319/123?featured_on=talkpython | complete | 2026-11-08T05:06:05.742Z |
| S4 | Free-Threaded Python Is Now Officially Supported: What PEP 779 Changes and What It Costs – WorthPosting | https://blog.teliaz.com/2026/09/25/free-threaded-python-is-now-officially-supported-what-pep-779-changes-and-what-it-costs/ | truncated | 2026-11-08T05:06:06.395Z |
| S5 | Is Python 3.14 Free-Threaded by Default? GIL Explained — ShopperCove | https://www.shoppercove.com/blog/is-python-3-14-free-threaded-by-default | complete | 2026-11-08T05:06:07.227Z |
| S6 | Free-Threaded Python 3.14 (No-GIL) Explained + Tested | https://pyobfuscate.dev/blog/python-free-threaded-no-gil-3-14 | truncated | 2026-11-08T05:06:07.541Z |
| S7 | Python 3.14 Free-Threading and Experimental JIT: How Python Finally Breaks the GIL Barrier in 2026 - Sean Kim — Arts and | https://blog.imseankim.com/python-3-14-free-threading-jit-compiler-gil-removal-2026/ | truncated | 2026-11-08T05:06:08.694Z |
| S8 | Free-Threaded Python 3.14: Should You Switch? | https://www.buildmvpfast.com/blog/free-threaded-python-3-14-should-you-switch-2026 | failed | 2026-11-08T05:06:13.741Z |

## Failures

- read: https://www.buildmvpfast.com/blog/free-threaded-python-3-14-should-you-switch-2026 → page_http_error

## Limitations

- Exact-quote membership is verified; whether a quote supports its claim is unreviewed.
- Persistence: local SQLite on the gateway host (not hosted).
- local\_planner\_unavailable:invalid\_plan
- fallback\_planner\_unavailable:http\_400
