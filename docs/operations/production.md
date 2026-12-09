# Production: single Swarm node

The platform runs as one Docker Swarm stack (`deploy/stack.yml`) on one dedicated node. The node needs 8 vCPU, 32 GB RAM and 200 GB SSD, with Ubuntu 24.04 and Docker 27 (see [../infrastructure.md](../infrastructure.md)). Related runbooks:

- [monitoring.md](monitoring.md): alerts, dashboards, Telegram
- [backup-restore.md](backup-restore.md): backups, restore drill, disaster recovery
- [load-testing.md](load-testing.md): k6 tests and capacity
- [dataset-versioning.md](dataset-versioning.md), [geocoding.md](geocoding.md), [routing.md](routing.md), [api.md](api.md)

## What runs where

| Network | Services |
|---|---|
| host ports 80/443 (host mode, so nginx sees real client IPs) | `nginx` (TLS, tile cache, styles, `/` proxy to web, `/api` proxy, `/grafana/`) |
| `internal` overlay | nginx, certbot, web (×2), martin, valhalla, vroom, nominatim, gateway (×2), admin, redis, app-db |
| `monitoring` overlay | prometheus, alertmanager, grafana, node-exporter, cadvisor, blackbox, exporters for nginx, the two Postgres databases and Valkey |

Nothing else is published: the admin service, the databases, Prometheus and Alertmanager are reachable only from the stack's networks. `deploy/scripts/admin.sh` runs curl in a throwaway container on `internal`.

Map datasets, PBF archives and reports live in `MAP_DATA_DIR` (`/srv/map-data`), a bind mount. The pipeline writes it from host cron, not as a service. Named volumes hold the databases, the tile cache, certificates and monitoring data.

## First installation

```bash
# 1. Docker, then a single-node swarm
curl -fsSL https://get.docker.com | sh
docker swarm init --advertise-addr <private IP>

# 2. This repository's deploy files (CI copies them on every deploy; the first time, by hand)
sudo mkdir -p /opt/jalat-map /srv/map-data /etc/jalat-map /var/log/jalat-map /var/lib/node_exporter/textfile
sudo tar xzf jalat-map-deploy.tgz -C /opt/jalat-map     # or: git clone ... /opt/jalat-map

# 3. Settings and secrets
sudo cp /opt/jalat-map/deploy/stack.env.example /etc/jalat-map/stack.env && sudo chmod 600 /etc/jalat-map/stack.env
sudo editor /etc/jalat-map/stack.env                    # SERVER_NAME, PUBLIC_URL, CERTBOT_EMAIL, ALERT_TELEGRAM_CHAT_ID
printf '%s' '<bot token from @BotFather>' | sudo tee /etc/jalat-map/secrets/alert_telegram_bot_token >/dev/null
sudo /opt/jalat-map/deploy/scripts/init-secrets.sh      # generates the rest (mode 600)
#    moving from the compose setup? keep the database passwords and API key pepper:
#    sudo /opt/jalat-map/deploy/scripts/init-secrets.sh --from-env deploy/.env

# 4. Registry login, then the first dataset (tiles + routing graph, ~3 min)
docker login -u ap-southeast-3@<AK> swr.ap-southeast-3.myhuaweicloud.com
export PIPELINE_IMAGE=swr.ap-southeast-3.myhuaweicloud.com/jalat/map-pipeline:latest MAP_DATA_DIR=/srv/map-data
docker pull "$PIPELINE_IMAGE"
/opt/jalat-map/pipeline/bin/map-pipeline-run.sh initial-import cambodia

# 5. Deploy, then the geocoding import (Nominatim imports on first start, ~10 min) and admin data
sudo /opt/jalat-map/deploy/scripts/deploy.sh
#    then admin-import, geocode-index and geocode-check as in geocoding.md
```

`deploy.sh` checks the swarm, the settings, the secret files, the active dataset and the monitoring files before it calls `docker stack deploy`. It then removes secrets left over from older `SECRETS_VERSION`s.

DNS for `SERVER_NAME` must point to the node before the first deploy, so certbot can get a certificate. Until it has one, nginx serves a self-signed certificate. nginx picks up the real certificate within a minute, without a restart (`services/nginx/40-tls.sh`).

**Check from outside, once:** call the API from another network and confirm that nginx logs that network's address, not a Docker address. Per-IP rate limits depend on it. Host-mode ports keep the client IP on a Linux node; Docker Desktop shows the gateway address instead.

## Deploying a new version

CI does this on every push to `master` (`.github/workflows/production.yml`, production node), to `uat` (`uat.yml`, UAT node) and to `development` (`development.yml`, dev node). All three call the same reusable workflow, `build-and-deploy.yml`, with their own `PROD_*`, `UAT_*` or `DEV_*` repository secrets (SWR registry, organisation, region, access key and login key; ssh host, user and key, under the same names as the other Jalat services):

