# Jalat Map: platform (jalat-map-config)

Self-hosted map platform for Jalat last-mile delivery. It provides vector tiles, Khmer and English geocoding, car and motorcycle routing, and multi-stop optimisation for the whole of Cambodia, all built from OpenStreetMap. Other countries can be added later through region configs.

The platform is four repositories, cloned side by side:

```
Jalat-Map-Service/
  jalat-map-config/   this repository: OSM pipeline, tiles, geocoding, routing, edge (nginx), styles,
                      Swarm stack, server settings, monitoring, backups, docs
                                                                       git@github.com:chanra-igtech/jalat-map-config.git
  jalat-map-api/      API gateway and admin service (map-api image)    git@github.com:chanra-igtech/jalat-map-api.git
  jalat-map-web/      web app (map-web image)                          git@github.com:chanra-igtech/jalat-map-web.git
  jalat-map-web-admin/ admin web UI (map-web-admin image)              git@github.com:chanra-igtech/jalat-map-web-admin.git
```

The local stack (`deploy/docker-compose.yml`) builds the API, web and admin web images from `../jalat-map-api`, `../jalat-map-web` and `../jalat-map-web-admin`. Set `API_SRC`, `WEB_SRC` or `WEB_ADMIN_SRC` in `deploy/.env` to use other paths.

## Start here (new developers)

### What to read first

1. This section, then [docs/architecture.md](docs/architecture.md): the diagram shows every service and how a request flows (edge → tiles / API → engines).
2. [docs/operations/repo-split.md](docs/operations/repo-split.md): what each of the four repositories owns, and the rules between them.
3. The guide for your area:

   | Area | Read |
   |---|---|
   | Map data, tiles | [dataset-versioning.md](docs/operations/dataset-versioning.md) |
   | Map look | [map-styles.md](docs/map-styles.md), [khmer-labels.md](docs/khmer-labels.md) |
   | Geocoding | [geocoding.md](docs/operations/geocoding.md), [address-handling.md](docs/address-handling.md) |
   | Routing | [routing.md](docs/operations/routing.md), [routing-limitations.md](docs/routing-limitations.md) |
   | API | [api.md](docs/operations/api.md), and the jalat-map-api README |
   | Servers and deploys | [production.md](docs/operations/production.md), [monitoring.md](docs/operations/monitoring.md), [backup-restore.md](docs/operations/backup-restore.md) |

### Set up your machine (once)

You need:

- **Docker Desktop with at least 4 GB of memory** (Settings → Resources) and about 5 GB of free disk. On Apple Silicon, every image here is multi-arch.
- **Node 20.19+ or 22.12+**, plus:
  - **npm 11** for the styles and the web app. npm 10 fails with an `edgesOut` error. Install it with `npm i -g npm@11`, or run `npx -y npm@11 ...`.
  - **yarn 1** for the API.
- **git with SSH access** to the `chanra-igtech` repositories.

Clone the four repositories into one folder; the local stack expects them side by side:

```bash
mkdir Jalat-Map-Service && cd Jalat-Map-Service
git clone git@github.com:chanra-igtech/jalat-map-config.git
git clone git@github.com:chanra-igtech/jalat-map-api.git
git clone git@github.com:chanra-igtech/jalat-map-web.git
git clone git@github.com:chanra-igtech/jalat-map-web-admin.git
cd jalat-map-config
```

### Run the whole platform locally (first time, about 20 minutes)

1. **Settings.** `cp deploy/.env.example deploy/.env`. Fill in `APP_DB_PASSWORD`, `NOMINATIM_PASSWORD`, `API_KEY_PEPPER` and `ADMIN_TOKEN`; any random values work locally, e.g. `openssl rand -hex 32`. Never commit `deploy/.env`.
2. **Map data.** Build tiles and the routing graph (about 3 minutes):

   ```bash
   docker compose -f deploy/docker-compose.yml run --rm pipeline initial-import cambodia
   ```

3. **Geocoding data.** Nominatim imports on its first start (about 10 minutes):

   ```bash
   docker compose -f deploy/docker-compose.yml run --rm pipeline fetch-geocoding-data
   docker compose -f deploy/docker-compose.yml up -d --build
   docker compose -f deploy/docker-compose.yml run --rm pipeline admin-import cambodia
   docker compose -f deploy/docker-compose.yml run --rm pipeline geocode-index cambodia
   ```

