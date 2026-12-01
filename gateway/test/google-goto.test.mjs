// Google /goto link resolution (live finding Nov 6, 2026: every direct-Google result was google.com/goto?url=<token> -> all dropped).
import test from 'node:test'; import assert from 'node:assert/strict';
import http from 'node:http';
import { GoogleDirectSearch, googleDirectPolicy, resolveGoogleLinks, isGoogleRedirect, cleanResults } from '../src/google-direct.mjs';

const res = (status, headers = {}) => ({ status, headers: new Headers(headers), body: null });
const json = (status, b) => ({ status, ok: status < 400, json: async () => b, headers: new Headers(), body: null });

test('isGoogleRedirect only matches google.* /goto and /url', () => {
  assert.ok(isGoogleRedirect('https://www.google.com/goto?url=CAES'));
  assert.ok(isGoogleRedirect('https://www.google.co.uk/url?q=https://a.org/'));
  assert.ok(!isGoogleRedirect('https://www.google.com/search?q=x'));
  assert.ok(!isGoogleRedirect('https://evil.example/goto?url=x'));
  assert.ok(!isGoogleRedirect('https://google.com.evil.example/goto'));
  assert.ok(!isGoogleRedirect('https://notgoogle.com/goto?url=x'));
  assert.ok(isGoogleRedirect('https://google.com.au/goto?url=x'));
});

test('resolves /goto via one manual-redirect hop, decodes /url?q= without a request, drops unresolvable', async () => {
  const seen = [];
  const fetchImpl = async (u, init) => {
    seen.push({ u, redirect: init.redirect, ua: init.headers['user-agent'] });
    if (u.includes('tok1')) return res(302, { location: 'https://forum.example.com/t/1' });
    if (u.includes('tok2')) return res(302, { location: 'https://www.google.com/sorry/index' });   // bounced to google -> unresolved
    if (u.includes('tok3')) return res(200);
    throw new Error('network');
  };
  const raw = [
    { url: 'https://www.google.com/goto?url=tok1', title: 'A' },
    { url: 'https://www.google.com/url?q=https://docs.example.org/x&sa=U', title: 'B' },
    { url: 'https://www.google.com/goto?url=tok2', title: 'C' },
    { url: 'https://www.google.com/goto?url=tok3', title: 'D' },
    { url: 'https://www.google.com/goto?url=tok4', title: 'E' },
    { url: 'https://plain.example.net/p', title: 'F' },
  ];
  const { results, stats } = await resolveGoogleLinks(raw, { fetchImpl });
  assert.deepEqual(stats, { resolved: 1, decoded: 1, unresolved: 3 });
  assert.equal(seen.length, 4, 'decoded /url and plain links make no request');
  assert.ok(seen.every(s => s.redirect === 'manual' && /Firefox/.test(s.ua)));
  assert.ok(seen.every(s => new URL(s.u).hostname === 'www.google.com'), 'only google redirect links are requested');
  assert.deepEqual(cleanResults(results, 10).map(r => r.url), ['https://forum.example.com/t/1', 'https://docs.example.org/x', 'https://plain.example.net/p']);
});

test('javascript:/data: or non-http Location is rejected', async () => {
  const fetchImpl = async () => res(302, { location: 'javascript:alert(1)' });
  const { results } = await resolveGoogleLinks([{ url: 'https://www.google.com/goto?url=x' }], { fetchImpl });
  assert.equal(cleanResults(results, 10).length, 0);
});

