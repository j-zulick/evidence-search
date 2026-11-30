import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createHttpService } from '../src/server.mjs';

test('a separate process recovers HTML cooldowns and counters from SQLite', t => {
 const dir = mkdtempSync(join(tmpdir(), 'html-process-'));
 t.after(() => rmSync(dir, { recursive: true, force: true }));
 const moduleURL = new URL('../src/search.mjs', import.meta.url).href;
 const shared = `import { SearchService } from ${JSON.stringify(moduleURL)};
 const service = new SearchService({url:'https://fixture.example.org',stateDir:${JSON.stringify(dir)},intervalMs:0,htmlPolicy:{instances:['https://one.example.org/'],defaultLanguage:'en'},
 fetcher:async u=>new URL(u).pathname==='/config'?Response.json({version:'fixture',engines:['brave','bing'].map(name=>({name,enabled:true,categories:['general']}))}):Response.json({results:[]}),
 htmlTransport:async()=>new Response(null,{status:429,headers:{'retry-after':'1800'}})});`;
 const run = body => JSON.parse(execFileSync(process.execPath, ['--input-type=module','-e',shared + body], { encoding:'utf8' }));
 const before = run(`await service.search({query:'restart fixture',allow_html_fallback:true}); console.log(JSON.stringify(service.status().html_fallback));service.close();`);
 const after = run(`console.log(JSON.stringify(service.status().html_fallback));service.close();`);
 assert.equal(before.counters.network_requests, 1);
 assert.deepEqual(after, before);
 assert.equal(after.instances[0].cooling_down, true);
});

test('credential rotation preserves client identity and revocation rejects both credentials', async t => {
 const digest = token => createHash('sha256').update(token).digest('hex');
 const old = randomBytes(32).toString('base64url'), replacement = randomBytes(32).toString('base64url');
 const clients = [{id:'owner',token_sha256:digest(old),tools:['research_status']}];
 const platform = { call:async id=>({status:'ok',client_id:id}) };
 let server;
 const open = async () => { server = createHttpService({clients,platform}); await new Promise(r=>server.listen(0,'127.0.0.1',r)); };
 const stop = async () => new Promise(r=>server.close(r));
 t.after(async()=>{if(server.listening)await stop();});
 const call = token => fetch('http://127.0.0.1:'+server.address().port+'/v1/call',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({tool:'research_status'})});
 await open(); assert.equal((await call(old)).status,200);
 await stop(); clients[0]={...clients[0],token_sha256:digest(replacement)}; await open();
 assert.equal((await call(old)).status,401);
 const rotated = await call(replacement); assert.equal(rotated.status,200); assert.equal((await rotated.json()).client_id,'owner');
 await stop(); clients.length=0; await open();
 assert.equal((await call(old)).status,401); assert.equal((await call(replacement)).status,401);
});
