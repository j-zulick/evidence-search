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

`research_export format=package` returns one `.tar` (base64 over the API; a download in the web app):

| File | |
|---|---|
| `report.json`, `report.md` | the report (JSON carries `report_sha256`) |
| `evidence/S<n>.json` | each source's evidence record: URLs, capture time, renderer, SHA-256 of the exact text read |
| `warc/S<n>.warc.gz` | the WARC/1.1 capture of that text |
| `signer.pub.pem`, `README.txt` | the signer's public key and verification instructions |
| `MANIFEST.json`, `MANIFEST.sig` | SHA-256 and size of every file, signed with Ed25519 |

The server needs `RESEARCH_SIGNING_KEY_FILE` (an Ed25519 PKCS#8 PEM; `openssl genpkey -algorithm ed25519`). Without
it the export is refused with `signing_not_configured`; there are no unsigned packages.

```bash
node gateway/bin/verify-package.mjs report.tar publisher.pub.pem   # PACKAGE OK / PACKAGE FAILED
tar -xf report.tar                                                 # it is a plain ustar archive
```

The verifier checks the signature, every hash, missing and unlisted files, and every WARC's digests. Without a key
argument it uses the package's own key, which proves integrity but not identity, so it prints the key fingerprint to
compare with the publisher's.
