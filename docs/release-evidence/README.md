# Release evidence

Every release after 0.21.0 ships with `X.Y.Z.md` in this folder: which milestone it finishes and the live measurement
behind it. `scripts/release-check.mjs` fails, and nothing is tagged, when the file or one of its lines is missing.
Pre-releases (`X.Y.Z-rc.N`) need none: they are how a change gets measured.

```
Milestone: the roadmap milestone this release finishes
Baseline: what was measured before, when, and how (job, query, device, session)
Measured: the same measurement on the pre-release or test stack, with its time
Result: better, same or worse, in one line; a result that isn't better than the baseline is not released
```

A loss is published here like a gain.
