# bench/: comparing research agents on evidence quality

This kit runs the same questions through Evidence Search and through other open-source research agents (GPT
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