1. **Test.** API lint and unit tests, the monitoring config checks (`deploy/monitoring/test.sh`) and the pipeline bats suite.
2. **Build and push.** Builds the images for linux/amd64 and pushes them to SWR as `<sha>` and `latest`: map-edge, map-tiles, map-routing, map-optimization, map-app-db and map-pipeline (the platform), plus map-api and map-web until those move to their own repositories ([repo-split.md](repo-split.md)).
3. **Deploy.** Copies `deploy/`, `pipeline/bin` and `pipeline/regions` to `/opt/jalat-map`, then runs `deploy.sh --set platform=<sha> --set api=<sha> --set web=<sha>`.

### Versions on the node

Three components are versioned separately: `platform` (edge, tiles, routing, optimisation, app-db, pipeline), `api` (gateway, admin) and `web` (the web app). `deploy.sh` keeps the tags in use in `/etc/jalat-map/versions.env`, so a deploy that sets one component leaves the others as they are. It also:

- takes a lock, so deploys from different repositories run one after another;
- checks that every image exists before calling `docker stack deploy`, and pre-pulls the pipeline image (tagged `latest` for the cron jobs);
- after the rollout, checks that each service runs the requested tag. If Swarm rolled a service back, the deploy fails and nothing is recorded;
- appends each deploy to `/etc/jalat-map/versions.log`.

```bash
sudo /opt/jalat-map/deploy/scripts/deploy.sh --show     # recorded versions, last deploys, running images
```

On a node installed before this change, the first deploy takes the old `IMAGE_TAG` from `stack.env` for any component not given with `--set`; after that `IMAGE_TAG` is unused and can be removed.

Gateway, Martin, Valhalla and VROOM update start-first, so the old task serves until the new one is healthy. A service whose new tasks fail rolls back automatically. nginx updates stop-first, because two tasks can't both hold host ports 80/443. That costs a few seconds of downtime per edge release.

**Rollback (application):** rerun the deploy job of an earlier successful run, or on the node:

```bash
sudo /opt/jalat-map/deploy/scripts/deploy.sh --set api=<earlier sha>      # or platform=, web=
```

**Rollback (data):** `map-pipeline-run.sh rollback cambodia` (see [dataset-versioning.md](dataset-versioning.md)).

`deploy.sh` always runs `docker stack deploy`, which only updates services whose spec changed. With a fixed tag such as `latest`, a newly pushed image is pulled only when the digest changes. Use sha tags.

## Development server

