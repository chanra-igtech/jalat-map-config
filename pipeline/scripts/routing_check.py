"""Phase 4 gate against the running routing services (Valhalla + VROOM wrapper).

usage: routing_check.py <region> [--report FILE]

Reads $REGIONS_DIR/<region>-routing.json (profiles, graph_checks.routes, service_checks) and
SAMPLE_POINTS from the region env. Checks:
  * the graph Valhalla serves is the active dataset's tiles.tar
  * every reference route (distance band, motorway km limits) on the live service
  * an NxN matrix per profile within max_ms (slowest of `runs` requests after one warm-up)
  * a 1 pickup + N drop VROOM problem on a Valhalla matrix: all assigned, pickups before
    deliveries, open route from the driver, then a Valhalla route through the stops in order
Exit 0 when every check passes, 1 otherwise.
"""
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request

VALHALLA = os.environ.get("VALHALLA_URL", "http://valhalla:8002").rstrip("/")
VROOM = os.environ.get("VROOM_URL", "http://vroom:3000").rstrip("/")
results = []


def add(name, ok, detail):
    results.append({"name": name, "passed": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'}  {name}: {detail}", flush=True)


def post(url, body, timeout=60):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code}: {e.read()[:300].decode(errors='replace')}") from None


def get(url, timeout=10):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.load(r)


def main(argv):
    region = argv[0]
    report = argv[argv.index("--report") + 1] if "--report" in argv else None
    cfg = json.load(open(os.path.join(os.environ["REGIONS_DIR"], f"{region}-routing.json")))
    profiles, gc, sc = cfg["profiles"], cfg["graph_checks"], cfg["service_checks"]
    points = {}
    for s in [s.strip() for s in os.environ.get("SAMPLE_POINTS", "").split(";") if s.strip()]:
        name, ll = s.split(":", 1)
        lon, lat = map(float, ll.split(","))
        points[name] = (lon, lat)

    def costing(profile):
        p = profiles[profile]
        return {"costing": p["costing"], "costing_options": {p["costing"]: p["costing_options"]}}

    # 1. Served graph == active dataset. Valhalla reports the mtime of the tile extract it mapped.
    tar = f"/map-data/{region}/active/valhalla/tiles.tar"
    try:
        st = post(f"{VALHALLA}/status", {"verbose": True})
        served, active = st.get("tileset_last_modified"), int(os.stat(tar).st_mtime)
        add("served graph is active", served == active,
            f"valhalla {st.get('version')} tileset mtime {served}, active tiles.tar {active} "
            f"({os.path.basename(os.path.dirname(os.path.dirname(os.path.realpath(tar))))})")
    except Exception as e:  # noqa: BLE001
        add("served graph is active", False, str(e))

    # 2. Reference routes on the live service.
    for rc in gc.get("routes", []):
        label = f"route {rc['from']} -> {rc['to']} ({rc['profile']})"
        a, b = points[rc["from"]], points[rc["to"]]
        try:
            r = post(f"{VALHALLA}/route", {
                "locations": [{"lon": a[0], "lat": a[1]}, {"lon": b[0], "lat": b[1]}],
                "directions_type": "none", "units": "kilometers", **costing(rc["profile"])})
            km = r["trip"]["summary"]["length"]
            t = post(f"{VALHALLA}/trace_attributes", {
                "encoded_polyline": r["trip"]["legs"][0]["shape"], "shape_match": "walk_or_snap",
                "filters": {"attributes": ["edge.road_class", "edge.length"], "action": "include"},
                **costing(rc["profile"])})
            mw = sum(e.get("length", 0) for e in t["edges"] if e.get("road_class") == "motorway")
        except Exception as e:  # noqa: BLE001
            add(label, False, str(e))
            continue
        lo, hi = rc["km"]
        ok = lo <= km <= hi
        if "max_motorway_km" in rc:
            ok = ok and mw <= rc["max_motorway_km"]
        if "min_motorway_km" in rc:
            ok = ok and mw >= rc["min_motorway_km"]
        add(label, ok, f"{km:.1f} km, {r['trip']['summary']['time'] / 3600:.2f} h "
                       f"(expected {lo}-{hi} km), motorway {mw:.1f} km")

    rnd = random.Random(sc["seed"])
    w, s_, e, n = sc["bbox"]

    def rand_points(k):
        return [(round(rnd.uniform(w, e), 6), round(rnd.uniform(s_, n), 6)) for _ in range(k)]

    def matrix(locs, profile):
        ll = [{"lon": x, "lat": y} for x, y in locs]
        return post(f"{VALHALLA}/sources_to_targets",
                    {"sources": ll, "targets": ll, "units": "kilometers", **costing(profile)})

    # 3. Matrix latency.
    m = sc["matrix"]
    mpts = rand_points(m["size"])
    for profile in profiles:
        try:
            # One untimed warm-up: the first requests after a restart read the graph cold from
            # disk (about 1 s); the gate measures steady-state latency.
            matrix(mpts, profile)
            times = []
            for _ in range(m["runs"]):
                t0 = time.perf_counter()
                res = matrix(mpts, profile)
                times.append((time.perf_counter() - t0) * 1000)
            rows = res["sources_to_targets"]
            cells = sum(len(r) for r in rows)
            missing = sum(1 for r in rows for c in r if c.get("distance") is None)
            ok = max(times) <= m["max_ms"] and cells == m["size"] ** 2 and missing == 0
            add(f"matrix {m['size']}x{m['size']} {profile}", ok,
                f"median {sorted(times)[len(times) // 2]:.0f} ms, slowest {max(times):.0f} ms "
                f"of {m['runs']} after warm-up (limit {m['max_ms']}), "
                f"{cells} cells, {missing} unreachable")
        except Exception as ex:  # noqa: BLE001
            add(f"matrix {m['size']}x{m['size']} {profile}", False, str(ex))

    # 4. VROOM: driver -> one pickup -> N drops, open route (no return).
    o = sc["optimization"]
    profile, n_drops = o["profile"], o["drops"]
    driver, pickup, *drops = rand_points(2 + n_drops)
    locs = [driver, pickup] + drops
    label = f"optimize 1 pickup + {n_drops} drops ({profile})"
    try:
        t0 = time.perf_counter()
        rows = matrix(locs, profile)["sources_to_targets"]
        durations = [[round(c["time"]) for c in r] for r in rows]
        distances = [[round(c["distance"] * 1000) for c in r] for r in rows]
        problem = {
            "vehicles": [{"id": 1, "profile": profile, "start_index": 0, "start": list(driver)}],
            "shipments": [{"amount": [1],
                           "pickup": {"id": i, "location_index": 1, "location": list(pickup)},
                           "delivery": {"id": i, "location_index": 2 + i, "location": list(drops[i])}}
                          for i in range(n_drops)],
            "matrices": {profile: {"durations": durations, "distances": distances}},
        }
        problem["vehicles"][0]["capacity"] = [n_drops]
        sol = post(f"{VROOM}/solve", problem)
        steps = sol["routes"][0]["steps"] if sol.get("routes") else []
        order = [(st["type"], st.get("id")) for st in steps]
        picked, problems = set(), []
        for typ, i in order:
            if typ == "pickup":
                picked.add(i)
            elif typ == "delivery" and i not in picked:
                problems.append(f"delivery {i} before its pickup")
        delivered = [i for typ, i in order if typ == "delivery"]
        if sol.get("unassigned"):
            problems.append(f"{len(sol['unassigned'])} unassigned")
        if sorted(delivered) != list(range(n_drops)):
            problems.append(f"{len(delivered)}/{n_drops} delivered")
        if order[-1][0] == "end" and steps[-1].get("location_index") == 0:
            problems.append("route returns to start")
        # Road route through the stops in VROOM's order (consecutive duplicates removed).
        stops = []
        for st in steps:
            p = locs[st["location_index"]]
            if not stops or stops[-1] != p:
                stops.append(p)
        r = post(f"{VALHALLA}/route", {"locations": [{"lon": x, "lat": y} for x, y in stops],
                                       "directions_type": "none", "units": "kilometers",
                                       **costing(profile)})
        ms = (time.perf_counter() - t0) * 1000
        seq = " ".join(f"{'P' if t == 'pickup' else 'D'}{i}" for t, i in order if t in ("pickup", "delivery"))
        add(label, not problems,
            f"{len(r['trip']['legs'])} legs, {r['trip']['summary']['length']:.1f} km, "
            f"{r['trip']['summary']['time'] / 60:.0f} min, matrix+solve+route {ms:.0f} ms; "
            f"sequence: {seq}" + (f"; problems: {', '.join(problems)}" if problems else ""))
    except Exception as ex:  # noqa: BLE001
        add(label, False, str(ex))

    passed = all(r["passed"] for r in results)
    if report:
        with open(report, "w") as f:
            json.dump({"region": region, "passed": passed, "checks": results}, f, indent=2)
    print("routing check " + ("passed" if passed else "FAILED"), flush=True)
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
