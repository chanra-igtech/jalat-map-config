#!/usr/bin/env bash
# Host-side wrapper (cron / operator). Runs the map-pipeline container, then reloads the
# services that read /map-data/<region>/active, checks their health, and rolls back
# automatically if they come up unhealthy on the new dataset.
#
# usage: map-pipeline-run.sh <initial-import|update|regenerate|rollback> <region> [args...]
#
# Configuration (environment, or /etc/jalat-map/pipeline.env if present):
#   MAP_DATA_DIR       host path mounted at /map-data              (default /srv/map-data)
#   PIPELINE_IMAGE     image to run                                (default jalat/map-pipeline:latest)
#   PIPELINE_MEMORY    container memory limit                      (default 6g)
#   PIPELINE_JAVA_XMX  Planetiler heap                             (default 4g)
#   RELOAD_CMDS        ';'-separated commands that make services reopen the active dataset,
#                      e.g. "docker service update --force --detach=false jalat-map_martin"
#   HEALTH_URLS        space-separated URLs that must return 2xx after reload
#   HEALTH_TIMEOUT     seconds to wait for health                  (default 120)
#   METRICS_TEXTFILE_DIR  node-exporter textfile directory; `update` runs record their outcome
#                      there for the ScheduledJobFailed/Overdue alerts (see lib-metrics.sh)
#   UPDATE_MAX_AGE     alert when no update succeeded for this long  (default 8 days)
#
# Example crontab (weekly full update, Sunday 02:00 Asia/Phnom_Penh = Saturday 19:00 UTC):
#   0 19 * * 6  /opt/jalat-map/pipeline/bin/map-pipeline-run.sh update cambodia >> /var/log/jalat-map/pipeline.log 2>&1
set -Eeuo pipefail

[[ -f /etc/jalat-map/pipeline.env ]] && { set -a; source /etc/jalat-map/pipeline.env; set +a; }
MAP_DATA_DIR="${MAP_DATA_DIR:-/srv/map-data}"
PIPELINE_IMAGE="${PIPELINE_IMAGE:-jalat/map-pipeline:latest}"
PIPELINE_MEMORY="${PIPELINE_MEMORY:-6g}"
PIPELINE_JAVA_XMX="${PIPELINE_JAVA_XMX:-4g}"
RELOAD_CMDS="${RELOAD_CMDS:-}"
HEALTH_URLS="${HEALTH_URLS:-}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"

log() { printf '%s [host] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

cmd="${1:-}"; region="${2:-}"
[[ -n "$cmd" && -n "$region" ]] || die "usage: $0 <initial-import|update|regenerate|rollback> <region> [args]"

# The scheduled run is `update`; manual runs (regenerate, rollback) don't touch the job metrics.
# shellcheck source=lib-metrics.sh
source "$(dirname "$0")/lib-metrics.sh"
[[ "$cmd" == update ]] && job_metrics_on_exit dataset-update "$region" "${UPDATE_MAX_AGE:-691200}"

run_pipeline() {
  docker run --rm --name "map-pipeline-$region-$$" \
    --memory "$PIPELINE_MEMORY" -e JAVA_XMX="$PIPELINE_JAVA_XMX" \
    -v "$MAP_DATA_DIR:/map-data" "$PIPELINE_IMAGE" "$@"
}

reload_services() {
  [[ -n "$RELOAD_CMDS" ]] || { log "RELOAD_CMDS not set; skipping service reload"; return 0; }
  local c
  IFS=';' read -ra cmds <<<"$RELOAD_CMDS"
  for c in "${cmds[@]}"; do
    [[ -n "${c// }" ]] || continue
    log "reload: $c"
    bash -c "$c" >&2
  done
}

healthy() {
  [[ -n "$HEALTH_URLS" ]] || return 0
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT )) url ok
  while (( $(date +%s) < deadline )); do
    ok=1
    for url in $HEALTH_URLS; do
      curl -fsS -o /dev/null --max-time 10 "$url" || { ok=0; break; }
    done
    (( ok )) && return 0
    sleep 5
  done
  return 1
}

active_of() { basename "$(readlink "$MAP_DATA_DIR/$region/active" 2>/dev/null)" 2>/dev/null || true; }

before="$(active_of)"
out="$(run_pipeline "$@" | tee /dev/stderr)" || die "pipeline '$cmd' failed; active dataset unchanged (${before:-none})"
result="$(tail -n 1 <<<"$out")"

case "$cmd" in
  rollback) log "rolled back to $result" ;;
  *)
    if [[ "$result" == UNCHANGED ]]; then log "no new data"; exit 0; fi
    [[ "$result" == PUBLISHED* ]] || die "unexpected pipeline result: $result"
    log "published ${result#PUBLISHED } (was ${before:-none})" ;;
esac

reload_services
if healthy; then
  log "services healthy on $(active_of)"
  exit 0
fi

log "services unhealthy after switching to $(active_of)"
if [[ -n "$before" && "$before" != "$(active_of)" ]]; then
  log "automatic rollback to $before"
  run_pipeline rollback "$region" "$before" >/dev/null
  reload_services
  healthy && die "rolled back to $before; investigate the failed version" \
          || die "still unhealthy after rolling back to $before; manual intervention required"
fi
die "unhealthy and nothing to roll back to"
