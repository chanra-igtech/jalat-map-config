# API gateway and admin service

Two NestJS 11 apps built from one image (the jalat-map-api repository, image `jalat/map-api`):

| App | Entry | Port | Reachable from |
|---|---|---|---|
| map-api-gateway | `dist/main.js` | 3000 | nginx at `/api/` (public); `127.0.0.1:3000` on the host |
| map-admin-service | `dist/main-admin.js` | 3001 | internal network only; `127.0.0.1:3101` on the host. nginx does not route to it |

```
client ──x-api-key──▶ nginx /api/ (per-IP limit_req) ──▶ gateway ──▶ Nominatim · Valhalla · VROOM
                                                           │  └──▶ Valkey (cache, key lookups, per-key limits)
                                                           └────▶ app PostGIS (keys, admin units, name index)
operator ──Bearer ADMIN_TOKEN──▶ admin (127.0.0.1:3101) ──▶ app PostGIS · /map-data manifests and history.log
```

## Endpoints

All of them sit under `/api/v1` and need an `x-api-key` header with the scope shown.

| Endpoint | Scope | Cached |
|---|---|---|
| `GET /map/styles?language=en\|km\|bilingual` | map | 60 s (in process) |
| `GET /map/metadata` | map | read from the active manifest |
| `GET /geocoding/search?q&lang&limit&bbox&province&lat&lon` | geocoding | 24 h |
| `GET /geocoding/reverse?lat&lon&lang` | geocoding | 24 h, coordinates rounded to 5 dp |
| `GET /geocoding/autocomplete?q&lang&limit&lat&lon` | geocoding | 10 min |
| `POST /routing/route` | routing | 10 min |
| `POST /routing/matrix` | routing | no |
| `POST /routing/optimize` | optimization | no |
| `GET /common-places/tiles/{z}/{x}/{y}` | none (public, like the base tiles) | 60 s at the edge, which serves it as `/tiles/common-places/{z}/{x}/{y}` |

The full reference is in Swagger, at `/api/docs` (JSON at `/api/docs-json`). Each endpoint there has a real captured example. To refresh the examples after a response shape changes:

```bash
cd api && GATEWAY_URL=http://localhost:8080/api/v1 API_KEY=jmk_... node scripts/capture-examples.mjs
```

Then rebuild the image.

### Responses

- **Success:** `{statusCode, message, data, meta}`.
  - `meta` carries `requestId`, `datasetVersion` and `cached`.
  - Search also carries the normalised `query`.
  - Routing carries `warnings` (for example, "English-only instructions" when `language=km`).
- **Error:** `{statusCode, message, errorCode, details?, requestId}`.

| HTTP | errorCode | When |
|---|---|---|
| 401 | `UNAUTHORIZED`, `INVALID_API_KEY` | The key is missing; or it is unknown, revoked or expired |
| 403 | `SCOPE_MISSING`, `ORIGIN_NOT_ALLOWED` | The key lacks the scope, or a browser key is used from another origin |
| 422 | `VALIDATION_FAILED` | Bad input. `details` lists the fields, e.g. `stops.0.lat`, or an unknown `province` |
| 422 | `OUT_OF_COVERAGE`, `NO_ROUTE`, `LOCATION_NOT_ROUTABLE`, `UNREACHABLE_LOCATION`, `TOO_MANY_LOCATIONS` | Valid input that the map can't serve |
| 429 | `RATE_LIMITED` | The per-key limit was hit. See `Retry-After` and `X-RateLimit-*` |
| 502 / 503 / 504 | `UPSTREAM_ERROR`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `DATASET_UNAVAILABLE` | An engine failed, its circuit is open (`Retry-After`), it timed out, or there is no active dataset |

`x-request-id` is accepted from the client (or nginx), returned in the response, and written in every log line.

### Limits

- **Route:** up to 48 stops, plus a driver location and a pickup.
- **Matrix:** up to 50 sources and 50 destinations, and at most 2,500 cells.
- **Optimise:** 48 jobs and 24 shipments, with at most 50 distinct locations.
- **Upstream timeouts:** 10 s (`UPSTREAM_TIMEOUT_MS`), or 20 s for VROOM (`OPTIMIZATION_TIMEOUT_MS`).
- **Circuit breaker:** after 5 consecutive engine failures, the breaker opens for 10 s.

## API keys

Keys look like `jmk_` followed by 32 characters. Only an HMAC-SHA256 of the key, peppered with `API_KEY_PEPPER`, is stored in `api.keys`. The key itself is shown once, when it is created.

