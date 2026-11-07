import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSearchHTML} from '../src/html/parser.mjs';
test('heading title and content take priority over breadcrumb and navigation',()=>{
 const html='<article class="result"><a class="url_header" href="https://docs.searxng.org/dev/search_api.html">https://docs.searxng.org › dev</a><h3><a href="https://docs.searxng.org/dev/search_api.html">Search API</a></h3><p>Navigation</p><div class="content">Send GET or POST requests.</div></article>';
 const parsed=parseSearchHTML(html,{instance:'https://search.example.org/',retrievedAt:'2026-10-29T18:00:00Z'});
 assert.equal(parsed.results[0].title,'Search API');assert.equal(parsed.results[0].snippet,'Send GET or POST requests.');
});
test('redacted October 29 live result layout yields human-readable headings',async()=>{
 const {readFile}=await import('node:fs/promises');
 const html=await readFile(new URL('./fixtures/searxng-2026-10-29.html',import.meta.url),'utf8');
 const output=parseSearchHTML(html,{instance:'https://searxng.example/',retrievedAt:'2026-10-29T18:45:18Z'});
 assert.equal(output.status,'ok');assert.equal(output.results.length,2);
 assert.match(output.results[0].title,/Search API/);assert.ok(!output.results[0].title.startsWith('https://'));
});
