import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { citeToUrl, parseGoogleSerp, pageShape, unwrapGoogleUrl, cleanUrl, urlKey, GoogleLinkCache } from '../src/google-results.mjs';

const fixture = readFileSync(new URL('./fixtures/google/serp-mixed.html', import.meta.url), 'utf8');

test('Google results page: organic results only, in order; AI Overview, ads and People also ask are left out', () => {
  const { results, left_out } = parseGoogleSerp(fixture, { num: 10 });
  assert.deepEqual(results.map(r => r.title), [
    'PEP 779 – Criteria for supported status for free-threaded Python',
    'Python support for free threading',
    'Free-threaded CPython benchmarks',
    'PEP 779 discussion',
  ]);
  assert.deepEqual(results.map(r => r.rank), [1, 2, 3, 4]);
  const all = JSON.stringify(results);
  for (const bad of ['ai-cited.example.org', 'googleadservices', 'ads.example.com', 'shop.example.com', 'paa.example.com', 'paa2.example.com', 'Bottom ad', 'maps.google', 'Images', 'nogil']) assert.ok(!all.includes(bad), bad + ' must be left out');
  assert.equal(left_out.ai_overview, 1);
  assert.ok(left_out.ad >= 3, 'top ad, in-results sponsored and bottom ad');
  assert.ok(left_out.people_also_ask + left_out.answer_block + left_out.videos + left_out.top_stories + left_out.discussions + left_out.related_searches >= 2);
  assert.equal(left_out.duplicate, 1, 'http://www. spelling of the same PEP page is one result');
});

test('Google results page: snippets, sitelinks folded into their result, tracking stripped from stored URLs', () => {
  const { results } = parseGoogleSerp(fixture);
  assert.equal(results[0].url, 'https://peps.python.org/pep-0779/');
  assert.equal(results[0].link_kind, 'direct');
  assert.equal(results[0].snippet, 'This PEP establishes the criteria for supported status.');
  assert.equal(results[3].snippet, 'Steering Council approves PEP 779.');
  assert.ok(!results.some(r => r.title === 'Abstract'), 'sitelink is not a separate result');
});

test('Google redirect links: /url?q= is decoded without a request and the Google URL is kept as provenance', () => {
  const { results } = parseGoogleSerp(fixture);
  assert.equal(results[1].url, 'https://docs.python.org/3/howto/free-threading-python.html');
  assert.equal(results[1].link_kind, 'decoded');
  assert.match(results[1].google_url, /^https:\/\/www\.google\.com\/url\?q=/);
  assert.equal(results[2].url, null);
  assert.equal(results[2].link_kind, 'needs_resolution');
  assert.match(results[2].google_url, /\/goto\?url=CAESEJ0xyzOpaqueToken$/);
});

test('unwrapGoogleUrl: every link shape', () => {
  const g = 'https://www.google.com';
  assert.deepEqual(unwrapGoogleUrl(g + '/url?q=https%3A%2F%2Fexample.org%2Fa%3Futm_source%3Dx%26id%3D7&sa=U').url, 'https://example.org/a?id=7');
  assert.equal(unwrapGoogleUrl(g + '/url?url=https://example.org/b').kind, 'decoded');
  assert.equal(unwrapGoogleUrl('https://www.google.de/imgres?imgurl=https://cdn.example.org/i.png&imgrefurl=https://example.org/page').url, 'https://example.org/page');
  assert.equal(unwrapGoogleUrl(g + '/goto?url=OPAQUE').kind, 'needs_resolution');
  assert.equal(unwrapGoogleUrl(g + '/aclk?sa=l&adurl=https://ads.example').kind, 'ad');
  assert.equal(unwrapGoogleUrl(g + '/url?adurl=https://ads.example').kind, 'ad');
  assert.equal(unwrapGoogleUrl('https://www.googleadservices.com/pagead/aclk?x=1').kind, 'ad');
  assert.equal(unwrapGoogleUrl('https://ad.doubleclick.net/x').kind, 'ad');
  assert.equal(unwrapGoogleUrl(g + '/search?q=x').kind, 'google_internal');
  assert.equal(unwrapGoogleUrl('https://webcache.googleusercontent.com/search?q=cache:x').kind, 'google_internal');
  assert.equal(unwrapGoogleUrl(g + '/url?q=https://www.google.com/maps').kind, 'needs_resolution', 'a Google destination is not accepted as decoded');
  assert.equal(unwrapGoogleUrl('https://google.com.evil.example/url?q=https://x.example').kind, 'direct', 'look-alike hosts are not Google');
  assert.equal(unwrapGoogleUrl('javascript:alert(1)').kind, 'invalid');
  assert.equal(unwrapGoogleUrl('/url?q=https://example.org/rel').url, 'https://example.org/rel', 'relative links resolve against google.com');
});

