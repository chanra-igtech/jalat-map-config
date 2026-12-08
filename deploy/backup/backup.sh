#!/usr/bin/env bash
# Backups with restic (encrypted, deduplicated) to S3-compatible storage (Huawei OBS).
#
# usage: backup.sh <init|app-db|files|prune|check|snapshots>
#   init       create the repository (once)
#   app-db     pg_dump of the app database (API keys, admin units, name index); daily
#   files      PBF archives, dataset manifests and validation, history.log, geocoding reports,
#              /etc/jalat-map (settings and secrets); daily
#   prune      apply the retention policy and remove unreferenced data; weekly
#   check      verify the repository structure and 5% of the data; weekly
#
# Not backed up, by design: map datasets (rebuilt from the archived PBF in ~10 min), the
# Nominatim database (re-imported from the archived PBF in ~10 min, then the daily diffs),
# Valkey (a cache), Prometheus and Grafana (provisioned from git). See
# docs/operations/backup-restore.md.
#
# Configuration: /etc/jalat-map/backup.env (root, mode 600), or the environment:
#   RESTIC_REPOSITORY       e.g. s3:https://obs.ap-southeast-3.myhuaweicloud.com/<bucket>/jalat-map
#   RESTIC_PASSWORD_FILE    repository password (keep a copy outside this host!)
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY   OBS access key
#   MAP_DATA_DIR (/srv/map-data), CONFIG_DIR (/etc/jalat-map)
#   DEPLOY_MODE swarm|compose, STACK_NAME (jalat-map), COMPOSE_FILE
#   RESTIC_IMAGE            (default restic/restic:0.20.0)
#   METRICS_TEXTFILE_DIR    job outcome for the ScheduledJobFailed/Overdue alerts
#
# Example crontab (Asia/Phnom_Penh is UTC+7):
#   30 20 * * *  /opt/jalat-map/deploy/backup/backup.sh app-db >> /var/log/jalat-map/backup.log 2>&1
#   45 20 * * *  /opt/jalat-map/deploy/backup/backup.sh files  >> /var/log/jalat-map/backup.log 2>&1
#   0 22 * * 0   /opt/jalat-map/deploy/backup/backup.sh prune  >> /var/log/jalat-map/backup.log 2>&1
#   0 23 * * 0   /opt/jalat-map/deploy/backup/backup.sh check  >> /var/log/jalat-map/backup.log 2>&1
set -Eeuo pipefail

[[ -f /etc/jalat-map/backup.env ]] && { set -a; source /etc/jalat-map/backup.env; set +a; }
MAP_DATA_DIR="${MAP_DATA_DIR:-/srv/map-data}"
CONFIG_DIR="${CONFIG_DIR:-/etc/jalat-map}"
DEPLOY_MODE="${DEPLOY_MODE:-swarm}"
STACK_NAME="${STACK_NAME:-jalat-map}"
COMPOSE_FILE="${COMPOSE_FILE:-$(cd "$(dirname "$0")/../.." && pwd)/deploy/docker-compose.yml}"
RESTIC_IMAGE="${RESTIC_IMAGE:-restic/restic:0.20.0}"
HOST_TAG="${BACKUP_HOST:-jalat-map}"

