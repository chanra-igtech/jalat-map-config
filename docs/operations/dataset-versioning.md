# Runbook: map datasets (import, update, validate, rollback)

## Layout

```
/map-data/                                  MAP_DATA_DIR on the host (prod: /srv/map-data)
  cambodia/
    source/
      cambodia-20261207T212135Z.osm.pbf     snapshot, named after its OSM replication timestamp
      cambodia-20261207T212135Z.osm.pbf.md5
      cambodia-20261208T210000Z.osm.pbf.bbox  only for diff-updated snapshots: the extract bbox carried forward
      cambodia-latest.osm.pbf -> cambodia-20261207T212135Z.osm.pbf
    datasets/
      2026-12-07/
        cambodia.mbtiles                    vector tiles (OpenMapTiles schema, z0–14)
        manifest.json                       version, source md5, sha256, bounds, layers, tool versions,
                                            routing profiles (read by the API gateway)
        validation.json                     every check and its result
        build-info.json
      2026-12-14.tmp/                       an in-progress or failed build (never served)
    active -> datasets/2026-12-07           what Martin and Valhalla serve (relative symlink)
    backups/                                older source PBFs moved out of source/
    history.log                             publish / rollback / prune audit trail
  shared/planetiler-sources/                water polygons, Natural Earth, lakes (~50 MB, reused)
```

### Version names

A version is named after the OSM data date: `2026-12-07`. Further builds from data of the same date get `-2`, `-3` and so on. A suffix is never reused, even after its version was pruned: the next name is one above the highest found in `datasets/` (including `.tmp` builds) and in `history.log`. Reusing a pruned name would sort the new build as the oldest version, which would break "previous version" and the gateway's cache keys. Versions published before this rule existed may carry a reused name; prune removes them in time.

## Commands

On the production host, run everything through the wrapper. It reloads services and rolls back automatically if health checks fail:

```bash
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh initial-import cambodia   # first time
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh update cambodia           # new Geofabrik data, if any
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh update cambodia --incremental  # apply daily diffs only
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh regenerate cambodia       # full rebuild from current source
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh rollback cambodia [version]
```

Read-only and individual steps can be run with the image directly:

```bash
docker run --rm -v /srv/map-data:/map-data jalat/map-pipeline status cambodia
docker run --rm -v /srv/map-data:/map-data jalat/map-pipeline validate cambodia /map-data/cambodia/datasets/2026-12-07
docker run --rm -v /srv/map-data:/map-data jalat/map-pipeline prune cambodia
```

Locally, use `docker compose -f deploy/docker-compose.yml run --rm pipeline <command> cambodia`.

## Which update to use

| Situation | Command |
|---|---|
| Scheduled weekly refresh | `update` (full download, ~42 MB) |
| You want the newest OSM edits without re-downloading | `update --incremental` (Geofabrik daily diffs via pyosmium; ~2 s instead of a ~42 MB download) |
| Planetiler or style-schema upgrade, or a changed region config | `regenerate` |
| New version looks wrong in production | `rollback` |

Tiles are always rebuilt in full. For Cambodia that takes minutes, so incremental tile updates aren't worth their complexity. "Incremental" applies to the **source** (diffs) and to **Nominatim** (replication, Phase 3).

## Validation checks (a dataset is published only if all pass)

| Check | Fails when |
|---|---|
| `sqlite_integrity` | `PRAGMA quick_check` isn't `ok` |
| `metadata_format`, `metadata_maxzoom` | not `pbf`, or wrong max zoom |
| `metadata_bounds` | bounds lie outside `EXPECTED_BBOX` |
| `metadata_vector_layers` | any of `EXPECTED_LAYERS` is missing |
| `tiles_per_zoom` | a zoom between 0 and `MAXZOOM` has no tiles |
| `sample:<place>:z10/z14` | the tile at Phnom Penh, Siem Reap, Battambang, Sihanoukville or Banlung is missing, can't be decoded, or lacks `transportation` (and `place` at z10) |
| `labels:<place>` | the `place` layer has no `name:km` / `name:en` keys |
| `size_delta` | the MBTiles size differs from the active one by more than ±`MAX_SIZE_DELTA_PCT`% |

