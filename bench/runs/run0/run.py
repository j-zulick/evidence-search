import json,subprocess,time,os
D=os.path.expanduser("~/bench-run0"); T=open(os.path.expanduser("~/research-platform/secrets/http-client.token")).read().strip()
def call(tool,args):
    out=subprocess.run(["curl","-s","-m","170","http://127.0.0.1:8788/v1/call","-H","Authorization: Bearer "+T,"-H","Content-Type: application/json","-d",json.dumps({"tool":tool,"arguments":args})],capture_output=True,text=True).stdout
    return json.loads(out)
for q in json.load(open(D+"/questions.json")):
    qid=q["id"]
    if os.path.exists(f"{D}/{qid}.json"): continue
    t0=time.time(); s=call("research_start",{"objective":q["question"],"budgets":{"max_seconds":300,"max_pages":10,"max_searches":10}})
    j=s.get("job_id")
    while j:
        p=call("research_progress",{"job_id":j})
        if p.get("state") in ("completed","failed","cancelled","partial"): break
        time.sleep(5)
    r=call("research_report",{"job_id":j}) if j else {"status":"start_failed","detail":s}
    r["_bench"]={"id":q["id"],"job_id":j,"wall_seconds":round(time.time()-t0,1),"progress":p if j else None}
    json.dump(r,open(f"{D}/{qid}.json","w"),indent=1)
    time.sleep(25)   # keeps the browser routes under their rate limits
open(D+"/DONE","w").write(time.strftime("%FT%TZ"))
