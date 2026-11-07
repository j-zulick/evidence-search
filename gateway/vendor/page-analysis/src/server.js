import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { schemas } from './schemas.js';
import { PublicReader } from './reader.js';
import { Provider } from './provider.js';
import { Store } from './store.js';
import { AnalysisService } from './service.js';
import { boundedJSON, publicError } from './common.js';
export function createServer(service) {
  const server = new McpServer({ name: 'page-analysis', version: '0.1.0' }, { instructions: 'Ask focused questions about a public page without loading its full text into the chat. Use ask_saved_page for follow-ups and read_evidence for original passages. Report stale snapshots, missing evidence, and extraction limits. The worker is not configured until the operator sets its API endpoint and model.' });
  const descriptions = {
    analyze_page: 'Fetch a public HTML/text URL internally; return a compact question-specific answer and verified evidence. Saves a snapshot. Requires configured API.',
    ask_saved_page: 'Answer a follow-up from a saved immutable snapshot, without fetching the URL again. Snapshot age is disclosed. Requires configured API.',
    read_evidence: 'Read a bounded original paragraph around an evidence reference from a saved analysis. Does not call the API or fetch a page.',
  };
  for (const name of Object.keys(schemas)) {
    server.registerTool(name, { description: descriptions[name], inputSchema: schemas[name], annotations: { readOnlyHint: name === 'read_evidence', destructiveHint: false, openWorldHint: name !== 'read_evidence' } }, async (args, context) => {
      const result = await service.call(name, args, context.mcpReq.signal);
      let text;
      try { text = boundedJSON(result, service.config.maxReplyBytes); }
      catch (e) { text = JSON.stringify({ ...publicError(e), error: true }); }
      return { isError: Boolean(result.error) || JSON.parse(text).error === true, content: [{ type: 'text', text }] };
    });
  }
  return server;
}
export function startServer() {
  const config = loadConfig(); const store = new Store(config);
  const service = new AnalysisService({ config, store, reader: new PublicReader(config), provider: new Provider(config) });
  const handle = serveStdio(() => createServer(service), { onerror: () => process.stderr.write('page-analysis: protocol error\n') });
  let shutdownPromise;
  const shutdown = () => shutdownPromise ||= handle.close().finally(() => store.close());
  process.once('SIGTERM', () => { void shutdown().finally(() => process.exit(0)); });
  process.once('SIGINT', () => { void shutdown().finally(() => process.exit(0)); });
  process.stdin.once('end', () => { void shutdown().catch(() => {}); });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { startServer(); } catch { process.stderr.write('page-analysis: invalid configuration or storage unavailable\n'); process.exitCode = 1; }
}
