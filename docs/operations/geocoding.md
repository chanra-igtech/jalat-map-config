# Runbook: geocoding (Nominatim, admin boundaries, name index)

The geocoding data has three parts:

| Part | Where | Built by | Refresh |
|---|---|---|---|
| Nominatim database | `nominatim` service, volume `$NOMINATIM_DB_VOLUME` | first start of the container (import of the archived PBF) | daily OSM diffs, in place |
| Official admin units (`admin.*`) | app database | `map-pipeline admin-import <region>` | weekly, after the tiles update (OSM Khmer names), and when COD-AB publishes a new edition |
| Name index (`geocoding.*`) | app database | `map-pipeline geocode-index <region>` | after every Nominatim update |

Unlike tiles, Nominatim has no versioned datasets. It updates its database in place, which is how Nominatim is designed to run. A full reimport is done blue/green (below), so the old database stays available until the new one is checked.

Measured on the development host (Cambodia, 2026-12-08):

| Step | Time / size |
|---|---|
| Nominatim import with the importance data | 9 min; database 3.0 GB (includes the worldwide importance table) |
| Daily update (catch-up, index rebuild, golden check) | about 30 s |
| `admin-import` | 25 s |
| `admin.lookup` | about 2 ms |
| Name index | 38k places, 68k names, about 22 MB |
| `geocoding.suggest` | about 8 ms |
| Nominatim search latency (local) | p50 7–17 ms, p95 18–140 ms |
| Memory | Nominatim idles at about 370 MB; a 2.5 GB limit is enough for Cambodia |

## First-time setup

```bash
# 1. Wikipedia/Wikidata importance for ranking (307 MB, once, into map-data/shared/nominatim/)
docker compose -f deploy/docker-compose.yml run --rm pipeline fetch-geocoding-data

# 2. Nominatim imports the region's archived PBF on first start (needs `initial-import` done first)
docker compose -f deploy/docker-compose.yml up -d nominatim app-db
docker compose -f deploy/docker-compose.yml logs -f nominatim     # until "Nominatim is ready to accept requests"

# 3. Official admin units, the name index, then the checks
docker compose -f deploy/docker-compose.yml run --rm pipeline admin-import cambodia
docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-index cambodia
docker compose -f deploy/docker-compose.yml run --rm pipeline db-selftest
docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-check cambodia
```

