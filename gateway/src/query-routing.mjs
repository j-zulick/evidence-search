// Model-free routing and rank fusion. Matching measures topical clues, not truth.
export const ROUTING_VERSION = 'rules-rrf-v2';
// Google CSE uses Google's keyless public endpoint, which throttles this host (HTTP 429). Automatic routing
// no longer selects it; an explicit engines:['google cse'] request still works and still honours cooldowns.
export const EXPLICIT_ONLY = new Set(['google cse']);
// routing-20261110: with RESEARCH_BROWSER_ROUTING=on, SearXNG's google/duckduckgo engines (CAPTCHA-blocked from this
// server) are left out of automatic routing; the gateway sends those names to the private-browser tools instead.
export const BROWSER_ROUTED = new Set(process.env.RESEARCH_BROWSER_ROUTING === 'on' ? ['duckduckgo', 'google'] : []);
// Yahoo (added 0.9.0) draws largely on Bing's index: it is last in every list, a fallback when Brave is rate-limited,
// and its agreement with Bing is not independent evidence.
const PREFERENCES = {
 general: ['brave', 'bing', 'google cse', 'duckduckgo', 'yahoo'],
 technical: ['brave', 'google cse', 'bing', 'duckduckgo', 'yahoo'],
 scholarly: ['google cse', 'brave', 'bing', 'duckduckgo', 'yahoo'],
 news: ['bing', 'brave', 'google cse', 'duckduckgo', 'yahoo'],
 comparison: ['brave', 'duckduckgo', 'google cse', 'bing', 'yahoo'],
};
const STOP = new Set('a an and are as at be by for from how in is it of on or the this to what which with'.split(' '));
export function queryKind(args) {
 const q=args.query.toLowerCase();
 if(args.categories==='news'||/\b(latest|breaking|news|announced|announcement|today)\b/.test(q))return 'news';
 if(args.categories==='science'||/\b(paper|papers|research study|clinical|doi|arxiv|pubmed|systematic review)\b/.test(q))return 'scholarly';
 if(args.categories==='it'||/\b(api|sdk|documentation|docs|github|javascript|python|docker|error|install|typescript|reference)\b/.test(q))return 'technical';
 if(/\b(vs|versus|compare|comparison|alternatives|best)\b/.test(q))return 'comparison';
 return 'general';
}
export function topicMatch(query,result) {
 const words=[...new Set(query.toLowerCase().replace(/site:\S+/g,' ').match(/[a-z0-9][a-z0-9+#.-]*/g)||[])].filter(w=>w.length>1&&!STOP.has(w));
 if(!words.length)return 0;
 const text=(result.title+' '+result.content+' '+result.url).toLowerCase();
 return words.filter(w=>text.includes(w)).length/words.length;
}
export function routeQuery(args, engines, config, states=[], observations=[]) {
 const kind=queryKind(args), meta=new Map(config.engines.map(e=>[e.name,e]));
 const omitted=[],allowed=[];
 for(const name of engines){
  const e=meta.get(name);
  const reason=BROWSER_ROUTED.has(name)?'browser_routed':!e?.enabled?'unavailable':EXPLICIT_ONLY.has(name)?'explicit_only':!e.categories?.includes(args.categories)?'category_not_supported':args.time_range&&e.time_range_support!==true?'time_range_not_supported':states.some(s=>s.name===name&&s.until>args.now)?'cooldown':null;
  if(reason)omitted.push({engine:name,reason});else allowed.push(name);
 }
 const preference=PREFERENCES[kind];
 const scored=allowed.map(name=>{
  const history=observations.find(o=>o.engine===name&&o.kind===kind);
  // Small, smoothed operational adjustment; no raw queries or user feedback stored.
  const reliability=history?(history.successes+2)/(history.samples+4):0.5;
  const topical=history?history.topical_total/Math.max(1,history.samples):0.5;
  const adjustment=0.20*(reliability-0.5)+0.10*(topical-0.5);
  return {engine:name,score:1-(preference.indexOf(name)<0?4:preference.indexOf(name))*0.08+adjustment};
 }).sort((a,b)=>b.score-a.score||a.engine.localeCompare(b.engine));
 return {version:ROUTING_VERSION,mode:'automatic',kind,initial:scored.slice(0,2).map(x=>x.engine),reserve:scored.slice(2,3).map(x=>x.engine),omitted,max_engine_requests:3,reason:'Query intent, supported filters, cooldowns and smoothed operational/topical history; no model call.',history_scope:'Aggregate engine/query-kind counts and lexical match; not factual-quality learning.'};
}
export function identityURL(raw) {
 const u=new URL(raw);u.hash='';
 for(const key of [...u.searchParams.keys()])if(/^utm_/i.test(key)||['gclid','fbclid','msclkid'].includes(key.toLowerCase()))u.searchParams.delete(key);
 return u.href;
}

export function sourcePreference(query,result) {
 const u=new URL(result.url),kind=queryKind({query}),host=u.hostname.toLowerCase();
 const generic=new Set('latest news documentation docs api sdk paper papers research study announcements official differences versus compare comparison best'.split(' '));
 const terms=(query.toLowerCase().replace(/site:\S+/g,' ').match(/[a-z0-9][a-z0-9.+-]*/g)||[]).map(x=>x.replace(/[^a-z0-9]/g,'')).filter(x=>x.length>2&&!STOP.has(x)&&!generic.has(x));
 const publisherMatch=host.split('.').some(label=>terms.includes(label.replace(/[^a-z0-9]/g,'')));
 const scholarly=['arxiv.org','doi.org','aclanthology.org','acm.org','ieee.org','nature.com','science.org','springer.com','sciencedirect.com','nih.gov','biorxiv.org','medrxiv.org','neurips.cc'].some(h=>host===h||host.endsWith('.'+h));
 const factor=kind==='scholarly'&&scholarly?1.8:publisherMatch?1.8:1;
 return {factor,publisher_match:publisherMatch,scholarly_source:scholarly};
}

export function fuseResults(entries,query,{limit=8,siteRestricted=false}={}) {
 const merged=new Map();
 for(const {engine,results}of entries){
  const seen=new Set();
  for(const [index,r]of results.entries()){
   const id=identityURL(r.url);if(seen.has(id))continue;seen.add(id);
   const rank=r.source_rank||index+1;
   let item=merged.get(id);
   if(!item){item={...r,engines:[],ranking:{method:'rrf+lexical+domain-diversity',rrf:0,topic_match:0,observations:[]}};delete item.source_rank;merged.set(id,item);}
   if(!item.engines.includes(engine))item.engines.push(engine);
   item.ranking.rrf+=1/(60+rank);
   item.ranking.observations.push({engine,rank,url:r.url});
   item.ranking.topic_match=Math.max(item.ranking.topic_match,topicMatch(query,r));
  }
 }
 const candidates=[...merged.values()];
 for(const r of candidates){r.ranking.source_preference=sourcePreference(query,r);r.ranking.base_score=r.ranking.rrf*(0.1+0.9*r.ranking.topic_match)*r.ranking.source_preference.factor;}
 const selected=[],domains=new Map();
 while(candidates.length&&selected.length<limit){
  const score=r=>r.ranking.base_score/(1+(siteRestricted||r.ranking.source_preference.publisher_match?0:0.15)*(domains.get(new URL(r.url).hostname)||0));
  candidates.sort((a,b)=>score(b)-score(a)||b.ranking.topic_match-a.ranking.topic_match||a.url.localeCompare(b.url));
  const r=candidates.shift();r.ranking.score=score(r);selected.push(r);
  const host=new URL(r.url).hostname;domains.set(host,(domains.get(host)||0)+1);
 }
 return selected;
}
export function needsExpansion(entries,args,attempts) {
 const all=fuseResults(entries,args.query,{limit:20,siteRestricted:args.query.includes('site:')});
 return all.length<Math.min(args.num_results,4)||all.filter(r=>r.ranking.topic_match>=0.4).length<Math.min(args.num_results,2)||attempts.some(a=>a.status==='failed');
}
