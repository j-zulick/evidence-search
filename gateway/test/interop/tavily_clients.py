"""Interop check: the official Tavily clients talk to the gateway's POST /search unchanged.

Starts tavily-fixture-server.mjs (real gateway HTTP service, synthetic search results), then calls it through
tavily-python's TavilyClient and LangChain's TavilySearch with only the base URL and key changed.
Run: pip install -r requirements.txt && python tavily_clients.py
"""
import json, os, subprocess, sys

here = os.path.dirname(os.path.abspath(__file__))
proc = subprocess.Popen(["node", os.path.join(here, "tavily-fixture-server.mjs")], stdout=subprocess.PIPE, text=True)
try:
    cfg = json.loads(proc.stdout.readline())
    base, key = cfg["base_url"], cfg["token"]

    from tavily import TavilyClient
    r = TavilyClient(api_key=key, api_base_url=base).search("free threaded python", max_results=2, exclude_domains=["spam.example"])
    assert [x["url"] for x in r["results"]] == ["https://docs.example.org/whatsnew/3.14.html", "https://peps.example.org/pep-0779/"], r
    assert r["answer"] is None and all("score" in x for x in r["results"]), r
    raw = TavilyClient(api_key=key, api_base_url=base).search("free threaded python", max_results=1, include_raw_content=True)
    assert raw["results"][0]["raw_content"].startswith("Full text of "), raw
    print("tavily-python: ok")

    from langchain_tavily import TavilySearch
    from langchain_tavily._utilities import TavilySearchAPIWrapper
    tool = TavilySearch(max_results=2, api_wrapper=TavilySearchAPIWrapper(tavily_api_key=key, api_base_url=base))
    out = tool.invoke({"query": "free threaded python"})
    out = json.loads(out) if isinstance(out, str) else out
    assert len(out["results"]) == 2 and out["results"][0]["url"].startswith("https://docs.example.org/"), out
    print("langchain-tavily: ok")
finally:
    proc.terminate()
