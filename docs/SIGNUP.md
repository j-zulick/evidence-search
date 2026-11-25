# Self-service sign-up (v1.6)

Hosted deployments can let people create their own gateway token. Off by default.

| `RESEARCH_SIGNUP` | Who can sign up | Tools |
|---|---|---|
| `off` (default) | nobody; `POST /v1/signup` does not exist | — |
| `invite` | anyone with a valid invite code | the invite's preset (any preset) |
| `open` | anyone | `simple` or `search` only; open sign-up can never grant research jobs or all tools |

```bash
# invite mode: create an invite (the code is printed once and stored hashed)
node gateway/bin/clients.mjs invite --preset research --per-day 200 --uses 5 --days 14

# a user signs up
curl -s https://research.example.com/v1/signup -H 'content-type: application/json' \
  -d '{"name":"alice","invite":"<code>"}'
# → 201 {"client_id":"u-alice","token":"…","tools":[…],"limits":{"per_day":200}}   (token shown once)

# the user can delete their own client
curl -s -X POST https://research.example.com/v1/signup/revoke -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{}'
```

- The token works at once, no restart. Signed-up clients are kept in `<state>/signup-clients.json` (same format as
  `clients.json`, tokens stored as SHA-256 only). The service never writes the operator's `clients.json`.
- Manage them with the usual tool: `node gateway/bin/clients.mjs --file state/signup-clients.json list|limits|revoke`.
  Changes made this way apply after a restart; sign-ups and self-revokes apply at once.
- Ids are `u-<name>` (3–40 of `a-z 0-9 _ -`), so a sign-up can never take an operator's id.
- Limits: 5 sign-ups per IP per hour (`RESEARCH_TRUST_PROXY=true` behind nginx so `X-Real-IP` is used),
  `RESEARCH_SIGNUP_MAX` clients (default 100; 500 in total with operator clients), `RESEARCH_SIGNUP_PER_DAY` calls a
  day per client unless the invite says otherwise. Every call still goes through the per-client quotas.

| Variable | Default |
|---|---|
| `RESEARCH_SIGNUP` | `off` |
| `RESEARCH_SIGNUP_PRESET` | `simple` |
| `RESEARCH_SIGNUP_PER_DAY` | `100` |
| `RESEARCH_SIGNUP_MAX` | `100` |
| `RESEARCH_SIGNUP_CLIENTS_FILE` | `<state>/signup-clients.json` |
| `RESEARCH_SIGNUP_INVITES_FILE` | `<state>/signup-invites.json` |
| `RESEARCH_TRUST_PROXY` | `false` |
