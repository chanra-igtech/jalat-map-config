# Jalat Map: platform (jalat-map-config)

Self-hosted map platform for Jalat last-mile delivery. It provides vector tiles, Khmer and English geocoding, car and motorcycle routing, and multi-stop optimisation for the whole of Cambodia, all built from OpenStreetMap. Other countries can be added later through region configs.

The platform is three repositories, cloned side by side:

```
Jalat-Map-Service/
  jalat-map-config/   this repository: OSM pipeline, tiles, geocoding, routing, edge (nginx), styles,
                      Swarm stack, server settings, monitoring, backups, docs
                                                                       git@github.com:chanra-igtech/jalat-map-config.git
  jalat-map-api/      API gateway and admin service (map-api image)    git@github.com:chanra-igtech/jalat-map-api.git
  jalat-map-web/      web app (map-web image)                          git@github.com:chanra-igtech/jalat-map-web.git
```

The local stack (`deploy/docker-compose.yml`) builds the API and web images from `../jalat-map-api` and `../jalat-map-web`. Set `API_SRC` or `WEB_SRC` in `deploy/.env` to use other paths.

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | System diagram, services, dataset lifecycle |
| [docs/infrastructure.md](docs/infrastructure.md) | Hardware, storage estimates, measured build numbers |
| [docs/technology-selection.md](docs/technology-selection.md) | Why Planetiler, Martin, Nominatim, Valhalla, VROOM |
| [docs/operations/dataset-versioning.md](docs/operations/dataset-versioning.md) | Runbook: import, update, validate, rollback |
| [docs/khmer-labels.md](docs/khmer-labels.md) | How Khmer map labels are shaped (decision record) |
| [docs/map-styles.md](docs/map-styles.md) | Style families, the Jalat Light draft, editing styles with Maputnik |
| [docs/address-handling.md](docs/address-handling.md) | Cambodian addresses: sources, coverage, rules, golden query results |
| [docs/operations/geocoding.md](docs/operations/geocoding.md) | Runbook: Nominatim import, daily update, blue/green reimport |
| [docs/routing-limitations.md](docs/routing-limitations.md) | Routing profiles (car, motorcycle), measurements, known limitations |
| [docs/operations/routing.md](docs/operations/routing.md) | Runbook: routing graph, Valhalla and VROOM services, routing-check, rollback |
| [docs/operations/api.md](docs/operations/api.md) | API gateway and admin service: endpoints, errors, API keys, demo key, Swagger, cache, tests |
| [docs/operations/production.md](docs/operations/production.md) | Production on one Swarm node: install, secrets, TLS, CI deploy, rollback, cron |
| [docs/operations/monitoring.md](docs/operations/monitoring.md) | Prometheus alerts, Telegram, Grafana dashboards, staging alert test |
| [docs/operations/backup-restore.md](docs/operations/backup-restore.md) | restic backups to OBS, restore drill, disaster recovery (RTO about 1 h) |
| [docs/operations/load-testing.md](docs/operations/load-testing.md) | k6 tests, results, routing capacity and tuning |
| [docs/operations/repo-split.md](docs/operations/repo-split.md) | The three repositories, per-component versions, working across them |

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Cambodia OSM dataset and vector tile generation | **done** |
| 2 | Tile server (Martin + nginx) and MapLibre frontend | **done** |
| 3 | Nominatim geocoding, official admin boundaries, Khmer name index | **done** |
| 4 | Valhalla routing and VROOM optimisation | **done** |
| 5 | NestJS API gateway and admin service | **done** |
| 6 | Swarm production deployment, monitoring, backups, load tests | **done** (routing load target not verified on production hardware; see [load-testing](docs/operations/load-testing.md)) |

## Repository

```
pipeline/        osm-data-import + openmaptiles-generator (map-pipeline image)
  scripts/       download, verify, build-tiles, build-routing, validate, publish, rollback, prune, update
  regions/       one .env per region (cambodia.env), golden geocoding queries, routing profiles and checks
  sql/           admin boundaries and name index (app database), SQL self-test
  bin/           host wrapper for cron: reload services, health check, auto-rollback
  tests/         offline bats suite (synthetic PBF/MBTiles, fake Planetiler)
services/
  app-db/        PostgreSQL 18 + PostGIS image (multi-arch)
  tiles/         Martin image: config, Noto fonts, OpenMapTiles sprites
  styles/        OSM Bright, Positron and Jalat Light (draft), built into km / en / bilingual variants
  nginx/         edge image: tile cache, styles, fonts, demo app, /api proxy
  routing/       Valhalla image: config generated from the active dataset at start
  optimization/  VROOM (built from source) behind a small HTTP wrapper
  fonts/         pinned font list (fonts.lock) and fetch script
api/             NestJS gateway (public API) and admin service (API keys, datasets): one image, two entry points
frontend/        MapLibre demo app (Vite + TypeScript)
deploy/          docker-compose.yml (local), stack.yml + stack.env.example (Swarm)
  scripts/       deploy.sh, init-secrets.sh, admin.sh
  monitoring/    Prometheus (alerts + unit tests), Alertmanager (Telegram), Grafana dashboards, blackbox
  backup/        backup.sh (restic → OBS), restore-drill.sh
  loadtest/      k6: tiles, geocoding, routing
.github/workflows/  build-and-deploy.yml (test, build the platform images linux/amd64 → SWR, ssh deploy),
                 called by development.yml (branch development), uat.yml (branch uat) and
                 production.yml (branch master)
docs/
```

## Quick start (local)

Needs Docker with at least 4 GB of memory and about 1.5 GB of free disk. A full Cambodia build (tiles and routing graph) takes about 3 minutes.

