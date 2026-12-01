import test from 'node:test'; import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { gridArgs, gridView } from '../grid.mjs';

const P = s => new URLSearchParams(s);
test('gridArgs: query, device and session lists, 2 to 6 conditions, optional location and language', () => {
  assert.deepEqual(gridArgs(P('q=used+trucks')), { action: 'compare', query: 'used trucks', devices: ['desktop', 'mobile', 'tablet'], sessions: ['signed_out'] });
  assert.deepEqual(gridArgs(P('q=ab&devices=desktop&sessions=signed_out,signed_in&location=Pittsburgh,+PA&language=de')),
    { action: 'compare', query: 'ab', devices: ['desktop'], sessions: ['signed_out', 'signed_in'], location: 'Pittsburgh, PA', language: 'de' });
  for (const bad of ['', 'q=a', 'q=ab&devices=desktop', 'q=ab&devices=phone,desktop', 'q=ab&sessions=root', 'q=ab&language=deu', 'q=ab&location=x', `q=${'x'.repeat(301)}`,
    'q=ab&devices=desktop,mobile,tablet&sessions=signed_out,signed_in,signed_in_unpersonalized']) assert.equal(gridArgs(P(bad)), null, bad);
});

test('gridView keeps what the page shows and drops the rest', () => {
  const v = gridView({ status: 'ok', query: 'q', overlap_top: 0.4, notes: ['n'], captured: [{ x: 1 }], grid_url: 'u',
    conditions: [{ condition: 'desktop/signed_out/any/en', status: 'ok', fetched_at: 't', search_id: 3 }],
    pages: [{ url: 'https://a.example/', url_key: 'a', title: 'A', ranks: [1], in_all: true, spread: null }] });
  assert.deepEqual(v, { status: 'ok', query: 'q', overlap_top: 0.4, notes: ['n'], conditions: [{ condition: 'desktop/signed_out/any/en', status: 'ok', fetched_at: 't' }],
    pages: [{ url: 'https://a.example/', title: 'A', ranks: [1], in_all: true }] });
  assert.deepEqual(gridView({ status: 'invalid_arguments', error: true }), { status: 'invalid_arguments', error: true });
});

test('/grid page and /api/grid: serp compare only, CSRF header required, invalid input never reaches the gateway', async t => {
  const calls = [];
  const gw = { async call(tool, args) { calls.push({ tool, args }); return { status: 'ok', query: args.query, overlap_top: 0.5, conditions: [{ condition: 'desktop/signed_out/any/en', status: 'ok' }, { condition: 'mobile/signed_out/any/en', status: 'ok' }], pages: [{ url: 'https://a.example/', title: 'A', ranks: [1, 2], in_all: true }] }; } };
  const srv = createApp({ gateway: gw });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const page = await fetch(base + '/grid?q=x');
  assert.equal(page.status, 200); assert.match(await page.text(), /<script src="grid.js" defer>/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(base + '/grid.js')).status, 200);
  assert.equal((await fetch(base + '/api/grid?q=used+trucks')).status, 403, 'no CSRF header');
  const h = { headers: { 'x-requested-with': 'serpvet' } };
  assert.equal((await fetch(base + '/api/grid?q=a', h)).status, 400);
  assert.equal(calls.length, 0);
  const ok = await fetch(base + '/api/grid?q=used+trucks&devices=desktop,mobile', h);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.pages[0].url, 'https://a.example/');
  assert.deepEqual(calls, [{ tool: 'serp', args: { action: 'compare', query: 'used trucks', devices: ['desktop', 'mobile'], sessions: ['signed_out'] } }]);
  assert.equal((await fetch(base + '/api/grid?q=used+trucks', { method: 'POST', ...h })).status, 405);
});