`geocode-check` prints a table per query group and exits 1 if a threshold is missed (see [address-handling.md](../address-handling.md#golden-query-set)).

## Daily update

`pipeline/bin/geocoding-update.sh <region>` runs three steps in order:
1. `nominatim replication --catch-up` applies every pending Geofabrik diff.
2. The name index is rebuilt.
3. The golden check runs, and its report is saved to `/map-data/<region>/reports/geocode-check-<UTC>.json`. Reports are kept for 30 days.

The script exits 1 on any failure, so cron monitoring can alert.

```cron
# Daily 06:00 Asia/Phnom_Penh (23:00 UTC); Geofabrik publishes around 21:00 UTC
0 23 * * *  /opt/jalat-map/pipeline/bin/geocoding-update.sh cambodia >> /var/log/jalat-map/geocoding.log 2>&1
# Weekly, after the Sunday tiles update: refresh Khmer names / unit types from the newest OSM
0 21 * * 6  docker run --rm --network jalat-map_internal -v /srv/map-data:/map-data -e APP_DATABASE_URL jalat/map-pipeline admin-import cambodia >> /var/log/jalat-map/geocoding.log 2>&1
```

Add these to `/etc/jalat-map/pipeline.env`:

```bash
DEPLOY_MODE=swarm                 # or compose
PIPELINE_NETWORK=jalat-map_internal   # attachable network shared with app-db and nominatim (Phase 6)
APP_DATABASE_URL=postgresql://jalat_map:...@app-db:5432/jalat_map
NOMINATIM_DATABASE_URL=postgresql://www-data:...@nominatim:5432/nominatim
NOMINATIM_URL=http://nominatim:8080
```

For local development: `DEPLOY_MODE=compose pipeline/bin/geocoding-update.sh cambodia`.

Notes:
- The container runs no replication loop of its own (`UPDATE_MODE=none`). With its own loop, nothing would rebuild the name index after Nominatim changed.
- Don't run `nominatim replication --once` by hand. It waits until 24 hours after the data date before downloading anything. Use `--catch-up`, which is what the script runs.
- Nominatim refuses an update interval below 24 hours for Geofabrik (`Update interval too low for download.geofabrik.de`). That's deliberate: Geofabrik publishes one diff a day.
- If the replication step fails, Nominatim keeps its previous state and the next run retries.
- If the index rebuild fails, the previous index stays in use: it is swapped in one transaction, and a rebuild with fewer than 1,000 places is refused.

## Full reimport (blue/green)

Do a full reimport for a Nominatim version upgrade, a changed import style, fresh importance data, or a damaged database. The live service keeps answering the whole time.

```bash
NEW=jalat-map_nominatim-db-$(date +%Y%m%d)

# 1. Import into a new volume in a separate compose project (own container, port 8089)
NOMINATIM_DB_VOLUME=$NEW NOMINATIM_PORT=8089 \
  docker compose -p jalat-map-candidate -f deploy/docker-compose.yml up -d nominatim
curl -s localhost:8089/status          # "OK" when the import has finished (about 10 min)

# 2. Spot-check the candidate
curl -s 'localhost:8089/search?q=Central+Market&format=jsonv2&limit=1'

# 3. Switch: stop the candidate container (its volume stays), point the live service at the new volume
docker compose -p jalat-map-candidate -f deploy/docker-compose.yml down
sed -i "s/^NOMINATIM_DB_VOLUME=.*/NOMINATIM_DB_VOLUME=$NEW/" deploy/.env
# --force-recreate is required: compose doesn't notice that the volume's name changed
docker compose -f deploy/docker-compose.yml up -d --force-recreate nominatim
docker inspect jalat-map-nominatim-1 --format '{{range .Mounts}}{{.Name}} {{end}}'   # must show $NEW
DEPLOY_MODE=compose pipeline/bin/geocoding-update.sh cambodia     # catch-up, name index, golden check

# Rollback: set NOMINATIM_DB_VOLUME back to the old volume, `up -d --force-recreate nominatim`,
# then run geocoding-update.sh again (the name index must match the database it came from).
# After a week without problems: docker volume rm <old volume>
```

While the candidate imports, the host needs memory for two Nominatims: plan for about 3 GB extra for Cambodia. The candidate imported fine with a 1.5 GB limit.

Rehearsed on 2026-12-08 (compose):
- The candidate imported in 9 minutes.
- The switch, then catch-up, then the golden check passed.
- Rolling back to the old volume and returning both worked.

The rehearsal is how the `--force-recreate` requirement was found. The Swarm version of this procedure is part of Phase 6.

## Admin boundaries (COD-AB)

- `admin-import` downloads the archive named in `regions/<region>.env` into `/map-data/shared/admin/<source>/` and checks it against `ADMIN_BOUNDARIES_SHA256`. Then it replaces the source's units in one transaction.
- If OCHA publishes a new edition, the checksum no longer matches and the import stops with a message. To accept it:
  1. Review the new edition: counts, names, codes.
  2. Update `ADMIN_BOUNDARIES_URL`, `_SHA256`, `_VERSION` and `ADMIN_EXPECTED_UNITS`.
  3. Rerun `admin-import`.
- The import also matches each unit to an OSM boundary for its Khmer name and type. Rerunning it after an OSM update picks up OSM improvements.

## Checks and troubleshooting

| Symptom | Check |
|---|---|
| `geocode-check` fails | Open the report: each search case lists the top results and their official admin units. A drop right after an update usually means OSM data changed (a renamed place). Compare with the previous report. |
| Nominatim `/status` not OK | `docker compose logs nominatim`. On first start, the import is still running. |
| Name index stale | `SELECT * FROM geocoding.index_info` shows `built_at` and Nominatim's data date. |
| Replication lag | `curl localhost:8088/status?format=json` → `data_updated` should be under 48 hours old (a Phase 6 alert). |
| `data_updated` went back after a container restart | Expected. The image's start script runs `nominatim replication --init`, which recomputes the position from the newest object in the database. That is up to one diff earlier than the position actually applied. The next catch-up re-applies that diff, which is safe and takes seconds. |
| `Control server error: Permission denied: '/root/.gunicorn'` in Nominatim logs | Harmless. Gunicorn's optional control socket can't be created in this image. |
| Check the SQL functions | `map-pipeline db-selftest` uses synthetic rows in a rolled-back transaction. It briefly locks the geocoding tables, so run it off-peak on production. |

## Licences and attribution

- OSM data: ODbL, "© OpenStreetMap contributors".
- COD-AB: CC BY-IGO 3.0, with attribution to OCHA / Humanitarian Data Exchange. The gateway's metadata endpoint lists both.
- Wikipedia importance data: derived from Wikipedia/Wikidata, as distributed by the Nominatim project.
