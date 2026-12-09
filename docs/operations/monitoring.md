# Monitoring and alerts

Prometheus scrapes every service every 15 s and keeps 15 days. Alertmanager sends alerts to a Telegram group, and Grafana shows two dashboards. The configuration lives in `deploy/monitoring/` and is mounted into the containers from `JALAT_MAP_HOME`. After changing it, run `deploy/monitoring/test.sh`, then `docker service update --force jalat-map_<prometheus|alertmanager|grafana>`.

## What is scraped

| Job | Source |
|---|---|
| `gateway`, `admin` | prom-client `/metrics`: HTTP requests by route and status, engine calls (`upstream_request_duration_seconds{upstream,outcome}`), cache hits, and dataset and geocoder freshness |
| `martin` | `/_/metrics` |
| `nginx` | nginx-prometheus-exporter (stub_status) |
| `node` | node-exporter: host CPU, memory, disk, plus cron job outcomes (`jalat_map_job_*`, textfile collector) |
| `cadvisor` | CPU and memory per container (labels reduced to the swarm service name) |
| `postgres` | postgres-exporter for app-db and Nominatim (`database` label) |
| `valkey` | redis_exporter |
| `probe` | blackbox: `http://nginx:8080/healthz/{tiles,routing,api}` |
| `probe-tls` | blackbox: certificate of `https://nginx:8443/healthz` |

Each service is discovered through Swarm DNS (`tasks.<service>`), so both gateway replicas are scraped.

## Alerts

`deploy/monitoring/prometheus/alerts.yml` has 18 rules, unit-tested in `alerts.test.yml`. **critical** means users are affected now or soon. **warning** means it needs attention within a working day.

| Alert | Fires when | Severity |
|---|---|---|
| TargetDown | a scrape target is down for 3 min | critical |
| EndpointProbeFailed | `/healthz/tiles`, `/routing` or `/api` fails for 3 min | critical |
| ContainerCrashLooping | a service replaced 3 or more containers in 30 min (Swarm restarts reset Docker's restart count, so this counts replacements) | critical |
| MapDatasetTooOld | the active dataset's OSM data is older than 14 days | warning |
| MapDatasetMissing | the gateway reports no active dataset for 10 min | critical |
| GeocoderReplicationLag | Nominatim's data is older than 48 h | warning |
| CommonPlacesSyncStale | the common places sync is on but hasn't succeeded for over 1 h (see [api.md](api.md), "Common places") | warning |
| ScheduledJobFailed | the last run of a cron job failed (dataset update, geocoding update, backups) | critical |
| ScheduledJobOverdue | a cron job hasn't succeeded within its expected interval, or never has | warning |
| GatewayHighErrorRate | over 1% of API requests return 5xx for 5 min (above 0.05 req/s) | critical |
| GeocodingLatencyHigh | geocoding p95 over 300 ms for 10 min | warning |
| RoutingLatencyHigh | route and matrix p95 over 1 s for 10 min | warning |
| UpstreamCircuitOpen | the gateway's circuit breaker to an engine opened | warning |
| DiskSpaceLow / DiskSpaceCritical | a filesystem is over 80% / 92% full | warning / critical |
| HostMemoryLow | less than 10% memory available for 15 min | warning |
| CertificateExpiringSoon | the served certificate expires within 14 days | warning |
| CertificateProbeFailed | the TLS probe fails for 10 min | warning |

Two inhibit rules mute duplicates:

- DiskSpaceCritical mutes DiskSpaceLow on the same mount.
- MapDatasetMissing mutes MapDatasetTooOld.

### Telegram

Alertmanager posts to `ALERT_TELEGRAM_CHAT_ID` with the bot token from the secret `alert_telegram_bot_token`. To set it up:

1. Create a bot with @BotFather.
2. Add the bot to the ops group.
3. Read the group's chat id (a negative number) from `https://api.telegram.org/bot<token>/getUpdates` after sending a message in the group.

Messages use `alertmanager/telegram.tmpl`: one bold line with the state, alert name and severity, then one line per alert. Firing alerts also get the description. Alerts are grouped by alert name, region and task. While still firing, critical alerts repeat every 2 h and warnings every 12 h. A RESOLVED message follows when they clear.

`ALERT_TELEGRAM_API_URL` (default `https://api.telegram.org`) can point to a stub, for testing.

## Dashboards

Grafana is served at `https://<SERVER_NAME>/grafana/` (user `admin`, secret `grafana_admin_password`). The datasource and dashboards are provisioned from git, so edits made in the UI are lost on restart. Export the JSON into `grafana/dashboards/` instead.

| Dashboard | Panels |
|---|---|
| **Jalat Map: service** | status and health probes; map data age; scheduled jobs; edge requests/s, Martin p95, nginx connections; API requests/s and p95 by endpoint, status classes, 5xx ratio, response cache hit ratio; engine p95 and calls by outcome |
| **Jalat Map: host** | CPU and memory of the host and per service; disk; network; PostgreSQL size and connections; Valkey memory and hit ratio |

The nginx exporter only reads stub_status, so the tile cache HIT ratio isn't a Prometheus metric. Check it with the `X-Cache-Status` header, the k6 tile test ([load-testing.md](load-testing.md)) or nginx's access log.

## Staging test (Phase 6 gate)

The alerting was tested end to end on the local Swarm staging stack (2026-12-08). Alertmanager was pointed at a stub Telegram API (`ALERT_TELEGRAM_API_URL`) that logged every `sendMessage`. Faults were introduced:

- Valhalla and redis-exporter scaled to 0
- 7 minutes of route requests (242 × 5xx)
- a 7-day self-signed certificate
- a failed files backup
- a job that had never run

These alerts reached the stub as Telegram messages:

- EndpointProbeFailed (routing, api, and tiles: this one exposed a real nginx DNS bug, now fixed)
- TargetDown (redis-exporter)
- UpstreamCircuitOpen (valhalla)
- GatewayHighErrorRate (100%)
- RoutingLatencyHigh
- ScheduledJobFailed (backup-files)
- ScheduledJobOverdue
- CertificateExpiringSoon

After the services were restored, RESOLVED messages followed for each. Not triggered live, and covered only by the promtool unit tests: MapDatasetTooOld/Missing, GeocoderReplicationLag, GeocodingLatencyHigh, the disk and memory alerts, ContainerCrashLooping and CertificateProbeFailed.