test('Node fetch with redirect:manual exposes the 302 Location (real HTTP server)', async () => {
  const srv = http.createServer((req, r) => { r.writeHead(302, { location: 'https://dest.example.org/page' }); r.end(); });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const { port } = srv.address();
  const r = await fetch(`http://127.0.0.1:${port}/goto?url=x`, { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://dest.example.org/page');
  srv.close();
});

test('GoogleDirectSearch end-to-end: /serp returns only /goto links -> results are real destinations (was: no_results)', async () => {
  const fetchImpl = async (u, init) => {
    if (u.endsWith('/serp')) return json(200, { status: 'ok', results: [
      { url: 'https://www.google.com/goto?url=t1', title: 'One', snippet: 's1' },
      { url: 'https://www.google.com/goto?url=t2', title: 'Two', snippet: 's2' }] });
    return res(302, { location: u.endsWith('t1') ? 'https://one.example.com/' : 'https://two.example.com/a' });
  };
  const g = new GoogleDirectSearch({ policy: googleDirectPolicy({}), fetchImpl, now: () => 1e12 });
  const out = await g.search({ query: 'sqlite wal mode' });
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.results.map(r => r.url), ['https://one.example.com/', 'https://two.example.com/a']);
  assert.equal(out.results[0].provenance, 'camoufox_browser');
  assert.equal(g.status().counters.links_resolved, 2);
});

test('redirect links are resolved a few at a time, in page order', async () => {
  let open = 0, peak = 0;
  const fetchImpl = async u => { open++; peak = Math.max(peak, open); await new Promise(r => setTimeout(r, 5)); open--;
    return new Response(null, { status: 302, headers: { location: 'https://dest.example/' + new URL(u).searchParams.get('q') } }); };
  const raw = Array.from({ length: 9 }, (_, i) => ({ url: 'https://www.google.com/url?q=CAES' + i }));
  const { results, stats } = await resolveGoogleLinks(raw, { fetchImpl });
  assert.equal(stats.resolved, 9); assert.ok(peak <= 3, 'at most three at once');
  assert.deepEqual(results.map(r => r.url), raw.map((_, i) => 'https://dest.example/CAES' + i));
});

test('withheld page HTML is said, not hidden: extraction "browser" and page_shape.omitted; with HTML, the parser and the shape', async () => {
  const mk = body => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12,
    fetchImpl: async u => json(200, body) });
  const noHtml = await mk({ status: 'ok', html_omitted: 'too_large', html_bytes: 3200000,
    results: [{ url: 'https://one.example.com/', title: 'One', snippet: 's1' }] }).search({ query: 'acme roadster' });
  assert.equal(noHtml.extraction, 'browser');
  assert.deepEqual(noHtml.page_shape, { omitted: 'too_large', bytes: 3200000 });
  const html = '<html><body><div id="search"><div id="rso"><div class="MjjYud"><div class="g"><a href="https://two.example.com/"><h3>Two</h3></a></div></div></div></div></body></html>';
  const withHtml = await mk({ status: 'ok', html, results: [] }).search({ query: 'acme roadster' });
  assert.equal(withHtml.extraction, 'parser');
  assert.equal(withHtml.page_shape.layout, 'rso');
  assert.equal(withHtml.page_shape.title_links, 1);
  assert.equal(withHtml.page_shape.parser_results, 1);
  assert.deepEqual(withHtml.link_resolution, { browser: null, gateway: { resolved: 0, unresolved: 0 }, displayed: 0, candidates: 1, kept: 1 }, 'link counts say what was kept');
  const counted = await mk({ status: 'ok', html, results: [], links: { resolved: 3, unresolved: 6, via_click: 1 } }).search({ query: 'acme roadster' });
  assert.deepEqual(counted.link_resolution.browser, { resolved: 3, unresolved: 6, via_click: 1 }, "the browser's own resolver counts are kept");
  // a page whose only title link sits in an AI Overview: the parser finds nothing, and left_out says why
  const aiOnly = '<html><body><div id="search"><div id="rso"><div class="MjjYud"><div><span>AI Overview</span><a href="https://three.example.com/"><h3>Three</h3></a></div></div></div></div></body></html>';
  const rejected = await mk({ status: 'ok', html: aiOnly, results: [{ url: 'https://three.example.com/', title: 'Three' }] }).search({ query: 'acme roadster' });
  assert.equal(rejected.extraction, 'browser');
  assert.equal(rejected.page_shape.parser_results, 0);
  assert.equal(rejected.left_out.ai_overview, 1);
  assert.equal(withHtml.results[0].url, 'https://two.example.com/');
});

test('browser resolutions match by their Google link before title; an unresolved link is kept under its shown address, not exact', async () => {
  const box = (tok, title, cite) => `<div class="MjjYud"><div class="g" data-hveid="${tok}"><a href="/goto?url=${tok}"><h3>${title}</h3></a>${cite ? `<cite>${cite}</cite>` : ''}</div></div>`;
  const html = `<html><body><div id="search"><div id="rso">${box('TOK1', 'Used F-150 at Dealer One', 'https://dealer1.example.com › used › f150')}${box('TOK2', 'Ford F-150 for sale', 'https://www.cars.com<span> › shopping › ford-f_150</span>')}${box('TOK3', 'No address shown', '')}</div></div></body></html>`;
  const browser = [
    { google_url: 'https://www.google.com/goto?url=TOK1', url: 'https://dealer1.example.com/used/f150?vin=1', title: 'Dealer One – Used F-150' },   // its title differs from the parser's
    { google_url: 'https://www.google.com/goto?url=TOK2', url: 'https://www.google.com/goto?url=TOK2', title: 'Ford F-150 for sale' },   // left unresolved
  ];
  const s = new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async u => json(200, { status: 'ok', html, results: browser, links: { resolved: 1, unresolved: 2, via_click: 0 } }) });
  const out = await s.search({ query: 'f-150 lariat for sale' });
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.results.map(r => [r.url, r.link_kind, r.url_exact]), [
    ['https://dealer1.example.com/used/f150?vin=1', 'resolved', undefined],
    ['https://www.cars.com/shopping/ford-f_150', 'displayed', false],
  ]);
  assert.ok(out.results.every(r => !/google\./.test(new URL(r.url).hostname)), 'never a Google address');
  assert.equal(out.link_resolution.displayed, 1);
  assert.equal(out.link_resolution.candidates, 3);
  assert.equal(out.link_resolution.kept, 2);
});

