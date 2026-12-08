#!/usr/bin/env python3
"""Golden geocoding check: runs the region's query set and scores it.

usage: geocode_check.py <region> [--report FILE [--keep-days N]]
env:   NOMINATIM_URL, APP_DATABASE_URL, REGIONS_DIR (default /opt/pipeline/regions),
       SAMPLE_POINTS (from the region env; used for the reverse cases),
       GATEWAY_URL + GATEWAY_API_KEY (optional, e.g. http://gateway:3000/api/v1)

Engines scored on the same cases:
  nominatim  Nominatim /search alone.
  jalat      The gateway's ranking rule, simulated here: autocomplete -> geocoding.suggest (name
             index); search -> Nominatim results, then name-index results not already present.
  gateway    The running API gateway itself (only when GATEWAY_URL and GATEWAY_API_KEY are set).
The thresholds apply to `gateway` when it is configured, otherwise to `jalat`; the others are
reported for comparison.

Expectations use independent data where possible: 'in' checks the official admin boundaries
(COD-AB, admin.lookup in the app database), not Nominatim's own address.
Exit 0 if every threshold is met, 1 otherwise.
"""
import json, math, os, subprocess, sys, time, urllib.parse, urllib.request

ADMIN_TOLERANCE_M = 250  # same tolerance the gateway uses for admin.lookup
OSM_TYPE = {"node": "N", "way": "W", "relation": "R"}


def http_json(url, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": "jalat-map-pipeline/geocode-check", **(headers or {})})
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=30) as r:
        body = json.load(r)
    return body, (time.monotonic() - t0) * 1000


def psql(sql):
    return subprocess.run(["psql", os.environ["APP_DATABASE_URL"], "-X", "-At", "-F", "\t", "-c", sql],
                          check=True, capture_output=True, text=True).stdout


def sql_str(s):
    return "'" + s.replace("'", "''") + "'"


def meters(a, b):
    (lon1, lat1), (lon2, lat2) = a, b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(h))


def admin_lookup(points):
    """points: [(lon, lat)] -> [{level: (pcode, code, distance_m)}] via admin.lookup."""
    if not points:
        return []
    values = ",".join(f"({i},{lon:.7f},{lat:.7f})" for i, (lon, lat) in enumerate(points))
    out = psql(f"SELECT v.i, l.level, l.pcode, coalesce(l.code, 0), l.distance_m FROM (VALUES {values}) v(i, lon, lat) "
               f"CROSS JOIN LATERAL admin.lookup(v.lon, v.lat, {ADMIN_TOLERANCE_M}) l")
    result = [dict() for _ in points]
    for line in out.splitlines():
        i, level, pcode, code, dist = line.split("\t")
        result[int(i)][int(level)] = (pcode, int(code), float(dist))
    return result


def suggest(queries, limit=5):
    """queries: [str] -> [[result]] via geocoding.suggest (one round trip)."""
    if not queries:
        return []
    values = ",".join(f"({i},{sql_str(q)})" for i, q in enumerate(queries))
    t0 = time.monotonic()
    out = psql(f"SELECT v.i, s.osm_type, s.osm_id, s.matched_name, s.class || '/' || s.type, s.lon, s.lat "
               f"FROM (VALUES {values}) v(i, q) CROSS JOIN LATERAL geocoding.suggest(v.q, {limit}) s")
    per_query_ms = (time.monotonic() - t0) * 1000 / len(queries)
    result = [[] for _ in queries]
    for line in out.splitlines():
        i, osm_type, osm_id, name, typ, lon, lat = line.split("\t")
        result[int(i)].append({"key": f"{osm_type}{osm_id}", "name": name, "type": typ,
                               "lonlat": [float(lon), float(lat)], "via": "index"})
    return result, per_query_ms


def percentile(values, p):
    if not values:
        return None
    s = sorted(values)
    return round(s[min(len(s) - 1, int(math.ceil(p / 100 * len(s))) - 1)])