4. **Check.** `docker compose -f deploy/docker-compose.yml ps` should show every service `healthy`. Then open http://localhost:8080/.
5. **API key for the demo app.** Create a browser key with the curl command in [Quick start](#quick-start-local) below, add `"allowedOrigins":["http://localhost:8080"]` to its JSON, and put the key in `deploy/.env` as `DEMO_API_KEY=`. Then run `docker compose -f deploy/docker-compose.yml up -d nginx`. The demo app now searches and routes through the API.

Day to day, `docker compose -f deploy/docker-compose.yml up -d` starts everything again. The data stays in `map-data/` and in Docker volumes.

### Where to make a change

| You want to change | Repository | Where |
|---|---|---|
| An API endpoint, validation, address normalising | jalat-map-api | `src/` (see its README) |
| The web app | jalat-map-web | `src/` (see its README) |
| The admin web UI (API keys, datasets, common places screens) | jalat-map-web-admin | `src/` (see its README) |
| Map colours, labels, POI icons | jalat-map-config | `services/styles/` ([map-styles.md](docs/map-styles.md)) |
| Which OSM data goes into tiles, the update schedule | jalat-map-config | `pipeline/` ([dataset-versioning.md](docs/operations/dataset-versioning.md)) |
| Routing behaviour (moto speeds, reachability) | jalat-map-config | `services/routing/`, `pipeline/regions/` |
| nginx routes, caching, rate limits | jalat-map-config | `services/nginx/templates/` |
| A server setting, secret or new environment variable | jalat-map-config | `deploy/stack.yml`, `deploy/stack.env.example`, `deploy/docker-compose.yml` |
| Alerts and dashboards | jalat-map-config | `deploy/monitoring/` |

### Branches, commits and deploys

- **Branches.** `development` → `uat` → `master`. A push to each deploys to the dev, UAT or production server.
- **Your work.**
  1. Branch from `development` and name the branch after the ticket, e.g. `123-api-add-reverse-cache`.
  2. Open a pull request into `development`.
  3. To release, merge `development` into `uat`, and after acceptance `uat` into `master`.
- **Commit messages** follow Conventional Commits, as in the other Jalat services: `feat(api): ...`, `fix(styles): ...`, `docs: ...`, `ci: ...`. Add `[skip ci]` only to a commit that must not deploy, e.g. a CI-only change.
- **Before you push,** run the tests of what you changed (see [Tests](#tests)).
- **Release order.**
  - When a change needs a new setting, release this repository first (`stack.yml`), then the API or the web app.
  - When an API change breaks the web app, release the API first, keeping the old fields until the web app no longer uses them.
- **What runs where** on a server: `sudo /opt/jalat-map/deploy/scripts/deploy.sh --show`.

### Rules

- No secrets, map data (`*.pbf`, `*.mbtiles`) or `deploy/.env` in git.
- Never copy secrets or API keys between environments. Each server has its own (`deploy/scripts/init-secrets.sh`).
- Don't change another repository's contract quietly. Contracts:
  - the API's Swagger document
  - the edge's `/config.json`, `/styles`, `/tiles` and `/api/v1`
  - the database tables each side owns (see repo-split.md)
- Docs live next to the code. A change to behaviour, settings or operations updates the matching file in `docs/` in the same pull request.

### When something doesn't work

| Symptom | Likely cause |
|---|---|
| A container is `unhealthy` or restarting | Docker memory below 4 GB (Nominatim and Valhalla need the most). Check with `docker stats`. |
| Map is blank, `/tiles/...` returns 502 or 404 | No active dataset: run `pipeline initial-import cambodia`, then `pipeline status cambodia`. |
| Search returns nothing | Nominatim is still importing (`docker compose logs -f nominatim`), or `geocode-index` hasn't run. |
| API says `This API key may not be used from this origin` | A browser key whose `allowedOrigins` doesn't include the page's address. Phone or other apps should use a key without origins. |
| `/` returns 502 but tiles work | The `web` service is down, or jalat-map-web isn't cloned next to this repository. |
| `/admin/` returns 502 | The `web-admin` service is down, or (on a server) its first image hasn't been deployed yet: it then runs with 0 replicas. |
| `/admin/` returns 403 | Your address isn't in `OPS_ALLOW`. |
| `npm install` fails with `edgesOut` | npm 10: use npm 11. |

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
| [docs/operations/repo-split.md](docs/operations/repo-split.md) | The four repositories, per-component versions, working across them |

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
  nginx/         edge image: tile cache, styles, fonts, /config.json; proxies / to web and /api to the gateway
  routing/       Valhalla image: config generated from the active dataset at start
  optimization/  VROOM (built from source) behind a small HTTP wrapper
  fonts/         pinned font list (fonts.lock) and fetch script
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
| http://localhost:8080/ | Demo app (jalat-map-web): search, pickup and drop-offs, distance and ETA |
| http://localhost:8080/admin/ | Admin web UI (jalat-map-web-admin); sign in with `ADMIN_TOKEN` from `deploy/.env` |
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