log() { printf '%s [backup] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

: "${RESTIC_REPOSITORY:?set RESTIC_REPOSITORY (see /etc/jalat-map/backup.env)}"
: "${RESTIC_PASSWORD_FILE:?set RESTIC_PASSWORD_FILE}"
[[ -r "$RESTIC_PASSWORD_FILE" ]] || die "cannot read RESTIC_PASSWORD_FILE=$RESTIC_PASSWORD_FILE"

# restic in a container. A local repository path (tests, drills) is mounted at the same path.
restic() {
  local mounts=(-v "$RESTIC_PASSWORD_FILE:/run/restic-password:ro")
  [[ "$RESTIC_REPOSITORY" == /* ]] && mounts+=(-v "$RESTIC_REPOSITORY:$RESTIC_REPOSITORY")
  docker run --rm -i --hostname "$HOST_TAG" "${mounts[@]}" ${RESTIC_EXTRA_MOUNTS[@]+"${RESTIC_EXTRA_MOUNTS[@]}"} \
    -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE=/run/restic-password \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
    -e RESTIC_CACHE_DIR=/tmp/restic-cache "$RESTIC_IMAGE" "$@"
}
RESTIC_EXTRA_MOUNTS=()

container_of() {
  case "$DEPLOY_MODE" in
    compose) docker compose -f "$COMPOSE_FILE" ps -q "$1" | head -n 1 ;;
    swarm)   docker ps -q -f "label=com.docker.swarm.service.name=${STACK_NAME}_$1" | head -n 1 ;;
    *) die "unknown DEPLOY_MODE=$DEPLOY_MODE" ;;
  esac
}

what="${1:-}"
# shellcheck source=../../pipeline/bin/lib-metrics.sh
source "$(cd "$(dirname "$0")/../../pipeline/bin" && pwd)/lib-metrics.sh"

case "$what" in
  init)
    restic init ;;

  app-db)
    job_metrics_on_exit backup-app-db all "${BACKUP_MAX_AGE:-172800}"
    c="$(container_of app-db)"; [[ -n "$c" ]] || die "no running app-db container"
    log "dumping the app database into the repository"
    # Uncompressed custom format: restic compresses and deduplicates across days.
    docker exec "$c" pg_dump -U jalat_map -d jalat_map -Fc -Z 0 \
      | restic backup --stdin --stdin-filename app-db.dump --tag app-db --group-by host,tags
    log "app-db backup done" ;;

  files)
    job_metrics_on_exit backup-files all "${BACKUP_MAX_AGE:-172800}"
    # MAP_DATA_DIR and CONFIG_DIR are host paths (production) or Docker volume names (local drills: Docker
    # Desktop's file sharing fails restic's O_NOATIME reads).
    if [[ "$MAP_DATA_DIR" == /* ]]; then [[ -d "$MAP_DATA_DIR" ]] || die "MAP_DATA_DIR=$MAP_DATA_DIR does not exist"; fi
    RESTIC_EXTRA_MOUNTS=(-v "$MAP_DATA_DIR:/backup/map-data:ro" --entrypoint sh)
    if [[ "$CONFIG_DIR" != /* || -d "$CONFIG_DIR" ]]; then RESTIC_EXTRA_MOUNTS+=(-v "$CONFIG_DIR:/backup/config:ro"); fi
    # PBF archives (source/, backups/), geocoding reports, and from every region the small files
    # that describe the datasets; not the MBTiles or routing graphs, rebuilt from the PBF.
    log "backing up PBF archives, manifests, history and ${CONFIG_DIR} settings"
    restic -c '
      set -eu
      cd /backup/map-data
      {
        find . -maxdepth 3 -type d \( -path "./*/source" -o -path "./*/backups" -o -path "./*/reports" \)
        find . -maxdepth 2 -type f \( -name history.log -o -name geocode-check.json \)
        find . -maxdepth 4 -type f -path "./*/datasets/*" \( -name manifest.json -o -name validation.json -o -name build-info.json \)
      } | sed "s#^\./#/backup/map-data/#" > /tmp/paths
      [ -d /backup/config ] && echo /backup/config >> /tmp/paths
      echo "$(wc -l < /tmp/paths) paths" >&2
      exec restic backup --files-from-verbatim /tmp/paths --tag files --group-by host,tags'
    log "files backup done" ;;

  prune)
    job_metrics_on_exit backup-prune all "${PRUNE_MAX_AGE:-777600}"
    restic forget --prune --tag app-db --keep-daily 14 --keep-weekly 8 --keep-monthly 12
    restic forget --prune --tag files  --keep-daily 14 --keep-weekly 8 --keep-monthly 12 ;;

  check)
    job_metrics_on_exit backup-check all "${CHECK_MAX_AGE:-777600}"
    restic check --read-data-subset=5% ;;

  snapshots)
    restic snapshots ;;

  *) die "usage: $0 <init|app-db|files|prune|check|snapshots>" ;;
esac
