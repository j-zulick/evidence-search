import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { gridText, GRID_HTML, GRID_URI, GRID_MIME } from '../src/device-grid.mjs';
import { createPlatform } from '../src/platform.mjs';

const compare = { status: 'ok', query: 'used trucks | cheap', overlap_top: 0.5,
  conditions: [{ condition: 'desktop/signed_out/any/en', status: 'ok' }, { condition: 'mobile/signed_out/any/en', status: 'not_saved' }],
  pages: [{ url: 'https://www.dealer.example/used/trucks', title: 'A', ranks: [1, 2], in_all: true },
    { url: 'https://b.example.org/', title: 'B', ranks: [null, 1], in_all: false, url_exact: false }] };

test('text grid: one row per page, one column per condition, – for a miss, pipes escaped; null for other answers', () => {
  const t = gridText(compare);
  assert.match(t, /\| Page \| desktop\/signed_out\/any\/en \| mobile\/signed_out\/any\/en \(not saved\) \|/);
  assert.match(t, /\| dealer\.example\/used\/trucks \| 1 \| 2 \|/);
  assert.match(t, /\| b\.example\.org \(shown address\) \| – \| 1 \|/);
  assert.match(t, /used trucks \\\| cheap/);
  assert.match(gridText({ ...compare, query: 'a\\|b' }), /"a\\\\\\\|b"/, 'a backslash before a pipe is escaped too');
  assert.match(t, /1 of 2 pages appear under every condition\. Top-10 overlap: 0\.5\./);
  assert.equal(gridText({ status: 'ok', results: [] }), null);
  assert.equal(gridText({ conditions: [{ condition: 'x' }], pages: [] }), null, 'one condition is not a grid');
  const many = { ...compare, pages: Array.from({ length: 20 }, (_, i) => ({ url: `https://p${i}.example/`, ranks: [i + 1, null] })) };
  assert.match(gridText(many), /5 more pages in the JSON answer\./);
});

test('MCP Apps view: writes result text with textContent only and speaks the ui/ handshake', () => {
  assert.equal(GRID_MIME, 'text/html;profile=mcp-app'); assert.equal(GRID_URI, 'ui://serpvet/device-grid');
  assert.doesNotMatch(GRID_HTML, /innerHTML|insertAdjacentHTML|document\.write|eval\(|<script src|https?:\/\/(?!www\.w3)/);
  assert.match(GRID_HTML, /e\.source !== window\.parent/, 'messages from anything but the host frame are ignored');
  assert.match(GRID_HTML, /ui\/initialize/); assert.match(GRID_HTML, /ui\/notifications\/initialized/); assert.match(GRID_HTML, /tool-result/);
});

test('MCP: serp links the view through _meta.ui.resourceUri and the resource is listed only with serp', async () => {
  const fakeSearch = { status: () => ({}), close() {}, search: async () => ({ status: 'ok', results: [] }) };
  const env = { RESEARCH_STATE_DIR: mkdtempSync(join(tmpdir(), 'grid-')), RESEARCH_CAMOUFOX_ENABLED: 'false', RESEARCH_PLANNER_ENABLED: 'false', RESEARCH_GOOGLE_DIRECT_ENABLED: 'false', RESEARCH_BYPARR_ENABLED: 'false' };
  const p = createPlatform(env, { searchService: fakeSearch });
  const server = p.mcp('c1');
  const serp = server._registeredTools.serp;
  assert.ok(serp, 'serp is registered');
  assert.deepEqual(serp._meta, { ui: { resourceUri: GRID_URI } });
  const res = Object.values(server._registeredResources || {}).find(r => r.name === 'device-grid' || r.metadata?.mimeType === GRID_MIME) || server._registeredResources?.[GRID_URI];
  assert.ok(res, 'the device-grid resource is registered');
  const other = p.mcp('c2', ['research_status']);
  assert.equal(Object.keys(other._registeredResources || {}).length, 0, 'no serp, no view');
  p.close();
});

test('option B link: RESEARCH_APP_URL (https, or localhost) gives compare answers a grid_url that reopens the comparison', async () => {
  const { appUrlFromEnv, gridUrl } = await import('../src/device-grid.mjs');
  assert.equal(appUrlFromEnv({}), null);
  assert.equal(appUrlFromEnv({ RESEARCH_APP_URL: 'https://app.example.com/' }), 'https://app.example.com');
  assert.equal(appUrlFromEnv({ RESEARCH_APP_URL: 'http://localhost:8792' }), 'http://localhost:8792');
  assert.throws(() => appUrlFromEnv({ RESEARCH_APP_URL: 'http://app.example.com' }), /invalid_app_url/);
  assert.throws(() => appUrlFromEnv({ RESEARCH_APP_URL: 'not a url' }), /invalid_app_url/);
  assert.equal(gridUrl('https://app.example.com', { query: 'used trucks', devices: ['desktop', 'mobile'], sessions: ['signed_out'], location: 'Pittsburgh, PA', language: 'en' }),
    'https://app.example.com/grid?q=used+trucks&devices=desktop%2Cmobile&sessions=signed_out&location=Pittsburgh%2C+PA');
  assert.equal(gridUrl(null, { query: 'q' }), null);
  assert.match(gridText({ ...compare, grid_url: 'https://app.example.com/grid?q=x' }), /Open this grid in the SerpVet app: https:\/\/app\.example\.com\/grid\?q=x/);
  const { createSimpleTools, simpleSchemas } = await import('../src/simple-tools.mjs');
  const store = { compare: (id, { query, conditions }) => ({ status: 'ok', query, conditions: conditions.map(c => ({ condition: `${c.device}/${c.session}`, status: 'ok' })), pages: [], overlap_top: null, notes: [] }) };
  const mk = appUrl => createSimpleTools({ call: async () => ({}), store: () => store, appUrl });
  const { z } = await import('zod');
  const args = simpleSchemas(z).serp.parse({ action: 'compare', query: 'used trucks', devices: ['desktop', 'mobile'] });
  const withUrl = await mk('https://app.example.com').handle('c1', 'serp', args);
  assert.equal(withUrl.grid_url, 'https://app.example.com/grid?q=used+trucks&devices=desktop%2Cmobile&sessions=signed_out');
  const without = await mk(null).handle('c1', 'serp', args);
  assert.equal(without.grid_url, undefined);
});
