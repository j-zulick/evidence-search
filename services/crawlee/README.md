# crawlee: site and inventory crawler

A fast, no-AI, multi-page crawler beside the reading ladder (native fetch → Firecrawl → Camoufox). It backs the
gateway's `crawl_site` and `crawl_inventory` tools. Built on [Crawlee](https://crawlee.dev)'s `CheerioCrawler`, with
a fresh in-memory queue per crawl: no disk state and nothing shared between requests.

## API

`POST /v1/crawl` with `Authorization: Bearer <token>`; `GET /healthz` is the only open route.

| Field | Default | Notes |
|---|---|---|
| `start_urls` | required | 1–10 URLs; crawling stays on these hostnames |
| `mode` | `crawl` | `page` (start URLs only), `crawl` (follow links), `sitemap` (reads `/sitemap.xml`, incl. indexes) |
| `profile` | `generic` | `generic` or `vehicle` |
| `include_patterns` / `exclude_patterns` | none | globs; `*` = one path segment, `**` = any |
| `selectors` | none | named CSS selectors (extra fields, or overrides for vehicle fields) |
| `max_pages` / `max_depth` / `concurrency` | 50 / 2 / 3 | capped at 300 / 3 / 5 |

Errors: `400 {error:'url_refused', reason}` for blocked targets, `401` for a bad token, `429` when busy.

## Extraction

`vehicle`: JSON-LD → microdata → CSS selectors and labelled text. Each record carries `extractor` (which layer
produced each field), `missing_required`, `vin_checksum_valid`, and duplicates merged by VIN.
`generic`: title, description, published date, author, schema.org types, product (price, currency, availability),
requested CSS fields and bounded main text.

## Safety

- Token from an owner-only file, constant-time comparison.
- SSRF guard on every start, followed and post-redirect URL: http(s) only, ports 80/443, no credentials in URLs,
  DNS-resolved private, loopback, link-local, CGNAT, metadata and ULA addresses refused.
- robots.txt respected; disallowed pages are listed under `refused`.
- Container: read-only root, tmpfs `/tmp`, all capabilities dropped, no-new-privileges, 768 MB / 1 CPU / 256 pids.
- The token file must be readable by the container's `node` user (uid 1000).

## Tests

```
npm ci && npm test      # 12 tests, offline
```

The fixture is a fictional dealer site ("Ridgeline Motors") with JSON-LD, microdata and plain-HTML listings, a sold
car, a call-for-price car, a missing VIN, a duplicate listing, a robots-disallowed page and an off-site link. Field
accuracy: **108 / 108**. `test/gateway-tools.test.mjs` runs the gateway's client (`gateway/src/crawl-tools.mjs`)
against a real instance of this service.

## Limits

Static HTML only. Pages rendered by JavaScript are not seen; use `read_page` with `render=true` for those. Records
are returned to the caller and are not yet written to the evidence store.

Third-party licences: see [NOTICES.md](NOTICES.md).
