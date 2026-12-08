# Load testing (k6)

The scripts in `deploy/loadtest/` run k6 in a container on the stack's internal network, against the edge over TLS, as clients use it:

```bash
# a key with all scopes and a high per-key limit
deploy/scripts/admin.sh POST /api-keys '{"name":"loadtest","scopes":["geocoding","routing","optimization"],"rateLimitPerMinute":100000}'
# all load comes from one address: raise TILE_RATE_LIMIT/BURST and API_RATE_LIMIT/BURST in stack.env, deploy
LOADTEST_API_KEY=jmk_... deploy/loadtest/run.sh tiles        # -e DRIVERS=500
LOADTEST_API_KEY=jmk_... deploy/loadtest/run.sh geocoding    # -e RATE=50 -e DURATION=3m
LOADTEST_API_KEY=jmk_... deploy/loadtest/run.sh routing      # -e RATE=20 -e DURATION=3m
# afterwards: restore the limits, deploy, delete the key
```

| Test | Load | Pass criteria |
|---|---|---|
| `tiles.js` | 500 drivers (1 min ramp, 4 min hold). Each opens a 3×3 tile view at z13–14 in a city (weighted towards Phnom Penh), then pans every 3–8 s | tile cache HIT ratio > 90%, tile p95 < 200 ms, errors < 1% |
| `geocoding.js` | 50 req/s for 3 min: 50% search (golden queries), 30% autocomplete prefixes, 20% reverse at random city points | p95 < 300 ms for each kind, errors < 1% |
| `routing.js` | 20 req/s for 3 min, within one city: 70% routes (driver → pickup → 1–5 drops), 20% 5×5 matrices, 10% optimisations (1 pickup + 6 drops) | route and matrix p95 < 1 s, optimise p95 < 3 s, errors < 1% (422 for unroutable random points counts as success) |

## Results, 2026-12-08 (local staging)

These were measured on the full stack (21 services, including monitoring) on a MacBook running Docker Desktop: a 4 GB VM with 8 vCPUs over 4 performance and 4 efficiency cores. k6 ran on the same machine. This is well below the production node, and every component competed with every other and with k6 for the same cores.

| Test | Result | |
|---|---|---|
| tiles, 500 drivers | **pass.** HIT ratio 98.8% (237,366 tiles), p95 57 ms, p99 626 ms (cold misses), 0 errors, about 700 tiles/s | |
| geocoding, 50 req/s | **pass.** p95 search 43 ms, autocomplete 242 ms, reverse 201 ms; 0 errors | search mostly hits the response cache (the golden set has about 60 queries); autocomplete and reverse mostly miss it |
| routing, 20 req/s | **not met locally** (see below). At 10 req/s: 0 errors, route p95 1.5 s, matrix 2.2 s, optimise 3.8 s. At 14 req/s and above it saturates | The user stopped load testing before a run on production-class hardware |

### Routing: what was found and changed

Three changes came out of the routing runs:

1. **Unreachable snap points (fixed, applies everywhere).** Random points sometimes snapped to a tiny disconnected piece of road, such as a gated compound or a parking aisle. Valhalla then searched the whole Cambodian road network before giving up: 1–3 s of CPU per request, which queued everything behind it. In a 5×5 matrix, one such point turned 8 cells into `null` and took 3.2 s. Valhalla's default `minimum_reachability` of 50 let these points through. The routing image now sets 200 (`MIN_REACHABILITY`, `VALHALLA_MIN_REACHABILITY` in the stack), which snaps such points to the connected network. Results for sequential requests:
   - matrix p95: 1.1 s → 0.43 s
   - the same route: failed after 1.1 s → succeeds in 78 ms
   - the API e2e suite, including the Phase 4 reference routes and the "no road connection → 422" case, still passes 28/28
2. **Worker threads (tuning).** At 20 req/s with 4 threads, 10% of requests timed out and opened the circuit breaker. Valhalla is CPU-bound, so the stack now runs one worker per CPU: `VALHALLA_THREADS=6` and `VALHALLA_CPUS=6` by default on the 8-vCPU node. With 8 threads locally, errors at 20 req/s dropped to 0%, but p95 stayed at 3–4 s.
3. **Docker Desktop file sharing (staging only).** Valhalla memory-maps its graph. Served over virtiofs from macOS it took 81 ms per 4-stop route; from a Docker volume, 33 ms. A Linux node reads from local disk, so this doesn't affect production.

Unqueued costs, measured one request at a time through the gateway:

| Request | Median | p95 |
|---|---|---|
| route (3–7 points) | 86 ms | 258 ms |
| 5×5 matrix | 196 ms | 429 ms |
| optimise (1 pickup + 6 drops) | 0.8 s | 1.8 s |

That averages about 0.2 CPU-seconds of Valhalla per request, so 20 req/s needs about 4 dedicated cores. The production node has 8 vCPUs and Valhalla may use 6. That should fit, but the margin can't be confirmed on this laptop.

### Before go-live

Run `run.sh routing` on the production node (or an identical one) before opening the API to clients. If p95 stays above 1 s at 20 req/s:

1. Raise `VALHALLA_CPUS`/`VALHALLA_THREADS` (Nominatim and Valhalla rarely peak together).
2. Run a second Valhalla replica.
3. Move VROOM or Nominatim limits down to leave Valhalla more of the node.

The gateway's 10 s upstream timeout and circuit breaker keep an overloaded Valhalla from taking the rest of the API down. RoutingLatencyHigh and UpstreamCircuitOpen alert on it.

## Tuning applied in Phase 6

| Setting | Value | Why |
|---|---|---|
| nginx tile cache | `proxy_cache` 5 GB, 7 days, `proxy_cache_lock`, keepalive 64 to Martin | 98.8% HIT ratio at 500 drivers |
| nginx upstream `martin` | `resolve` with Docker DNS (`resolver 127.0.0.11`) | Without it nginx resolved `martin` once, at start, and kept a stale address |
| Valhalla `minimum_reachability` | 200 | see above |
| Valhalla threads and CPUs | 6 / 6 | see above |
| Valhalla `max_matrix_location_pairs` | 2500 (50×50) | Bounds the largest matrix request |