The source PBF is checked before the build: upstream md5, minimum size, a full `osmium` read, bbox envelope, replication timestamp present, and minimum way count.

**An expected large change** (e.g. a Planetiler upgrade adds data): inspect `validation.json` first, then rerun with `FORCE_SIZE_DELTA=1`:

```bash
docker run --rm -e FORCE_SIZE_DELTA=1 -v /srv/map-data:/map-data jalat/map-pipeline regenerate cambodia
```

## Failure handling

| What failed | State afterwards | Action |
|---|---|---|
| Download or verify | Nothing changed | Check Geofabrik availability; rerun |
| Build | `datasets/V.tmp` left, active unchanged | Check logs (often Java heap: raise `PIPELINE_JAVA_XMX`) |
| Validation | `datasets/V.tmp/validation.json` lists the failures, active unchanged | Investigate OSM data or config; `regenerate` |
| Services unhealthy after publish | The wrapper rolled back to the previous version | Inspect the new version; it stays on disk |
| Two runs at once | The second exits with "holds the lock" | Wait for the first |

Abandoned `*.tmp` dirs are removed by `prune` after 24 h.

## Retention

- `KEEP_VERSIONS` (3) newest versions, **plus** the active version and its rollback target, whatever their age.
- `KEEP_SOURCES` (6) newest PBF snapshots in `source/`, plus any PBF a kept version was built from. Older ones move to `backups/` and are deleted after 2 × `KEEP_SOURCES`.

## Scheduling

Host crontab (the server runs in UTC; ICT is UTC+7):

```cron
# Weekly full refresh: Sunday 02:00 ICT
0 19 * * 6  /opt/jalat-map/pipeline/bin/map-pipeline-run.sh update cambodia >> /var/log/jalat-map/pipeline.log 2>&1
```

`/etc/jalat-map/pipeline.env`:

```bash
MAP_DATA_DIR=/srv/map-data
PIPELINE_IMAGE=swr.ap-southeast-3.myhuaweicloud.com/jalat/map-pipeline:latest
PIPELINE_JAVA_XMX=4g
PIPELINE_MEMORY=6g
RELOAD_CMDS="/opt/jalat-map/pipeline/bin/reload-map-services.sh"
HEALTH_URLS="http://127.0.0.1:8080/healthz/tiles http://127.0.0.1:8080/tiles/cambodia http://127.0.0.1:8080/healthz/routing"
# reload-map-services.sh settings
DEPLOY_MODE=swarm          # or "compose" for a docker compose host
STACK_NAME=jalat-map
```

`reload-map-services.sh` restarts Martin, which reads the MBTiles path when it starts, and Valhalla, which maps `active/valhalla/tiles.tar` when it starts. It then empties the nginx tile cache so old tiles aren't served. The first requests after a publish are cache misses.

`/healthz/tiles` fetches a real tile from Martin and bypasses the cache, so a broken dataset can't pass the check by serving stale cached tiles. It only answers private addresses.

Tested on 2026-12-08 in compose mode:
- **Rollback:** Martin restarted, the cache was purged, and the next tile was a MISS and then a HIT.
- **Broken active version** (no MBTiles): the health check failed, the wrapper rolled back to the previous version, and it exited 1.

A version holds `valhalla/` (the routing graph) next to the MBTiles, and its manifest lists the routing profiles (`.routing.profiles`: costing, options and `eta_factor` per profile). The API gateway reads the profiles from the active manifest. `rollback.sh` refuses a version that has no graph, or whose manifest has no profiles (versions built before Phase 5), because the gateway couldn't route on it; see [routing.md](routing.md). Phase 6 adds an alert when the active dataset is older than 14 days.
