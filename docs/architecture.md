# Architecture

Self-hosted map platform for Jalat last-mile delivery. Everything is built from OpenStreetMap data, and the first region is the whole of Cambodia.

## System diagram

```mermaid
flowchart TB
    client[Driver app · Ops dashboard · Order/Location services · Demo app]
    client -->|HTTPS 443| nginx

    subgraph edge [edge network]
      nginx[nginx<br/>TLS · rate limits · tile cache]
    end

    subgraph internal [internal overlay network]
      martin[Martin<br/>vector-tile-server]
      web[web app<br/>map-web · jalat-map-web]
      gw[map-api-gateway<br/>NestJS ×2 in production · jalat-map-api]
      admin[map-admin-service<br/>NestJS · internal only]
      nominatim[Nominatim<br/>geocoding-service<br/>own PostgreSQL/PostGIS]
      valhalla[Valhalla<br/>routing-service]
      vroom[VROOM<br/>optimisation]
      redis[(Valkey cache)]
      appdb[(PostGIS app DB<br/>admin units · name index<br/>API keys)]
    end

    nginx -->|/tiles/: tiles, glyphs, sprites| martin
    nginx -->|/styles, /fonts, /config.json| static[(static files)]
    nginx -->|/| web
    nginx -->|/api| gw
    gw --> nominatim & valhalla & vroom & redis & appdb
    admin --> appdb & redis

    subgraph data [/map-data volume]
      active[cambodia/active → datasets/VERSION]
    end
    martin -. read-only .-> active
    valhalla -. read-only .-> active

    pipeline[map-pipeline job<br/>osm-data-import + openmaptiles-generator] -->|build, validate, publish| data
    cron[host cron] --> wrapper[bin/map-pipeline-run.sh] --> pipeline
    wrapper -->|reload + health check, auto-rollback| martin & valhalla
```

## Services

| Spec service | What runs | Lifecycle | Reads | Writes |
|---|---|---|---|---|
| osm-data-import | `map-pipeline` image: `download`, `verify`, `update`, `rollback`, `prune` | One-shot (cron) | Geofabrik | `/map-data/<region>/source`, `history.log` |
| openmaptiles-generator | `map-pipeline` image: `build-tiles`, `validate`, `publish` | One-shot (same run) | source PBF | `/map-data/<region>/datasets/<version>` |
| vector-tile-server | Martin, fronted by nginx `proxy_cache` | Long-running | `active/<region>.mbtiles` (ro) | none |
| geocoding-service | Nominatim + its PostgreSQL/PostGIS | Long-running; daily replication | Geofabrik diffs | its own DB volume |
| routing-service | Valhalla 3.9.3 (`services/routing`), plus VROOM 1.15.0 behind a small wrapper (`services/optimization`) | Long-running | `active/valhalla/` (ro); VROOM has no data | none |
| map-api-gateway | NestJS (jalat-map-api repository, `dist/api/gateway/main.js`) | Long-running, 2 replicas in production | all engines, Valkey, app DB, active manifest | Valkey cache |
| map-admin-service | NestJS (same image, `dist/api/admin/main.js`) | Long-running, internal only | app DB, Valkey, dataset manifests, history.log | API keys |
| web app (not in the spec) | `map-web` image from the jalat-map-web repository: nginx serving the built MapLibre app | Long-running, 2 replicas in production; nginx proxies `/` to it | `/config.json`, styles, tiles and API through the edge | none |

**Why import and generator share an image.** They run in sequence on the same files, need the same tools (osmium, Java), and are never deployed separately. Each step is still its own command, so either can be run alone.

**Why the admin service has no docker socket.** Dataset switches (publish and rollback) run in the host wrapper, which already has docker access. The admin service only reads manifests and manages API keys, so a compromise of it can't control the Docker host.

## Dataset lifecycle

```
download → verify → build (datasets/V.tmp) → validate → publish (rename + swap active) → reload → health check
                                                                                              │ unhealthy
                                                                                              ▼
                                                                                    rollback to previous
```

- **Live data is never modified.** Each build goes into a new `datasets/<version>.tmp` dir and only becomes visible through an atomic symlink swap of `active`.
- **Versions** are named after the OSM replication date (`2026-12-07`), with `-2`, `-3` for rebuilds of the same date. A version holds every engine artefact built from one source snapshot (MBTiles now, Valhalla graph in Phase 4), so tiles and routing always describe the same road network.
- **Rollback** repoints `active` and reloads services. Retention always keeps the active version and its rollback target.
- **Nominatim** is the exception. It updates its own database in place from Geofabrik diffs, which is how Nominatim is designed to run. A full reimport is done blue/green into a new volume. Each daily update is followed by a rebuild of the name index and the golden query check (see [operations/geocoding.md](operations/geocoding.md)).
- **Admin units** (COD-AB plus OSM Khmer names) are replaced per source in one transaction. The archive is pinned by checksum, so a new edition is never picked up unreviewed.

See [operations/dataset-versioning.md](operations/dataset-versioning.md) for the runbook.

## Public URLs (edge)

| Path | Served by | Cache |
|---|---|---|
| `/tiles/{source}/{z}/{x}/{y}` | Martin, via nginx `proxy_cache` | 7 days at the edge; purged on publish |
| `/tiles/{source}` | Martin TileJSON (URLs rewritten to the public host) | same |
| `/tiles/font/{fontstack}/{range}`, `/tiles/sprite/{id}` | Martin, from the Noto TTFs and OpenMapTiles SVG icons in the image | same |
| `/styles/{base}-{km,en,bilingual}.json`, `/styles/index.json` | nginx static, with `{PUBLIC_URL}` set to the request host | 5 minutes |
| `/fonts/NotoSansKhmer-*.ttf` | nginx static, for MapLibre `font-faces` (see [khmer-labels.md](khmer-labels.md)) | 30 days |
| `/`, `/khmer-labels.html` | proxied to the `web` service (map-web image, its own repository) | HTML `no-cache`; hashed assets immutable |
| `/healthz`, `/healthz/tiles`, `/healthz/web` | nginx; `/healthz/tiles` bypasses the cache, `/healthz/web` checks the web service; private addresses only | none |

Martin's own `/catalog`, `/health` and metrics endpoints are not public.

## Traffic isolation

- Tile traffic (the highest volume: every driver panning the map) is served by nginx's cache and Martin. It never goes through NestJS, Valkey or the routing and geocoding engines.
- Geocoding and routing load can't slow tile delivery, and the reverse holds too. In Swarm each engine has its own CPU and memory limits.

## Production deployment and operations

In production, everything runs as one Swarm stack (`deploy/stack.yml`) on one node. nginx is the only published service (host ports 80/443, Let's Encrypt via certbot, HSTS, TLS 1.2+). The engines, databases and the admin service sit on the `internal` overlay network. Prometheus, Alertmanager (Telegram), Grafana (`/grafana/`) and the exporters sit on `monitoring`. Secrets are Docker secrets. Cron jobs on the host run the pipeline, the geocoding update and the restic backups to OBS, and report their outcome to Prometheus. See [operations/production.md](operations/production.md), [monitoring.md](operations/monitoring.md), [backup-restore.md](operations/backup-restore.md) and [load-testing.md](operations/load-testing.md).

## Multi-country expansion

- A region is one `pipeline/regions/<region>.env` file and one `/map-data/<region>/` tree.
- For cross-border routing, a region can be several Geofabrik extracts merged into one (e.g. `indochina`).
- Martin gets one source per region; the gateway reads the list of regions from config. No adapter or API changes are needed.
