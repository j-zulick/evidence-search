import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createPlatform, toolSchemas } from './platform.mjs';
// RESEARCH_STDIO_TOOLS: "simple" (search, read, research, verify, status), "all" (default), or a comma-separated list.
const SIMPLE = ['search', 'read', 'research', 'verify', 'status'];
const pick = String(process.env.RESEARCH_STDIO_TOOLS || 'all').trim();
const allowed = pick === 'simple' ? SIMPLE : pick === 'all' ? Object.keys(toolSchemas) : pick.split(',').map(s => s.trim()).filter(t => Object.hasOwn(toolSchemas, t));
if (!allowed.length) { process.stderr.write('RESEARCH_STDIO_TOOLS lists no known tools.\n'); process.exit(2); }
const platform=createPlatform(process.env);
const handle=serveStdio(()=>platform.mcp('local', allowed),{onerror:()=>process.stderr.write('Research stdio protocol error.\n')});
let closing=false;
const close=()=>{if(closing)return;closing=true;void handle.close().finally(()=>{platform.close();});};
process.once('SIGINT',close);process.once('SIGTERM',close);process.stdin.once('end',close);
