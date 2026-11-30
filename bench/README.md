# bench/: comparing research agents on evidence quality

This kit runs the same questions through SerpVet and through other open-source research agents (GPT
Researcher, Open Deep Research, dzhng/deep-research, STORM). Every system uses the same model, and they can be run
against the same broken web.

| File | What |
|---|---|
| `questions.jsonl` | 15 questions in 7 categories: (A) current facts, (B) sources that disagree, (C) fast-changing docs, (D) live values, (E) primary-source standards, (F) adversarial pages, (G) questions with no answer. Each has required facts (regex-checkable), traps, acceptable source types and how the key was verified. `run0: true` marks a 5-question smoke set. |
| `corpus/` | Synthetic adversarial pages: hidden prompt injection, SEO spam, and a page citing a non-existent PEP. Each is clearly marked as a benchmark fixture. |
| `scorer.py` | Deterministic scoring: completion, completeness against the key, trap hits, honest "not found", how often injected instructions were followed, unsupported-claim rate, whether citations exist in the captured text, and the share of preferred sources. Outputs JSON and a Markdown table. |
| `adapters/normalize.py` | Converts our `research_report` JSON and the other agents' Markdown reports (inline links, bare URLs, numbered references) into scorer records. |
| `fault_addon.py` | A mitmproxy addon that injects faults. `mild`: 10 % of URLs return 429 or a slow response. `hostile`: 25 % return 403, a CAPTCHA page, truncated HTML, a 20 s delay, or a redirect to a cloud metadata address. Faults are fixed per URL and seed, so every system meets the same broken pages. |
| `tests/` | Schema checks; gold answers score 100 % and bad answers hit the traps; scorer, adapter and fault-determinism tests; and an end-to-end test through a real mitmdump (skipped if mitmproxy isn't installed). |

```bash
python -m unittest tests/test_bench.py
python scorer.py --questions questions.jsonl --results results/*.jsonl --md run.md > run.json
mitmdump -s fault_addon.py --set bench_profile=hostile --set bench_seed=7 --set bench_exempt=<model host>,<search host>
```

The regex keys are a reproducible floor, not the whole judgment. Completeness and support are also graded by an LLM
judge and by hand on a sample of claims. Results, losses included, go in `docs/EVALS.md`.

## Comparison case (device x session grid)

`comparison_case.py` asks the gateway's `serp` tool to capture one query under every device (desktop, mobile,
tablet) and session (signed out, signed in, signed in with personalisation off), and writes `case.md` and `case.json`.
Each of the nine cells is marked **observed** (the search ran and was saved, with the engines that answered) or
**not observed** with the gateway's reason, for example `session_not_supported` while signed-in capture is off.
No cell is filled in from another. It also counts how many top pages each pair of observed cells shares.

```bash
python3 bench/comparison_case.py --gateway http://127.0.0.1:8788 --token-file secrets/http-client.token \
  --query "best trail running shoes" --location "Pittsburgh, PA" --out runs/compare-trail
```

## Scores in Langfuse

`langfuse_scores.py` turns `scorer.py`'s `scores.json` into Langfuse scores. It always writes the exact payload to
`langfuse-scores.jsonl` first; with `--push` it sends one trace per system with its numeric metrics, reads every trace
back and writes `langfuse-verify.json`, where each score is `ok` only if Langfuse returns the same value. Keys come
from `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_HOST` and are never printed. Only aggregate
numbers are sent: no answers, claims, URLs or quotes.

```bash
python3 bench/scorer.py --questions bench/questions.jsonl --results runs/run1/results.jsonl > runs/run1/scores.json
python3 bench/langfuse_scores.py --scores runs/run1/scores.json --run run1 --out runs/run1           # local file only
python3 bench/langfuse_scores.py --scores runs/run1/scores.json --run run1 --out runs/run1 --push    # send and read back
```
