import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const path=fileURLToPath(new URL('../secrets/codex.token',import.meta.url));
const st=statSync(path);
if ((st.mode&0o077)!==0 || (process.getuid && st.uid!==process.getuid())) throw Error('Research credential must be owner-only.');
const token=readFileSync(path,'utf8').trim();
if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Invalid research credential file.');
// Only the MCP client's header-helper consumer should execute this command.
process.stdout.write(JSON.stringify({Authorization:'Bearer '+token}));
