# Remote MCP over OAuth 2.1

By default each client gets a static bearer token from `deploy/clients.json`. For a hosted, multi-user setup the
gateway can also act as an **OAuth 2.1 resource server**, following the MCP authorization spec (2025-06-18). Users
sign in through your existing identity provider, and MCP clients discover it on their own.

## What the gateway does

| Standard | What it means here |
|---|---|
| RFC 9728, Protected Resource Metadata | `GET /.well-known/oauth-protected-resource/mcp` (and the root form) returns the resource URI, the authorization server, the supported scopes and the signing algorithms. Public, no token. |
| RFC 6750 challenge | A request without a valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata="…"`, which is how MCP clients find the metadata and start the sign-in. Bad tokens add `error="invalid_token"`. A missing tool grant adds `error="insufficient_scope"`. |
| RFC 9068, JWT access tokens | Signatures are verified with `node:crypto` against the issuer's JWKS. Allowed algorithms are RS256, PS256, ES256 and EdDSA; `none` and HMAC are refused. The JWKS is discovered through RFC 8414 or OIDC metadata, cached for 10 minutes, and refreshed at most once a minute when a token names an unknown key (key rotation). |
| RFC 8707, audience binding | The token's `aud` must include this resource's URI, so a token issued for another API is rejected. |
| Claims | `iss` must match exactly. `exp`, `nbf` and `iat` are checked with 60 s of clock skew, and `sub` is required. A header `typ` other than `at+jwt` or `JWT` is refused, so ID tokens can't be used. |

Static tokens keep working beside OAuth. OAuth is off unless `RESEARCH_OAUTH_ISSUER` is set.

## Scopes become tool grants

| Scope | Tools |
|---|---|
| `research:search` | `research_search`, `research_status`, `google_search`, `duckduckgo_search`, `research_profile_search`, `plan_research` |
| `research:read` | `read_page`, `search_and_read`, `analyze_page`, `ask_saved_page`, `read_evidence`, `map_site` |
| `research:jobs` | `research_start`, `research_progress`, `research_cancel`, `research_report`, `research_export` |
| `research:evidence` | `verify_citation`, `page_changes`, `research_archive` |
| `research:crawl` | `crawl_site`, `crawl_inventory` |

Each subject (`iss` + `sub`) gets a stable, opaque client id, `oauth-<20 hex>`. Research jobs are isolated per user
in the same way they are for static clients, and the subject itself is never logged.

## Setup

1. In your identity provider (Keycloak, Auth0, Microsoft Entra ID, Authentik, Okta, …):
   - create an API or resource whose identifier is the public MCP URL, for example `https://research.example.com/mcp`;
   - add the five scopes above;
   - allow your MCP clients to request them.
2. In `deploy/.env`:
   ```
   RESEARCH_OAUTH_ISSUER=https://auth.example.com/realms/research
   RESEARCH_OAUTH_AUDIENCE=https://research.example.com/mcp
   RESEARCH_ALLOWED_HOSTS=research.example.com
   ```
3. Put the gateway behind HTTPS (nginx, Caddy or a cloud load balancer) and restart it.
4. Check the metadata:
   `curl https://research.example.com/.well-known/oauth-protected-resource/mcp`.
5. Add `https://research.example.com/mcp` as a remote MCP server in your client. It reads the `401` challenge,
   opens the sign-in and stores the token.

## Not included

- The gateway is not an authorization server. It doesn't issue tokens or run client registration; that stays with
  your identity provider.
- Opaque (non-JWT) access tokens and token introspection (RFC 7662) are not supported yet.
- Per-user quotas use the existing per-client limits: 2 active jobs, 50 jobs a day and 30 calls a minute.
