#!/usr/bin/env python3
"""Write a small synthetic OpenMapTiles-like MBTiles file for pipeline tests.

usage: make_mbtiles.py <out.mbtiles> [--layers a,b,c] [--maxzoom 14] [--skip-zoom N]
                       [--bounds minlon,minlat,maxlon,maxlat] [--pad BYTES] [--no-km]

A tile is written at every zoom 0..maxzoom for each SAMPLE_POINTS entry (from env),
and each tile holds one feature per layer.
"""
import argparse
import gzip
import json
import math
import os
import sqlite3


def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def field_bytes(num, payload):
    return varint((num << 3) | 2) + varint(len(payload)) + payload


def field_varint(num, value):
    return varint(num << 3) + varint(value)


def layer(name, keys):
    feature = field_varint(3, 1)  # type = POINT
    body = field_varint(15, 2) + field_bytes(1, name.encode())
    body += field_bytes(2, feature)
    for k in keys:
        body += field_bytes(3, k.encode())
    body += field_varint(5, 4096)
    return field_bytes(3, body)


def tile_xy(lon, lat, z):
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    y = int((1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n)
    return x, y


def main():
    p = argparse.ArgumentParser()
    p.add_argument("out")
    p.add_argument("--layers", default=os.environ.get("EXPECTED_LAYERS", "").replace(" ", ","))
    p.add_argument("--maxzoom", type=int, default=int(os.environ.get("MAXZOOM", "14")))
    p.add_argument("--skip-zoom", type=int, default=None)
    p.add_argument("--bounds", default=None)
    p.add_argument("--pad", type=int, default=0, help="extra bytes stored in metadata to change file size")
    p.add_argument("--no-km", action="store_true")
    a = p.parse_args()

    layers = [l for l in a.layers.split(",") if l]
    keys = ["class", "name", "name:en"] + ([] if a.no_km else ["name:km"])
    points = []
    for item in filter(None, os.environ.get("SAMPLE_POINTS", "").split(";")):
        _, coords = item.rsplit(":", 1)
        points.append(tuple(float(v) for v in coords.split(",")))
    lons = [pt[0] for pt in points]
    lats = [pt[1] for pt in points]
    bounds = a.bounds or f"{min(lons) - 0.1},{min(lats) - 0.1},{max(lons) + 0.1},{max(lats) + 0.1}"

    if os.path.exists(a.out):
        os.remove(a.out)
    db = sqlite3.connect(a.out)
    db.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
    db.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
    db.execute("CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row)")
    center_lon = (min(lons) + max(lons)) / 2
    center_lat = (min(lats) + max(lats)) / 2
    meta = {
        "name": "Test OpenMapTiles", "format": "pbf", "bounds": bounds,
        "center": f"{center_lon},{center_lat},10", "minzoom": "0", "maxzoom": str(a.maxzoom),
        "attribution": "test", "json": json.dumps({"vector_layers": [{"id": l, "fields": {}} for l in layers]}),
        "padding": "x" * a.pad,
    }
    db.executemany("INSERT INTO metadata VALUES (?, ?)", meta.items())
    data = gzip.compress(b"".join(layer(l, keys) for l in layers))
    for z in range(0, a.maxzoom + 1):
        if z == a.skip_zoom:
            continue
        for lon, lat in points:
            x, y = tile_xy(lon, lat, z)
            db.execute("INSERT OR IGNORE INTO tiles VALUES (?, ?, ?, ?)", (z, x, 2 ** z - 1 - y, data))
    db.commit()
    db.execute("VACUUM")
    db.close()


if __name__ == "__main__":
    main()
