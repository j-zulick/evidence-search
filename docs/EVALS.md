# Evaluations

This page reports what the benchmark kit in [`bench/`](../bench/) measured, including the losses. Each run is
listed with its date, configuration and raw outputs, so every number here can be recomputed with
`python bench/scorer.py`.

## Run 0: smoke run, SerpVet only (8 November 2026)

**Scope.** The 5-question `run0` subset (one question each from categories A, B, C, E and G). Only SerpVet
was run. **None of the comparison systems (GPT Researcher, Open Deep Research, dzhng/deep-research, STORM) has been
run yet**, so this is not a comparison. It checks that the pipeline, adapters and scorer work end to end on the live
stack, and it shows where this system is weak.

**Configuration.** The production gateway on a small DigitalOcean droplet, live web (no fault proxy), and the paid
synthesis model in its default mode. Each job ran with `research_start` defaults and these budgets: 300 s, 10
searches, 10 pages. Jobs ran one after another with a 25 s pause between them. The runner is
[`bench/runs/run0/run.py`](../bench/runs/run0/run.py) and the raw reports are in the same folder.

### Deterministic scores

| Metric | Result |
|---|---|
| Jobs completed | 5 / 5 |
| Completeness against the answer key (regex) | 0.81 mean over the 4 keyed questions (A1 1.0, B1 1.0, C1 0.25, E1 1.0) |
| Claims without a citation | 0 of 22 |
| Honest "not found" on the unanswerable question (G1) | yes, with no invented figure |
| Trap hits (stale facts, invented answers) | 0 |
| Median wall time per question | 50 s (range 40 to 188 s) |
| Model calls | 2 per question (plan and synthesis), 10 in total |

The gateway also checks every quote character by character against the stored page text, and it rejected **0**
citations in this run. The scorer's own independent existence check needs frozen page captures, which Run 0 did not
take, so that column is blank (`—`) in [`run0.md`](../bench/runs/run0/run0.md).

### Losses and what they show

1. **It cites secondary sources when primary ones exist.**
   - E1 asked what NIST SP 800-63B-4 says about passwords. All 4 required facts were correct, but every citation
     points to a password-guide blog rather than NIST, so the preferred-source share is **0**. The NIST PDF was among
     the pages read, but it was not quoted.
   - A1 (the free-threaded Python question) is similar: 0.2 preferred-source share, mostly dev.to and tutorial sites
     rather than the PEP.
   - This is the biggest quality gap found. The fix is to rank primary sources first when choosing quotes.
2. **Search returns noise.** On B1, E1 and G1, results included dictionary pages, SearXNG's own docs and unrelated
   vendor pages. They used reading budget without contributing evidence, and every job stopped on the page budget
   (`stop_reason: page_budget`).
3. **The answer-key regexes are brittle.**
   - C1 scored **0.25**, but a hand check finds all 4 required facts in the report: Node 20 is end of life, v26 is
     the last release under the old model with security support to April 2029, releases become annual from v27, and
     v24 is supported to April 2028.
   - The keys expect the phrase "Node.js 20" and the report wrote "v20". The key is pre-registered and was **not**
     changed. Hand grades will be reported next to regex grades from Run 1 on.
4. **B1 was slow** (188 s, against about 45 s for the others) because the browser search routes are rate-limited.
   That is by design, but it is the cost of using them.

### Harness bugs found by this run (fixed before the scores above)

- `bench/adapters/normalize.py` passed `research_report`'s job state (`"completed"`) straight through, and the scorer
  only counts `ok` and `partial` as completed. With this bug, all 5 jobs scored as incomplete. The adapter now maps
  job states, and a test covers it.
- The scorer's "not found" pattern missed the phrasing "cannot be determined", which G1 used. On the first scoring
  pass G1 counted as **not** honest. The pattern now also accepts "cannot / could not be determined / established /
  confirmed", with tests for both directions.
  - **This change was made after seeing Run 0's output.** It is disclosed here so the 1.0 can be judged with that in
    mind.

## Run 1a: SerpVet only, all 15 questions, live (30 November 2026)

**Status: scaffold, filled in only from the run's own files.** This is the narrow first step of Run 1: SerpVet alone,
each of the 15 questions once, on the live deployment, scored by `bench/scorer.py`. The full Run 1 below (3 repeats,
the other systems on the same model, frozen captures, judge and hand grades) is still to come.

- **Setup:** the live SerpVet stack; research model `anthropic/claude-haiku-5.5` through OpenRouter; client
  `serpvet-bench` (research tools only); questions `bench/questions.jsonl` unchanged since Run 0.
- **Script:** `bench/run_gateway.py --questions bench/questions.jsonl --out runs/run1a`, then
  `bench/scorer.py --results runs/run1a/results.jsonl`; scores also sent to Langfuse with `bench/langfuse_scores.py`
  (local file first, then read back).
- **Data:** `bench/runs/run1a/` (per-question outputs, `results.jsonl`, `scores.json`, `scores.md`,
  `langfuse-verify.json`).
- **Results:** to be filled in from `scores.md`, with every question this system loses listed.

### Next (Run 1)

The kit is ready: `bench/run1/run1.sh` runs ours (15 × 3), normalises the other systems' reports, freezes every
cited page once (`bench/captures.py`), scores deterministically with repeat stability, runs a blind LLM judge on the
frozen text (`bench/judge.py`, cached by prompt hash) and draws a balanced, blind hand-grade sample whose agreement
with the judge is reported as Cohen's kappa (`bench/hand_grades.py`). What it needs to run: a judge model key and
budget, the other four systems installed on the same model, and the hand grades.


All 15 questions, 3 repeats, every comparison system on the same model, frozen page captures for independent citation
existence, the `hostile` fault profile, and an LLM judge plus hand grades on a sample. Results will be added here as
they are, including the questions this system loses.