```bash
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml run --rm pipeline initial-import cambodia
docker compose -f deploy/docker-compose.yml run --rm pipeline status cambodia
```

The data lands in `./map-data/` (git-ignored). The first run also fetches about 50 MB of Planetiler auxiliary data (water polygons, Natural Earth) into `map-data/shared/`, which later runs reuse.

Then start the tile server and the edge:

```bash
docker compose -f deploy/docker-compose.yml up -d --build martin nginx
```

| URL | What |
|---|---|
| http://localhost:8080/ | Demo app: search, pickup and drop-offs, distance and ETA |
| http://localhost:8080/khmer-labels.html | Khmer label check (`?faces=off` shows the glyph-only fallback) |
| http://localhost:8080/styles/index.json | Style list (`osm-bright`, `positron` and the `jalat-light` draft, each in `km`, `en` and `bilingual`) |
| http://localhost:8080/tiles/cambodia | TileJSON; tiles at `/tiles/cambodia/{z}/{x}/{y}` (the `X-Cache-Status` header shows cache HIT or MISS) |

When `DEMO_API_KEY` is set (see the API section below), the demo app searches all of Cambodia through the gateway, draws road routes and can optimise the delivery order. Without it, it falls back to names in the visible map area and straight lines.

Geocoding (Phase 3) runs alongside. To set it up, see [docs/operations/geocoding.md](docs/operations/geocoding.md):

```bash
docker compose -f deploy/docker-compose.yml run --rm pipeline fetch-geocoding-data
docker compose -f deploy/docker-compose.yml up -d nominatim app-db       # imports in ~10 min
docker compose -f deploy/docker-compose.yml run --rm pipeline admin-import cambodia
docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-index cambodia
docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-check cambodia
curl 'http://localhost:8088/search?q=ផ្សារធំថ្មី&format=jsonv2'            # Nominatim, local debugging port
```

Routing (Phase 4) runs on the graph in the active dataset. See [docs/operations/routing.md](docs/operations/routing.md) and [docs/routing-limitations.md](docs/routing-limitations.md):

```bash
docker compose -f deploy/docker-compose.yml up -d --build valhalla vroom   # needs a dataset built with Phase 4
docker compose -f deploy/docker-compose.yml run --rm pipeline routing-check cambodia
curl -s localhost:8002/route -d '{"locations":[{"lat":11.5564,"lon":104.916},{"lat":13.3633,"lon":103.8564}],"costing":"motorcycle","costing_options":{"motorcycle":{"exclude_tolls":true}},"directions_type":"none"}'
```

The API gateway and admin service (Phase 5) need `API_KEY_PEPPER` and `ADMIN_TOKEN` in `deploy/.env` (see `.env.example`). See [docs/operations/api.md](docs/operations/api.md):

```bash
docker compose -f deploy/docker-compose.yml up -d --build redis admin gateway nginx
set -a; . deploy/.env; set +a
curl -s -X POST localhost:3101/admin/v1/api-keys -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"me","scopes":["map","geocoding","routing","optimization"]}'
curl -s 'localhost:8080/api/v1/geocoding/search?q=Central%20Market' -H 'x-api-key: jmk_...'
```

| URL | What |
|---|---|
| http://localhost:8080/api/v1/ | Public API: map, geocoding, routing, optimisation (`x-api-key`) |
| http://localhost:8080/api/docs | Swagger, with real examples |
| http://127.0.0.1:3101/admin/docs | Admin service: API keys, datasets, pipeline history (internal only) |

### Web app and API development

These live in their own repositories. See the READMEs of `jalat-map-web` (Node 20.19+ or 22.12+, npm 11, `npm run dev` against this edge) and `jalat-map-api`.

## Tests

```bash
# Pipeline (36 bats tests, offline; includes a real Valhalla build on the synthetic PBF)
docker build --target test -t jalat/map-pipeline:test pipeline/
docker run --rm jalat/map-pipeline:test

# Styles (spec validation, fonts, label expressions); also run during the edge image build
(cd services/styles && npm ci && npm test)

# Web app end to end (desktop and phone) and API end to end, against the running stack
(cd ../jalat-map-web && npx playwright install chromium && npm run test:e2e)
(cd ../jalat-map-api && ADMIN_TOKEN=... yarn test:e2e)

# Geocoding, against the running stack: SQL self-test (synthetic data, rolled back) and the golden queries
docker compose -f deploy/docker-compose.yml run --rm pipeline db-selftest
docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-check cambodia   # with GEOCODE_CHECK_API_KEY set, also scores the gateway

# Routing, against the running stack: reference routes, matrix latency, VROOM pickup + 15 drops
docker compose -f deploy/docker-compose.yml run --rm pipeline routing-check cambodia

# Monitoring config: promtool check + alert unit tests, amtool, dashboard JSON
deploy/monitoring/test.sh

# Production stack: restore drill, load tests (docs/operations/backup-restore.md, load-testing.md)
deploy/backup/restore-drill.sh
LOADTEST_API_KEY=... deploy/loadtest/run.sh tiles|geocoding|routing
```

For production on a Swarm node, see [docs/operations/production.md](docs/operations/production.md).

## Data licence

Map data © OpenStreetMap contributors, available under the [Open Database License](https://www.openstreetmap.org/copyright). The attribution must be visible on every map that shows this data.

Administrative boundaries: OCHA Common Operational Dataset (COD-AB) for Cambodia, via the Humanitarian Data Exchange, under [CC BY-IGO 3.0](https://creativecommons.org/licenses/by/3.0/igo/).
