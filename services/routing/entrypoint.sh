#!/usr/bin/env bash
# Generate the Valhalla config for the active dataset of $REGION, then run the service.
# Valhalla memory-maps tiles.tar at start, so after publish/rollback the service is restarted
# (pipeline/bin/reload-map-services.sh) to load the newly active graph.
#
# Environment (defaults suit one Cambodia-sized region):
#   REGION                      region directory under /map-data      (cambodia)
#   VALHALLA_THREADS            worker threads                         (nproc)
#   MAX_ROUTE_LOCATIONS         locations per route request            (50)
#   MAX_MATRIX_LOCATION_PAIRS   sources x targets per matrix request   (2500)
#   MAX_MATRIX_DISTANCE_M       max crow-fly distance inside a matrix  (1000000)
#   MAX_ROUTE_DISTANCE_M        max crow-fly distance of a route       (1500000)
#   MAX_TRACE_DISTANCE_M / MAX_TRACE_SHAPE  map-matching limits      (1500000 / 100000)
#   MIN_REACHABILITY            snap points only to roads from which this many road
#                               segments can be reached                (200)
set -Eeuo pipefail

data="/map-data/${REGION:?}/active/valhalla"
for f in tiles.tar admins.sqlite; do
  [[ -s "$data/$f" ]] || { echo "routing: missing $data/$f (publish a dataset with a routing graph first)" >&2; exit 1; }
done
echo "routing: serving $(readlink -f "$data")" >&2

conf=/var/lib/valhalla/valhalla.json
valhalla_build_config \
  --mjolnir-tile-extract "$data/tiles.tar" \
  --mjolnir-tile-dir /nonexistent \
  --mjolnir-admin "$data/admins.sqlite" \
  --mjolnir-timezone "" \
  --mjolnir-traffic-extract "" \
  --httpd-service-listen "tcp://*:8002" \
  > "$conf.tmp"

python3 - "$conf.tmp" <<'PY'
import json, os, sys
path = sys.argv[1]
cfg = json.load(open(path))
lim = cfg["service_limits"]
env = lambda k, d: type(d)(os.environ.get(k, d))
for costing in ("auto", "motorcycle", "motor_scooter"):
    lim[costing]["max_locations"] = env("MAX_ROUTE_LOCATIONS", 50)
    lim[costing]["max_distance"] = env("MAX_ROUTE_DISTANCE_M", 1500000.0)
    lim[costing]["max_matrix_distance"] = env("MAX_MATRIX_DISTANCE_M", 1000000.0)
    lim[costing]["max_matrix_location_pairs"] = env("MAX_MATRIX_LOCATION_PAIRS", 2500)
# Map matching (trace_attributes) of whole long routes, e.g. for road-class checks.
lim["trace"]["max_distance"] = env("MAX_TRACE_DISTANCE_M", 1500000.0)
lim["trace"]["max_shape"] = env("MAX_TRACE_SHAPE", 100000)
# A random point can snap to a tiny disconnected piece of road (a gated compound, a parking
# aisle). Routing from it fails only after the search has exhausted the whole road network:
# 1-3 s of CPU per request, which under load queues every other request. Valhalla's default of
# 50 let such points through; 200 removed them in the load test (docs/operations/load-testing.md).
cfg["loki"]["service_defaults"]["minimum_reachability"] = env("MIN_REACHABILITY", 200)
# Only the services Jalat uses (status for health checks).
cfg["loki"]["actions"] = ["route", "sources_to_targets", "trace_attributes", "trace_route",
                          "locate", "height", "isochrone", "status"]
json.dump(cfg, open(path, "w"), indent=1)
PY
mv "$conf.tmp" "$conf"

exec valhalla_service "$conf" "${VALHALLA_THREADS:-$(nproc)}"
