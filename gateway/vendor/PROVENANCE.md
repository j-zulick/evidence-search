# Existing companion source

The page-analysis/src files were copied unchanged on October 27, 2026 from the author's earlier page-analysis-mcp project (same author, same license as this repository). The gateway imports the reader, store, provider, schemas and service directly. The copied server.js is retained for provenance but is not the gateway entry point.

Pinned package dependencies and pnpm lockfile were copied from that project. Existing installed dependencies were copied for offline packaging; no startup package download is required. No provider.env, SQLite state, cached page, token, browser cookie or original project output was copied into this source release.

The original implementation's historical 36-test result and real-provider verification remain source records, not new test results of this integration. Gateway behavior has its own tests under test/. Changes to the copied companion should receive separate review and relevant companion regression tests before deployment.
