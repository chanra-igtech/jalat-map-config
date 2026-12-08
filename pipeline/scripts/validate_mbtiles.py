#!/usr/bin/env python3
"""Validate a generated OpenMapTiles MBTiles file before it is published.

Usage: validate_mbtiles.py <mbtiles> <report.json> [--previous <mbtiles>]

Configuration comes from environment variables, which the region .env file sets:
  EXPECTED_BBOX, EXPECTED_LAYERS, SAMPLE_POINTS, MAXZOOM, MAX_SIZE_DELTA_PCT, LANGUAGES

Standard library only. Vector tiles are decoded with a minimal protobuf reader that
pulls out layer names, feature counts and property keys. Exit code 0 means every
check passed; 1 means at least one failed. Either way the JSON report is written.
"""
import gzip
import json
import math
import os
import sqlite3
import sys
from datetime import datetime, timezone


# ---------------------------------------------------------------- protobuf ---
def _varint(buf, i):
    result = shift = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, i
        shift += 7


def _fields(buf):
    """Yield (field_number, wire_type, value) for one protobuf message."""
    i, n = 0, len(buf)
    while i < n:
        key, i = _varint(buf, i)
        field, wire = key >> 3, key & 7
        if wire == 0:
            val, i = _varint(buf, i)
        elif wire == 1:
            val, i = buf[i:i + 8], i + 8
        elif wire == 2:
            length, i = _varint(buf, i)
            val, i = buf[i:i + length], i + length
        elif wire == 5:
            val, i = buf[i:i + 4], i + 4
        else:
            raise ValueError(f"unsupported wire type {wire}")
        yield field, wire, val


def decode_tile(data):
    """Return {layer_name: {"features": int, "keys": set[str]}} for an MVT tile."""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    layers = {}
    for field, wire, layer_buf in _fields(data):
        if field != 3 or wire != 2:  # Tile.layers
            continue
        name, features, keys = None, 0, set()
        for lf, lw, lv in _fields(layer_buf):
            if lf == 1 and lw == 2:
                name = lv.decode("utf-8")
            elif lf == 2 and lw == 2:
                features += 1
            elif lf == 3 and lw == 2:
                keys.add(lv.decode("utf-8"))
        if name:
            layers[name] = {"features": features, "keys": keys}
    return layers


# ------------------------------------------------------------------- tiles ---
def lonlat_to_tile(lon, lat, z):
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n)
    return x, y


def get_tile(db, z, x, y):
    tms_y = (2 ** z - 1) - y  # MBTiles stores rows in TMS order
    row = db.execute(
        "SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
        (z, x, tms_y),
    ).fetchone()
    return row[0] if row else None


# ------------------------------------------------------------------ checks ---
class Report:
    def __init__(self):
        self.checks = []

    def add(self, name, passed, detail):
        self.checks.append({"name": name, "passed": bool(passed), "detail": detail})

    @property
    def passed(self):
        return all(c["passed"] for c in self.checks)


def parse_points(spec):
    points = []
    for item in filter(None, (s.strip() for s in spec.split(";"))):
        name, coords = item.rsplit(":", 1)
        lon, lat = (float(v) for v in coords.split(","))
        points.append((name, lon, lat))
    return points