def main(argv):
    if not argv or argv[0].startswith("-"):
        sys.exit(__doc__)
    region = argv[0]
    report_path = argv[argv.index("--report") + 1] if "--report" in argv else None
    keep_days = int(argv[argv.index("--keep-days") + 1]) if "--keep-days" in argv else None
    regions_dir = os.environ.get("REGIONS_DIR", "/opt/pipeline/regions")
    golden = json.load(open(os.path.join(regions_dir, f"{region}-geocoding.json"), encoding="utf-8"))
    base = os.environ.get("NOMINATIM_URL", "http://nominatim:8080").rstrip("/")
    informational = set(golden.get("informational_groups", []))
    cases = golden["cases"]

    status, _ = http_json(f"{base}/status?format=json")
    if status.get("status") != 0:
        sys.exit(f"nominatim not ready: {status}")

    # --- Nominatim -----------------------------------------------------------------------
    nominatim, latencies = [], []
    for case in cases:
        params = {"q": case["q"], "format": "jsonv2", "limit": 5, "countrycodes": "kh",
                  "accept-language": case["lang"]}
        results, ms = http_json(f"{base}/search?{urllib.parse.urlencode(params)}")
        latencies.append(ms)
        nominatim.append([{"key": f'{OSM_TYPE.get(r.get("osm_type"), "?")}{r.get("osm_id")}',
                           "name": r.get("name") or r.get("display_name", "").split(",")[0],
                           "type": f'{r.get("category")}/{r.get("type")}',
                           "lonlat": [float(r["lon"]), float(r["lat"])], "via": "nominatim"} for r in results])

    # --- Name index and the combined rule ---------------------------------------------------------
    index, suggest_ms = suggest([c["q"] for c in cases])
    jalat = []
    for case, nom, idx in zip(cases, nominatim, index):
        if case["kind"] == "autocomplete":
            jalat.append(idx[:5])
        else:
            seen = {r["key"] for r in nom}
            jalat.append((nom + [r for r in idx if r["key"] not in seen])[:5])

    # --- The gateway itself (optional) ---------------------------------------------------------------
    gw_url, gw_key = os.environ.get("GATEWAY_URL", "").rstrip("/"), os.environ.get("GATEWAY_API_KEY", "")
    gateway, gateway_ms = [], []
    if gw_url and gw_key:
        for case in cases:
            path = "autocomplete" if case["kind"] == "autocomplete" else "search"
            params = {"q": case["q"], "lang": case["lang"], "limit": 5}
            body, ms = http_json(f"{gw_url}/geocoding/{path}?{urllib.parse.urlencode(params)}", {"x-api-key": gw_key})
            gateway_ms.append(ms)
            gateway.append([{"key": r["id"], "name": r.get("name"), "type": f'{r.get("category")}/{r.get("type")}',
                             "lonlat": [r["lon"], r["lat"]], "via": "gateway"} for r in body["data"]])
    gated = "gateway" if gateway else "jalat"

    # --- Admin units of every result point (one round trip) -----------------------------------
    all_results = [r for lst in nominatim + jalat + gateway for r in lst]
    for r, admin in zip(all_results, admin_lookup([tuple(r["lonlat"]) for r in all_results])):
        r["admin"] = sorted(p for p, _, _ in admin.values())

    def ok(case, r):
        if "in" in case and case["in"] not in r["admin"]:
            return False
        if "near" in case and meters(case["near"], r["lonlat"]) > case["within_m"]:
            return False
        return True

    def rank(case, results):
        hits = [k for k, r in enumerate(results) if ok(case, r)]
        return hits[0] + 1 if hits else None

    rows = [{**c, "nominatim": {"rank": rank(c, n), "results": n}, "jalat": {"rank": rank(c, j), "results": j}}
            for c, n, j in zip(cases, nominatim, jalat)]
    for row, g in zip(rows, gateway):
        row["gateway"] = {"rank": rank(row, g), "results": g}

    # --- Reverse ---------------------------------------------------------------------------------
    rev = []
    for s in [s.strip() for s in os.environ.get("SAMPLE_POINTS", "").split(";") if s.strip()]:
        name, ll = s.split(":", 1)
        lon, lat = map(float, ll.split(","))
        params = {"lat": lat, "lon": lon, "format": "jsonv2", "zoom": 18, "addressdetails": 1, "accept-language": "en"}
        r, ms = http_json(f"{base}/reverse?{urllib.parse.urlencode(params)}")
        latencies.append(ms)
        rev.append({"name": name, "lonlat": [lon, lat], "ms": round(ms),
                    "iso": (r.get("address") or {}).get("ISO3166-2-lvl4", ""),
                    "distance_m": round(meters((lon, lat), (float(r["lon"]), float(r["lat"])))) if "lon" in r else None,
                    "display": r.get("display_name")})
    for row, admin in zip(rev, admin_lookup([tuple(r["lonlat"]) for r in rev])):
        row["admin"] = {lvl: {"pcode": p, "distance_m": d} for lvl, (p, _, d) in sorted(admin.items())}
        province_code = admin.get(1, (None, None, None))[1]
        row["ok"] = (sorted(admin) == [1, 2, 3]                               # official units cover the point
                     and row["iso"] == f"KH-{province_code}"                 # Nominatim agrees on the province
                     and row["distance_m"] is not None and row["distance_m"] <= 1000)

    # --- Score -------------------------------------------------------------------------------------
    scored = [r for r in rows if r["group"] not in informational]
    def rates(engine):
        return (sum(r[engine]["rank"] == 1 for r in scored) / len(scored),
                sum(r[engine]["rank"] is not None for r in scored) / len(scored))
    (n1, n5), (s1, s5) = rates("nominatim"), rates("jalat")
    top1, top5 = rates(gated)
    reverse = sum(r["ok"] for r in rev) / len(rev) if rev else 1.0
    th = golden["thresholds"]
    passed = top1 >= th["top1"] and top5 >= th["top5"] and reverse >= th["reverse"]

    engines = ["nominatim", "jalat"] + (["gateway"] if gateway else [])
    print(f"{'group':<14}{'cases':>6}" + "".join(f"{e + ' top1/top5':>22}" for e in engines))
    groups = {}
    for r in rows:
        g = groups.setdefault(r["group"], [0] + [0] * 2 * len(engines))
        g[0] += 1
        for k, e in enumerate(engines):
            g[1 + 2 * k] += r[e]["rank"] == 1
            g[2 + 2 * k] += r[e]["rank"] is not None
    for g, counts in groups.items():
        cols = "".join(f"{f'{counts[1 + 2 * k]}/{counts[2 + 2 * k]}':>22}" for k in range(len(engines)))
        print(f"{g:<14}{counts[0]:>6}{cols}{'   (informational)' if g in informational else ''}")
    print(f"{'reverse':<14}{len(rev):>6}   {sum(r['ok'] for r in rev):>9} ok")
    print(f"\nnominatim alone: top1 {n1:.1%}, top5 {n5:.1%}")
    if gateway:
        print(f"jalat simulated: top1 {s1:.1%}, top5 {s5:.1%}")
    print(f"{gated + ' (gated):':<17}top1 {top1:.1%} (>= {th['top1']:.0%}), top5 {top5:.1%} (>= {th['top5']:.0%}), "
          f"reverse {reverse:.0%} (>= {th['reverse']:.0%})")
    print(f"latency: nominatim p50 {percentile(latencies, 50)} ms, p95 {percentile(latencies, 95)} ms; "
          f"name index ~{suggest_ms:.0f} ms/query"
          + (f"; gateway p50 {percentile(gateway_ms, 50)} ms, p95 {percentile(gateway_ms, 95)} ms" if gateway else "") + "\n")
    for r in rows:
        j = r[gated]
        if j["rank"] != 1:
            got = j["results"][0] if j["results"] else None
            desc = f'{got["name"]} ({got["type"]}, {got["via"]}) {got["admin"][-1:]}' if got else "no result"
            print(f'  {"MISS" if j["rank"] is None else "rank" + str(j["rank"]):<6} {r["id"]:<18} {r["q"]!r:<32} top: {desc}')
    for r in rev:
        if not r["ok"]:
            print(f'  FAIL   reverse {r["name"]}: iso={r["iso"]} admin={r["admin"]} d={r["distance_m"]} m')
    for r in rev:
        far = {lvl: a["distance_m"] for lvl, a in r["admin"].items() if a["distance_m"] > 0}
        if far:
            print(f'  note   reverse {r["name"]}: outside the official polygons, nearest unit at {max(far.values()):.0f} m')
    print("PASS" if passed else "FAIL")

    if report_path:
        report_dir = os.path.dirname(os.path.abspath(report_path))
        os.makedirs(report_dir, exist_ok=True)
        if keep_days is not None:  # prune old reports of the same kind
            cutoff = time.time() - keep_days * 86400
            for old in os.listdir(report_dir):
                full = os.path.join(report_dir, old)
                if old.startswith("geocode-check-") and old.endswith(".json") and os.path.getmtime(full) < cutoff:
                    os.remove(full)
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump({"generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "nominatim_status": status,
                       "thresholds": th, "gated": gated, "jalat": {"top1": s1, "top5": s5}, "nominatim": {"top1": n1, "top5": n5},
                       **({"gateway": {"top1": top1, "top5": top5}} if gateway else {}),
                       "reverse": reverse, "passed": passed,
                       "latency_ms": {"p50": percentile(latencies, 50), "p95": percentile(latencies, 95),
                                      "name_index_per_query": round(suggest_ms)},
                       "search": rows, "reverse_cases": rev}, f, ensure_ascii=False, indent=1)
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
