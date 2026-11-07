# Security

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security tab) rather than in a
public issue.

In scope: authentication and tool-grant bypass, SSRF (including via redirects, browser sub-resources, DNS
rebinding, IPv6 forms), prompt injection that causes tool calls or fetches, secret or page-text leakage into logs
or traces, and integrity bypass of evidence, WARC or signed packages.

Design notes are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#security-model). Tokens are stored only as SHA-256
hashes. Never commit `deploy/.env`, `deploy/clients.json` or signing keys (they are in `.gitignore`), and CI runs
gitleaks on every push.
