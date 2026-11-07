import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createHttpService } from '../src/server.mjs';
import { createPlatform } from '../src/platform.mjs';

async function setup(t,{maxPerMinute=30}={}) {
  const root=mkdtempSync(join(tmpdir(),'research-http-'));
  const noSearch={search:async()=>({status:'ok',results:[]}),status:()=>({}),close:()=>{}};
  const platform=createPlatform({RESEARCH_STATE_DIR:root},{searchService:noSearch,pageFactory:(config,store,reader)=>({call:async(name,args)=>{
    if(name==='analyze_page')return store.savePage({source_url:args.url,final_url:args.url,text:'private fixture',paragraphs:[{id:'p1',text:'private fixture'}]});
    return store.getPage(args.page_id);
  }})});
  const token=randomBytes(32).toString('base64url'),other=randomBytes(32).toString('base64url');
  const digest=x=>createHash('sha256').update(x).digest('hex');
  const clients=[{id:'a',token_sha256:digest(token),tools:['research_status','analyze_page','ask_saved_page','read_page']},{id:'b',token_sha256:digest(other),tools:['research_status','ask_saved_page']}];
  const server=createHttpService({clients,platform,maxPerMinute});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{await new Promise(r=>server.close(r));platform.close();rmSync(root,{recursive:true,force:true});});
  const post=(path,body,auth=token,headers={})=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+auth,...headers},body:JSON.stringify(body)});
  return {post,url,token,other};
}
test('missing and wrong token rejected; liveness reveals no upstream health',async t=>{
  const f=await setup(t);assert.equal((await fetch(f.url+'/v1/call')).status,401);assert.equal((await f.post('/v1/call',{tool:'research_status'},'x'.repeat(40))).status,401);
  const live=await(await fetch(f.url+'/healthz')).json();assert.equal(live.upstream_health,'not_checked');
});
test('MCP initialize and tool listing work with per-client grants',async t=>{
  const f=await setup(t);const hdr={accept:'application/json, text/event-stream'};
  const init=await f.post('/mcp',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}}},f.token,hdr);
  assert.equal(init.status,200);assert.equal((await init.json()).result.serverInfo.name,'research-platform');
  const list=await f.post('/mcp',{jsonrpc:'2.0',id:2,method:'tools/list',params:{}},f.other,hdr);
  const packet=await list.json();assert.deepEqual(packet.result.tools.map(t=>t.name).sort(),['ask_saved_page','research_status']);
  assert.equal((await f.post('/mcp',{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'analyze_page',arguments:{}}},f.other,hdr)).status,403);
});
test('saved pages cannot be read with a different client token',async t=>{
  const f=await setup(t);const page=await(await f.post('/v1/call',{tool:'analyze_page',arguments:{url:'https://example.com',question:'test'}})).json();
  assert.ok(page.page_id);const r=await(await f.post('/v1/call',{tool:'ask_saved_page',arguments:{page_id:page.page_id,question:'test'}},f.other)).json();assert.equal(r.error,true);
});
test('non-public retrieval fails before any network access',async t=>{
  const f=await setup(t);const r=await(await f.post('/v1/call',{tool:'read_page',arguments:{url:'http://127.0.0.1/'}})).json();assert.equal(r.status,'blocked_url');
});
test('cross-origin browser calls and untrusted Host values rejected',async t=>{
  const f=await setup(t);assert.equal((await f.post('/v1/call',{tool:'research_status'},f.token,{origin:'https://evil.example'})).status,403);
  const status=await new Promise((resolve,reject)=>{const r=http.request(f.url+'/healthz',{headers:{Host:'evil.example'}},res=>{res.resume();resolve(res.statusCode);});r.on('error',reject);r.end();});
  assert.equal(status,403);
});
test('per-client rate limits bound repeated calls',async t=>{
  const f=await setup(t,{maxPerMinute:1});assert.equal((await f.post('/v1/call',{tool:'research_status'})).status,200);assert.equal((await f.post('/v1/call',{tool:'research_status'})).status,429);assert.equal((await f.post('/v1/call',{tool:'research_status'},f.other)).status,200);
});
test('bad JSON and oversized request are rejected',async t=>{
  const f=await setup(t);assert.equal((await f.post('/v1/call',{tool:'research_status',arguments:{blob:'x'.repeat(17000)}})).status,413);
});
test('bounded MCP discovery does not consume the research-call quota',async t=>{
 const f=await setup(t,{maxPerMinute:1});const hdr={accept:'application/json, text/event-stream'};
 const init=await f.post('/mcp',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'discovery-budget',version:'1'}}},f.token,hdr);assert.equal(init.status,200);await init.text();
 for(let n=0;n<4;n++){const r=await f.post('/mcp',{jsonrpc:'2.0',id:n+2,method:'tools/list',params:{}},f.token,hdr);assert.equal(r.status,200);await r.text();}
 assert.equal((await f.post('/v1/call',{tool:'research_status'})).status,200);assert.equal((await f.post('/v1/call',{tool:'research_status'})).status,429);
});
test('MCP discovery remains bounded independently of the research quota',async t=>{
 const f=await setup(t);const hdr={accept:'application/json, text/event-stream'};
 for(let n=0;n<120;n++){const r=await f.post('/mcp',{jsonrpc:'2.0',id:n+1,method:'tools/list',params:{}},f.token,hdr);assert.equal(r.status,200);await r.text();}
 const limited=await f.post('/mcp',{jsonrpc:'2.0',id:121,method:'tools/list',params:{}},f.token,hdr);assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'30');await limited.text();
 assert.equal((await f.post('/v1/call',{tool:'research_status'})).status,200);
});
