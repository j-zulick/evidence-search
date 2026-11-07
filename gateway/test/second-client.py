"""Independent standard-library HTTPS client; reads only its own approved credential."""
import json,os,pathlib,urllib.request,urllib.error
root=pathlib.Path(__file__).resolve().parent.parent
token=(os.environ.get('GATEWAY_TOKEN') or (root/'secrets/http-client.token').read_text()).strip()
base=os.environ.get('GATEWAY_CALL_URL','http://127.0.0.1:8788/v1/call')
def call(tool,args=None):
 r=urllib.request.Request(base,data=json.dumps({'tool':tool,'arguments':args or {}}).encode(),headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
 with urllib.request.urlopen(r,timeout=170) as f:return json.load(f)
report={'client':'independent Python HTTPS client on owner Mac','endpoint':base,'checks':{}}
status=call('research_status');assert status['status']=='ok' and status['deployment']=='server';report['checks']['status']='passed'
result=call('research_search',{'query':'site:docs.searxng.org search API','num_results':3});assert result['results'];assert all(urllib.parse.urlparse(r['url']).hostname=='docs.searxng.org' for r in result['results']);report['checks']['search']={'status':result['status'],'results':len(result['results'])}
page=call('read_page',{'url':'https://docs.searxng.org/dev/search_api.html','max_chars':1000});assert page['status']=='ok' and page['text'];report['checks']['page_read']='passed'
primary=json.loads((root/'outputs/remote-mcp-verification.json').read_text())
isolation=call('ask_saved_page',{'page_id':primary['checks']['analysis']['page_id'],'question':'Can this independent client read another client snapshot?'})
assert isolation.get('error') is True and isolation.get('status')=='not_found';report['checks']['client_isolation']='passed'
(root/'outputs/second-client-verification.json').write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report,indent=2))
