import{safeFetch}from'./extraction.mjs';import{safeURL}from'./html/parser.mjs';
export class IndependentProvider{
 constructor({db,now=Date.now,fetcher=(url,signal)=>safeFetch(url,signal,{allowRedirects:false}),intervalMs=3000}){Object.assign(this,{db,now,fetcher,intervalMs});db.exec('CREATE TABLE IF NOT EXISTS independent_state(k TEXT PRIMARY KEY,value INTEGER NOT NULL)');}
 get(k){return this.db.prepare('SELECT value FROM independent_state WHERE k=?').get(k)?.value||0;}
 set(k,v){this.db.prepare('INSERT OR REPLACE INTO independent_state VALUES (?,?)').run(k,v);}
 status(){return{enabled:true,provider:'mwmbl_api',endpoint:'https://api.mwmbl.org/api/v2/search/',result_data_license:'CC BY-NC-SA 4.0 per provider terms; original source rights remain separate',monthly_local_ceiling:100,month:new Date(this.now()).toISOString().slice(0,7),used_this_month:this.get('month_'+new Date(this.now()).toISOString().slice(0,7)),cooldown_until:this.get('until')?new Date(this.get('until')).toISOString():null,privacy:'Only allow_independent_fallback=true requests with SafeSearch off can leave this server. Queries reach the external operator; upstream reported engine labels are unverified.'};}
 async search(args,sites,signal){
  if(args.time_range||args.categories!=='general'||args.pageno!==1||args.safesearch!=='0'||args.language!=='en')return{status:'unsupported_filters',results:[],limitations:['Independent API does not establish language, date or SafeSearch filtering. Requires en, general, first page, no time range and safesearch=0.']};
  if(this.get('until')>this.now())return{status:'cooldown',results:[],retry_at:new Date(this.get('until')).toISOString()};
  const month='month_'+new Date(this.now()).toISOString().slice(0,7);if(this.get(month)>=100)return{status:'quota_exhausted',results:[]};
  const last=this.db.prepare("SELECT value FROM metadata WHERE k='last_search'").get()?.value||0;const delay=Math.max(0,last+this.intervalMs-this.now());
  if(delay)await new Promise((resolve,reject)=>{const timer=setTimeout(done,delay);const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal.reason)};function done(){signal?.removeEventListener('abort',abort);resolve()}if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});
  signal?.throwIfAborted();this.set(month,this.get(month)+1);this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('last_search',?)").run(this.now());
  const url=new URL('https://api.mwmbl.org/api/v2/search/');url.searchParams.set('q',args.query);
  try{
   const response=await this.fetcher(url.href,signal);if(!/^application\/json/i.test(String(response.headers['content-type']||''))||response.body.length>1048576)throw Error('invalid_independent_response');
   const data=JSON.parse(response.body);if(!Array.isArray(data.results)||data.results.length>500)throw Error('invalid_independent_response');
   const seen=new Set(),results=[];let rejected=0;
   for(const r of data.results){if(typeof r.url!=='string'||r.url.length>4096){rejected++;continue}const normal=safeURL(r.url,'https://api.mwmbl.org/');if(!normal){rejected++;continue}const host=new URL(normal).hostname;if(sites.length&&!sites.some(s=>host===s||host.endsWith('.'+s))){rejected++;continue}if(seen.has(normal))continue;seen.add(normal);results.push({url:normal,title:String(r.title||'').slice(0,500),content:String(r.content||'').slice(0,1400),provider:'mwmbl_api',engines:null,published_date:null,reported_engine:typeof r.engine==='string'?r.engine.slice(0,80):null});if(results.length>=args.num_results)break;}
   this.set('failures',0);this.set('until',0);return{status:results.length?'partial':'no_results',results,rejected,checked_at:new Date(this.now()).toISOString(),limitations:['External provider results and engine labels are not independently attributed.','No SafeSearch, language or publication-date guarantee; review source relevance and versions.','Anonymous quota is shared by server IP; local ceiling counts gateway requests only.']};
  }catch{const n=Math.min(8,this.get('failures')+1);this.set('failures',n);this.set('until',this.now()+Math.min(21600000,900000*2**(n-1)));return{status:'failed',results:[],retry_at:new Date(this.get('until')).toISOString(),limitations:['Independent API unavailable or response invalid; no automatic retry.']};}
 }
}
