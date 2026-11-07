# Evidence and citation verification

## What gets stored per read

| Field | Meaning |
|---|---|
| `urls.requested`, `urls.final` | What was asked for and where redirects ended. |
| `captured_at`, `renderer` | When the page was read, and by which tier (native / firecrawl / camoufox). |
| `hashes.cleaned_text_sha256` | Hash of the exact text the agent read. |
| WARC/1.1 file | `warcinfo` + `response` (native HTTP) or `resource` (rendered DOM) + `conversion` (cleaned text) + `metadata`, gzip per record, SHA-256 block and payload digests. Readable by standard tools such as `warcio`. |

## Citation rules

The synthesizer must copy each quote character for character: 20–300 characters, with no ellipses. The gateway
locates each quote in the stored text and records its position in four units: UTF-16, code point, UTF-8 byte and
paragraph. That way any client can highlight it.

- A quote that isn't found is rejected.
- A finding with no valid citation is moved to `unsupported`.
- Semantic support is marked `unreviewed` unless a scorer is configured.

## `verify_citation`

| Check | Result |
|---|---|
| Integrity | The cleaned-text hash matches, the WARC digests are valid, and the WARC matches the evidence record. |
| Quote | `present_at_locator`, `moved` (with its new position) or `missing` |
| Drift (with `check_live=true`) | `unchanged`, `changed_quote_present`, `quote_removed`, `extraction_changed`, `page_gone`, `blocked_now`, `unreachable_now`, `not_checked` |
| Support | NLI verdict (entailment / neutral / contradiction with probabilities). An optional local-LLM tie-break runs only for borderline scores. |
| Availability | Whether the passage can still be retrieved live, from the local snapshot, or from a Wayback copy. |

## Wayback (opt-in)

`research_archive` asks the Internet Archive's Save Page Now API to capture the cited URLs. It is off by default
because Wayback copies are public. It has to be enabled on the server (`RESEARCH_WAYBACK=on` plus archive.org keys)
and then requested per report. Daily caps and polling limits apply.

## Signed packages

`src/citations/package.mjs` builds a package from a report, its evidence and its WARC files: a SHA-256 manifest
plus an Ed25519 signature. The offline verifier detects edited, missing and extra files, path escapes and wrong
keys. (Exposing this as `research_export format=package` is the next step. It is waiting on key management for
the deployment.)

```bash
node gateway/bin/verify-package.mjs ./package ./signing-public.pem   # PACKAGE OK / PACKAGE FAILED
```
