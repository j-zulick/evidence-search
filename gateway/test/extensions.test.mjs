import test from'node:test';import assert from'node:assert/strict';import{mkdtempSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{DatabaseSync}from'node:sqlite';
import{safeFetch,ExtendedReader,ExtractionController}from'../src/extraction.mjs';import{IndependentProvider}from'../src/independent-provider.mjs';import{SearchService}from'../src/search.mjs';
test('fetch security rejects private mixed DNS and public-to-private redirects before second request',async()=>{
 let calls=0;const resolver=async()=>[{address:'93.184.216.34',family:4}];
 await assert.rejects(safeFetch('https://fixture.example.org',null,{resolver:async()=>[{address:'93.184.216.34',family:4},{address:'127.0.0.1',family:4}],transport:async()=>{calls++}}));assert.equal(calls,0);
 await assert.rejects(safeFetch('https://fixture.example.org',null,{resolver,transport:async()=>{calls++;return{status:302,headers:{location:'http://169.254.169.254/'},body:Buffer.alloc(0)}}}));assert.equal(calls,1);
});
test('PDF and image pages keep source provenance; rendering requires explicit flag',async()=>{
 const tasks=[];const controller={fetcher:async()=>({final_url:'https://example.org/report.pdf',status:200,headers:{'content-type':'application/pdf'},body:Buffer.from('%PDF-')}),extract:async task=>{tasks.push(task);return{text:'[Page 1; pdf_text]\nOriginal source passage.',title:'PDF',mode:'pdf_text_ocr',pages:[{page:1,method:'pdf_text'}],total_pages:2,truncated:true,limitations:['first-page fixture']}}};
 const reader=new ExtendedReader({},controller);const page=await reader.read('https://example.org/report.pdf');assert.equal(tasks[0].kind,'pdf');assert.equal(page.coverage.truncated,true);assert.equal(page.source_url,'https://example.org/report.pdf');assert.ok(page.paragraphs[0].text.includes('Page 1'));
});
function independent(t,fetcher){const dir=mkdtempSync(join(tmpdir(),'independent-'));const db=new DatabaseSync(join(dir,'state'));db.exec("CREATE TABLE metadata(k TEXT PRIMARY KEY,value INTEGER)");const service=new IndependentProvider({db,now:()=>1000000,intervalMs:0,fetcher});t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});return service;}
const args={query:'site:docs.python.org documentation',language:'en',categories:'general',pageno:1,safesearch:'0',num_results:3};
const response=()=>({headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({results:[{url:'https://docs.python.org/3/',title:'Python',engine:'mwmbl'},{url:'https://attacker.example.org/',title:'Offsite'},{url:'http://127.0.0.1/',title:'Private'}]}))});
test('independent provider rejects unsupported filters without traffic and preserves unverified provenance',async t=>{
 let calls=0;const p=independent(t,async()=>{calls++;return response()});assert.equal((await p.search({...args,safesearch:'1'},['docs.python.org'])).status,'unsupported_filters');assert.equal(calls,0);
 const r=await p.search(args,['docs.python.org']);assert.equal(r.results.length,1);assert.equal(r.results[0].provider,'mwmbl_api');assert.equal(r.results[0].engines,null);assert.equal(r.rejected,2);assert.equal(calls,1);
});
test('independent quota and failure cooldown suppress further network calls persistently',async t=>{
 let calls=0;const p=independent(t,async()=>{calls++;throw Error('429')});assert.equal((await p.search(args,[])).status,'failed');assert.equal((await p.search(args,[])).status,'cooldown');assert.equal(calls,1);p.set('until',0);p.set('month_1970-01',100);assert.equal((await p.search(args,[])).status,'quota_exhausted');assert.equal(calls,1);
});
test('broker rejects nonexistent jobs and cross-origin resources without fetching',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'broker-'));let calls=0;const c=new ExtractionController({brokerSocket:join(dir,'broker.sock'),workerSocket:'/no-worker',resourceFetcher:async()=>{calls++}});await c.start();t.after(()=>{c.close();rmSync(dir,{recursive:true,force:true})});
 const{default:http}=await import('node:http');const post=body=>new Promise((resolve,reject)=>{const r=http.request({socketPath:c.brokerSocket,path:'/fetch',method:'POST'},res=>{res.resume();res.once('end',()=>resolve(res.statusCode))});r.on('error',reject);r.end(JSON.stringify(body))});
 assert.equal(await post({job:'missing',url:'https://example.org/'}),403);c.jobs.set('fixture',{origin:'https://example.org',requests:0,bytes:0,until:Date.now()+10000,signal:AbortSignal.timeout(10000)});assert.equal(await post({job:'fixture',url:'http://127.0.0.1/'}),403);assert.equal(calls,0);
});
test('gateway independent fallback requires operator enablement, request opt-in and no explicit engine selection',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'external-gateway-'));let calls=0;
 const s=new SearchService({url:'https://fixture.example.org',stateDir:dir,intervalMs:0,engines:['bing'],independentEnabled:true,independentFetcher:async()=>{calls++;return response()},fetcher:async u=>new URL(u).pathname==='/config'?Response.json({version:'fixture',engines:[{name:'bing',enabled:true,categories:['general']}]}):Response.json({results:[]})});t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true})});
 await s.search({query:'public test',safesearch:'0'});assert.equal(calls,0);await s.search({query:'public test',safesearch:'0',allow_independent_fallback:true,engines:['bing']});assert.equal(calls,0);
 const r=await s.search({query:'site:docs.python.org documentation',safesearch:'0',allow_independent_fallback:true});assert.equal(r.status,'partial');assert.equal(r.results[0].provider,'mwmbl_api');assert.equal(calls,1);const cached=await s.search({query:'site:docs.python.org documentation',safesearch:'0',allow_independent_fallback:true});assert.equal(cached.cache_hit,true);assert.equal(calls,1);
});
test('independent discovery survives a complete primary capability outage and refuses unsupported filters',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'outage-'));let calls=0;
 const s=new SearchService({url:'https://fixture.example.org',stateDir:dir,intervalMs:0,engines:['bing'],independentEnabled:true,independentFetcher:async()=>{calls++;return response()},fetcher:async()=>{throw Error('primary_unreachable')}});t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true})});
 const unsupported=await s.search({query:'public test',allow_independent_fallback:true});assert.equal(unsupported.status,'degraded');assert.equal(calls,0);
 const useful=await s.search({query:'site:docs.python.org documentation',safesearch:'0',allow_independent_fallback:true});assert.equal(useful.status,'partial');assert.equal(useful.primary_status,'unavailable');assert.equal(calls,1);
 await assert.rejects(s.search({query:'other public query'}));assert.equal(calls,1);
});
test('explicit rendering rejects a private initial address before starting a browser job',async()=>{
 let calls=0;const r=new ExtendedReader({}, {extract:async()=>{calls++}});await assert.rejects(r.read('http://169.254.169.254/metadata',undefined,{render:true}));assert.equal(calls,0);
});

test('safeFetch: a failed source response keeps its HTTP status apart from the error code', async () => {
 const resolver=async()=>[{address:'93.184.216.34',family:4}];
 for (const status of [404,503]) {
  const e=await safeFetch('https://fixture.example.org/listing',null,{resolver,transport:async()=>({status,headers:{'content-type':'text/html'},body:Buffer.from('x')})}).catch(x=>x);
  assert.equal(e.code,'page_http_error');assert.equal(e.http_status,status);
 }
});
