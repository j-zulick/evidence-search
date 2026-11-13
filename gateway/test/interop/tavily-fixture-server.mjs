// Starts the real gateway HTTP service on 127.0.0.1 with a synthetic search backend, so official Tavily clients
// can be pointed at POST /search. Prints one JSON line: { "base_url", "token" }. Used by tavily_clients.py.
import { createHash, randomBytes } from 'node:crypto';
import { createHttpService } from '../../src/server.mjs';

const results = [
  { url: 'https://docs.example.org/whatsnew/3.14.html', title: 'What is new in 3.14', content: 'Free-threaded build is supported.', engines: ['brave'], published_date: '2026-10-01' },
  { url: 'https://peps.example.org/pep-0779/', title: 'PEP 779', content: 'Criteria for supported status of free-threaded Python.', engines: ['brave', 'bing'] },
  { url: 'https://spam.example/x', title: 'Spam', content: 'buy now', engines: ['bing'] },
];
const platform = { async call(_client, tool, args) {
  if (tool === 'research_search') return { status: 'ok', results };
  if (tool === 'search_and_read') return { status: 'ok', sources: results.slice(0, args.num_read).map(r => ({ url: r.url, status: 'ok', final_url: r.url, text: 'Full text of ' + r.url })) };
  return { status: 'unknown_tool', error: true };
} };
const token = randomBytes(24).toString('base64url');
const clients = [{ id: 'interop', token_sha256: createHash('sha256').update(token).digest('hex'), tools: ['research_search', 'search_and_read'] }];
const server = createHttpService({ clients, platform, allowedHosts: ['127.0.0.1', 'localhost'] });
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ base_url: `http://127.0.0.1:${server.address().port}`, token })));
