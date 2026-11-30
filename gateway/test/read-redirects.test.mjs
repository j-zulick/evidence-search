import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicReader } from '../vendor/page-analysis/src/reader.js';

// read output lists each redirect step: the address that redirected, its status and where it pointed.
test('read records every redirect step and the final address', async () => {
  const hops = {
    'http://old.example.com/truck': { status: 301, headers: { location: 'https://old.example.com/truck' } },
    'https://old.example.com/truck': { status: 302, headers: { location: '/inventory/f150?id=7' } },
    'https://old.example.com/inventory/f150?id=7': { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from('<html><head><title>F-150 listing</title></head><body><main><p>' + 'A synthetic listing page. '.repeat(20) + '</p></main></body></html>') },
  };
  const seen = [];
  const reader = new PublicReader({ readTimeoutMs: 5000, maxChars: 20000 }, {
    resolver: (host, opts, cb) => { const r = [{ address: '93.184.216.34', family: 4 }]; return typeof opts === 'function' ? opts(null, r) : cb ? cb(null, opts?.all ? r : r[0].address, 4) : Promise.resolve(r); },
    transport: async url => { seen.push(url.href); return hops[url.href]; },
  });
  const out = await reader.read('http://old.example.com/truck');
  assert.equal(out.final_url, 'https://old.example.com/inventory/f150?id=7');
  assert.deepEqual(out.redirects, [
    { url: 'http://old.example.com/truck', status: 301, location: 'https://old.example.com/truck' },
    { url: 'https://old.example.com/truck', status: 302, location: 'https://old.example.com/inventory/f150?id=7' },
  ]);
  assert.equal(seen.length, 3);
  const direct = await reader.read('https://old.example.com/inventory/f150?id=7');
  assert.deepEqual(direct.redirects, [], 'no redirect: an empty list');
});
