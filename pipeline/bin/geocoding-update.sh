#!/usr/bin/env bash
# Host-side daily geocoding update (cron):
#   1. Nominatim applies every pending Geofabrik diff (`nominatim replication --catch-up`).
#      Nominatim updates in place; it has no versioned datasets (see docs/operations/geocoding.md
#      for the blue/green full reimport).
#   2. Rebuild the autocomplete / Khmer name index from Nominatim (map-pipeline geocode-index).
#   3. Run the golden query set (map-pipeline geocode-check) and keep the report. Exit 1 when it
#      fails, so cron monitoring can alert.
#
# usage: geocoding-update.sh <region>
#
# Configuration (environment, or /etc/jalat-map/pipeline.env):
#   DEPLOY_MODE        swarm (default) | compose
#   STACK_NAME         Swarm stack name                              (default jalat-map)
#   COMPOSE_FILE       compose file for DEPLOY_MODE=compose
#   MAP_DATA_DIR, PIPELINE_IMAGE   as for map-pipeline-run.sh (swarm mode)
#   PIPELINE_NETWORK   attachable network shared with app-db and nominatim (swarm mode)
#   APP_DATABASE_URL, NOMINATIM_DATABASE_URL, NOMINATIM_URL   passed to the pipeline (swarm mode)
#   REPORT_KEEP_DAYS   days of golden-check reports to keep         (default 30)
#   METRICS_TEXTFILE_DIR  node-exporter textfile directory (job outcome for alerts; lib-metrics.sh)
#   GEOCODING_MAX_AGE  alert when no update succeeded for this long  (default 2 days)
#
# Example crontab (daily 06:00 Asia/Phnom_Penh = 23:00 UTC; Geofabrik publishes around 21:00 UTC):
#   0 23 * * *  /opt/jalat-map/pipeline/bin/geocoding-update.sh cambodia >> /var/log/jalat-map/geocoding.log 2>&1
set -Eeuo pipefail

[[ -f /etc/jalat-map/pipeline.env ]] && { set -a; source /etc/jalat-map/pipeline.env; set +a; }
DEPLOY_MODE="${DEPLOY_MODE:-swarm}"
STACK_NAME="${STACK_NAME:-jalat-map}"
COMPOSE_FILE="${COMPOSE_FILE:-$(cd "$(dirname "$0")/../.." && pwd)/deploy/docker-compose.yml}"
MAP_DATA_DIR="${MAP_DATA_DIR:-/srv/map-data}"
PIPELINE_IMAGE="${PIPELINE_IMAGE:-jalat/map-pipeline:latest}"
REPORT_KEEP_DAYS="${REPORT_KEEP_DAYS:-30}"

log() { printf '%s [geocoding] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

region="${1:-}"
[[ "$region" =~ ^[a-z0-9-]+$ ]] || die "usage: $0 <region>"
# shellcheck source=lib-metrics.sh
source "$(dirname "$0")/lib-metrics.sh"

nominatim_exec() {
  case "$DEPLOY_MODE" in
    compose) docker compose -f "$COMPOSE_FILE" exec -T nominatim "$@" ;;
    swarm)
      local c
      c="$(docker ps -q -f "label=com.docker.swarm.service.name=${STACK_NAME}_nominatim" | head -n 1)"
      [[ -n "$c" ]] || die "no running ${STACK_NAME}_nominatim container on this node"
      docker exec "$c" "$@" ;;
    *) die "unknown DEPLOY_MODE=$DEPLOY_MODE" ;;
  esac
}

pipeline() {
  case "$DEPLOY_MODE" in
    compose) docker compose -f "$COMPOSE_FILE" --profile pipeline run --rm -T pipeline "$@" ;;
    swarm)
      : "${PIPELINE_NETWORK:?PIPELINE_NETWORK is required in swarm mode}"
      docker run --rm --network "$PIPELINE_NETWORK" -v "$MAP_DATA_DIR:/map-data" \
        -e APP_DATABASE_URL -e NOMINATIM_DATABASE_URL -e NOMINATIM_URL "$PIPELINE_IMAGE" "$@" ;;
  esac
}

lock="${LOCK_DIR:-/tmp}/jalat-geocoding-$region.lock"
if command -v flock >/dev/null; then
  exec 8>"$lock"
  flock -n 8 || die "another geocoding update for $region is running"
else  # macOS development hosts have no flock
  mkdir "$lock.d" 2>/dev/null || die "another geocoding update for $region is running (or stale $lock.d)"
  trap 'rmdir "$lock.d"' EXIT
fi
# Registered after the lock: a run that finds another one running isn't a failed update.
job_metrics_on_exit geocoding-update "$region" "${GEOCODING_MAX_AGE:-172800}"

log "applying pending OSM diffs to Nominatim"
if ! out="$(nominatim_exec sudo -E -u nominatim nominatim replication --catch-up --project-dir /nominatim 2>&1)"; then
  printf '%s\n' "$out" >&2
  die "Nominatim replication failed (the database keeps its previous state)"
fi
grep -E 'Update completed|No new changes|WARNING|ERROR' <<<"$out" >&2 || true

log "rebuilding the name index"
pipeline geocode-index "$region" >&2 || die "name index rebuild failed; the previous index is still in use"

report="reports/geocode-check-$(date -u +%Y%m%dT%H%M%SZ).json"
log "golden check -> /map-data/$region/$report"
if pipeline geocode-check "$region" --report "/map-data/$region/$report" --keep-days "$REPORT_KEEP_DAYS" >&2; then
  log "geocoding healthy"
else
  die "golden check below thresholds; see /map-data/$region/$report"
fi
