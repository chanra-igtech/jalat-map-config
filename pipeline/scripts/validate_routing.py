#!/usr/bin/env python3
"""Validate a Valhalla graph offline (Python bindings, no service needed).

usage: validate_routing.py <dataset-dir> <report.json> [--previous <previous tiles.tar>]
env:   REGION, REGIONS_DIR, SAMPLE_POINTS, MAX_SIZE_DELTA_PCT, FORCE_SIZE_DELTA

Checks (from regions/<region>-routing.json):
  - tiles.tar exists and is at least min_bytes; size change vs the active version within limits
  - every sample point is reachable from the origin, for every profile
  - reference routes fall in their distance range; motorway use limits per profile
  - toll roads are motorways only (the motorcycle profile's exclude_tolls relies on it)
Exit 0 if all pass. The report is written either way.
"""
import json, os, subprocess, sys, tempfile


def main(argv):
    if len(argv) < 3:
        sys.exit(__doc__)
    ds, report_path = argv[1], argv[2]
    previous = argv[argv.index("--previous") + 1] if "--previous" in argv else None
    region = os.environ["REGION"]
    spec = json.load(open(os.path.join(os.environ["REGIONS_DIR"], f"{region}-routing.json")))
    profiles, gc = spec["profiles"], spec["graph_checks"]
    tar, admins = os.path.join(ds, "valhalla", "tiles.tar"), os.path.join(ds, "valhalla", "admins.sqlite")
    checks = []

    def add(name, ok, detail):
        checks.append({"name": name, "passed": bool(ok), "detail": detail})
        print(f"{'PASS' if ok else 'FAIL'}  {name}: {detail}", file=sys.stderr)

    def finish():
        passed = all(c["passed"] for c in checks)
        with open(report_path, "w") as f:
            json.dump({"passed": passed, "checks": checks}, f, indent=2, ensure_ascii=False)
        return 0 if passed else 1

    size = os.path.getsize(tar) if os.path.exists(tar) else 0
    add("graph file", size >= gc["min_bytes"], f"{size} bytes (min {gc['min_bytes']})")
    if not size:
        return finish()
    if previous and os.path.exists(previous):
        prev = os.path.getsize(previous)
        delta = 100.0 * (size - prev) / prev
        limit = float(os.environ.get("MAX_SIZE_DELTA_PCT", "25"))
        forced = os.environ.get("FORCE_SIZE_DELTA") == "1"
        add("graph size change", forced or abs(delta) <= limit,
            f"{delta:+.1f}% vs active ({prev} bytes, limit ±{limit}%{', forced' if forced else ''})")

    from valhalla import Actor  # imported late: only needed once the graph exists
    cfg = json.loads(subprocess.check_output(
        ["valhalla_build_config", "--mjolnir-tile-extract", tar, "--mjolnir-admin", admins,
         "--mjolnir-timezone", "", "--mjolnir-traffic-extract", ""]))
    # Reference routes are long (300+ km); map matching them for the motorway measurement
    # needs more than the default trace limits (200 km, 16k shape points).
    cfg["service_limits"]["trace"].update({"max_distance": 2000000.0, "max_shape": 200000})
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(cfg, f)
    actor = Actor(f.name)

    points = {}
    for s in [s.strip() for s in os.environ.get("SAMPLE_POINTS", "").split(";") if s.strip()]:
        name, ll = s.split(":", 1)
        lon, lat = map(float, ll.split(","))
        points[name] = (lon, lat)

    def route(a, b, profile, measure_motorway=True):
        p = profiles[profile]
        opts = {p["costing"]: p["costing_options"]}
        req = {"locations": [{"lon": a[0], "lat": a[1]}, {"lon": b[0], "lat": b[1]}],
               "costing": p["costing"], "costing_options": opts,
               "directions_type": "none", "units": "kilometers"}
        r = actor.route(req)
        km = r["trip"]["summary"]["length"]
        if not measure_motorway:
            return km, r["trip"]["summary"]["time"], None
        # Road classes along the route. walk_or_snap: exact edge walking fails on some routes
        # (e.g. across ferries); snapping is fine for summing motorway length.
        attrs = actor.trace_attributes({
            "encoded_polyline": r["trip"]["legs"][0]["shape"], "costing": p["costing"],
            "costing_options": opts, "shape_match": "walk_or_snap",
            "filters": {"attributes": ["edge.road_class", "edge.length"], "action": "include"}})
        motorway = sum(e.get("length", 0) for e in attrs["edges"] if e.get("road_class") == "motorway")
        return km, r["trip"]["summary"]["time"], motorway

    if gc.get("connectivity_from_origin_to_all_sample_points"):
        origin = points[gc["origin"]]
        for profile in profiles:
            failed = []
            for name, pt in points.items():
                if name == gc["origin"]:
                    continue
                try:
                    route(origin, pt, profile, measure_motorway=False)
                except Exception as e:  # noqa: BLE001 - any routing error means unreachable
                    failed.append(f"{name} ({str(e)[:60]})")
            add(f"connectivity {profile}", not failed,
                f"{len(points) - 1 - len(failed)}/{len(points) - 1} sample points reachable from {gc['origin']}"
                + (f"; failed: {', '.join(failed)}" if failed else ""))

    for rc in gc.get("routes", []):
        label = f"route {rc['from']} -> {rc['to']} ({rc['profile']})"
        try:
            km, secs, mw = route(points[rc["from"]], points[rc["to"]], rc["profile"])
        except Exception as e:  # noqa: BLE001
            add(label, False, f"no route: {e}")
            continue
        lo, hi = rc["km"]
        ok = lo <= km <= hi
        detail = f"{km:.1f} km in {secs / 3600:.2f} h (expected {lo}-{hi} km), motorway {mw:.1f} km"
        if "max_motorway_km" in rc:
            ok = ok and mw <= rc["max_motorway_km"]
            detail += f" (max {rc['max_motorway_km']})"
        if "min_motorway_km" in rc:
            ok = ok and mw >= rc["min_motorway_km"]
            detail += f" (min {rc['min_motorway_km']})"
        add(label, ok, detail)

    if gc.get("toll_roads_must_be_motorways"):
        # Graph-wide check through OSM: every toll=yes highway must be a motorway(_link).
        pbf = os.environ.get("ROUTING_SOURCE_PBF")
        if pbf and os.path.exists(pbf):
            out = subprocess.run(
                f"osmium tags-filter -o - -f osm.pbf '{pbf}' w/toll=yes 2>/dev/null | osmium export -f geojsonseq "
                "-x print_record_separator=false --geometry-types=linestring - -F osm.pbf 2>/dev/null",
                shell=True, capture_output=True, text=True).stdout
            other = {}
            for line in out.splitlines():
                hw = json.loads(line)["properties"].get("highway")
                if hw and hw not in ("motorway", "motorway_link"):
                    other[hw] = other.get(hw, 0) + 1
            add("toll roads are motorways only", not other,
                "all toll=yes roads are motorways" if not other else
                f"non-motorway toll roads {other}: motorbikes may be wrongly excluded; review the motorcycle profile")
    return finish()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