test('a Google page with no results container is said, not passed off as "no results": a challenge cools the route down', async () => {
  const mk = body => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(200, body) });
  const odd = await mk({ status: 'unrecognised_page', page: { title: 'Before you continue', path: '/interstitial', challenge_text: false } }).search({ query: 'acme roadster' });
  assert.equal(odd.status, 'engine_unavailable'); assert.equal(odd.reason, 'unrecognised_page');
  assert.deepEqual(odd.page, { title: 'Before you continue', path: '/interstitial' }, 'title and path only, never the text');
  const s = mk({ status: 'challenge', page: { title: 'Unusual traffic', path: '/sorry/index', challenge_text: true } });
  const blocked = await s.search({ query: 'acme roadster' });
  assert.equal(blocked.status, 'engine_blocked'); assert.equal(blocked.reason, 'challenge');
  assert.ok(s.cooldownUntil > 1e12, 'a challenge starts the cooldown');
});

test('a page with a results container but nothing in it (live shape: layout main, 13 KB, 0 title links, no headings) is not "no results"', async () => {
  const filler = '<p>' + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(220) + '</p>';
  const html = `<html><body><div id="main"><div class="x">${filler}</div></div></body></html>`;
  assert.ok(html.length > 12000 && html.length < 15000, 'about the live page\'s size');
  const mk = page => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(200, { status: 'ok', html, results: [], page }) });
  const odd = await mk({ title: 'Google', path: '/search', challenge_text: false }).search({ query: 'used f-150 lariat fx4 clean carfax sarasota' });
  assert.equal(odd.status, 'engine_unavailable'); assert.equal(odd.reason, 'unrecognised_page');
  assert.equal(odd.page.layout, 'main'); assert.equal(odd.page.title, 'Google'); assert.equal(odd.page.path, '/search');
  assert.ok(!JSON.stringify(odd).includes('Lorem'), 'never the page text');
  const s = mk({ title: 'Google', path: '/search', challenge_text: true });
  const blocked = await s.search({ query: 'used f-150 lariat fx4 clean carfax sarasota' });
  assert.equal(blocked.status, 'engine_blocked'); assert.equal(blocked.reason, 'challenge'); assert.ok(s.cooldownUntil > 1e12);
  // a real page that only holds blocks (People also ask, no organic links) is still a results page
  const paa = '<html><body><div id="search"><div id="rso"><div class="MjjYud"><div><h2>People also ask</h2><div class="related-question-pair">Q?</div></div></div></div></div></body></html>';
  const blocksOnly = await new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(200, { status: 'ok', html: paa, results: [] }) }).search({ query: 'x' });
  assert.notEqual(blocksOnly.reason, 'unrecognised_page');
});

test('Google\'s own "did not match any documents" page stays "no results", not an unrecognised page', async () => {
  const html = '<html><body><div id="main"><div id="topstuff"><p>Your search - <b>zzqxv fx4 lariat</b> - did not match any documents.</p></div></div></body></html>';
  const mk = page => new GoogleDirectSearch({ policy: googleDirectPolicy({}), now: () => 1e12, fetchImpl: async () => json(200, { status: 'ok', html, results: [], ...(page ? { page } : {}) }) });
  for (const page of [{ title: 'zzqxv - Google Search', path: '/search', challenge_text: false, no_match: true }, null]) {
    const out = await mk(page).search({ query: 'zzqxv fx4 lariat' });
    assert.equal(out.status, 'no_results', page ? 'flagged by the browser' : 'found in the HTML');
    assert.notEqual(out.reason, 'unrecognised_page');
  }
});
