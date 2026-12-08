# Routing operations (Valhalla + VROOM)

For the profiles and known limitations, see [../routing-limitations.md](../routing-limitations.md).

## How the graph gets to the service

1. `update` / `regenerate` builds the tiles. Then `build-routing.sh` runs `valhalla_build_admins`, `valhalla_build_tiles` and `valhalla_build_extract` on the same PBF, into `datasets/<version>.tmp/valhalla/{tiles.tar,admins.sqlite}`. The build takes about 1 minute for Cambodia.
2. `validate` checks the graph against `pipeline/regions/<region>-routing.json`:
   - the file size and its change against the active version (±25%, the same rule as the tiles)
   - that every sample point can be reached from the origin, for each profile
   - the reference routes (distance bands, kilometres on motorways)
   - that every `toll=yes` road is a motorway

   Any failure blocks the publish.
3. `publish` switches `active`. `reload-map-services.sh` restarts Martin and Valhalla, and Valhalla maps the new `active/valhalla/tiles.tar` when it starts. The host wrapper then waits for `HEALTH_URLS`, and rolls back automatically if they fail.

The Valhalla tools in the pipeline image (pyvalhalla) and the service image must be the **same version** (`VALHALLA_VERSION`, now 3.9.3), because graph tiles aren't compatible across versions. To upgrade, bump both and run `regenerate`. Then deploy the new service image **together with** the new active version.

## Services

| Service | Image | Port (local debugging only) | Health |
|---|---|---|---|
| `valhalla` | `services/routing` (Valhalla 3.9.3, non-root) | `127.0.0.1:8002` | `GET /status`; through the edge: `/healthz/routing` (private IPs only) |
| `vroom` | `services/optimization` (VROOM v1.15.0 built from source plus a Python wrapper) | `127.0.0.1:3001` | `GET /health` |

The Valhalla config is generated at container start (see `services/routing/entrypoint.sh`); the limits, threads (`VALHALLA_THREADS`) and snapping threshold (`MIN_REACHABILITY`, default 200: see [../routing-limitations.md](../routing-limitations.md#points-snap-to-the-connected-road-network)) are set through environment variables. If the active dataset has no graph, the container exits with a clear message rather than serving nothing.

The host wrapper's health checks should include routing:

```bash
HEALTH_URLS="http://127.0.0.1:8080/healthz/tiles http://127.0.0.1:8080/healthz/routing"
```

## Checks

```bash
# Gate against the running services: served graph = active version, reference routes,
# 10x10 matrix latency per profile, and 1 pickup + 15 drops through VROOM
docker compose -f deploy/docker-compose.yml run --rm pipeline routing-check cambodia [--report FILE]
```

Run it after every publish or rollback. It exits non-zero if any check fails.

## Rollback

`map-pipeline-run.sh rollback cambodia [version]` switches the tiles and the graph together, then restarts Martin and Valhalla. `routing-check` confirms which graph is being served (`served graph is active` compares the graph's modification time as Valhalla reports it with the active `tiles.tar`).

A version built before Phase 4 has no `valhalla/` directory, and `rollback.sh` refuses it as a target. After the first routing-enabled publish, the older versions age out through normal pruning.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Valhalla keeps restarting with "missing …/active/valhalla/tiles.tar" | The active version has no graph. Run `regenerate`, or roll back to a version that has one. |
| `ptree_bad_path` in the Valhalla log | The generated config has an unknown key, so check any `service_limits` change in `entrypoint.sh`. Matrix limits are set per costing. |
| `Path distance exceeds the max distance limit` | A request exceeds the service limits. Raise `MAX_ROUTE_DISTANCE_M`, `MAX_MATRIX_DISTANCE_M` or `MAX_TRACE_DISTANCE_M`. |
| The first requests after a publish are slow (about 1 s) | Cold graph pages, which is expected. Steady-state latency comes back after a few requests. |
| VROOM returns 400 "matrices are required" | By design. Send Valhalla matrices with the problem. The solver never calls a routing engine. |
| VROOM returns 429 | More than `MAX_CONCURRENT` problems are being solved at once. Retry with a backoff, or raise the limit (each solve uses `VROOM_THREADS` CPUs). |