The dev server runs the same stack, deployed by `development.yml` on every push to the `development` branch. Set it up once with the steps of [First installation](#first-installation), with a dev `stack.env`:

```bash
REGISTRY=swr.ap-southeast-3.myhuaweicloud.com/<dev SWR organisation>
SERVER_NAME=maps-dev.<jalat-domain>
PUBLIC_URL=https://maps-dev.<jalat-domain>
ALERT_TELEGRAM_CHAT_ID=<a dev chat, not the ops group>
SWAGGER_ENABLED=true
# sizes for an 8 GB node (these ran the whole stack in 4 GB in local staging)
GATEWAY_REPLICAS=1
GATEWAY_MEM_LIMIT=384M
NOMINATIM_MEM_LIMIT=2560M
NOMINATIM_MEM_RESERVATION=1G
NOMINATIM_THREADS=2
NOMINATIM_PG_SHARED_BUFFERS=512MB
NOMINATIM_PG_EFFECTIVE_CACHE_SIZE=1GB
VALHALLA_MEM_LIMIT=1G
VALHALLA_THREADS=2
VALHALLA_CPUS=2
REDIS_MEM_LIMIT=192M
REDIS_MAXMEMORY=128mb
APP_DB_MEM_LIMIT=512M
PROMETHEUS_MEM_LIMIT=512M
PROMETHEUS_RETENTION=7d
```

The node needs about 8 GB RAM and 40 GB disk. Generate its own secrets with `init-secrets.sh`; never copy production's. API keys made on dev work only on dev.

**A dev server shared with other services.** If something else already holds ports 80/443 there (another nginx, a load balancer), let that proxy terminate TLS and forward `maps-dev.<domain>` to the map edge:

```bash
TLS_MODE=off
CERTBOT_REPLICAS=0
EDGE_HTTP_PORT=8081
EDGE_HTTPS_PORT=8444      # unused with TLS off, but must not clash
```

The proxy must pass `Host` and `X-Forwarded-Proto`, because style and tile URLs are built from the request's host. The stack uses its own overlay networks and service names prefixed `jalat-map_`, so it doesn't clash with the other stacks.

Backups and the load-test gate are optional on dev. Keep the weekly map update and daily geocoding update in cron, so dev data stays current.

## UAT server

The UAT server is where changes are accepted before production. It runs the same stack, deployed by `uat.yml` on every push to the `uat` branch.

Branches flow `development` → `uat` → `master`. Merge into `uat` what passed on dev, and into `master` what passed UAT. Each of the three repositories (config, API, web) has its own `uat.yml`.

Set the node up once, like the dev server:

1. Follow [First installation](#first-installation), with its own `stack.env`:
   - `REGISTRY` pointing to the UAT SWR organisation
   - `SERVER_NAME=maps-uat.<jalat-domain>` and `PUBLIC_URL=https://maps-uat.<jalat-domain>`
   - a UAT Telegram chat in `ALERT_TELEGRAM_CHAT_ID`
2. For sizes, use the dev values above on a small node, or production's if UAT is also used for load tests. The shared-server settings above apply too.
3. Generate its own secrets with `init-secrets.sh`. API keys made on UAT work only on UAT.
4. In each repository, add the `UAT_*` secrets (the same eight names as `DEV_*`) and a `uat` GitHub environment. Required reviewers on `uat` are optional.

Keep the weekly map update and the daily geocoding update in cron there, so UAT data matches what production will have. Backups are optional.

## Secrets

Docker secrets come from files in `SECRETS_DIR`:

| File | Used by |
|---|---|
| `app_db_password` | app-db, gateway, admin, its exporter |
| `nominatim_password` | nominatim, its exporter |
| `api_key_pepper` | gateway, admin. Changing it invalidates every API key |
| `admin_token` | admin service, `admin.sh` |
| `swagger_password` | gateway (`/api/docs` basic auth) |
| `grafana_admin_password` | grafana, user `admin` |
| `alert_telegram_bot_token` | alertmanager |

Swarm secrets can't be changed in place. To rotate one, write the new file, set `SECRETS_VERSION` to the next number in `stack.env`, and run `deploy.sh`. Services restart with the new secret, and the old one is removed. Database passwords also have to be changed inside the database (`ALTER ROLE ... PASSWORD`) before the deploy.

## Host cron

Everything runs as root (for the Docker socket and `/srv/map-data`). The times are UTC; Phnom Penh is UTC+7.

```cron
PIPELINE_IMAGE=swr.ap-southeast-3.myhuaweicloud.com/jalat/map-pipeline:latest
MAP_DATA_DIR=/srv/map-data
METRICS_TEXTFILE_DIR=/var/lib/node_exporter/textfile
# weekly map update (Sunday 02:00 ICT): tiles + routing graph, validate, publish, auto-rollback
0 19 * * 6  /opt/jalat-map/pipeline/bin/map-pipeline-run.sh update cambodia >> /var/log/jalat-map/pipeline.log 2>&1
# daily geocoding update (06:00 ICT)
0 23 * * *  /opt/jalat-map/pipeline/bin/geocoding-update.sh cambodia >> /var/log/jalat-map/geocoding.log 2>&1
# backups (deploy/backup/backup.sh; settings in /etc/jalat-map/backup.env)
30 20 * * * /opt/jalat-map/deploy/backup/backup.sh app-db >> /var/log/jalat-map/backup.log 2>&1
45 20 * * * /opt/jalat-map/deploy/backup/backup.sh files  >> /var/log/jalat-map/backup.log 2>&1
0 22 * * 0  /opt/jalat-map/deploy/backup/backup.sh prune  >> /var/log/jalat-map/backup.log 2>&1
0 23 * * 0  /opt/jalat-map/deploy/backup/backup.sh check  >> /var/log/jalat-map/backup.log 2>&1
```

Each job writes its outcome to `METRICS_TEXTFILE_DIR` (`jalat_map_job_*` metrics, via node-exporter). A job that fails, or doesn't run, raises `ScheduledJobFailed` or `ScheduledJobOverdue`. Add logrotate for `/var/log/jalat-map/*.log`.

## Operator access

| What | How |
|---|---|
| Grafana | `https://<SERVER_NAME>/grafana/`, user `admin`. Set `OPS_ALLOW` to the office or VPN range |
| API keys, datasets, pipeline history | `deploy/scripts/admin.sh GET /api-keys` (see [api.md](api.md)) |
| Prometheus / Alertmanager UI | `ssh -L`, then a curl or browser container on `jalat-map_monitoring`. Not published |
| Logs | `docker service logs jalat-map_<service>` (JSON for gateway and admin; json-file driver, 20 MB × 5 per container) |

## Local staging on Docker Desktop

The stack also runs on a Mac with Docker Desktop (`docker swarm init`, a `stack.env` with `REGISTRY=jalat`, `TLS_MODE=on`, `CERTBOT_REPLICAS=0` and ports 8080/8443). Phase 6 was tested this way. The differences from a Linux node:

- Set `NODE_EXPORTER_ROOTFS` to a host directory and `NODE_EXPORTER_ROOT_PROPAGATION=rprivate`. Docker Desktop's VM root isn't a shared mount, so `/` with `rslave` is refused, and disk metrics then describe that directory, not the node.
- Bind mounts from macOS go through virtiofs:
  - restic's `O_NOATIME` reads fail on it, so for backup drills use Docker volumes (`MAP_DATA_DIR=<volume>`, `CONFIG_DIR=<volume>`).
  - Valhalla reads its memory-mapped graph about 2.5× slower from it than from a volume ([load-testing.md](load-testing.md)).
- nginx sees the VM gateway (172.18.0.1) as the client address, so per-IP limits treat all local traffic as one client.
- Locally built images use the `latest` tag. After rebuilding one, run `docker service update --force --image jalat/<name>:latest jalat-map_<service>`, because the stack sees no digest change.
