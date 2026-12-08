# Backups, restore drill and disaster recovery

Backups use [restic](https://restic.net) (encrypted, deduplicated, compressed) to Huawei OBS through its S3 API. `deploy/backup/backup.sh` runs restic in a container, so the host needs only Docker.

## What is backed up, and what is rebuilt instead

| Data | How | Why |
|---|---|---|
| **App database** (API keys, admin boundaries, name index, dataset registry) | `backup.sh app-db`, daily: `pg_dump -Fc` streamed into restic | The API keys can't be recreated: clients hold them |
| **Files** | `backup.sh files`, daily: PBF archives (`source/`, `backups/`), every dataset's `manifest.json`/`validation.json`/`build-info.json`, `history.log`, geocoding reports, and `/etc/jalat-map` (settings and secret files) | The archived PBFs make every dataset reproducible. The settings and secrets are needed to bring a node back |
| Map datasets (MBTiles, routing graph) | not backed up | Rebuilt from the archived PBF in about 3 min (`regenerate`) |
| Nominatim database | not backed up | Re-imported from the archived PBF in about 10 min, then the daily diffs catch up. A dump would be 1–2 GB a day for something rebuilt faster than it restores |
| Valkey | not backed up | A cache |
| Prometheus, Grafana | not backed up | Provisioned from git; 15 days of metrics history are accepted as lost |

Retention (`backup.sh prune`, weekly): 14 daily, 8 weekly and 12 monthly snapshots per tag. `backup.sh check` (weekly) verifies the repository structure and reads 5% of the data.

## Setup

1. Create a private OBS bucket, plus an IAM user whose access key can only reach that bucket.
2. Generate a repository password, and **keep a copy outside the node** (the team password manager). Without it the backups can't be read.
3. Write `/etc/jalat-map/backup.env` (root, mode 600):

   ```bash
   RESTIC_REPOSITORY=s3:https://obs.ap-southeast-3.myhuaweicloud.com/<bucket>/jalat-map
   RESTIC_PASSWORD_FILE=/etc/jalat-map/restic-password
   AWS_ACCESS_KEY_ID=<AK>
   AWS_SECRET_ACCESS_KEY=<SK>
   AWS_DEFAULT_REGION=ap-southeast-3
   MAP_DATA_DIR=/srv/map-data
   METRICS_TEXTFILE_DIR=/var/lib/node_exporter/textfile
   ```

4. Run `backup.sh init` once, then add the cron lines from [production.md](production.md#host-cron).

Every run writes its outcome for Prometheus. A failed or missed backup raises `ScheduledJobFailed` or `ScheduledJobOverdue` in Telegram ([monitoring.md](monitoring.md)).

## Restore drill (monthly)

```bash
sudo /opt/jalat-map/deploy/backup/restore-drill.sh
```

The drill touches nothing in production:

1. **app-db.** It restores the latest dump into a throwaway PostgreSQL container (the app-db image, no network). It checks 25 provinces, the admin units, the name index and the API keys, comparing counts with the live database.
2. **files.** It restores the latest files snapshot into a temporary directory. It checks every PBF against its `.md5`, that every manifest parses, and that `history.log` and the host configuration are present.

It prints PASS or FAIL per check and the time each restore took, and exits 1 on any failure. Record the result in the ops log.

**Drill result, 2026-12-08 (staging Swarm, local restic repository):** all 10 checks passed.

- app-db: restored and checked in about 10 s, counts identical to live.
- files: 20 files, 41 MiB, including 1 PBF archive and 3 manifests; restored and checked in about 5 s.
- Whole drill: 15 s.

The same drill also passed against the compose setup.

## Disaster recovery: a new node from backups

Expected recovery time is **about 1 hour**, most of it the Nominatim import and DNS or certificate waits.

1. **New node** (~15 min). Install Docker, run `docker swarm init`, and copy `/opt/jalat-map` (see [production.md](production.md#first-installation), steps 1–2).
2. **Settings and secrets** (~5 min). Write `/etc/jalat-map/backup.env` and the restic password from the password manager, then restore the configuration:

   ```bash
   source /etc/jalat-map/backup.env; export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
   docker run --rm -v /:/host -v "$RESTIC_PASSWORD_FILE:/pw:ro" -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE=/pw \
     -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY restic/restic:0.20.0 \
     restore latest --tag files --target /host/tmp/restore
   sudo cp -a /tmp/restore/backup/config/. /etc/jalat-map/
   sudo mkdir -p /srv/map-data && sudo cp -a /tmp/restore/backup/map-data/. /srv/map-data/
   ```

3. **Map data** (~3 min). Rebuild the active version from the restored PBF archive with `map-pipeline-run.sh regenerate cambodia`. The version keeps the PBF's OSM date.
4. **Deploy** (~5 min). Run `deploy.sh`. Nominatim starts its import from the archived PBF (~10 min).
5. **App database** (~2 min). Restore it over the freshly initialised database:

   ```bash
   c=$(docker ps -q -f label=com.docker.swarm.service.name=jalat-map_app-db)
   docker run --rm -v "$RESTIC_PASSWORD_FILE:/pw:ro" -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE=/pw \
     -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY restic/restic:0.20.0 dump latest app-db.dump --tag app-db \
     | docker exec -i "$c" pg_restore -U jalat_map -d jalat_map --clean --if-exists --no-owner
   docker service update --force jalat-map_gateway jalat-map_admin   # drop cached keys
   ```

6. **Geocoding** (~5 min). Once Nominatim is ready, run `geocode-index` and `geocode-check` ([geocoding.md](geocoding.md)).
7. **DNS** to the new node. certbot then gets a certificate within minutes.

The order matters: restore the configuration before deploying. The secret files must be the old ones, because the restored API keys are hashed with the old `api_key_pepper`.
