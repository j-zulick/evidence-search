# Deploying a release

Every tag from v1.0.0 on publishes ready-built images to GHCR, one per service, so a deploy pulls them instead of
building:

| Image | Platforms |
|---|---|
| `ghcr.io/j-zulick/evidence-search-gateway` | amd64, arm64 |
| `ghcr.io/j-zulick/evidence-search-app` | amd64, arm64 |
| `ghcr.io/j-zulick/evidence-search-crawlee` | amd64, arm64 |
| `ghcr.io/j-zulick/evidence-search-nli-scorer` | amd64 |
| `ghcr.io/j-zulick/evidence-search-camoufox-reader` | amd64 |

Each image carries an SPDX SBOM and SLSA provenance (BuildKit `mode=max`). Once the repository is public, it also
gets a GitHub artifact attestation (`gh attestation verify oci://… --owner j-zulick`).

## First install

```bash
git clone https://github.com/j-zulick/evidence-search && cd evidence-search
bash scripts/setup.sh you                        # .env, clients.json, app and crawl tokens
echo "EVIDENCE_VERSION=1.0.0" >> deploy/.env     # use released images
docker login ghcr.io                             # only while the packages are private (token with read:packages)
cd deploy && docker compose pull && docker compose up -d --no-build
```

Optional profiles can be added to both commands:

| Profile | Adds |
|---|---|
| `--profile local-llm` | llama.cpp |
| `--profile crawl` | Crawlee crawler; also set `CRAWLEE_URL=http://crawlee:8794` |
| `--profile observability` | Jaeger; also set `RESEARCH_OTLP_ENDPOINT=http://jaeger:4318` |

## Upgrade and rollback

```bash
sed -i 's/^EVIDENCE_VERSION=.*/EVIDENCE_VERSION=1.1.0/' deploy/.env
cd deploy && docker compose pull && docker compose up -d --no-build      # upgrade
sed -i 's/^EVIDENCE_VERSION=.*/EVIDENCE_VERSION=1.0.0/' deploy/.env && docker compose up -d --no-build   # roll back
```

State lives in the `gateway-state` volume: jobs.db, evidence and WARC files. It is untouched by image changes.
Back it up with `ops/backup-research-state.sh`.

## Publishing a release

The stacked release PRs are merged and released in order by one script. It defaults to a read-only check:

```bash
bash scripts/release-train.sh          # check: PR states, CI per commit, notes, existing releases
bash scripts/release-train.sh --go     # merge each PR into main, then tag and release it with its CHANGELOG notes
bash scripts/release-train.sh --go --through v0.4.0   # stop after one version, to ship releases one at a time
```

The script can be re-run: merged PRs and existing releases are skipped, and it stops at the first problem (failed
CI, a PR that can't be merged). It never deletes branches and doesn't change repository visibility. The v1.0.0 tag
starts the `release` workflow, which builds and pushes the images above.
