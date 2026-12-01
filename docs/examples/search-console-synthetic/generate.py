# Generates the synthetic Search Console export and SerpVet looks in this folder (deterministic: same seed, same files).
# Run from this folder: python3 generate.py
import csv, json, random
random.seed(20261201)
SITE = "https://dealer.example"
# query, page, stage, ai_overview_seen, base impressions (P1, desktop+mobile), base position
Q = [
 ("how to tell if a used truck has original paint", "/guides/original-paint", "top", True, 5200, 4.1),
 ("what does lariat mean on a ford f-150", "/guides/f-150-trims", "top", True, 6100, 3.6),
 ("fx4 package what is it", "/guides/fx4-package", "top", True, 4300, 2.8),
 ("f-150 vs silverado reliability", "/guides/f-150-vs-silverado", "middle", True, 3900, 5.2),
 ("how many miles is too many for a used truck", "/guides/truck-mileage", "top", True, 4700, 6.0),
 ("clean carfax meaning", "/guides/clean-carfax", "top", False, 2100, 3.9),
 ("best years for used f-150", "/guides/best-f-150-years", "middle", True, 3300, 4.4),
 ("f-150 lariat fx4 review", "/reviews/f-150-lariat-fx4", "middle", False, 1800, 5.7),
 ("used f-150 lariat fx4 for sale", "/inventory/f-150/lariat-fx4", "bottom", False, 1500, 6.3),
 ("used f-150 lariat fx4 clean carfax sarasota", "/inventory/f-150/lariat-fx4?loc=sarasota", "bottom", False, 420, 2.4),
 ("2021 f-150 lariat fx4 crew cab 5.0 for sale florida", "/inventory/f-150/2021-lariat-fx4-5-0", "bottom", False, 260, 1.9),
 ("certified used f-150 near me", "/inventory/f-150/certified", "bottom", False, 1100, 7.1),
 ("f-150 lariat fx4 price sarasota fl", "/inventory/f-150/lariat-fx4?loc=sarasota", "bottom", False, 380, 2.2),
 ("used truck financing bad credit sarasota", "/finance/used-trucks", "bottom", False, 640, 3.4),
]
CTR_AT = lambda pos: {1:0.30,2:0.17,3:0.11,4:0.08,5:0.06,6:0.045,7:0.035}.get(round(pos), 0.03)
rows = []; looks = []
for q, page, stage, aio, imp, pos in Q:
    for device, share in (("DESKTOP", 0.42), ("MOBILE", 0.58)):
        i1 = int(imp * share); p1 = pos + (0.4 if device == "MOBILE" else 0)
        c1 = int(i1 * CTR_AT(p1) * (1.35 if stage == "bottom" else 1.0))
        if stage == "top" and aio:      imp_g, ctr_g = 1.22, 0.58   # more impressions (AI Overview citations, broader matching), far fewer clicks
        elif stage == "middle" and aio: imp_g, ctr_g = 1.12, 0.78
        elif stage == "bottom":         imp_g, ctr_g = 1.18, 1.16   # long-tail purchase queries grow in both
        else:                           imp_g, ctr_g = 1.03, 0.98
        jit = lambda: 1 + random.uniform(-0.03, 0.03)
        i2 = int(i1 * imp_g * jit()); c2 = int(i2 * (c1 / i1) * ctr_g * jit())
        p2 = round(p1 + random.uniform(-0.3, 0.3), 1)
        for period, start, end, c, i, p in (("previous", "2026-09-01", "2026-09-28", c1, i1, round(p1, 1)), ("current", "2026-10-27", "2026-11-23", c2, i2, p2)):
            rows.append({"period": period, "start": start, "end": end, "query": q, "page": SITE + page, "device": device,
                         "clicks": c, "impressions": i, "ctr": f"{c/i:.4f}", "position": p})
        looks.append({"query": q, "device": device.lower(), "captured_at": "2026-11-20T14:00:00Z", "source": "synthetic",
                      "blocks": ({"ai_overview": 1, "people_also_ask": 1} if aio else ({"ads": 2} if stage == "bottom" else {"people_also_ask": 1}))})
with open("gsc-export.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n"); w.writeheader(); w.writerows(rows)
json.dump({"note": "Synthetic SerpVet looks for the example; real ones come from serp action=history.", "looks": looks}, open("serp-looks.json", "w"), indent=1)
print(len(rows), len(looks))
