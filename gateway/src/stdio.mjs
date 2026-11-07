import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createPlatform } from './platform.mjs';
const platform=createPlatform(process.env);
const handle=serveStdio(()=>platform.mcp('local'),{onerror:()=>process.stderr.write('Research stdio protocol error.\n')});
let closing=false;
const close=()=>{if(closing)return;closing=true;void handle.close().finally(()=>{platform.close();});};
process.once('SIGINT',close);process.once('SIGTERM',close);process.stdin.once('end',close);
