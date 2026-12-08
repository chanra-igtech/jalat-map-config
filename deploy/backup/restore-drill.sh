#!/usr/bin/env bash
# Restore drill: proves the latest backups can be restored, without touching production.
#   1. app-db: the latest dump is restored into a throwaway PostgreSQL (same image as app-db,
#      no network) and checked: schemas present, 25 provinces, the name index, the API keys.
#      Counts are compared with the live database.
#   2. files: the latest files snapshot is restored into a temporary directory; every PBF
#      archive is checked against its .md5 and every manifest must parse.
# Prints a report and the time each restore took; exits 1 if any check fails.
#
# usage: restore-drill.sh            (configuration as for backup.sh)
set -Eeuo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[[ -f /etc/jalat-map/backup.env ]] && { set -a; source /etc/jalat-map/backup.env; set +a; }
DEPLOY_MODE="${DEPLOY_MODE:-swarm}"
STACK_NAME="${STACK_NAME:-jalat-map}"
COMPOSE_FILE="${COMPOSE_FILE:-$(cd "$HERE/../.." && pwd)/deploy/docker-compose.yml}"
RESTIC_IMAGE="${RESTIC_IMAGE:-restic/restic:0.20.0}"
: "${RESTIC_REPOSITORY:?set RESTIC_REPOSITORY}" "${RESTIC_PASSWORD_FILE:?set RESTIC_PASSWORD_FILE}"

