# API gateway and admin service

Two NestJS 11 apps built from one image (the jalat-map-api repository, image `jalat/map-api`):

| App | Entry | Port | Reachable from |
|---|---|---|---|
| map-api-gateway | `dist/api/gateway/main.js` | 3000 | nginx at `/api/` (public); `127.0.0.1:3000` on the host |
| map-admin-service | `dist/api/admin/main.js` | 3001 | internal network only; `127.0.0.1:3101` on the host. nginx does not route to it |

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

Every admin call needs `Authorization: Bearer $ADMIN_TOKEN` (from `deploy/.env`). Swagger for the admin service is at `http://127.0.0.1:3101/admin/docs`.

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
yarn test        # 78 unit tests: normalisers, adapters on recorded engine responses, breaker, services, HTTP contract
                 # (also run during the image build)
ADMIN_TOKEN=... yarn test:e2e   # 28 e2e tests through the edge (E2E_BASE_URL, default http://localhost:8080)
                                # and the admin service (E2E_ADMIN_URL, default http://localhost:3101)
```

The e2e tests create their own keys and revoke them at the end.
