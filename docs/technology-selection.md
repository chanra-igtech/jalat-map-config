# Technology selection

Each choice favours a maintainable MVP for one country that can grow to more countries without a redesign.

## Data source: Geofabrik Cambodia extract

- `asia/cambodia/cambodia-latest.osm.pbf` (~42 MB, Dec 2026), published daily with an `.md5`.
- `asia/cambodia/updates/` has daily diffs. This URL must match the `osmosis_replication_base_url` in the PBF header. Nominatim replication uses them, and so does `download --incremental`.
- Licence: ODbL. Attribution "© OpenStreetMap contributors" must be shown on every map (the styles include it).

## Vector tiles: Planetiler, not the openmaptiles PostGIS toolchain

| | Planetiler | openmaptiles (imposm + PostGIS + SQL) |
|---|---|---|
| Output schema | OpenMapTiles | OpenMapTiles |
| Cambodia build time | **38–83 s (measured)** | 30+ minutes |
| Moving parts | One Java jar | PostGIS, imposm3, Make, many SQL layers |
| Incremental updates | No (a full rebuild is cheap) | Possible, but complex to operate |
| Ops burden | Low | High |

Planetiler 0.11 needs Java 25; the pipeline image is based on `eclipse-temurin:25-jre-noble`. Both produce the same schema, so any OpenMapTiles style works and switching later needs no frontend changes. At Cambodia's size a full rebuild takes minutes, so incremental tile updates aren't worth their complexity.

PostgreSQL/PostGIS is still used for Nominatim and for the app database (API keys, dataset registry, COD-AB admin boundaries).

## Tile server: Martin, not TileServer GL

- Martin is a single Rust binary that is fast at serving MBTiles.
- It also serves **font glyphs straight from TTF/OTF** (Noto Sans and Noto Sans Khmer) and **sprites straight from SVG folders**. That removes two build tools (fontnik, spritezero).
- It exposes Prometheus metrics.
- TileServer GL's main extra is server-side raster rendering, which this platform doesn't need.
- Style JSON is static, served by nginx.

## Geocoding: Nominatim, a name index, and OCHA COD-AB boundaries

Details and measurements: [address-handling.md](address-handling.md).

- **Nominatim 5.3** (`mediagis/nominatim`, ICU tokenizer) indexes `name`, `name:km` and `name:en`. It imports the same archived PBF as the tiles and then updates in place from Geofabrik diffs. Wikipedia importance data is loaded for ranking: without it, "Prey Veng" returned a Phnom Penh hospital before the province.
- **Name index** (pg_trgm, in the app database, rebuilt from Nominatim's place table after every update). It handles the two things Nominatim can't: Khmer written without spaces between words ("រតនគិរី" inside "ខេត្តរតនគិរី") and unfinished words for autocomplete. On the golden set it lifts top-5 from 88% to 99%.
  - Photon was the alternative. It would add a Java service and an OpenSearch index, and it does no Khmer segmentation either.
- **OCHA/HDX COD-AB** gives the official province, district and commune polygons with national codes. It is English-only, so Khmer names and unit types come from matching OSM boundaries, matched by code or by overlap plus agreeing names.
- Every address field reports its source. A field with no source is null and never guessed.

## Routing: Valhalla, not OSRM

| Need | Valhalla | OSRM |
|---|---|---|
| Car and motorcycle | `auto`, `motorcycle` and `motor_scooter` costings on **one** graph | A separate preprocessed dataset per profile; motorcycle needs a custom Lua profile |
| Tuning per request | Costing options per request (e.g. exclude tolls, avoid highways) | Fixed at build time |
| Matrix | `sources_to_targets` | `table` |
| Turn-by-turn | Yes (narrative in English) | Yes |
| Memory | Tiled graph, modest RAM | Contraction hierarchies, more RAM per profile |
| Raw speed | Slower than OSRM | Fastest |

Motorcycles are the dominant last-mile vehicle in Cambodia, and Valhalla's costing model fits them best. Its lower raw speed doesn't matter at country scale and delivery-request volumes.

## Optimisation: VROOM on Valhalla

- Valhalla's `optimized_route` solves a TSP, but it fixes both the first and the last stop and can't express "pick up before you deliver".
- VROOM handles open-ended routes, `shipments` (pickup → delivery precedence), and later time windows, capacities and several drivers. It uses Valhalla as its routing backend.
- It is one small container. The vroomvrp/vroom-docker image and vroom-express were last released in 2023, so we build VROOM v1.15.0 from its release tag and put a small Python HTTP wrapper in front of it (`services/optimization`). The wrapper enforces size, time and concurrency limits.
- VROOM runs as a pure solver. Callers send Valhalla-computed `matrices` for the profile, so the solver and the final route use the same costs, including the motorcycle's toll exclusion. VROOM's own Valhalla client couldn't pass costing options.
- Profile choice (`motorcycle` + `exclude_tolls`, not `motor_scooter`) and the measurements behind it: [routing-limitations.md](routing-limitations.md).

## API: NestJS gateway

- **NestJS 11, yarn, Node 22.** NestJS 12 exists but ships only as ES modules, and the in-house services and their tooling (ts-jest, CommonJS builds) are CommonJS. We stay on the 11 line until the rest of Jalat moves.
- **House conventions kept:**
  - a class-validator config class
  - the `{statusCode, message, data, meta}` envelope and the error filter
  - 422 for validation errors
  - winston JSON logs
  - Terminus `/health`
- **Engines behind provider interfaces** (`GeocodingProvider`, `RoutingProvider`, `OptimizationProvider`), so Nominatim, Valhalla or VROOM can be swapped without changing the API.
- **Gateway and admin share one image** with two entry points: the admin service is a few controllers and doesn't justify a second build.
- **No ORM:** plain `pg` with parameterised SQL. The app database is a handful of tables plus PostGIS functions written by the pipeline (`admin.lookup`, `geocoding.suggest`), and an ORM would only wrap them.
- **Cache: Valkey 8** (the BSD-licensed Redis fork, protocol-compatible, used through ioredis). It caches geocoding and routing results and API-key lookups, and holds the per-key rate-limit windows. We don't use `@nestjs/throttler`: the limit is per key, not per IP, which is about 20 lines with `INCR`/`EXPIRE`. nginx's `limit_req` covers per-IP abuse.
- **Circuit breaker written in-house** (about 50 lines, `common/classes/upstream.class.ts`), not opossum. opossum 10 needs Node 22 and the local toolchain runs 20, while older versions are unmaintained.

## Frontend: MapLibre GL JS

- Vite, TypeScript and MapLibre GL JS, no framework; it is a demonstration client, kept in the jalat-map-web repository.
- **Known risk:** MapLibre GL JS doesn't shape complex scripts, and Khmer needs reordering and stacked subscript consonants. Phase 2 tests real Khmer labels first. If they render badly, map labels fall back to Latin, and Khmer is shown in HTML panels and search results, where the browser shapes it correctly.

## Deployment

- **Docker Compose** for local development.
- **Docker Swarm, single dedicated node**, with a declarative `deploy/stack.yml`. Existing Jalat services deploy with imperative `docker service create` commands from GitHub Actions. With about 12 interdependent services (networks, volumes, secrets, limits), a stack file is safer and easier to review.
- Images are still built and pushed to Huawei SWR the existing way.
- **TLS** is handled by our own nginx with Let's Encrypt (certbot, webroot renewal).
- **Monitoring:** Prometheus, Grafana and Alertmanager, with node, cAdvisor, nginx, postgres and redis exporters.
