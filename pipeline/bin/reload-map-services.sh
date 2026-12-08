#!/usr/bin/env bash
# Make the serving tier pick up a newly activated dataset (after publish or rollback):
#   1. restart Martin, so it reopens /map-data/<region>/active/<region>.mbtiles
#   2. restart Valhalla, so it maps /map-data/<region>/active/valhalla/tiles.tar
#   3. purge nginx's tile cache, so no tiles from the old version are served
# Used as RELOAD_CMDS by map-pipeline-run.sh.
#
# Environment:
#   DEPLOY_MODE   swarm (default) | compose
#   STACK_NAME    Swarm stack name                          (default jalat-map)
#   COMPOSE_FILE  compose file for DEPLOY_MODE=compose      (default <repo>/deploy/docker-compose.yml)
set -Eeuo pipefail

DEPLOY_MODE="${DEPLOY_MODE:-swarm}"
STACK_NAME="${STACK_NAME:-jalat-map}"
COMPOSE_FILE="${COMPOSE_FILE:-$(cd "$(dirname "$0")/../.." && pwd)/deploy/docker-compose.yml}"
PURGE='find /var/cache/nginx/tiles -mindepth 1 -delete'

log() { printf '%s [reload] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

case "$DEPLOY_MODE" in
  compose)
    log "restarting martin and valhalla (compose)"
    docker compose -f "$COMPOSE_FILE" restart martin valhalla >&2
    log "purging nginx tile cache"
    docker compose -f "$COMPOSE_FILE" exec -T nginx sh -c "$PURGE"
    ;;
  swarm)
    log "restarting ${STACK_NAME}_martin (swarm, waits for convergence)"
    docker service update --force --detach=false --quiet "${STACK_NAME}_martin" >&2
    log "restarting ${STACK_NAME}_valhalla (swarm, waits for convergence)"
    docker service update --force --detach=false --quiet "${STACK_NAME}_valhalla" >&2
    containers="$(docker ps -q -f "label=com.docker.swarm.service.name=${STACK_NAME}_nginx")"
    [[ -n "$containers" ]] || { log "ERROR: no running ${STACK_NAME}_nginx container on this node"; exit 1; }
    for c in $containers; do
      log "purging tile cache in nginx container $c"
      docker exec "$c" sh -c "$PURGE"
    done
    ;;
  *) log "ERROR: unknown DEPLOY_MODE=$DEPLOY_MODE"; exit 1 ;;
esac
log "done"
