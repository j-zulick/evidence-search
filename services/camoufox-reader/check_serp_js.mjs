// Optional check (needs Chrome + playwright-core, e.g. from app/node_modules): runs the in-browser Google extractor
// (SERP_JS in server.py) on the gateway's Google fixture and prints the titles it keeps.
//   CHROME=/usr/bin/google-chrome node services/camoufox-reader/check_serp_js.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../app/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const root = new URL('../../', import.meta.url);
const src = readFileSync(new URL('services/camoufox-reader/server.py', root), 'utf8');
const js = /SERP_JS = """([\s\S]*?)"""/.exec(src)[1].replace(/\\\\/g, '\\');
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
try {
  const p = await b.newPage();
  await p.setContent(readFileSync(new URL('gateway/test/fixtures/google/serp-mixed.html', root), 'utf8'));
  const titles = (await p.evaluate(`(${js})(10)`)).map(r => r.title);
  const banned = ['Buy Python Hosting Today', 'AI cited source', 'Is Python 3.14 GIL free?', 'Does free threading make Python faster?', 'Python Course – 50% Off', 'Bottom ad', 'Abstract'];
  const leaked = titles.filter(t => banned.includes(t));
  console.log(JSON.stringify(titles));
  if (leaked.length) { console.error('LEAKED: ' + leaked.join(', ')); process.exit(1); }
  console.log('SERP_JS ok: no AI Overview, ad, People-also-ask or sitelink entries');
} finally { await b.close(); }