log() { printf '%s [drill] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
failures=0
check() { # check <description> <command...>
  local d="$1"; shift
  if "$@"; then printf '  PASS  %s\n' "$d"; else printf '  FAIL  %s\n' "$d"; failures=$((failures + 1)); fi
}

restic() {
  local mounts=(-v "$RESTIC_PASSWORD_FILE:/run/restic-password:ro")
  [[ "$RESTIC_REPOSITORY" == /* ]] && mounts+=(-v "$RESTIC_REPOSITORY:$RESTIC_REPOSITORY")
  docker run --rm -i "${mounts[@]}" ${EXTRA[@]+"${EXTRA[@]}"} -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE=/run/restic-password \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION -e RESTIC_CACHE_DIR=/tmp/restic-cache \
    "$RESTIC_IMAGE" "$@"
}
EXTRA=()

container_of() {
  case "$DEPLOY_MODE" in
    compose) docker compose -f "$COMPOSE_FILE" ps -q "$1" | head -n 1 ;;
    swarm)   docker ps -q -f "label=com.docker.swarm.service.name=${STACK_NAME}_$1" | head -n 1 ;;
  esac
}

scratch="restore-drill-$$"
workdir="$(mktemp -d "${TMPDIR:-/tmp}/restore-drill.XXXXXX")"
cleanup() { docker rm -f "$scratch" >/dev/null 2>&1 || true; rm -rf "$workdir"; }
trap cleanup EXIT

# ---- 1. app database ------------------------------------------------------------------------
live="$(container_of app-db)"
[[ -n "$live" ]] || { log "no running app-db container (needed for its image and the comparison)"; exit 1; }
image="$(docker inspect -f '{{.Config.Image}}' "$live")"
snapshot="$(restic snapshots --tag app-db --latest 1 --json | python3 -c 'import json,sys; s=json.load(sys.stdin); print(s[-1]["short_id"], s[-1]["time"][:19]) if s else print("")')"
[[ -n "$snapshot" ]] || { log "no app-db snapshot in the repository"; exit 1; }
log "app-db: restoring snapshot ${snapshot% *} (taken ${snapshot#* }) into a throwaway $image"

t0=$(date +%s)
docker run -d --name "$scratch" --network none -e POSTGRES_USER=jalat_map -e POSTGRES_DB=postgres \
  -e POSTGRES_PASSWORD="drill-$$" "$image" >/dev/null
for _ in $(seq 1 60); do docker exec "$scratch" pg_isready -U jalat_map -d postgres -q 2>/dev/null && break; sleep 1; done
sleep 2  # the image's init scripts restart the server once
for _ in $(seq 1 60); do docker exec "$scratch" pg_isready -U jalat_map -d postgres -q 2>/dev/null && break; sleep 1; done
restic dump --tag app-db "${snapshot% *}" app-db.dump \
  | docker exec -i "$scratch" pg_restore -U jalat_map -d postgres --create --no-owner --exit-on-error
t1=$(date +%s)

q() { docker exec "$1" psql -U jalat_map -d jalat_map -XAtc "$2" 2>/dev/null || echo "error"; }
COUNTS="SELECT (SELECT count(*) FROM admin.units WHERE level = 1) || ' ' ||
               (SELECT count(*) FROM admin.units) || ' ' ||
               (SELECT count(*) FROM geocoding.place_names) || ' ' ||
               (SELECT count(*) FROM api.keys) || ' ' ||
               (SELECT count(*) FROM api.keys WHERE revoked_at IS NULL)"
read -r r_prov r_units r_names r_keys r_active <<<"$(q "$scratch" "$COUNTS")"
read -r l_prov l_units l_names l_keys l_active <<<"$(q "$live" "$COUNTS")"

echo "app-db restore: $((t1 - t0)) s (snapshot ${snapshot% *}, ${snapshot#* } UTC)"
printf '  %-28s %10s %10s\n' "" restored live "provinces" "$r_prov" "$l_prov" "admin units" "$r_units" "$l_units" \
  "name index rows" "$r_names" "$l_names" "API keys (all / active)" "$r_keys/$r_active" "$l_keys/$l_active"
check "25 provinces restored" [ "$r_prov" = 25 ]
check "admin units match the live database" [ "$r_units" = "$l_units" ]
check "name index restored (rows > 0)" [ "${r_names:-0}" -gt 0 ]
check "API keys restored (keys created after the snapshot are the only difference)" \
  test "${r_keys:-0}" -gt 0 -a "${r_keys:-0}" -le "${l_keys:-0}"
check "PostGIS works in the restore" [ "$(q "$scratch" "SELECT count(*) FROM admin.lookup(104.9211, 11.5696, 250)")" -ge 3 ]

# ---- 2. files ----------------------------------------------------------------------------------
log "files: restoring the latest snapshot into $workdir"
t0=$(date +%s)
EXTRA=(-v "$workdir:/restore")
restic restore latest --tag files --target /restore >/dev/null
t1=$(date +%s)
root="$workdir/backup/map-data"
pbfs=0; bad=0
while IFS= read -r md5file; do
  pbf="${md5file%.md5}"; [[ -f "$pbf" ]] || continue
  pbfs=$((pbfs + 1))
  want="$(cut -d' ' -f1 "$md5file")"
  got="$( (md5sum "$pbf" 2>/dev/null || md5 -r "$pbf") | cut -d' ' -f1)"
  [[ "$want" == "$got" ]] || { bad=$((bad + 1)); echo "  md5 mismatch: ${pbf#"$workdir"}"; }
done < <(find "$root" -name '*.osm.pbf.md5' 2>/dev/null)
manifests=$(find "$root" -name manifest.json | wc -l | tr -d ' ')
bad_manifests=0
while IFS= read -r m; do python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$m" 2>/dev/null || bad_manifests=$((bad_manifests + 1)); done \
  < <(find "$root" -name manifest.json)
echo "files restore: $((t1 - t0)) s, $(du -sh "$workdir" | cut -f1) ($pbfs PBF archives, $manifests manifests)"
check "PBF archives restored ($pbfs)" [ "$pbfs" -gt 0 ]
check "every PBF matches its .md5" [ "$bad" = 0 ]
check "every manifest parses ($manifests)" test "$manifests" -gt 0 -a "$bad_manifests" = 0
check "history.log restored" [ -n "$(find "$root" -name history.log)" ]
if [[ -d "$workdir/backup/config" ]]; then
  config_files=$(find "$workdir/backup/config" -type f | wc -l | tr -d ' ')
  check "host configuration (/etc/jalat-map) restored ($config_files files)" test "$config_files" -gt 0
fi

(( failures == 0 )) && { echo "restore drill: PASS"; exit 0; }
echo "restore drill: FAIL ($failures checks)"; exit 1
