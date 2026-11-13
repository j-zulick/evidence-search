# Example: a real research job, end to end

**Question:** *What did PEP 779 change about free-threaded (no-GIL) Python in Python 3.14, and is the GIL-free build still optional?*

This job ran on the live deployment on 8 Nov 2026. It took **32 s** and made 1 search, 8 page reads and 1 model call.

| File | What it is |
|---|---|
| [`report.md`](report.md) | The report as exported by `research_export format=markdown` |
| [`report.json`](report.json) | The deterministic JSON export, with `report_sha256`, every source's `cleaned_utf8_sha256` and `warc_sha256` |
| [`verify-S1-live.json`](verify-S1-live.json) | `verify_citation` with `check_live=true` for one citation, 2 minutes after capture |
| [`warc/S1.warc.gz`](warc/S1.warc.gz) | The WARC/1.1 capture of the PEP itself (public domain). Captures of the other sources stay on the server and aren't redistributed here. |

## What to look at

- **Every finding cites exact quotes.** Each quote was found character for character in the stored text. None were
  rejected and no finding was left `unsupported`.
- **Bad sources are called out.** One source's headline, "The GIL Is Officially Gone", is listed under
  *Contradictions* against the PEP and the Steering Council announcement.
- **The citation still holds.** `verify_citation` found the capture intact (hash and WARC digests valid), the quote
  at its saved position (`present_at_locator`), and the live page `unchanged`.
- **The support score is honest.** For finding 2, the NLI scorer returned `unsupported` (0.22). The claim adds a
  second fact ("the standard build retains the GIL") that this one quote doesn't state; the finding's second quote
  covers it. This is why NLI is shown as a signal per citation and never used as a verdict
  ([design decision 3](../../DESIGN-DECISIONS.md#3-mechanical-checks-first-models-second)).

## Check it yourself, offline

```bash
node gateway/bin/verify-warc.mjs docs/examples/pep-779/warc/S1.warc.gz \
  --sha256 8129a9a52dff10dd00fc23ddc4415712e89f740a20663cb7d4890348328e1bba \
  --quote "Phase II would make the free-threaded build officially supported but still optional, and phase III would make the free-threaded build the default."
# digests: all valid · text sha256 matches · quote found at UTF-16 offset 1543 · WARC OK
sha256sum docs/examples/pep-779/warc/S1.warc.gz   # = sources[S1].warc_sha256 in report.json
```

Change one character of the quote and the check fails.
