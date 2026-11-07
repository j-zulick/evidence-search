# Unit tests for the v3 address policy (no browser, no network beyond literal IPs).
import importlib.util, sys, types
src = open(sys.argv[1]).read().split("async def read(req):")[0]   # policy part only
m = types.ModuleType("p"); sys.modules["camoufox"] = types.ModuleType("camoufox"); ca = types.ModuleType("camoufox.async_api"); ca.AsyncCamoufox = object; sys.modules["camoufox.async_api"] = ca
aio = types.ModuleType("aiohttp"); aio.web = object; sys.modules["aiohttp"] = aio
exec(src, m.__dict__)
bad = ["http://127.0.0.1/", "http://169.254.169.254/metadata/v1/", "http://[::ffff:172.17.0.1]/", "http://[::ffff:a9fe:a9fe]/", "http://2886795265/", "http://0x7f000001/",
       "http://10.116.0.2:8090/", "http://[::1]/", "http://[fd00::1]/", "http://[64:ff9b::a9fe:a9fe]/", "http://[2002:a9fe:a9fe::1]/", "http://100.64.0.1/", "http://198.18.0.1/",
       "http://192.0.0.1/", "http://224.0.0.1/", "http://0.0.0.0/", "http://localhost/", "http://1.1.1.1:8080/", "http://1.1.1.1:6379/", "ftp://1.1.1.1/", "http://user:pw@1.1.1.1/", "file:///etc/passwd", "http://[::]/"]
good = ["http://1.1.1.1/", "https://8.8.8.8/", "http://[2606:4700:4700::1111]/"]
fails = [u for u in bad if m.public(u)] + [u for u in good if not m.public(u)]
assert m.chain_ok(["https://1.1.1.1/", "data:text/html,x", "blob:https://x/1", "about:blank"]) and not m.chain_ok(["https://1.1.1.1/", "http://169.254.169.254/"])
print("policy cases", len(bad) + len(good), "failures", fails); sys.exit(1 if fails else 0)