- **Pepper:** if you change `API_KEY_PEPPER`, every existing key becomes invalid.
- **Lookups:** they are cached in Valkey for 60 s. Revoking or updating a key through the admin service evicts that cache entry, so the change applies at once.
- **Per-key limit:** set with `rateLimitPerMinute` (default 600). It is a fixed one-minute window in Valkey. If Valkey is down, the limit fails open, and nginx's per-IP `limit_req` still applies (`API_RATE_LIMIT`, default 20 r/s with a burst of 40).
- **Scopes:** `map`, `geocoding`, `routing`, `optimization`.
- **Server keys:** used by Order Service, Location Service and other backends. Omit `allowedOrigins`.
- **Browser keys:** set `allowedOrigins`. The key is visible in the page, so the origin check and the per-key limit are what protect it. Give browser keys a low limit.

### Admin service

Every admin call needs `Authorization: Bearer $ADMIN_TOKEN` (from `deploy/.env`; on a server, the secret `admin_token`). Swagger for the admin service is at `http://127.0.0.1:3101/admin/docs` locally; on a server it stays internal.

**Admin web UI (jalat-map-web-admin).** The easiest way: open `https://<SERVER_NAME>/admin/` (locally http://localhost:8080/admin/) and sign in with the admin token. It has screens for API keys, common places (sync status, "Sync now", map preview), datasets and pipeline history, and the health of every service.

- **How it connects.** The edge proxies `/admin/` to the `web-admin` service and `/admin/v1/` to the admin service. Both are limited to `OPS_ALLOW`: set it to the office/VPN network in `stack.env`. With `all`, the admin token is the only protection.
- **The token in the browser.** It is kept for the tab only (sessionStorage). Anyone with it is an admin.
- **Rate limit.** `/admin/v1/` is limited to 10 requests/s per address (zone `admin_per_ip`).
- **Changing the token.** Write a new value to `/etc/jalat-map/secrets/admin_token`, bump `SECRETS_VERSION` and run `deploy.sh`. Everyone signs in again.

From a shell on the server, `deploy/scripts/admin.sh` makes the same calls (examples below use curl against the local stack).

```bash
set -a; . deploy/.env; set +a
ADMIN=http://127.0.0.1:3101/admin/v1

# create (the response contains the key, once)
curl -s -X POST $ADMIN/api-keys -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"name":"order-service prod","scopes":["geocoding","routing","optimization"],"rateLimitPerMinute":3000}'

curl -s $ADMIN/api-keys -H "Authorization: Bearer $ADMIN_TOKEN"                     # list (prefixes, never keys)
curl -s -X PATCH $ADMIN/api-keys/<id> -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"rateLimitPerMinute":1000}'                # change scopes, limit, origins, expiry
curl -s -X DELETE $ADMIN/api-keys/<id> -H "Authorization: Bearer $ADMIN_TOKEN"        # revoke (kept for audit)

curl -s $ADMIN/datasets -H "Authorization: Bearer $ADMIN_TOKEN"                       # versions, active, validation
curl -s "$ADMIN/pipeline/history?limit=20" -H "Authorization: Bearer $ADMIN_TOKEN"   # history.log
```

The admin service doesn't do rollbacks, so it needs no Docker socket. To roll back, run `pipeline/bin/map-pipeline-run.sh rollback` on the host (see [dataset-versioning.md](dataset-versioning.md)).

### Demo app key

The demo app at `/` reads `/config.json`, which nginx renders from `DEMO_API_KEY`. When that is empty, the app falls back to local search and straight-line routes.

To create the demo key:

1. Create a browser key with `allowedOrigins: ["https://<your host>"]`, all four scopes and roughly 300 requests per minute.
2. Put it in `deploy/.env` as `DEMO_API_KEY=`.
3. Run `docker compose up -d nginx`.

### Key for the geocoding check

If `GEOCODE_CHECK_API_KEY` (geocoding scope) is set in `deploy/.env`, `pipeline geocode-check` also scores the running gateway, and the gate thresholds then apply to it.

## Swagger in production

| Setting | Effect |
|---|---|
| `SWAGGER_ENABLED=false` | `/api/docs` and `/admin/docs` are not served |
| `SWAGGER_USER` and `SWAGGER_PASSWORD` set | Both docs and their JSON need HTTP basic auth |

With neither setting, the docs are open, which is the local default.

## Health and metrics

- **`/health/live`:** liveness, the process only. Used by the container healthcheck.
- **`/health`:** readiness, from Terminus. It checks the database, Valkey, the active dataset, Nominatim, Valhalla, VROOM and Martin, each with a 3 s timeout, and returns 503 when any of them is down. nginx exposes it as `/healthz/api` to private IPs only.
- **`/metrics`:** Prometheus metrics on the internal port only:
  - `http_request_duration_seconds`
  - `upstream_request_duration_seconds{upstream}`
  - `cache_requests_total{namespace,result}`
  - Node.js defaults

Logs are JSON on stdout (winston), one access line per request: method, path without the query, status, duration, request ID, key ID. Query strings, which can contain addresses, are not logged.

## Common places

Jalat's common places are the named points the User Service keeps in its `"ZoneCommonPlaces"` table (`placeName`, `latitude`, `longitude`). The map shows them in two ways:

- **Search:** `/geocoding/search` and `/geocoding/autocomplete` return them with `source: "common-place"`, `category: "jalat"` and `id: "common-place:<uuid>"` (the User Service's id). An exact or prefix match on the name comes first; looser matches come after the OSM results. Every key with the `geocoding` scope gets them.
- **Map layer:** every style has a `jalat_common_places` source (`{PUBLIC_URL}/tiles/common-places/{z}/{x}/{y}`, layer `common_places` with `id` and `name`). Dots show from z12 and names from z14, on top of the base map.

### How they get here

The admin service copies the whole table into the map database (`places.common_places`) every `COMMON_PLACES_SYNC_INTERVAL_S` seconds (default 300), and 15 seconds after it starts. The map never writes to the User Service.

- **Connection:** the secret `user_db_url` (stack) or `USER_DB_URL` in `deploy/.env` (compose). Every session it opens is read-only. `none` or empty turns the sync off: search and tiles then keep using the last copy.
- **Rows left out:** rows without coordinates, at 0,0, outside the map's bounds, or with latitude and longitude swapped. They are counted by reason (`common_places_skipped{reason}` and the sync history), never guessed. Fix them in the User Service.
- **Safety:** a sync that would delete more than half of the stored places is refused (status `refused`), since that usually means the source query or DB is wrong. If the drop is real, run it once with `?force=true`.
- **Alert:** `CommonPlacesSyncStale` fires when the sync is on and nothing succeeded for over an hour.

### Turning it on

1. In the User Service database, create a login that can only read that table:

   ```sql
   CREATE ROLE jalat_map_reader LOGIN PASSWORD '<random>';
   GRANT CONNECT ON DATABASE <user_db> TO jalat_map_reader;
   GRANT USAGE ON SCHEMA public TO jalat_map_reader;
   GRANT SELECT ON "ZoneCommonPlaces" TO jalat_map_reader;
   ```

   The map node must reach that database (firewall, `pg_hba.conf`).
2. Put the URL into the secret and redeploy (a new secret needs a new `SECRETS_VERSION`):

   ```bash
   printf '%s' 'postgresql://jalat_map_reader:<password>@<host>:5432/<user_db>' > /etc/jalat-map/secrets/user_db_url
   # bump SECRETS_VERSION in /etc/jalat-map/stack.env, then
   deploy/scripts/deploy.sh
   ```

   `deploy.sh` creates the file with `none` when it is missing, so the stack deploys before this is set up.
3. Check it:

   ```bash
   curl -s $ADMIN/common-places -H "Authorization: Bearer $ADMIN_TOKEN"                 # enabled, count, last runs
   curl -s -X POST "$ADMIN/common-places/sync" -H "Authorization: Bearer $ADMIN_TOKEN"   # sync now (?force=true: see above)
   ```

   A manual sync while one is running returns 409 `SYNC_IN_PROGRESS`; with the sync off it returns 503 `SYNC_DISABLED`.

A place added in the User Service shows in search within the sync interval plus 30 seconds (search cache keys include the common places version), and on the map within the interval plus one minute (edge cache).

## Cache

Valkey 8 is the cache. It has no persistence, uses `allkeys-lru` and a 128 MB limit locally, and can be flushed at any time.

- **Dataset version:** cache keys include it, so publishing or rolling back a dataset never serves stale results.
- **Gateway changes:** a gateway release that changes what an endpoint returns for the same input (for example, ranking) does not change the key. After such a deploy, flush the cache:

  ```bash
  docker compose exec redis valkey-cli FLUSHALL
  ```

  This also resets the per-key rate-limit windows and key lookups, which is harmless.

## Tests

```bash
cd ../jalat-map-api    # the API repository, next to this one
yarn test        # 104 unit tests: normalisers, adapters on recorded engine responses, breaker, services, HTTP contract
                 # (also run during the image build)
ADMIN_TOKEN=... yarn test:e2e   # 28 e2e tests through the edge (E2E_BASE_URL, default http://localhost:8080)
                                # and the admin service (E2E_ADMIN_URL, default http://localhost:3101)
```

The e2e tests create their own keys and revoke them at the end.
