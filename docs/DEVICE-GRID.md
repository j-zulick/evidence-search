# The device grid

One query, saved under several conditions (device, session, location, language), shown as a table: one row per page,
one column per condition, each cell the page's rank there ("–" when the page wasn't in that list). It answers "does
this page rank the same on mobile, signed in, or for a searcher in another city?" at a glance.

The data comes from `serp action=compare`, which reads **saved** searches only. Showing a grid never searches Google;
capture first (`serp action=capture` with the devices and sessions you want), then compare.

There are three ways to show it. All three read the same compare answer.

| Option | Where it shows | Status |
|---|---|---|
| **B. Web app page** | `/grid` on the SerpVet web app; compare answers carry a `grid_url` link to it | Built, the main view |
| **A. In-chat view (MCP Apps)** | Inside chat clients that support the MCP Apps extension | Built; clients without MCP Apps ignore it |
| **C. Text table** | Every compare answer, in any MCP or HTTP client | Built; also A's fallback |

## B. The web app page (`/grid`)

**What you get.** `https://<app>/grid?q=<query>&devices=desktop,mobile,tablet&sessions=signed_out` shows the table with
the query and conditions in a form, so a reader can change them and reload. Pages present under every condition are
bold; ranks 1 to 3 are shaded; titles show on hover; each page links to itself.

**How it works.**
- `app/public/grid.html` and `app/public/grid.js`: the page. The script reads the query string, calls `/api/grid` with
  the app's CSRF header and draws the table with `textContent` only (titles come from Google, so nothing is parsed as
  HTML). Same strict CSP as the rest of the app (`script-src 'self'`, no inline script).
- `app/grid.mjs`: two plain functions. `gridArgs(params)` validates the query string into `serp` compare arguments:
  query of 2 to 300 characters, known devices and sessions, 2 to 6 conditions, optional location and language.
  `gridView(answer)` keeps only what the page shows.
- `app/server.mjs`, route `GET /api/grid`: CSRF check, `gridArgs`, the per-user search limit, then
  `serp` compare through the gateway with the app's own token. The browser never sees the gateway token.
- The gateway adds `grid_url` to compare answers (and to multi-condition captures) when `RESEARCH_APP_URL` is set to
  the app's public address, including any path prefix the app is served under (https, or `http://localhost` for local
  use). The page uses relative paths, so it works under a prefix such as `/app`. The text table ends with the same link.

**Setup.** Set `RESEARCH_APP_URL` in the gateway's environment (Komodo stack Environment, or `deploy/.env`). The app's
gateway client needs the `serp` tool, which it already has for the AI Overview audit page.

### Moving B to a Vercel app

The page is static and the handler has no server state, so it moves without changes to its logic:
1. Copy `app/public/grid.html`, `grid.js`, `app.css` and `favicon.svg` into the Vercel project's `public/`.
2. Add `api/grid.js` (a Node function) that imports `gridArgs` and `gridView` from a copy of `app/grid.mjs`, checks the
   `x-requested-with: serpvet` header, and calls the gateway's `POST /v1/call` with
   `{ "tool": "serp", "arguments": <gridArgs result> }` and `Authorization: Bearer $SERPVET_GATEWAY_TOKEN`.
   Return `gridView(answer)` with the same status codes as the app (400 invalid, 403 CSRF, 405 method).
3. Store `SERPVET_GATEWAY_URL` and `SERPVET_GATEWAY_TOKEN` as Vercel environment variables (encrypted); never in the
   repo. Create a dedicated gateway client for the Vercel app (`gateway/bin/clients.mjs`) granted only `serp`, so its
   token can't start research jobs or crawls.
4. Carry the app's security headers in `vercel.json` (`Content-Security-Policy`, `X-Content-Type-Options`,
   `Referrer-Policy`, `frame-ancestors 'none'`), and add a per-user limit (Vercel's own rate limiting or the gateway's
   per-client quota) in place of the app's `UserLimits`.
5. Point `RESEARCH_APP_URL` at the Vercel address so `grid_url` links open there.

The gateway's `/v1/call` must be reachable from Vercel over https (the same `RESEARCH_ALLOWED_HOSTS` and TLS setup as
any remote client; see docs/DEPLOY.md).

## A. The in-chat view (MCP Apps)

**What you get.** In chat clients that support the MCP Apps extension, a `serp` compare answer can show the grid as an
interactive view under the answer instead of text.

**How it works.** `gateway/src/device-grid.mjs` holds `GRID_HTML`, a self-contained page registered as the MCP resource
`ui://serpvet/device-grid` with MIME type `text/html;profile=mcp-app`. The `serp` tool points at it through
`_meta.ui.resourceUri`. The host loads the view in a sandboxed frame; the view sends `ui/initialize`, then draws the
table when the host delivers the tool result. It accepts messages only from its host frame, writes text with
`textContent` only and loads nothing from outside.

**To turn it off:** remove the `_meta` on the `serp` tool and the `registerResource` call in `gateway/src/platform.mjs`.
The text table stays.

## C. The text table

**What you get.** Every compare answer ends with a markdown table (best-ranked 15 pages), the count of pages present
under every condition, the top-10 overlap and, when `RESEARCH_APP_URL` is set, the link to option B.

**How it works.** `gridText(answer)` in `gateway/src/device-grid.mjs`, added as a second text item after the JSON in
the MCP answer. Backslashes and pipes in titles are escaped so a title can't break the table.

**To change it:** edit `gridText`; its tests are in `gateway/test/device-grid.test.mjs`.
