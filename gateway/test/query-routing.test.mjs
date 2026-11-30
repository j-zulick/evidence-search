import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir}from'node:os';import{join}from'node:path';
import{routeQuery,fuseResults,identityURL,needsExpansion}from'../src/query-routing.mjs';
import{SearchService}from'../src/search.mjs';
const names=['brave','bing','duckduckgo','google cse'];
const config={version:'fixture',engines:names.map(name=>({name,enabled:true,categories:['general'],time_range_support:name!=='bing'}))};
const args={query:'Python documentation',categories:'general',num_results:5,now:1000};
const result=(url,title='Python documentation')=>({url,title,content:title,engines:[],source_rank:1});
test('query intent selects compatible engines; explicit capability exclusions remain visible',()=>{
 assert.deepEqual(routeQuery(args,names,config).initial,['brave','bing']);
 const r=routeQuery({...args,query:'latest news',time_range:'month'},names,config);
 assert.ok(!r.initial.includes('bing'));assert.ok(r.omitted.some(x=>x.engine==='bing'&&x.reason==='time_range_not_supported'));
 assert.ok(!routeQuery(args,names,config,[{name:'brave',until:2000}]).initial.includes('brave'));
});
test('fusion lets the second engine first result beat the first engine tail before limit',()=>{
 const a=Array.from({length:10},(_,i)=>({...result('https://a.example/'+i),source_rank:i+1}));
 const b=[result('https://b.example/official')];
 const r=fuseResults([{engine:'brave',results:a},{engine:'bing',results:b}],args.query,{limit:2});
 assert.ok(r.some(x=>x.url==='https://b.example/official'));assert.ok(r.every(x=>x.ranking.observations.length));
});
test('tracking aliases merge, identity parameters survive, and duplicate copies within one engine get one vote',()=>{
 assert.equal(identityURL('https://a.example/x?id=2&utm_source=a#x'),'https://a.example/x?id=2');
 const r=fuseResults([{engine:'brave',results:[result('https://a.example/x?id=2'),result('https://a.example/x?id=2&utm_source=a')]},{engine:'bing',results:[result('https://a.example/x?id=2#part'),result('https://a.example/x?id=3')]}],args.query);
 assert.equal(r.length,2);assert.deepEqual(r[0].engines,['brave','bing']);assert.equal(r[0].ranking.observations.length,2);
});
test('topic match and domain diversity improve the shortlist without fabricating evidence',()=>{
 const r=fuseResults([{engine:'brave',results:[result('https://a.example/1','unrelated casino'),{...result('https://b.example/docs'),source_rank:2}]}],args.query);
 assert.equal(r[0].url,'https://b.example/docs');assert.equal(r[0].ranking.topic_match,1);
});
function fixture(t,handler,extra={}){
 const root=mkdtempSync(join(tmpdir(),'routing-'));let now=1000,calls=[];
 const options={url:'https://search.example',stateDir:root,engines:names,intervalMs:0,now:()=>now,routingEnabled:true,fetcher:async url=>{const u=new URL(url);if(u.pathname==='/config')return Response.json(config);calls.push(u);return Response.json(await handler(u));},...extra};
 let s=new SearchService(options);t.after(()=>{s.close();rmSync(root,{recursive:true,force:true})});
 return{get s(){return s},calls,restart(){s.close();s=new SearchService(options)},advance(){now+=301000}};
}
const healthy=u=>({results:Array.from({length:5},(_,i)=>({...result('https://'+u.searchParams.get('engines').replaceAll(' ','-')+'.example/'+i),engines:[u.searchParams.get('engines')],source_rank:i+1})),unresponsive_engines:[]});
test('automatic routing makes two requests with adequate coverage and caches its explanation',async t=>{
 const f=fixture(t,healthy);const r=await f.s.search({query:args.query});
 assert.equal(f.calls.length,2);assert.deepEqual(r.routing.queried,['brave','bing']);assert.ok(r.results.every(x=>x.ranking));
 f.restart();assert.equal((await f.s.search({query:args.query})).cache_hit,true);assert.equal(f.calls.length,2);
});
test('weak coverage expands once, never exceeds three requests, and stores no raw query telemetry',async t=>{
 const f=fixture(t,()=>({results:[]}));const r=await f.s.search({query:args.query});assert.equal(f.calls.length,3);assert.equal(r.status,'degraded');
 const rows=f.s.db.prepare('SELECT * FROM routing_observations').all();assert.equal(rows.length,3);assert.ok(rows.every(x=>!('query'in x)));assert.equal(f.s.status().engines.length,0);
});
test('explicit engine selection stays exact and cannot re-enable direct Google',async t=>{
 const f=fixture(t,healthy);const r=await f.s.search({query:args.query,engines:['duckduckgo']});assert.equal(f.calls.length,1);assert.equal(r.routing.mode,'explicit');assert.deepEqual(r.results[0].engines,['duckduckgo']);
 assert.throws(()=>f.s.search({query:args.query,engines:['google']}),/engine_not_allowed/);
});
test('explicit four engine comparison is supported but automatic routing stays bounded',async t=>{
 const f=fixture(t,healthy);await f.s.search({query:args.query,engines:names});assert.equal(f.calls.length,4);
});
test('unsupported explicit filters fail before traffic; automatic mode preserves filters and switches compatible engines',async t=>{
 const f=fixture(t,healthy);await assert.rejects(()=>f.s.search({query:args.query,engines:['bing'],time_range:'month'}),/time_range_not_supported/);assert.equal(f.calls.length,0);
 const r=await f.s.search({query:args.query,time_range:'month'});assert.ok(r.results.length);assert.ok(f.calls.every(u=>u.searchParams.get('time_range')==='month'&&u.searchParams.get('engines')!=='bing'));
});
test('route failure cooldown survives restart and selection does not retry suspended engines',async t=>{
 const f=fixture(t,u=>u.searchParams.get('engines')==='brave'?{results:[],unresponsive_engines:[['brave','CAPTCHA']]}:healthy(u));
 await f.s.search({query:args.query});f.restart();f.advance();f.calls.length=0;
 const r=await f.s.search({query:'Python SDK documentation'});assert.ok(r.routing.omitted.some(x=>x.engine==='brave'&&x.reason==='cooldown'));assert.ok(f.calls.every(u=>u.searchParams.get('engines')!=='brave'));
});
test('all engines cooling down does not contact them or erase cooldowns',async t=>{
 const f=fixture(t,healthy);for(const name of names)f.s.db.prepare('INSERT INTO engines VALUES (?,1,999999)').run(name);
 const r=await f.s.search({query:args.query});assert.equal(r.status,'degraded');assert.equal(f.calls.length,0);assert.equal(r.routing.omitted.length,4);
});
test('aggregate operational history can adjust a close preference without admitting unsupported engines',()=>{
 const r=routeQuery({...args,query:'general question'},names,config,[],[{engine:'bing',kind:'general',samples:100,successes:100,topical_total:100},{engine:'brave',kind:'general',samples:100,successes:1,topical_total:0}]);
 assert.equal(r.initial[0],'bing');assert.ok(r.initial.every(x=>names.includes(x)));
});
