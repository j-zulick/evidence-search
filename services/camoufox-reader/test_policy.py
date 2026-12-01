# Unit tests for the v3 address policy (no browser, no network beyond literal IPs).
import importlib.util, sys, types
src = open(sys.argv[1]).read().split("async def read(req):")[0]   # policy part only
m = types.ModuleType("p"); sys.modules["camoufox"] = types.ModuleType("camoufox"); ca = types.ModuleType("camoufox.async_api"); ca.AsyncCamoufox = object; sys.modules["camoufox.async_api"] = ca
aio = types.ModuleType("aiohttp"); aio.web = object; sys.modules["aiohttp"] = aio
exec(src, m.__dict__)
bad = ["http://127.0.0.1/", "http://169.254.169.254/metadata/v1/", "http://[::ffff:172.17.0.1]/", "http://[::ffff:a9fe:a9fe]/", "http://2886795265/", "http://0x7f000001/",
       "http://10.0.0.2:8090/", "http://[::1]/", "http://[fd00::1]/", "http://[64:ff9b::a9fe:a9fe]/", "http://[2002:a9fe:a9fe::1]/", "http://100.64.0.1/", "http://198.18.0.1/",
       "http://192.0.0.1/", "http://224.0.0.1/", "http://0.0.0.0/", "http://localhost/", "http://1.1.1.1:8080/", "http://1.1.1.1:6379/", "ftp://1.1.1.1/", "http://user:pw@1.1.1.1/", "file:///etc/passwd", "http://[::]/"]
good = ["http://1.1.1.1/", "https://8.8.8.8/", "http://[2606:4700:4700::1111]/"]
fails = [u for u in bad if m.public(u)] + [u for u in good if not m.public(u)]
assert m.chain_ok(["https://1.1.1.1/", "data:text/html,x", "blob:https://x/1", "about:blank"]) and not m.chain_ok(["https://1.1.1.1/", "http://169.254.169.254/"])
print("policy cases", len(bad) + len(good), "failures", fails)
# /serp device emulation (desktop native; mobile and tablet as Firefox for Android UA + viewport).
full = open(sys.argv[1]).read()
d = types.ModuleType("d"); exec(full[full.index("DEVICES = {"):full.index("def jar(body, url):")], d.__dict__)
dfails = []
if d.device_context("desktop") != {}: dfails.append("desktop default")
if d.device_context("desktop", "UA-x") != {"user_agent": "UA-x"}: dfails.append("desktop keeps clearance UA")
mob = d.device_context("mobile", "UA-x")
if "Mobile" not in mob["user_agent"] or mob["viewport"]["width"] >= 600: dfails.append("mobile UA/viewport")
tab = d.device_context("tablet")
if "Tablet" not in tab["user_agent"] or tab["viewport"]["width"] < 600: dfails.append("tablet UA/viewport")
mob["viewport"]["width"] = 1
if d.DEVICES["mobile"]["viewport"]["width"] == 1: dfails.append("shared viewport mutated")
try: d.device_context("watch"); dfails.append("unknown device accepted")
except ValueError: pass
for name in ('"device": device', '"device_applied": True', '"bad_device"', '"session_applied": True', '"not_signed_in"', '"no_session_cookies"', '{"pws": 0}'):
    if name not in full: dfails.append("missing " + name)
print("device and session cases", 6 + 7, "failures", dfails)
# DuckDuckGo: a page with no results and no "no results" message is reported with a short summary, never its text.
g = types.ModuleType("g"); g.re = __import__("re"); exec(full[full.index('DDG_DIAG_JS = """'):full.index("_KL = re.compile")], g.__dict__)
gfails = []
s1 = g.ddg_page_summary({"title": "DuckDuckGo", "markers": ["header"], "text": "Unfortunately, bots use DuckDuckGo too. Please complete the following challenge."})
if s1 != {"title": "DuckDuckGo", "markers": ["header"], "challenge_text": True}: gfails.append("challenge page")
s2 = g.ddg_page_summary({"title": "x" * 500, "markers": ["m%d" % i for i in range(50)], "text": "ordinary page"})
if len(s2["title"]) != 120 or len(s2["markers"]) != 20 or s2["challenge_text"] or "text" in s2: gfails.append("limits")
for name in ('"unrecognised_page"', 'if not d.get("no_results_message")'):
    if name not in full: gfails.append("missing " + name)
for name in ('SLIM_HTML_JS', "script, style, noscript", 'html_omitted', '3_000_000'):
    if name not in full: gfails.append("missing " + name)
print("ddg diagnosis cases", 3, "failures", gfails)
sys.exit(1 if fails or dfails or gfails else 0)
