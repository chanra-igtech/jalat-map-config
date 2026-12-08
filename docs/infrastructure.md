# Infrastructure requirements

## Production (single dedicated Docker Swarm node)

| Resource | Size | Notes |
|---|---|---|
| CPU | 8 vCPU | Pipeline builds use every core for a few minutes a week |
| RAM | 32 GB | See the budget below; Nominatim import is the peak |
| Disk | 200 GB NVMe SSD | ~35–50 GB working set; the rest is headroom for imports and more countries |
| OS | Ubuntu 24.04 LTS, Docker 27+ in Swarm mode | |
| Network | Public IPv4, ports 80/443 open | 80 is needed for Let's Encrypt HTTP-01 |
| Off-host backup | S3-compatible bucket (Huawei OBS) | restic target |

### Memory budget

| Service | Limit | Notes |
|---|---|---|
| Nominatim + PostgreSQL | 6 GB (8 GB during import) | |
| Valhalla | 2 GB, 6 CPUs | 113 MB measured at rest for Cambodia (graph memory-mapped, served from the page cache); peak 218 MB under load with 8 threads. CPU-bound: about 0.2 CPU-s per routing request (docs/operations/load-testing.md) |
| VROOM | 0.5 GB | 10 MB at rest; grows with problem size while solving |
| Martin | 0.5 GB | |
| nginx | 0.25 GB | 5 GB disk cache for tiles |
| map-api-gateway | 2 × 0.5 GB | 79 MB measured after the e2e suite (local limit 384 MB) |
| map-admin-service | 0.3 GB | 69 MB measured (local limit 256 MB) |
| Valkey (cache) | 1 GB | `maxmemory` with `allkeys-lru`, no persistence; 14 MB measured locally (128 MB `maxmemory`) |
| PostGIS (app DB) | 1 GB | |
| Monitoring stack | 2 GB | measured on staging: Prometheus 170 MB, Grafana 290 MB (limit 512 MB), exporters and cAdvisor under 50 MB each |
| Pipeline job (one-shot) | 6 GB | Planetiler heap 4 GB |
| **Total at steady state** | **~15 GB** | Leaves room for the OS page cache, which speeds up MBTiles and Valhalla reads |

## Storage estimates (Cambodia)

| Item | Size | Retained |
|---|---|---|
| Source PBF snapshot | ~42 MB | 6 in `source/` + 12 in `backups/` (~0.8 GB) |
| Planetiler auxiliary sources | ~50 MB (range-requested for the region bounds) | once, in `shared/` |
| MBTiles z0–14 | ~63 MB | 3+ versions (~0.2 GB) |
| Valhalla graph | 112 MB measured (`tiles.tar` 103 MB + `admins.sqlite` 9 MB); built in about 1 min | same versions as tiles |
| Nominatim DB | 3.0 GB measured (incl. the worldwide importance table) | one live volume; a second during blue/green reimport |
| Importance data (`shared/nominatim/`) | 307 MB | once |
| Nominatim dump (compressed) | ~1–2 GB | 7 |
| App PostGIS (admin units, name index) | 58 MB measured | |
| nginx tile cache | 5 GB cap | |
| Prometheus TSDB | ~5–10 GB | 15 days |

## Measured (Phase 1, Cambodia extract of 2026-12-07)

From the first real builds on 2026-12-08: Docker Desktop on an 8-core laptop, 4 GB VM, Planetiler heap 2 GB. Each version's `manifest.json` and `validation.json` hold its own numbers.

| Metric | Value |
|---|---|
| Source PBF | 41.5 MB; 758,748 ways; OSM timestamp 2026-12-07T21:21:35Z |
| Download and verify (md5 + full osmium read) | ~60 s download; ~1 s verify |
| Planetiler build, first run (including auxiliary downloads) | 83 s |
| Planetiler build, later runs | 38 s |
| Validation | ~2 s |
| MBTiles | 65.7 MB, 73,630 tiles (z14: 54,168), 16 layers |
| `name:km` / `name:en` in the `place` layer | present at all 5 sample towns |
| Planetiler auxiliary sources | 47 MB |
| A full update cycle | **under 3 minutes** |

These numbers confirm that a full rebuild on every update is cheap, so incremental tile generation isn't needed. Production (8 vCPU, 4 GB heap) should be faster.

## Local development

- Docker Desktop with **≥ 4 GB** of memory runs the Phase 1 pipeline (`PIPELINE_JAVA_XMX=2g`, measured). The full stack from Phase 3 onward needs about 10 GB.
- About 1 GB of free disk for Phase 1, and about 20 GB for the full stack.

## Measured (Phase 3, geocoding, 2026-12-08)

| Item | Value |
|---|---|
| Nominatim import (Cambodia, with importance data, 4 threads) | 9 min (3 min without importance data) |
| Nominatim database | 3.0 GB |
| Nominatim memory at idle | ~370 MB (limit 2.5 GB was enough for import and serving) |
| Daily update: catch-up + name index + golden check | ~30 s |
| `admin-import` (COD-AB + OSM matching) | 25 s |
| Name index | 38k places, 68k names, 22 MB; `suggest` ~8 ms |
| `admin.lookup` | ~2 ms |
| Nominatim search, local, no load | p50 7–17 ms, p95 18–140 ms |
