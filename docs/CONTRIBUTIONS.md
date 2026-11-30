# Contributions and AI assistance

## Who did what

**Joseph Zulick** owns this project end to end:

- the problem, scope and priorities of every release;
- the architecture and the design decisions recorded in [ARCHITECTURE.md](ARCHITECTURE.md#design-decisions);
- running the stack in production on his own servers, including the incidents and fixes described in the
  [case study](CASE-STUDY.md);
- the acceptance criteria for each release, and the review and approval of every change before it is merged,
  published or deployed.

## How AI was used

Much of the code, tests and documentation was drafted with an AI coding assistant (Anthropic's Claude), working
from Joseph's specifications and under his review. Commits made this way carry a `Co-Authored-By:` trailer, so the
history shows exactly which changes had AI assistance.

The same rules apply to every change, whoever or whatever wrote it:

- it is covered by tests that run in CI, and a release is tagged only when the suite passes with nothing failing or
  skipped (`node scripts/release-check.mjs --run-tests`);
- claims in the README and docs match what the code and tests show, and measured losses and limits are published
  alongside the wins;
- test fixtures are synthetic or public, and no private hosts, paths or credentials are committed (CI runs gitleaks,
  and the release check scans every tracked file).

## Third-party work

Services the stack talks to (SearXNG, Firecrawl, Camoufox, llama.cpp and the NLI model) are separate projects under
their own licenses. See [NOTICE](../NOTICE).