def main(argv):
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    mbtiles, report_path = argv[1], argv[2]
    previous = argv[argv.index("--previous") + 1] if "--previous" in argv else None

    maxzoom = int(os.environ.get("MAXZOOM", "14"))
    expected_layers = os.environ.get("EXPECTED_LAYERS", "").split()
    exp_bbox = [float(v) for v in os.environ["EXPECTED_BBOX"].split(",")]
    points = parse_points(os.environ.get("SAMPLE_POINTS", ""))
    max_delta = float(os.environ.get("MAX_SIZE_DELTA_PCT", "25"))
    languages = [l for l in os.environ.get("LANGUAGES", "").split(",") if l]

    report = Report()
    summary = {}
    db = sqlite3.connect(f"file:{mbtiles}?mode=ro", uri=True)

    # 1. SQLite integrity
    qc = db.execute("PRAGMA quick_check").fetchone()[0]
    report.add("sqlite_integrity", qc == "ok", qc)

    # 2. Metadata
    meta = dict(db.execute("SELECT name, value FROM metadata").fetchall())
    report.add("metadata_format", meta.get("format") == "pbf", f"format={meta.get('format')}")
    try:
        bounds = [float(v) for v in meta.get("bounds", "").split(",")]
        ok = (len(bounds) == 4 and bounds[0] >= exp_bbox[0] and bounds[1] >= exp_bbox[1]
              and bounds[2] <= exp_bbox[2] and bounds[3] <= exp_bbox[3]
              and bounds[0] < bounds[2] and bounds[1] < bounds[3])
        report.add("metadata_bounds", ok, f"bounds={bounds} expected within {exp_bbox}")
        summary["bounds"] = bounds
    except ValueError:
        report.add("metadata_bounds", False, f"unparseable bounds {meta.get('bounds')!r}")
    for key in ("center", "minzoom", "maxzoom", "name", "attribution"):
        if key in meta:
            summary[key] = meta[key]
    report.add("metadata_maxzoom", str(meta.get("maxzoom")) == str(maxzoom),
               f"maxzoom={meta.get('maxzoom')} expected {maxzoom}")

    try:
        vector_layers = {l["id"] for l in json.loads(meta.get("json", "{}")).get("vector_layers", [])}
    except json.JSONDecodeError:
        vector_layers = set()
    missing = [l for l in expected_layers if l not in vector_layers]
    report.add("metadata_vector_layers", not missing,
               f"missing={missing}" if missing else f"{len(vector_layers)} layers")
    summary["vector_layers"] = sorted(vector_layers)

    # 3. Tile counts per zoom
    counts = dict(db.execute(
        "SELECT zoom_level, COUNT(*) FROM tiles GROUP BY zoom_level").fetchall())
    empty = [z for z in range(0, maxzoom + 1) if counts.get(z, 0) == 0]
    report.add("tiles_per_zoom", not empty,
               f"empty zooms={empty}" if empty else {str(z): counts[z] for z in sorted(counts)})
    summary["tile_count"] = sum(counts.values())
    summary["tiles_per_zoom"] = {str(z): counts[z] for z in sorted(counts)}

    # 4. Sample tiles at known places
    samples = []
    for name, lon, lat in points:
        for z, required in ((10, ["transportation", "place"]), (maxzoom, ["transportation"])):
            x, y = lonlat_to_tile(lon, lat, z)
            data = get_tile(db, z, x, y)
            if data is None:
                report.add(f"sample:{name}:z{z}", False, f"tile {z}/{x}/{y} missing")
                continue
            try:
                layers = decode_tile(data)
            except Exception as exc:  # corrupt tile
                report.add(f"sample:{name}:z{z}", False, f"tile {z}/{x}/{y} undecodable: {exc}")
                continue
            lacking = [l for l in required if l not in layers]
            report.add(f"sample:{name}:z{z}", not lacking,
                       f"tile {z}/{x}/{y} layers={sorted(layers)}"
                       + (f" missing={lacking}" if lacking else ""))
            samples.append({"place": name, "z": z, "x": x, "y": y,
                            "layers": {k: v["features"] for k, v in layers.items()}})

            # Language check: at z10 the place layer should carry name:<lang> keys.
            if z == 10 and "place" in layers:
                place_keys = layers["place"]["keys"]
                absent = [l for l in languages if f"name:{l}" not in place_keys]
                report.add(f"labels:{name}", not absent,
                           f"place layer name keys missing for {absent}" if absent
                           else f"name:{'/'.join(languages)} present")
    summary["samples"] = samples

    # 5. Size delta against the active dataset
    size = os.path.getsize(mbtiles)
    summary["bytes"] = size
    if previous and os.path.exists(previous):
        prev_size = os.path.getsize(previous)
        delta = (size - prev_size) * 100.0 / prev_size if prev_size else 0.0
        forced = os.environ.get("FORCE_SIZE_DELTA") == "1"
        report.add("size_delta", abs(delta) <= max_delta or forced,
                   f"{delta:+.1f}% vs active ({prev_size} -> {size} bytes), limit ±{max_delta}%"
                   + (" [FORCE_SIZE_DELTA=1]" if forced else ""))
    else:
        report.add("size_delta", True, "no active dataset to compare against")

    db.close()
    result = {
        "passed": report.passed,
        "validated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mbtiles": os.path.basename(mbtiles),
        "summary": summary,
        "checks": report.checks,
    }
    with open(report_path, "w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=2, ensure_ascii=False)

    for c in report.checks:
        status = "PASS" if c["passed"] else "FAIL"
        print(f"  {status}  {c['name']}: {c['detail']}", file=sys.stderr)
    return 0 if report.passed else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
