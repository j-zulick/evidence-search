import http from 'node:http';
import{randomBytes}from'node:crypto';
import{chmodSync,existsSync,unlinkSync}from'node:fs';
import{pageURL,resolvePublic,pinnedRequest,extractPage}from'../vendor/page-analysis/src/reader.js';
import{hash,fail,ToolError}from'../vendor/page-analysis/src/common.js';

export async function safeFetch(value,parent,{resolver,transport=pinnedRequest,allowRedirects=true}={}){
 const signal=AbortSignal.any([AbortSignal.timeout(15000),...(parent?[parent]:[])]);let url=pageURL(value);const redirects=[];
 for(let hop=0;hop<=5;hop++){
  signal.throwIfAborted();const address=await resolvePublic(url,resolver,signal);const r=await transport(url,address,signal);
  if([301,302,303,307,308].includes(r.status)){
   if(!allowRedirects)fail('read_error','Redirects are disabled for this provider.');
   if(hop===5)fail('redirect_limit','Too many redirects.');if(!r.headers.location)fail('read_error','Redirect has no destination.');const next=pageURL(new URL(r.headers.location,url).href);redirects.push({url:url.href,status:r.status,location:next.href});url=next;continue;
  }
  if(r.status<200||r.status>=300)throw Object.assign(new ToolError('page_http_error','Source returned a failed response.'),{http_status:r.status});
  if(String(r.headers['content-encoding']||'identity')!=='identity')fail('unsupported_content','Compressed representations are unsupported.');
  return{...r,final_url:url.href,redirects};
 }
}
export function socketCall(path,body,signal){
 return new Promise((resolve,reject)=>{
  const request=http.request({socketPath:path,path:'/extract',method:'POST',signal,headers:{'content-type':'application/json'}},response=>{
   let bytes=0;const parts=[];response.on('error',reject);
   response.on('data',part=>{bytes+=part.length;if(bytes>700000){request.destroy();reject(Error('worker_output_limit'));}else parts.push(part);});
   response.on('end',()=>{if(response.statusCode!==200)return reject(Error(response.statusCode===429?'worker_busy':'worker_failed'));try{resolve(JSON.parse(Buffer.concat(parts)))}catch{reject(Error('invalid_worker_response'))}});
  });request.on('error',reject);request.end(JSON.stringify(body));
 });
}
export class ExtractionController{
 constructor({workerSocket,brokerSocket,fetcher=safeFetch,resourceFetcher}={}){this.workerSocket=workerSocket;this.brokerSocket=brokerSocket;this.fetcher=fetcher;this.resourceFetcher=resourceFetcher;this.jobs=new Map();this.server=null;this.metrics={jobs:0,failures:0,broker_requests:0,broker_denials:0};}
 async start(){
  if(existsSync(this.brokerSocket))unlinkSync(this.brokerSocket);
  this.server=http.createServer(async(req,res)=>{
   const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(data));};
   try{
    if(req.method!=='POST'||req.url!=='/fetch')return send(404,{});
    let raw='';for await(const part of req){raw+=part;if(raw.length>6000)return send(413,{})}
    const input=JSON.parse(raw),job=this.jobs.get(input.job);if(!job||job.signal.aborted||job.until<Date.now())return send(403,{});
    const url=pageURL(input.url);if(url.origin!==job.origin||++job.requests>20)throw Error('broker_policy');
    this.metrics.broker_requests++;
    // Resolve/pin each resource and each redirect; cross-origin redirects cannot escape the job origin.
    if(job.bytes>=6*1024*1024)throw Error('broker_byte_limit');
    const remaining=6*1024*1024-job.bytes;
    const r=this.resourceFetcher ? await this.resourceFetcher(url,job.signal) : await (async()=>{const address=await resolvePublic(url,undefined,job.signal);return pinnedRequest(url,address,job.signal,{maxBytes:Math.min(2097152,remaining)})})();
    job.bytes+=r.body.length;if(job.bytes>6*1024*1024)throw Error('broker_byte_limit');
    const encoding=String(r.headers['content-encoding']||'identity');if(encoding!=='identity')throw Error('unsupported_encoding');
    const headers={};for(const key of ['content-type','location','content-security-policy'])if(r.headers[key])headers[key]=String(r.headers[key]).slice(0,4096);
    // No Set-Cookie, authorization, referrer, caller headers or private state is forwarded.
    if([301,302,303,307,308].includes(r.status)&&headers.location){const target=pageURL(new URL(headers.location,url).href);if(target.origin!==job.origin)throw Error('cross_origin_redirect');}
    send(200,{status:r.status,headers,body:r.body.toString('base64')});
   }catch{this.metrics.broker_denials++;if(!res.headersSent)send(403,{error:'broker_denied'});else res.destroy();}
  });this.server.requestTimeout=35000;this.server.headersTimeout=5000;await new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(this.brokerSocket,resolve)});chmodSync(this.brokerSocket,0o600);
 }
 async extract(task,parent){
  if(this.jobs.size>=2)fail('worker_busy','Extraction worker is busy.');
  const signal=AbortSignal.any([AbortSignal.timeout(42000),...(parent?[parent]:[])]);signal.throwIfAborted();const id=randomBytes(24).toString('hex');
  const job={origin:task.url? pageURL(task.url).origin:null,until:Date.now()+32000,requests:0,bytes:0,signal};this.jobs.set(id,job);this.metrics.jobs++;
  try{const r=await socketCall(this.workerSocket,{...task,job:id},signal);if(typeof r.text!=='string'||!r.text.trim()||r.text.length>200000||!Array.isArray(r.limitations))fail('extraction_failed','Invalid extraction.');return r;}
  catch(e){this.metrics.failures++;if(e.code)throw e;fail(e.message==='worker_busy'?'worker_busy':'extraction_failed','Isolated extraction did not complete.');}
  finally{this.jobs.delete(id);}
 }
 status(){return{enabled:true,worker:'network-isolated Unix-socket worker',rendering:'explicit render=true; same-origin public GET only',pdf:'automatic, first 10 pages',ocr:'English, at most 3 PDF pages; bounded PNG/JPEG',limits:{input_bytes:2097152,render_requests:20,render_total_bytes:6291456,worker_deadline_ms:42000},metrics:this.metrics};}
 close(){this.server?.close();}
}
export class ExtendedReader{
 constructor(config,controller){this.config=config;this.controller=controller;}
 async read(value,signal,options={}){
  const source=pageURL(value).href;let result,final=source;
  if(options.render){await resolvePublic(pageURL(source),undefined,AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])]));result=await this.controller.extract({kind:'render',url:source},signal);final=pageURL(result.final_url).href;if(new URL(final).origin!==new URL(source).origin)fail('blocked_url','Cross-origin navigation was blocked.');}
  else{
   const response=await this.controller.fetcher(source,signal);final=response.final_url;const type=String(response.headers['content-type']||'').toLowerCase();
   if(type.startsWith('application/pdf')||type.startsWith('image/png')||type.startsWith('image/jpeg'))result=await this.controller.extract({kind:type.startsWith('application/pdf')?'pdf':'image',body:response.body.toString('base64')},signal);
   else return{...extractPage(response,final,options),source_url:source,redirects:response.redirects||[]};
  }
  if(result.text.length>200000&&!options.allowLargeText)fail('page_too_large','Extraction exceeds the analysis limit.');
  const text=result.text.trim();return{source_url:source,final_url:final,title:result.title,text,paragraphs:text.split(/\n\s*\n/).filter(x=>x.trim()).map((text,i)=>({id:'p'+(i+1),text})),content_hash:hash(text),reader_version:'isolated-extraction-1',publication_date:null,coverage:{mode:result.mode,truncated:!!result.truncated,pages:result.pages||null,total_pages:result.total_pages||null},limitations:result.limitations};
 }
}
