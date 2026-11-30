# Deploy v0.1.0 through Komodo (side by side, then switch)

Private runbook. Server: Komodo `do-server-josephzulick` (droplet-secured). Live today: v1.0 plain containers
`personal-research-gateway` (127.0.0.1:8788), `research-app`, `camoufox-reader` (8790), `nli-scorer` (8795).
Rollback copies already exist as stopped `keep-*` containers.

| # | Who | Step | Done when |
|---|---|---|---|
| 0 | Joe | Signs in to Komodo once in the built-in browser | Dashboard loads |
| 1 | Claude (Joe's browser) | Stacks → New: name `evidence-search`, server `do-server-josephzulick`, mode UI-defined; paste `evidence-search.compose.yaml`; Environment `SEARXNG_SECRET=[[EVIDENCE_SEARXNG_SECRET]]`; create the secret variable `EVIDENCE_SEARXNG_SECRET` (random 64 hex) | Stack exists, not deployed |
| 2 | Claude (Joe's browser) | Permissions: user `hermes-crawlee` → Write on stack `evidence-search` (nothing else changes) | Hermes's permission check returns Write |
| 3 | Hermes | Confirm from its container inspect: `/home/joe/research-platform/secrets/{provider.env,clients.json,crawl.token,app.token}` exist and the app's client has the job tools plus `search`; fix the compose's app mount if the live app uses another token file | Recorded in STATUS.md |
| 4 | Hermes | Deploy the stack (builds 3 images from the `v0.1.0` tag on the server; ~10 min) | Four containers up in project `evidence-search` |
| 5 | Hermes | Check side by side: `curl -s 127.0.0.1:18788/healthz` → `"version":"0.1.0"`; one `search` and one `read` call with an existing client token; app on 18792 loads | All pass |
| 6 | Hermes | Switch: stop the stack; copy the live state into volume `evidence-search_gateway-state` (`docker run --rm -v /home/joe/research-platform/state:/from:ro -v evidence-search_gateway-state:/to alpine cp -a /from/. /to/`); stop and rename `personal-research-gateway` → `keep-personal-research-gateway-v1.0` and `research-app` → `keep-research-app-v1.0`; change the stack's ports to `127.0.0.1:8788:8788` and the live app port; deploy | Public endpoint `/research/healthz` (via nginx) reports 0.1.0 |
| 7 | Claude | Live checks: healthz 0.1.0, search with device tags, read with citation, app loads | Recorded in STATUS.md |

**Rollback (any step after 6):** stop the stack, start `keep-personal-research-gateway-v1.0` and `keep-research-app-v1.0`
(their names, ports and mounts are unchanged), check `127.0.0.1:8788/healthz` reports the old version.

**Not touched:** SearXNG used by Dify (`docker-searxng-1`), nginx config, the old camoufox-reader and nli-scorer
(left running until v0.1.0 has been live for 7 days; the NLI profile can be added to the stack later).

**For v0.2.0:** change the three build contexts and image tags from `v0.1.0`/`0.1.0` to `v0.2.0`/`0.2.0`, add `yacy` to
the SearXNG `keep_only` only when a YaCy instance is wired in, and redeploy.
