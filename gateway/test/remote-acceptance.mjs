import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const token=(process.env.GATEWAY_TOKEN||readFileSync(root+'secrets/codex.token','utf8')).trim();
const url=process.env.GATEWAY_MCP_URL||'http://127.0.0.1:8788/mcp';
const report={checked_at:new Date().toISOString(),client:'Codex registration credential; direct MCP protocol acceptance',endpoint:url,checks:{}};
let id=0;
async function rpc(method,params={}) {
 const r=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params}),signal:AbortSignal.timeout(170000),redirect:'error'});
 assert.equal(r.status,200,'MCP HTTPS status');let v=await r.json();assert.ok(!v.error,'MCP protocol error');return v.result;
}
async function call(name,args={}){let r=await rpc('tools/call',{name,arguments:args});assert.ok(!r.isError,'MCP tool failed');return JSON.parse(r.content[0].text);}
for(const [name,auth] of [['missing',null],['wrong','Bearer '+ 'x'.repeat(43)]]){
 const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body:'{}',redirect:'error'});assert.equal(r.status,401);report.checks[name+'_credential']='rejected_401';
}
const init=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'codex-research-acceptance',version:'1'}});report.checks.initialize=init.serverInfo;
const inventory=await rpc('tools/list');assert.equal(inventory.tools.length,6);report.checks.tools=inventory.tools.map(t=>t.name);
const status=await call('research_status');assert.equal(status.deployment,'server');report.checks.server_status='passed';
const search=await call('research_search',{query:'site:docs.searxng.org search API',num_results:3});assert.ok(search.results.length);assert.ok(search.results.every(r=>new URL(r.url).hostname==='docs.searxng.org'));report.checks.search={status:search.status,results:search.results.length,engines:[...new Set(search.results.flatMap(r=>r.engines))]};
const analysis=await call('analyze_page',{url:'https://docs.searxng.org/dev/search_api.html',question:'Which endpoints and HTTP methods support search, and which parameter selects JSON output? Give concise source-supported facts.',max_reply_tokens:800});assert.equal(analysis.status,'ok');assert.ok(analysis.evidence.length);report.checks.analysis={status:analysis.status,model:analysis.model,analysis_id:analysis.analysis_id,page_id:analysis.page_id,cache:analysis.cache,requests:analysis.usage_this_call?.requests};
const evidence=await call('read_evidence',{analysis_id:analysis.analysis_id,evidence_id:analysis.evidence[0].id,max_chars:1000});assert.ok(evidence.passage);report.checks.evidence={status:evidence.status,source_url:evidence.source_url};
const followup=await call('ask_saved_page',{page_id:analysis.page_id,question:'Which time_range values does the saved documentation list? State that this is a saved snapshot.',max_reply_tokens:600});assert.equal(followup.status,'ok');assert.equal(followup.cache.freshness,'saved_snapshot_not_revalidated');report.checks.followup={status:followup.status,freshness:followup.cache.freshness};
writeFileSync(root+'outputs/remote-mcp-verification.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