test('cleanUrl and urlKey: tracking and text fragments removed; same page spelled differently has one key', () => {
  assert.equal(cleanUrl('https://u:p@example.org/x?utm_medium=a&gclid=b&srsltid=c&fbclid=d&keep=1#:~:text=hello'), 'https://example.org/x?keep=1');
  assert.equal(cleanUrl('https://example.org/x#section'), 'https://example.org/x#section');
  assert.equal(cleanUrl('ftp://example.org'), null);
  assert.equal(urlKey('http://www.Example.org/a/?b=2&a=1&utm_source=x'), urlKey('https://example.org/a?a=1&b=2'));
  assert.notEqual(urlKey('https://example.org/a'), urlKey('https://example.org/b'));
});

test('GoogleLinkCache: remembers lookups, expires them, bounded, survives a restart through its file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'glc-')); let t = 1000;
  try {
    const file = join(dir, 'links.json');
    const c = new GoogleLinkCache({ file, max: 2, ttlMs: 100, now: () => t });
    c.set('g1', 'https://a.example/'); c.set('g2', 'https://b.example/'); c.set('g3', 'https://c.example/');
    assert.equal(c.get('g1'), null, 'oldest evicted at max');
    assert.equal(c.get('g3'), 'https://c.example/');
    c.flush();
    const c2 = new GoogleLinkCache({ file, max: 2, ttlMs: 100, now: () => t });
    assert.equal(c2.get('g2'), 'https://b.example/');
    t += 500;
    assert.equal(c2.get('g2'), null, 'expired');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('parser is safe on empty, broken and huge input', () => {
  assert.deepEqual(parseGoogleSerp('').results, []);
  assert.deepEqual(parseGoogleSerp('<div id="rso"><a href="x"><h3>unclosed').results.length <= 1, true);
  const big = '<div id="rso">' + '<div class="g"><a href="https://e.example/{i}"><h3>T</h3></a></div>'.repeat(3000).replace(/\{i\}/g, () => Math.random().toString(36).slice(2)) + '</div>';
  const t0 = performance.now(); const r = parseGoogleSerp(big, { num: 10 }); assert.equal(r.results.length, 10); assert.ok(performance.now() - t0 < 3000);
});

test('Google results page: a Shopping / Products block is counted as present and left out; the Shopping tab and a result titled "Products" are not', () => {
  const html = `<html><body><div id="hdtb"><span>Shopping</span></div><div id="search"><div id="rso">
    <div class="MjjYud" data-hveid="1"><a href="https://kettles.example/guide"><h3>Kettle guide</h3></a></div>
    <div class="MjjYud" data-hveid="2"><h2 role="heading">Popular products</h2>
      <div><a href="https://shop.example/pro"><h3>BrightKettle Pro</h3></a><span>$89.00</span></div>
      <div><a href="/shopping/product/123"><span>SteamCo Pour</span></a></div></div>
    <div class="MjjYud" data-hveid="3"><a href="https://maker.example/products"><h3>Products</h3></a></div>
  </div></div></body></html>`;
  const { results, left_out } = parseGoogleSerp(html);
  assert.deepEqual(results.map(r => r.url), ['https://kettles.example/guide', 'https://maker.example/products']);
  assert.equal(left_out.shopping, 1);
  assert.equal(parseGoogleSerp(fixture).left_out.shopping, 0);
});

// Google's basic layout, served to the Firefox for Android user agent the mobile and tablet captures use (seen live
// Nov 30, 2026): no #search or #rso, results under #main, titles as h3 inside opaque /url?q=<token> links, an AI
// Overview block with links but no titles, and the snippet outside the title link. Synthetic page, same structure.
test('basic layout (mobile and tablet captures): results under #main, AI Overview kept apart, snippet outside the link', () => {
  const result = (tok, title, crumb, snippet) => `<div><div data-hveid="x${tok}"><div class="Gx5Zad xpd pkphOe">
    <div class="sHTlR lQigmf"><a href="/url?opi=89978449&amp;q=CAES${tok}&amp;sa=U"><h3 class="zBAuLc l97dzf"><div class="BNeawe vvjwJb AP7Wnd" style="-webkit-line-clamp:2">${title}</div></h3><div class="BNeawe UPmit AP7Wnd">${crumb}</div></a></div>
    <div class="kCrYT"><div><div class="BNeawe s3v9rd AP7Wnd">${snippet}</div></div></div></div></div></div>`;
  const html = `<html><body><div id="main">
    <div><div class="KP7LCb"><a href="/url?q=https://maps.google.com/maps%3Fq%3Dx">Maps</a></div></div>
    <div><div data-hveid="ai"><div class="Gx5Zad xpd pkphOe"><div class="JKlLNc"><span><div role="heading">AI Overview</div></span></div>
      <div class="VqtGXb"><a class="CGJcbf" href="/url?opi=1&amp;q=CAESaiOne">Truck towing guide... Example Motors</a></div></div></div></div>
    ${result('One', 'Used 2022 Lariat FX4 trucks for sale', 'dealer.example.com › used', 'Browse used Lariat FX4 trucks with photos and prices.')}
    ${result('Two', 'Lariat FX4 package explained', 'reviews.example.org › fx4', 'What the FX4 off-road package adds to a Lariat.')}
    <footer><a href="/url?q=https://accounts.google.com/ServiceLogin">Sign in</a></footer></div></body></html>`;
  const r = parseGoogleSerp(html, { num: 10 });
  assert.equal(r.results.length, 2);
  assert.deepEqual(r.results.map(x => x.link_kind), ['needs_resolution', 'needs_resolution']);
  assert.match(r.results[0].google_url, /^https:\/\/www\.google\.com\/url\?.*q=CAESOne/);
  assert.equal(r.results[0].title, 'Used 2022 Lariat FX4 trucks for sale');
  assert.equal(r.results[0].snippet, 'Browse used Lariat FX4 trucks with photos and prices.');
  assert.equal(r.left_out.ai_overview, 1, 'the AI Overview is counted once as a block the page showed, even without titled links');
  assert.ok(r.ai_overview, 'the AI Overview block is still captured');
});

test('map packs, listing carousels, sponsored listings and business panels are counted as present and never read as organic results', () => {
  const html = readFileSync(new URL('./fixtures/google/serp-local-listings.html', import.meta.url), 'utf8');
  const { results, left_out } = parseGoogleSerp(html, { num: 10 });
  assert.deepEqual(results.map(r => new URL(r.url).hostname), ['dealer-one.example.com', 'marketplace.example.org', 'history.example.com', 'news.example.com'],
    'organic results only; a result titled "Places" (inside its link) stays organic');
  for (const bad of ['dealer-two', 'dealer-three', 'listings.example', 'reviews.example', 'ads.example']) assert.ok(!JSON.stringify(results).includes(bad), bad + ' must be left out');
  assert.equal(left_out.local_pack, 1);
  assert.equal(left_out.listings, 1);
  assert.equal(left_out.sponsored_listings, 1);
  assert.equal(left_out.knowledge_panel, 1);
});

test('pageShape: layout, title links, block headings and markers, size and SHA-256, never the page text', () => {
  const html = readFileSync(new URL('./fixtures/google/serp-local-listings.html', import.meta.url), 'utf8');
  const p = pageShape(html);
  assert.equal(p.layout, 'rso');
  assert.match(p.sha256, /^[0-9a-f]{64}$/);
  assert.equal(p.bytes, Buffer.byteLength(html));
  assert.deepEqual(p.headings, ['Sponsored vehicles', 'Places', 'Vehicles for sale'], 'block headings only; titles inside links are not headings');
  assert.deepEqual(p.attrids, ['title', 'subtitle', 'kc']);
  assert.equal(p.title_links, 10);   // the first ad uses an h4, which is not a title
  assert.equal(p.sections, 8);
  assert.ok(!JSON.stringify(p).includes('clean history reports'), 'no snippet text');
  assert.deepEqual(pageShape('').layout, 'none');
});

test('Google results page: header tabs ("AI Mode", "Images") never mark the page wrapper as a left-out block', () => {
  const res = n => `<div class="MjjYud"><div class="g" data-hveid="x${n}"><a href="https://site${n}.example.com/page"><h3>Result ${n}</h3></a><div class="VwiC3b">Snippet ${n}</div></div></div>`;
  const tabs = '<div role="navigation"><a href="/search?udm=50"><span>AI Mode</span></a><a href="/search?tbm=isch"><span>Images</span></a><a href="/search?tbm=vid"><span>Videos</span></a></div>';
  const html = `<html><body><div class="L3eUgb"><div id="hdr">${tabs}</div><div id="center_col"><div id="search"><div id="rso">${[1, 2, 3].map(res).join('')}</div></div></div></div></body></html>`;
  const p = parseGoogleSerp(html);
  assert.deepEqual(p.results.map(r => r.url), [1, 2, 3].map(n => `https://site${n}.example.com/page`));
  assert.equal(p.left_out.ai_overview, 0);
  assert.equal(p.left_out.answer_block, 0);
  assert.equal(p.left_out.videos, 0, 'the "Videos" tab in the header is not a videos block');
  assert.equal(p.ai_overview, undefined);
});

test('Google results page: answer blocks are counted once per block; People also ask has its own count', () => {
  const res = n => `<div class="MjjYud"><div class="g" data-hveid="x${n}"><a href="https://site${n}.example.com/page"><h3>Result ${n}</h3></a></div></div>`;
  const video = n => `<div data-hveid="v${n}"><a href="https://video.example.net/watch${n}"><h3>Video ${n}</h3></a></div>`;
  const html = `<html><body><div id="search"><div id="rso">
    <div class="MjjYud"><div><span>AI Overview</span><div>Summary text without links.</div></div></div>
    ${res(1)}
    <div class="MjjYud"><div><h2>Videos</h2>${[1, 2, 3, 4, 5].map(video).join('')}</div></div>
    <div class="MjjYud"><div><h2>People also ask</h2><div class="related-question-pair">Is FX4 worth it?</div></div></div>
    ${res(2)}
  </div></div></body></html>`;
  const p = parseGoogleSerp(html);
  assert.deepEqual(p.results.map(r => r.url), ['https://site1.example.com/page', 'https://site2.example.com/page']);
  assert.equal(p.left_out.videos, 1, 'one video carousel is one block, not five');
  assert.equal(p.left_out.answer_block, 0);
  assert.equal(p.left_out.people_also_ask, 1);
  assert.equal(p.left_out.ai_overview, 1);
});

test('Google results page: an opaque /goto link takes its destination from the anchor\'s ping; link kinds are counted', () => {
  const res = (n, href, extra = '') => `<div class="MjjYud"><div class="g" data-hveid="x${n}"><a href="${href}"${extra}><h3>Result ${n}</h3></a></div></div>`;
  const html = `<html><body><div id="search"><div id="rso">
    ${res(1, '/goto?url=CAESopaque1', ' ping="/url?sa=t&amp;source=web&amp;url=https://dealer1.example.com/used/f150%3Fid%3D7&amp;ved=x"')}
    ${res(2, '/goto?url=CAESopaque2')}
    ${res(3, 'https://site3.example.org/page')}
    ${res(4, '/goto?url=CAESopaque4', ' ping="/url?url=https://www.google.com/search%3Fq%3Dx"')}
    ${res(5, '/goto?url=CAESopaque5', ' data-href="https://site5.example.net/a"')}
  </div></div></body></html>`;
  const p = parseGoogleSerp(html);
  assert.deepEqual(p.results.map(r => [r.url, r.link_kind]), [
    ['https://dealer1.example.com/used/f150?id=7', 'decoded_ping'],
    [null, 'needs_resolution'],
    ['https://site3.example.org/page', 'direct'],
    [null, 'needs_resolution'],
    ['https://site5.example.net/a', 'decoded_href'],
  ]);
  assert.ok(p.results.every(r => r.url === null || !/google\./.test(new URL(r.url).hostname)), 'a ping naming a Google page is never used');
  assert.deepEqual(p.link_kinds, { decoded_ping: 1, needs_resolution: 2, direct: 1, decoded_href: 1 });
});

test('citeToUrl: the address a result shows, cut at the first doubtful part, never a Google address', () => {
  assert.equal(citeToUrl('https://www.cars.com › shopping › ford-f_150-lariat'), 'https://www.cars.com/shopping/ford-f_150-lariat');
  assert.equal(citeToUrl('www.cargurus.com › Cars › t-Used-Ford'), 'https://www.cargurus.com/Cars/t-Used-Ford');
  assert.equal(citeToUrl('https://www.autotrader.com › cars-for-sale › ...'), 'https://www.autotrader.com/cars-for-sale');
  assert.equal(citeToUrl('https://a.example.com › used inventory › x'), 'https://a.example.com/');
  assert.equal(citeToUrl('https://site.example.org › page?id=3'), 'https://site.example.org/');
  for (const bad of ['', 'https://www.google.com › search', 'not a url at all', 'https://user:pw@a.example.com', 'localhost › x', 'x'.repeat(600), '10.0.0.12 › x', 'https://192.168.1.5', 'https://[::1] › a']) assert.equal(citeToUrl(bad), null, bad.slice(0, 40));
});
